import type { BusinessIdentity } from "./auth";
import type { DeviceRow, Env, SmsTaskRow, TaskStatus } from "./types";
import { ApiError, isSecureUrl, jsonParse, nowSec, randomHex, startOfUtcDay, stringify } from "./util";
import { dbAll, dbFirst, getDevice, getEffectiveConfig } from "./db";
import { checkSmsContent, requireIdempotencyKey, requirePhone, taskRequestHash } from "./validate";
import { num } from "./settings";
import {
  deliverCallbackEvent,
  insertCallbackEvent,
  nextCallbackSequence,
  type CallbackStatus,
} from "./callbacks";
export { claimTask } from "./claims";
import { claimTask, validClaimId } from "./claims";
import { notifyDevice } from "./session";

export interface EnqueueResult {
  status: number;
  body: Record<string, unknown>;
}

export async function enqueueSms(
  env: Env,
  ctx: ExecutionContext,
  request: Request,
  identity: BusinessIdentity,
  body: Record<string, unknown>,
  device: { id: string; name: string; group_id: string },
): Promise<EnqueueResult> {
  const recipient = requirePhone(body.to);
  const content = typeof body.content === "string" ? body.content : "";
  if (!content) throw new ApiError(400, "INVALID_CONTENT");
  const idempotencyKey = requireIdempotencyKey(body.idempotency_key);
  if (!env.CALLBACK_SECRET) throw new ApiError(503, "NOT_CONFIGURED", "CALLBACK_SECRET 未配置");

  const deviceRow = await getDevice(env, device.id);
  if (!deviceRow || !deviceRow.active) throw new ApiError(400, "DEVICE_NOT_FOUND");
  const config = await getEffectiveConfig(env, deviceRow);

  const contentCheck = checkSmsContent(content, {
    maxAsciiBytes: num(config.sms_max_ascii_bytes) || 160,
    maxUcs2Units: num(config.sms_max_ucs2_units) || 70,
    allowUnicode: config.sms_allow_unicode !== false,
  });
  if (!contentCheck.ok) {
    throw new ApiError(contentCheck.code === "CONTENT_TOO_LONG" ? 400 : 400, contentCheck.code || "INVALID_CONTENT", {
      bytes: contentCheck.bytes,
      units: contentCheck.units,
      parts: contentCheck.parts,
    });
  }

  if (config.sms_allowlist_enabled === true) {
    const list = Array.isArray(config.sms_allowlist) ? config.sms_allowlist.map(String) : [];
    if (!list.includes(recipient)) {
      throw new ApiError(403, "FORBIDDEN", { reason: "recipient_not_in_allowlist", recipient });
    }
  }

  const requestHash = await taskRequestHash({ deviceId: device.id, recipient, content });
  const existing = await env.DB.prepare(
    "SELECT * FROM sms_tasks WHERE principal = ?1 AND idempotency_key = ?2",
  ).bind(identity.principal, idempotencyKey).first<SmsTaskRow>();
  if (existing) {
    if (existing.request_hash !== requestHash) throw new ApiError(409, "IDEMPOTENCY_CONFLICT");
    const explicitCallback = typeof body.callback_url === "string" ? body.callback_url : null;
    if (explicitCallback && explicitCallback !== existing.callback_url) throw new ApiError(409, "IDEMPOTENCY_CONFLICT");
    return {
      status: 202,
      body: {
        task_id: existing.id,
        device_id: existing.device_id,
        status: existing.status,
        accepted_at: existing.accepted_at || existing.created_at,
        idempotent: true,
      },
    };
  }

  const callback = await resolveCallbackUrl(env, request, identity.principal, body.callback_url);

  const now = nowSec();
  const minuteCount = await countTasks(env, device.id, now - 60);
  const perMinute = Math.max(1, num(config.sms_max_per_minute) || 5);
  if (minuteCount >= perMinute) throw new ApiError(429, "RATE_LIMITED", { limit: perMinute, window_s: 60 });
  const perDay = Math.max(0, num(config.sms_max_per_day) || 0);
  if (perDay > 0) {
    const dayCount = await countTasks(env, device.id, startOfUtcDay(now));
    if (dayCount >= perDay) throw new ApiError(429, "RATE_LIMITED", { limit: perDay, window_s: 86400 });
  }
  const backlog = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM sms_tasks WHERE device_id = ?1 AND status IN ('pending', 'leased')",
  ).bind(device.id).first<{ c: number }>();
  const maxBacklog = Math.max(1, num(config.sms_max_backlog) || 100);
  if ((backlog?.c || 0) >= maxBacklog) throw new ApiError(503, "QUEUE_FULL", { backlog: backlog?.c || 0, limit: maxBacklog });

  const taskId = `task_${randomHex(12)}`;
  try {
    await env.DB.prepare(
      `INSERT INTO sms_tasks
        (id, device_id, recipient, content, status, attempts, principal, idempotency_key, request_hash,
         callback_url, callback_endpoint_id, content_bytes, parts_estimate, created_at, updated_at, accepted_at, raw_json)
       VALUES (?1, ?2, ?3, ?4, 'pending', 0, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?12, ?13)`,
    ).bind(
      taskId,
      device.id,
      recipient,
      content,
      identity.principal,
      idempotencyKey,
      requestHash,
      callback.url,
      callback.endpointId,
      contentCheck.bytes,
      contentCheck.parts,
      now,
      stringify({
        device_id: body.device_id ?? null,
        to: body.to,
        callback_url: body.callback_url ?? null,
        resolved_callback_url: callback.url,
        content_bytes: contentCheck.bytes,
        unicode: contentCheck.unicode,
      }),
    ).run();
  } catch (err) {
    const raced = await env.DB.prepare(
      "SELECT * FROM sms_tasks WHERE principal = ?1 AND idempotency_key = ?2",
    ).bind(identity.principal, idempotencyKey).first<SmsTaskRow>();
    if (raced && raced.request_hash === requestHash) {
      return {
        status: 202,
        body: { task_id: raced.id, device_id: raced.device_id, status: raced.status, accepted_at: raced.accepted_at || raced.created_at, idempotent: true },
      };
    }
    throw err;
  }

  ctx.waitUntil(notifyDevice(env, device.id, { type: "hint", reason: "task" }).then(() => undefined));
  return {
    status: 202,
    body: {
      task_id: taskId,
      device_id: device.id,
      status: "queued",
      accepted_at: now,
      content_bytes: contentCheck.bytes,
      parts_estimate: contentCheck.parts,
    },
  };
}

async function countTasks(env: Env, deviceId: string, since: number): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM sms_tasks WHERE device_id = ?1 AND created_at >= ?2",
  ).bind(deviceId, since).first<{ c: number }>();
  return row?.c || 0;
}

async function resolveCallbackUrl(
  env: Env,
  request: Request,
  principal: string,
  explicit: unknown,
): Promise<{ url: string; endpointId: string | null }> {
  const base = (env.PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/+$/, "");
  const internal = `${base}/api/v1/callback-sink`;
  let url: string;
  if (typeof explicit === "string" && explicit.trim()) {
    url = explicit.trim();
    if (!isSecureUrl(url)) throw new ApiError(400, "CALLBACK_NOT_ALLOWED");
  } else if (env.DEFAULT_CALLBACK_URL) {
    url = env.DEFAULT_CALLBACK_URL.trim();
    if (!isSecureUrl(url)) throw new ApiError(503, "NOT_CONFIGURED", "DEFAULT_CALLBACK_URL 不是有效 HTTPS 地址");
  } else {
    url = internal;
  }

  if (url === internal) return { url, endpointId: null };
  const allowedEnv = (env.CALLBACK_ALLOWLIST || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (allowedEnv.includes(url)) return { url, endpointId: null };
  const endpoint = await env.DB.prepare(
    "SELECT id FROM callback_endpoints WHERE principal = ?1 AND url = ?2 AND active = 1",
  ).bind(principal, url).first<{ id: string }>();
  if (endpoint) return { url, endpointId: endpoint.id };
  throw new ApiError(400, "CALLBACK_NOT_ALLOWED");
}

export interface BeginResult {
  ok: boolean;
  task_id: string;
  lease_until: number;
}

export async function beginTask(
  env: Env,
  ctx: ExecutionContext,
  device: DeviceRow,
  taskId: string,
  leaseId: string,
): Promise<BeginResult> {
  const now = nowSec();
  const task = await env.DB.prepare("SELECT * FROM sms_tasks WHERE id = ?1 AND device_id = ?2")
    .bind(taskId, device.id)
    .first<SmsTaskRow>();
  if (!task) throw new ApiError(404, "TASK_NOT_FOUND");

  if (task.status === "sending" && task.lease_id === leaseId && (task.lease_until || 0) > now) {
    return { ok: true, task_id: task.id, lease_until: task.lease_until || now };
  }
  if (task.status !== "leased" || task.lease_id !== leaseId) throw new ApiError(409, "TASK_CONFLICT", { status: task.status });
  if ((task.lease_until || 0) <= now) throw new ApiError(409, "LEASE_EXPIRED");

  const config = await getEffectiveConfig(env, device);
  const contentCheck = checkSmsContent(task.content, {
    maxAsciiBytes: num(config.sms_max_ascii_bytes) || 160,
    maxUcs2Units: num(config.sms_max_ucs2_units) || 70,
    allowUnicode: config.sms_allow_unicode !== false,
  });
  if (!contentCheck.ok) {
    const seq = await failTaskBeforeSend(env, task, "content_rejected", contentCheck.code || "INVALID_CONTENT");
    if (seq) ctx.waitUntil(deliverCallbackEvent(env, seq));
    throw new ApiError(409, "TASK_CONFLICT", { reason: contentCheck.code || "INVALID_CONTENT" });
  }
  if (config.sms_allowlist_enabled === true) {
    const list = Array.isArray(config.sms_allowlist) ? config.sms_allowlist.map(String) : [];
    if (!list.includes(task.recipient)) {
      const seq = await failTaskBeforeSend(env, task, "recipient_not_in_allowlist", "FORBIDDEN");
      if (seq) ctx.waitUntil(deliverCallbackEvent(env, seq));
      throw new ApiError(409, "TASK_CONFLICT", { reason: "recipient_not_in_allowlist" });
    }
  }

  const rows = await dbAll<SmsTaskRow>(
    env.DB.prepare(
      `UPDATE sms_tasks SET status = 'sending', updated_at = ?4
       WHERE id = ?1 AND device_id = ?2 AND lease_id = ?3 AND status = 'leased' AND lease_until > ?4
       RETURNING *`,
    ).bind(task.id, device.id, leaseId, now),
  );
  const updated = rows[0];
  if (!updated) {
    const current = await env.DB.prepare("SELECT status, lease_id, lease_until FROM sms_tasks WHERE id = ?1")
      .bind(task.id)
      .first<{ status: TaskStatus; lease_id: string | null; lease_until: number | null }>();
    if (current?.status === "sending" && current.lease_id === leaseId && (current.lease_until || 0) > now) {
      return { ok: true, task_id: task.id, lease_until: current.lease_until || now };
    }
    throw new ApiError(409, "TASK_CONFLICT", { status: current?.status });
  }
  return { ok: true, task_id: updated.id, lease_until: updated.lease_until || now };
}

async function failTaskBeforeSend(
  env: Env,
  task: SmsTaskRow,
  errorCode: string,
  error: string,
): Promise<number | null> {
  const now = nowSec();
  const rows = await dbAll<SmsTaskRow>(
    env.DB.prepare(
      `UPDATE sms_tasks SET status = 'failed', last_error = ?3, error_code = ?4,
         completed_at = ?5, updated_at = ?5
       WHERE id = ?1 AND device_id = ?2 AND status = 'leased'
       RETURNING *`,
    ).bind(task.id, task.device_id, error, errorCode, now),
  );
  const updated = rows[0];
  if (!updated) return null;
  return insertCallbackEvent(env, updated, "failed", error, now, updated.lease_id);
}

const FINAL_STATUSES: TaskStatus[] = ["sent", "delivered", "failed", "unknown"];

export async function reportTaskResult(
  env: Env,
  ctx: ExecutionContext,
  device: DeviceRow,
  taskId: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; idempotent: boolean }> {
  const leaseId = typeof body.lease_id === "string" ? body.lease_id : "";
  if (!leaseId) throw new ApiError(400, "INVALID_REQUEST", "lease_id 必填");
  const status = body.status;
  if (status !== "sent" && status !== "delivered" && status !== "failed" && status !== "unknown") {
    throw new ApiError(400, "INVALID_STATUS");
  }
  const error = typeof body.error === "string" ? body.error.slice(0, 500) : null;
  const errorCode = typeof body.error_code === "string" ? body.error_code.slice(0, 64) : null;

  const task = await env.DB.prepare("SELECT * FROM sms_tasks WHERE id = ?1 AND device_id = ?2")
    .bind(taskId, device.id)
    .first<SmsTaskRow>();
  if (!task) throw new ApiError(404, "TASK_NOT_FOUND");

  const now = nowSec();
  const eventTs = typeof body.ts === "number" && Number.isFinite(body.ts)
    ? Math.max(now - 86400, Math.min(now + 300, Math.trunc(body.ts)))
    : now;

  if (task.status === status) {
    const seq = FINAL_STATUSES.includes(status)
      ? await insertCallbackEvent(env, task, status as CallbackStatus, task.last_error, eventTs, leaseId)
      : null;
    if (seq) ctx.waitUntil(deliverCallbackEvent(env, seq));
    return { ok: true, idempotent: true };
  }
  if (task.status === "delivered" && status === "sent") {
    return { ok: true, idempotent: true };
  }
  if (task.lease_id !== leaseId) throw new ApiError(409, "TASK_CONFLICT", { reason: "lease_mismatch", status: task.status });

  const allowed =
    (task.status === "sending" && ["sent", "delivered", "failed", "unknown"].includes(status)) ||
    (task.status === "unknown" && ["sent", "failed"].includes(status)) ||
    (task.status === "sent" && status === "delivered") ||
    (task.status === "leased" && status === "failed");
  if (!allowed) throw new ApiError(409, "TASK_CONFLICT", { from: task.status, to: status });

  const completed = status === "failed" || status === "unknown" || status === "delivered";
  const rows = await dbAll<SmsTaskRow>(
    env.DB.prepare(
      `UPDATE sms_tasks
       SET status = ?3, last_error = ?4, error_code = ?5, updated_at = ?6,
           sent_at = CASE WHEN ?3 IN ('sent', 'delivered') THEN COALESCE(sent_at, ?7) ELSE sent_at END,
           delivered_at = CASE WHEN ?3 = 'delivered' THEN ?7 ELSE delivered_at END,
           completed_at = CASE WHEN ?8 = 1 THEN ?7 ELSE completed_at END,
           device_received_at = COALESCE(device_received_at, ?11),
           before_modem_ms = COALESCE(before_modem_ms, ?12),
           modem_wait_ms = COALESCE(modem_wait_ms, ?13)
       WHERE id = ?1 AND device_id = ?2 AND lease_id = ?9 AND status = ?10
       RETURNING *`,
    ).bind(
      task.id,
      device.id,
      status,
      error,
      errorCode,
      now,
      eventTs,
      completed ? 1 : 0,
      leaseId,
      task.status,
      sample(body.device_received_at, 4102444800), sample(body.before_modem_ms, 86400000),
      sample(body.modem_wait_ms, 86400000),
    ),
  );
  const updated = rows[0];
  if (!updated) {
    const current = await env.DB.prepare("SELECT status FROM sms_tasks WHERE id = ?1").bind(task.id).first<{ status: TaskStatus }>();
    if (current?.status === status) return { ok: true, idempotent: true };
    throw new ApiError(409, "TASK_CONFLICT", { status: current?.status });
  }

  const seq = await insertCallbackEvent(env, updated, status as CallbackStatus, error, eventTs, leaseId);
  if (seq) ctx.waitUntil(deliverCallbackEvent(env, seq));
  return { ok: true, idempotent: false };
}

function sample(value: unknown, max: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null;
}

// Old clients omit next_claim_id. A lost response can safely replay both operations.
export async function resultAndClaim(env: Env, ctx: ExecutionContext, device: DeviceRow,
  taskId: string, body: Record<string, unknown>) {
  const key = body.next_claim_id;
  if (key !== undefined && !validClaimId(key)) throw new ApiError(400, "INVALID_REQUEST");
  const result = await reportTaskResult(env, ctx, device, taskId, body);
  if (key === undefined || (body.status !== "sent" && body.status !== "failed")) return result;
  return { ...result, tasks: await claimTask(env, device, key) };
}

export async function cancelTask(
  env: Env,
  ctx: ExecutionContext,
  actor: string,
  taskId: string,
): Promise<{ canceled: boolean; status: TaskStatus }> {
  const task = await env.DB.prepare("SELECT * FROM sms_tasks WHERE id = ?1").bind(taskId).first<SmsTaskRow>();
  if (!task) throw new ApiError(404, "TASK_NOT_FOUND");
  if (task.status === "canceled") return { canceled: true, status: "canceled" };
  if (task.status === "sending") throw new ApiError(409, "TASK_CONFLICT", { reason: "permit_already_granted", status: task.status });
  const now = nowSec();
  const rows = await dbAll<SmsTaskRow>(
    env.DB.prepare(
      `UPDATE sms_tasks
       SET status = 'canceled', last_error = 'canceled_by_admin', lease_id = NULL, lease_until = NULL,
           completed_at = ?2, updated_at = ?2
       WHERE id = ?1 AND status IN ('pending', 'leased')
       RETURNING *`,
    ).bind(taskId, now),
  );
  const updated = rows[0];
  if (!updated) {
    const current = await env.DB.prepare("SELECT status FROM sms_tasks WHERE id = ?1").bind(taskId).first<{ status: TaskStatus }>();
    if (current?.status === "canceled") return { canceled: true, status: "canceled" };
    throw new ApiError(409, "TASK_CONFLICT", { status: current?.status });
  }
  const seq = await insertCallbackEvent(env, updated, "canceled", "canceled_by_admin", now, null);
  if (seq) ctx.waitUntil(deliverCallbackEvent(env, seq));
  return { canceled: true, status: "canceled" };
}

export async function taskStatsForDevice(env: Env, deviceId: string): Promise<{
  pending: number;
  leased: number;
  sending: number;
  unknown: number;
}> {
  const row = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN status = 'leased' THEN 1 ELSE 0 END) AS leased,
       SUM(CASE WHEN status = 'sending' THEN 1 ELSE 0 END) AS sending,
       SUM(CASE WHEN status = 'unknown' THEN 1 ELSE 0 END) AS unknown
     FROM sms_tasks WHERE device_id = ?1`,
  ).bind(deviceId).first<{ pending: number | null; leased: number | null; sending: number | null; unknown: number | null }>();
  return {
    pending: row?.pending || 0,
    leased: row?.leased || 0,
    sending: row?.sending || 0,
    unknown: row?.unknown || 0,
  };
}

export async function nextSequenceForTask(env: Env): Promise<number> {
  return nextCallbackSequence(env);
}

export function summarizeTask(task: SmsTaskRow): Record<string, unknown> {
  const raw = jsonParse<Record<string, unknown>>(task.raw_json, {});
  return {
    ...task,
    raw: undefined,
    raw_json: undefined,
    raw_request: raw,
  };
}
