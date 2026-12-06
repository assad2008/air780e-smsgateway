import type { Env, SmsTaskRow } from "./types";
import { json, hmacSha256Hex, nowSec, randomHex, sha256Hex, timingSafeEqualStrings, truncate } from "./util";
import { getDevice, getEffectiveConfig } from "./db";
import { num } from "./settings";

export type CallbackStatus = "sent" | "delivered" | "failed" | "unknown" | "canceled";

export interface CallbackEventRow {
  sequence: number;
  event_id: string;
  task_id: string;
  sms_status: CallbackStatus;
  event_ts: number;
  payload: string;
  delivery_state: "pending" | "in_flight" | "delivered" | "exhausted";
  attempts: number;
  next_attempt_at: number;
  lease_token: string | null;
  lease_until: number | null;
  last_http_status: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export function callbackPayload(input: {
  eventId: string;
  sequence: number;
  taskId: string;
  deviceId: string;
  status: CallbackStatus;
  error: string | null;
  ts: number;
}): string {
  return JSON.stringify({
    event_id: input.eventId,
    sequence: input.sequence,
    task_id: input.taskId,
    device_id: input.deviceId,
    status: input.status,
    error: input.error,
    ts: input.ts,
  });
}

export function callbackEventInsert(
  env: Env,
  input: {
    sequence: number;
    eventId: string;
    taskId: string;
    status: CallbackStatus;
    error: string | null;
    ts: number;
    leaseId: string | null;
  },
): D1PreparedStatement {
  const payload = callbackPayload({
    eventId: input.eventId,
    sequence: input.sequence,
    taskId: input.taskId,
    deviceId: "",
    status: input.status,
    error: input.error,
    ts: input.ts,
  });
  // device_id 在投递前从任务补齐；这里先写稳定载荷，投递时替换。
  return env.DB.prepare(
    `INSERT OR IGNORE INTO callback_events
      (sequence, event_id, task_id, sms_status, event_ts, payload, delivery_state, attempts,
       next_attempt_at, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'pending', 0, ?7, ?8, ?8
     FROM sms_tasks
     WHERE id = ?3 AND status = ?4 AND (?9 IS NULL OR lease_id = ?9)`,
  ).bind(
    input.sequence,
    input.eventId,
    input.taskId,
    input.status,
    input.ts,
    payload,
    input.ts,
    input.ts,
    input.leaseId,
  );
}

export async function nextCallbackSequence(env: Env): Promise<number> {
  const row = await env.DB.prepare("SELECT COALESCE(MAX(sequence), 0) + 1 AS seq FROM callback_events").first<{ seq: number }>();
  return row?.seq || 1;
}

export async function insertCallbackEvent(
  env: Env,
  task: SmsTaskRow,
  status: CallbackStatus,
  error: string | null,
  ts: number,
  leaseId: string | null,
): Promise<number | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const sequence = (await nextCallbackSequence(env)) + attempt;
    const eventId = `evt_${randomHex(12)}`;
    const payload = callbackPayload({
      eventId,
      sequence,
      taskId: task.id,
      deviceId: task.device_id,
      status,
      error,
      ts,
    });
    try {
      const result = await env.DB.prepare(
        `INSERT OR IGNORE INTO callback_events
          (sequence, event_id, task_id, sms_status, event_ts, payload, delivery_state, attempts,
           next_attempt_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', 0, ?7, ?8, ?8)`,
      ).bind(sequence, eventId, task.id, status, ts, payload, ts, ts).run();
      if ((result.meta.changes ?? 0) > 0) return sequence;
      const existing = await env.DB.prepare(
        "SELECT sequence FROM callback_events WHERE task_id = ?1 AND sms_status = ?2",
      ).bind(task.id, status).first<{ sequence: number }>();
      return existing?.sequence ?? null;
    } catch (err) {
      console.error("callback insert retry", err);
    }
  }
  return null;
}

export function internalCallbackUrl(env: Env): string | null {
  const base = (env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  return base ? `${base}/api/v1/callback-sink` : null;
}

export async function deliverCallbackEvent(env: Env, sequence: number): Promise<void> {
  const now = nowSec();
  const leaseToken = randomHex(8);
  const claimed = await env.DB.prepare(
    `UPDATE callback_events
     SET delivery_state = 'in_flight', lease_token = ?2, lease_until = ?3,
         attempts = attempts + 1, updated_at = ?4
     WHERE sequence = ?1 AND delivery_state = 'pending' AND next_attempt_at <= ?5
     RETURNING sequence, event_id, task_id, payload, attempts`,
  ).bind(sequence, leaseToken, now + 60, now, now).first<{
    sequence: number;
    event_id: string;
    task_id: string;
    payload: string;
    attempts: number;
  }>();
  if (!claimed) return;

  const task = await env.DB.prepare("SELECT callback_url, device_id FROM sms_tasks WHERE id = ?1")
    .bind(claimed.task_id)
    .first<{ callback_url: string; device_id: string }>();
  if (!task) {
    await finish(env, sequence, "exhausted", null, "task_missing", claimed.attempts);
    return;
  }

  let payload = claimed.payload;
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    parsed.device_id = task.device_id;
    payload = JSON.stringify(parsed);
    await env.DB.prepare("UPDATE callback_events SET payload = ?2 WHERE sequence = ?1").bind(sequence, payload).run();
  } catch {
    // 保留原载荷
  }

  if (internalCallbackUrl(env) === task.callback_url) {
    // 内置测试接收器不需要 HTTP 回环，直接落库并视为投递成功。
    await env.DB.prepare(
      `INSERT INTO callback_sink_events (event_id, received_at, signature_ok, remote_ip, payload, headers_json)
       VALUES (?1, ?2, 1, 'internal', ?3, ?4)`,
    ).bind(claimed.event_id, now, payload, JSON.stringify({ "x-airsms-internal": "1" })).run();
    await finish(env, sequence, "delivered", 200, null, claimed.attempts);
    return;
  }

  if (!env.CALLBACK_SECRET) {
    await finish(env, sequence, "exhausted", null, "CALLBACK_SECRET 未配置", claimed.attempts);
    return;
  }

  let callbackTimeout = Math.max(1000, Math.min(30000, Number(env.CALLBACK_TIMEOUT_MS) || 5000));
  let callbackMaxAttempts = Math.max(1, Math.min(12, Number(env.CALLBACK_MAX_ATTEMPTS) || 6));
  try {
    const device = await getDevice(env, task.device_id);
    if (device) {
      const cfg = await getEffectiveConfig(env, device);
      callbackTimeout = Math.max(1000, Math.min(30000, num(cfg.callback_timeout_ms) || callbackTimeout));
      callbackMaxAttempts = Math.max(1, Math.min(12, num(cfg.callback_max_attempts) || callbackMaxAttempts));
    }
  } catch (err) {
    console.error("callback config", err);
  }
  const timestamp = String(now);
  const signature = await hmacSha256Hex(`${timestamp}\n${payload}`, env.CALLBACK_SECRET);
  const timeout = callbackTimeout;
  let status = 0;
  let failure = "";
  try {
    const res = await fetch(task.callback_url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "AirSMS-Gateway/0.1",
        "X-Callback-Timestamp": timestamp,
        "X-Callback-Signature": signature,
        "X-Callback-Event-Id": claimed.event_id,
      },
      body: payload,
      signal: AbortSignal.timeout(timeout),
    });
    status = res.status;
    if (status >= 200 && status < 300) {
      await finish(env, sequence, "delivered", status, null, claimed.attempts);
      return;
    }
    failure = `HTTP ${status}`;
    await res.body?.cancel().catch(() => undefined);
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }
  const maxAttempts = callbackMaxAttempts;
  if (claimed.attempts >= maxAttempts) {
    await finish(env, sequence, "exhausted", status, truncate(failure, 500), claimed.attempts);
    return;
  }
  const delays = [60, 300, 1800, 7200, 43200];
  const delay = delays[Math.min(claimed.attempts - 1, delays.length - 1)] || 43200;
  await env.DB.prepare(
    `UPDATE callback_events
     SET delivery_state = 'pending', lease_token = NULL, lease_until = NULL,
         next_attempt_at = ?2, last_http_status = ?3, last_error = ?4, updated_at = ?5
     WHERE sequence = ?1`,
  ).bind(sequence, now + delay, status || null, truncate(failure, 500), now).run();
}

async function finish(
  env: Env,
  sequence: number,
  state: "delivered" | "exhausted",
  httpStatus: number | null,
  error: string | null,
  _attempts: number,
): Promise<void> {
  const now = nowSec();
  await env.DB.prepare(
    `UPDATE callback_events
     SET delivery_state = ?2, lease_token = NULL, lease_until = NULL,
         last_http_status = ?3, last_error = ?4, updated_at = ?5
     WHERE sequence = ?1`,
  ).bind(sequence, state, httpStatus, error, now).run();
}

export async function recoverCallbackLeases(env: Env): Promise<void> {
  const now = nowSec();
  await env.DB.prepare(
    `UPDATE callback_events SET delivery_state = 'pending', lease_token = NULL, lease_until = NULL, updated_at = ?1
     WHERE delivery_state = 'in_flight' AND lease_until IS NOT NULL AND lease_until < ?1`,
  ).bind(now).run();
}

export async function deliverDueCallbacks(env: Env, limit = 10): Promise<void> {
  await recoverCallbackLeases(env);
  const now = nowSec();
  const due = await env.DB.prepare(
    `SELECT sequence FROM callback_events
     WHERE delivery_state = 'pending' AND next_attempt_at <= ?1
     ORDER BY next_attempt_at ASC, sequence ASC LIMIT ?2`,
  ).bind(now, limit).all<{ sequence: number }>();
  for (const row of due.results || []) {
    await deliverCallbackEvent(env, row.sequence);
  }
}

export async function redeliverCallback(env: Env, sequence: number): Promise<boolean> {
  const now = nowSec();
  const result = await env.DB.prepare(
    `UPDATE callback_events SET delivery_state = 'pending', attempts = 0, next_attempt_at = ?2,
      lease_token = NULL, lease_until = NULL, last_error = NULL, updated_at = ?2
     WHERE sequence = ?1`,
  ).bind(sequence, now).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function verifyCallbackSignature(
  env: Env,
  request: Request,
  rawBody: Uint8Array,
  timestamp: string,
  signature: string,
): Promise<boolean> {
  if (!env.CALLBACK_SECRET) return false;
  if (!/^\d{10}$/.test(timestamp) || !/^[0-9a-fA-F]{64}$/.test(signature)) return false;
  const now = nowSec();
  if (Math.abs(now - Number(timestamp)) > 300) return false;
  const bodyText = new TextDecoder().decode(rawBody);
  const expected = await hmacSha256Hex(`${timestamp}\n${bodyText}`, env.CALLBACK_SECRET);
  return timingSafeEqualStrings(signature.toLowerCase(), expected);
}

export async function storeCallbackSink(
  env: Env,
  request: Request,
  rawBody: Uint8Array,
  signatureOk: boolean,
): Promise<Response> {
  if (!signatureOk) return json({ error: { code: "INVALID_SIGNATURE" } }, 401);
  const text = new TextDecoder().decode(rawBody);
  let eventId: string | null = null;
  try {
    const parsed = JSON.parse(text) as { event_id?: unknown };
    if (typeof parsed.event_id === "string") eventId = parsed.event_id;
  } catch {
    // 仍保留原始内容
  }
  const headerObj: Record<string, string> = {};
  request.headers.forEach((value, key) => { headerObj[key] = value; });
  await env.DB.prepare(
    `INSERT INTO callback_sink_events (event_id, received_at, signature_ok, remote_ip, payload, headers_json)
     VALUES (?1, ?2, 1, ?3, ?4, ?5)`,
  ).bind(
    eventId,
    nowSec(),
    request.headers.get("CF-Connecting-IP"),
    text,
    JSON.stringify(headerObj),
  ).run();
  return json({ ok: true });
}

export async function sinkBodyHash(text: string): Promise<string> {
  return sha256Hex(text);
}
