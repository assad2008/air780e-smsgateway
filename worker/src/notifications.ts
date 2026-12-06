import type { Env } from "./types";
import { decryptJson, encryptJson } from "./crypto";
import {
  ApiError,
  hmacSha256Base64,
  isPlainObject,
  isSecureUrl,
  maskPhone,
  nowSec,
  randomHex,
  truncate,
} from "./util";

export type NotificationType = "telegram" | "wecom" | "dingtalk" | "email";
export const NOTIFICATION_TYPES: NotificationType[] = ["telegram", "wecom", "dingtalk", "email"];
export const NOTIFICATION_EVENTS = ["sms_in", "task_sent", "task_delivered", "task_failed", "task_unknown", "device_offline", "device_online"] as const;

export interface ChannelRow {
  id: string;
  name: string;
  type: NotificationType;
  group_id: string;
  events_json: string;
  config_enc: string;
  enabled: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export function validateChannelConfig(type: NotificationType, input: unknown): Record<string, unknown> {
  if (!isPlainObject(input)) throw new ApiError(400, "INVALID_REQUEST", "config 必须是对象");
  if (type === "telegram") {
    const botToken = typeof input.bot_token === "string" ? input.bot_token.trim() : "";
    const chatId = typeof input.chat_id === "string" ? input.chat_id.trim() : String(input.chat_id ?? "").trim();
    if (!botToken || botToken.length > 200 || !chatId || chatId.length > 64) {
      throw new ApiError(400, "INVALID_REQUEST", "Telegram 需要 bot_token 和 chat_id");
    }
    const out: Record<string, unknown> = { bot_token: botToken, chat_id: chatId };
    if (input.message_thread_id !== undefined) {
      const n = Number(input.message_thread_id);
      if (Number.isSafeInteger(n) && n > 0) out.message_thread_id = n;
    }
    return out;
  }
  if (type === "wecom") {
    const webhook = typeof input.webhook === "string" ? input.webhook.trim() : "";
    if (!isSecureUrl(webhook) || webhook.length > 500) throw new ApiError(400, "INVALID_REQUEST", "企业微信 webhook 无效");
    return { webhook };
  }
  if (type === "dingtalk") {
    const webhook = typeof input.webhook === "string" ? input.webhook.trim() : "";
    if (!isSecureUrl(webhook) || webhook.length > 500) throw new ApiError(400, "INVALID_REQUEST", "钉钉 webhook 无效");
    const secret = typeof input.secret === "string" ? input.secret.trim() : "";
    return secret ? { webhook, secret } : { webhook };
  }
  if (type === "email") {
    const to = typeof input.to === "string" ? input.to.trim() : "";
    const from = typeof input.from === "string" ? input.from.trim() : "";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || (from && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(from))) {
      throw new ApiError(400, "INVALID_REQUEST", "邮件接收地址无效");
    }
    return from ? { to, from } : { to };
  }
  throw new ApiError(400, "INVALID_REQUEST", "不支持的通知渠道类型");
}

export async function createChannel(
  env: Env,
  input: {
    name: string;
    type: NotificationType;
    groupId: string;
    events: string[];
    config: Record<string, unknown>;
  },
): Promise<ChannelRow> {
  const id = `ch_${randomHex(10)}`;
  const now = nowSec();
  const encrypted = await encryptJson(env, input.config);
  await env.DB.prepare(
    `INSERT INTO notification_channels
      (id, name, type, group_id, events_json, config_enc, enabled, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)`,
  ).bind(id, input.name, input.type, input.groupId, JSON.stringify(input.events), encrypted, now).run();
  return (await env.DB.prepare("SELECT * FROM notification_channels WHERE id = ?1").bind(id).first<ChannelRow>())!;
}

export async function updateChannel(
  env: Env,
  id: string,
  patch: {
    name?: string;
    groupId?: string;
    events?: string[];
    config?: Record<string, unknown>;
    enabled?: boolean;
  },
): Promise<ChannelRow> {
  const channel = await env.DB.prepare("SELECT * FROM notification_channels WHERE id = ?1").bind(id).first<ChannelRow>();
  if (!channel) throw new ApiError(404, "NOT_FOUND");
  const type = channel.type;
  const configEnc = patch.config ? await encryptJson(env, validateChannelConfig(type, patch.config)) : channel.config_enc;
  const now = nowSec();
  await env.DB.prepare(
    `UPDATE notification_channels SET name = ?2, group_id = ?3, events_json = ?4,
       config_enc = ?5, enabled = ?6, updated_at = ?7 WHERE id = ?1`,
  ).bind(
    id,
    patch.name ?? channel.name,
    patch.groupId ?? channel.group_id,
    patch.events ? JSON.stringify(patch.events) : channel.events_json,
    configEnc,
    patch.enabled === undefined ? channel.enabled : patch.enabled ? 1 : 0,
    now,
  ).run();
  return (await env.DB.prepare("SELECT * FROM notification_channels WHERE id = ?1").bind(id).first<ChannelRow>())!;
}

export async function channelView(env: Env, row: ChannelRow): Promise<Record<string, unknown>> {
  let config: Record<string, unknown> = {};
  try {
    config = await decryptJson<Record<string, unknown>>(env, row.config_enc);
    config = redactConfig(row.type, config);
  } catch {
    config = { error: "无法解密配置" };
  }
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    group_id: row.group_id,
    events: safeJsonArray(row.events_json),
    config,
    enabled: !!row.enabled,
    last_error: row.last_error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function redactConfig(type: NotificationType, config: Record<string, unknown>): Record<string, unknown> {
  const out = { ...config };
  if (type === "telegram" && typeof out.bot_token === "string") out.bot_token = maskSecret(out.bot_token);
  if (type === "dingtalk" && typeof out.secret === "string") out.secret = maskSecret(out.secret);
  if ((type === "wecom" || type === "dingtalk") && typeof out.webhook === "string") {
    out.webhook_set = true;
    delete out.webhook;
  }
  return out;
}

function maskSecret(value: string): string {
  return value.length <= 8 ? "********" : `${value.slice(0, 4)}****${value.slice(-4)}`;
}

function safeJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function eventKeyFor(eventType: string, data: Record<string, unknown>): string {
  if (typeof data.event_key === "string" && data.event_key) return data.event_key;
  const id = data.message_id || data.task_id || data.collect_id
    || `${data.device_id || "device"}:${data.received_at || data.ts || nowSec()}`;
  return `${eventType}:${id}`;
}

export async function notifyEvent(
  env: Env,
  eventType: string,
  groupId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const channels = await env.DB.prepare(
    "SELECT * FROM notification_channels WHERE enabled = 1 AND (group_id = ?1 OR group_id = '*')",
  ).bind(groupId).all<ChannelRow>();
  const eventKey = eventKeyFor(eventType, data);
  const ids: string[] = [];
  for (const channel of channels.results || []) {
    const events = safeJsonArray(channel.events_json);
    if (!events.includes(eventType)) continue;
    const id = `nd_${randomHex(10)}`;
    const result = await env.DB.prepare(
      `INSERT OR IGNORE INTO notification_deliveries
        (id, event_key, event_type, channel_id, payload, state, attempts, next_attempt_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 'pending', 0, ?6, ?6, ?6)`,
    ).bind(id, eventKey, eventType, channel.id, JSON.stringify(data), nowSec()).run();
    if ((result.meta.changes ?? 0) > 0) ids.push(id);
  }
  for (const id of ids) await deliverNotification(env, id);
}

export async function deliverNotification(env: Env, id: string): Promise<void> {
  const now = nowSec();
  const claimed = await env.DB.prepare(
    `UPDATE notification_deliveries
     SET state = 'in_flight', lease_token = ?2, lease_until = ?3, attempts = attempts + 1, updated_at = ?4
     WHERE id = ?1 AND state = 'pending' AND next_attempt_at <= ?5
     RETURNING id, event_type, channel_id, payload, attempts`,
  ).bind(id, randomHex(8), now + 60, now, now).first<{
    id: string;
    event_type: string;
    channel_id: string;
    payload: string;
    attempts: number;
  }>();
  if (!claimed) return;
  const channel = await env.DB.prepare("SELECT * FROM notification_channels WHERE id = ?1")
    .bind(claimed.channel_id)
    .first<ChannelRow>();
  if (!channel || !channel.enabled) {
    await finishNotification(env, id, "exhausted", 0, "channel_disabled");
    return;
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(claimed.payload) as Record<string, unknown>;
  } catch {
    // ignore
  }
  const text = formatNotification(claimed.event_type, payload);
  try {
    const config = await decryptJson<Record<string, unknown>>(env, channel.config_enc);
    const result = await sendNotification(env, channel.type, config, text);
    if (result.ok) {
      await finishNotification(env, id, "delivered", result.status, null);
      return;
    }
    const maxAttempts = 5;
    if (claimed.attempts >= maxAttempts) {
      await finishNotification(env, id, "exhausted", result.status, truncate(result.error, 500));
      return;
    }
    const delays = [60, 300, 1800, 7200];
    const delay = delays[Math.min(claimed.attempts - 1, delays.length - 1)] || 7200;
    await env.DB.prepare(
      `UPDATE notification_deliveries SET state = 'pending', lease_token = NULL, lease_until = NULL,
         next_attempt_at = ?2, last_http_status = ?3, last_error = ?4, updated_at = ?5 WHERE id = ?1`,
    ).bind(id, now + delay, result.status || null, truncate(result.error, 500), now).run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await finishNotification(env, id, claimed.attempts >= 5 ? "exhausted" : "pending", 0, truncate(message, 500));
    if (claimed.attempts < 5) {
      await env.DB.prepare(
        "UPDATE notification_deliveries SET next_attempt_at = ?2 WHERE id = ?1",
      ).bind(id, now + 300).run();
    }
  }
}

async function finishNotification(
  env: Env,
  id: string,
  state: "delivered" | "exhausted" | "pending",
  status: number,
  error: string | null,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE notification_deliveries SET state = ?2, lease_token = NULL, lease_until = NULL,
       last_http_status = ?3, last_error = ?4, updated_at = ?5 WHERE id = ?1`,
  ).bind(id, state, status || null, error, nowSec()).run();
}

async function sendNotification(
  env: Env,
  type: NotificationType,
  config: Record<string, unknown>,
  text: string,
): Promise<{ ok: boolean; status: number; error: string }> {
  if (type === "telegram") {
    const token = String(config.bot_token || "");
    const body: Record<string, unknown> = {
      chat_id: config.chat_id,
      text,
      disable_web_page_preview: true,
    };
    if (config.message_thread_id) body.message_thread_id = config.message_thread_id;
    return postJson(`https://api.telegram.org/bot${token}/sendMessage`, body, {});
  }
  if (type === "wecom") {
    return postJson(String(config.webhook || ""), { msgtype: "text", text: { content: text } }, {});
  }
  if (type === "dingtalk") {
    let url = String(config.webhook || "");
    const secret = String(config.secret || "");
    if (secret) {
      const timestamp = Date.now();
      const sign = await hmacSha256Base64(`${timestamp}\n${secret}`, secret);
      url += `${url.includes("?") ? "&" : "?"}timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`;
    }
    return postJson(url, { msgtype: "text", text: { content: text } }, {});
  }
  if (type === "email") {
    if (!env.RESEND_API_KEY) return { ok: false, status: 0, error: "RESEND_API_KEY 未配置" };
    const from = String(config.from || env.NOTIFY_EMAIL_FROM || "");
    if (!from) return { ok: false, status: 0, error: "邮件发件地址未配置" };
    return postJson(
      "https://api.resend.com/emails",
      {
        from,
        to: [String(config.to || "")],
        subject: "AirSMS 通知",
        text,
      },
      { Authorization: `Bearer ${env.RESEND_API_KEY}` },
    );
  }
  return { ok: false, status: 0, error: "unsupported_type" };
}

async function postJson(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<{ ok: boolean; status: number; error: string }> {
  if (!isSecureUrl(url)) return { ok: false, status: 0, error: "webhook_invalid" };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
      redirect: "manual",
    });
    const text = await res.text().catch(() => "");
    if (res.status >= 200 && res.status < 300) {
      if (text) {
        try {
          const parsed = JSON.parse(text) as { errcode?: number; code?: number; ok?: boolean };
          if (parsed.errcode !== undefined && parsed.errcode !== 0) return { ok: false, status: res.status, error: text.slice(0, 500) };
          if (parsed.code !== undefined && parsed.code !== 0) return { ok: false, status: res.status, error: text.slice(0, 500) };
          if (parsed.ok === false) return { ok: false, status: res.status, error: text.slice(0, 500) };
        } catch {
          // 非 JSON 2xx 视为成功
        }
      }
      return { ok: true, status: res.status, error: "" };
    }
    return { ok: false, status: res.status, error: text.slice(0, 500) || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

export function formatNotification(eventType: string, data: Record<string, unknown>): string {
  const device = String(data.device_name || data.device_id || "设备");
  if (eventType === "sms_in") {
    return [
      "【AirSMS 新短信】",
      `设备：${device}`,
      `号码：${maskPhone(String(data.sender || ""))}`,
      `内容：${truncate(String(data.content || ""), 120)}`,
    ].join("\n");
  }
  if (eventType.startsWith("task_")) {
    const status = eventType.slice(5);
    const labels: Record<string, string> = {
      sent: "模组已提交",
      delivered: "已送达",
      failed: "发送失败",
      unknown: "结果未知",
    };
    return [
      `【AirSMS 发送${labels[status] || status}】`,
      `设备：${device}`,
      `任务：${String(data.task_id || "")}`,
      `号码：${maskPhone(String(data.recipient || ""))}`,
      data.error ? `原因：${truncate(String(data.error), 120)}` : "",
    ].filter(Boolean).join("\n");
  }
  if (eventType === "device_offline") {
    return `【AirSMS 设备离线】\n设备：${device}\n最近联系：${data.last_seen ? new Date(Number(data.last_seen) * 1000).toISOString() : "未知"}`;
  }
  if (eventType === "device_online") {
    return `【AirSMS 设备恢复】\n设备：${device}\n时间：${new Date().toISOString()}`;
  }
  return `【AirSMS】${eventType}\n${JSON.stringify(data).slice(0, 500)}`;
}

export async function deliverDueNotifications(env: Env, limit = 10): Promise<void> {
  const now = nowSec();
  await env.DB.prepare(
    `UPDATE notification_deliveries SET state = 'pending', lease_token = NULL, lease_until = NULL, updated_at = ?1
     WHERE state = 'in_flight' AND lease_until IS NOT NULL AND lease_until < ?1`,
  ).bind(now).run();
  const rows = await env.DB.prepare(
    `SELECT id FROM notification_deliveries
     WHERE state = 'pending' AND next_attempt_at <= ?1 ORDER BY next_attempt_at ASC LIMIT ?2`,
  ).bind(now, limit).all<{ id: string }>();
  for (const row of rows.results || []) await deliverNotification(env, row.id);
}

export async function testChannel(env: Env, id: string): Promise<{ ok: boolean; error?: string }> {
  const channel = await env.DB.prepare("SELECT * FROM notification_channels WHERE id = ?1").bind(id).first<ChannelRow>();
  if (!channel) throw new ApiError(404, "NOT_FOUND");
  const config = await decryptJson<Record<string, unknown>>(env, channel.config_enc);
  const text = `【AirSMS 测试】\n渠道：${channel.name}\n时间：${new Date().toISOString()}\n如果你收到这条消息，说明通知配置可用。`;
  const result = await sendNotification(env, channel.type, config, text);
  const deliveryId = `nd_${randomHex(10)}`;
  const now = nowSec();
  await env.DB.prepare(
    `INSERT INTO notification_deliveries
      (id, event_key, event_type, channel_id, payload, state, attempts, next_attempt_at,
       last_http_status, last_error, created_at, updated_at)
     VALUES (?1, ?2, 'test', ?3, ?4, ?5, 1, ?6, ?7, ?8, ?6, ?6)`,
  ).bind(
    deliveryId,
    `test:${channel.id}:${now}`,
    channel.id,
    JSON.stringify({ test: true }),
    result.ok ? "delivered" : "exhausted",
    now,
    result.status || null,
    result.error || null,
  ).run();
  if (!result.ok) {
    await env.DB.prepare("UPDATE notification_channels SET last_error = ?2 WHERE id = ?1")
      .bind(channel.id, truncate(result.error, 500)).run();
  }
  return { ok: result.ok, error: result.ok ? undefined : result.error };
}
