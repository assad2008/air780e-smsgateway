import type { DeviceIdentity, DeviceRow, Env } from "./types";
import { ApiError, json, nowSec, randomHex, stringify } from "./util";
import { applyStatusEnvelope, getDevice, touchDevice } from "./db";
import { sanitizeInventory, validateInboundSms, validateStatusEnvelope } from "./validate";
import { notifyEvent } from "./notifications";

export async function handleIngest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  identity: DeviceIdentity,
  body: Record<string, unknown>,
): Promise<Response> {
  const device = await getDevice(env, identity.deviceId);
  if (!device) throw new ApiError(404, "DEVICE_NOT_FOUND");
  const type = body.type;
  if (typeof type !== "string") throw new ApiError(400, "INVALID_REQUEST", "type 必填");

  switch (type) {
    case "inventory":
      return handleInventory(env, device, body);
    case "status":
    case "status_event":
      return handleStatus(env, ctx, device, body);
    case "sms_in":
      return handleSmsIn(env, ctx, device, body);
    case "event":
      await touchDevice(env, device.id, { ingest: true });
      return jsonOk(nowSec());
    default:
      throw new ApiError(400, "INVALID_REQUEST", `不支持的 type: ${type}`);
  }
}

async function handleInventory(env: Env, device: DeviceRow, body: Record<string, unknown>): Promise<Response> {
  const inventory = sanitizeInventory(body.data);
  const now = nowSec();
  await env.DB.prepare(
    `UPDATE devices SET inventory_json = ?2, last_seen = ?3, last_ingest_at = ?3,
       current_boot_id = COALESCE(?4, current_boot_id), online_state = 1, updated_at = ?3
     WHERE id = ?1`,
  ).bind(
    device.id,
    stringify(inventory),
    now,
    typeof inventory.boot_id === "string" ? inventory.boot_id : null,
  ).run();
  return jsonOk(now);
}

async function handleStatus(
  env: Env,
  ctx: ExecutionContext,
  device: DeviceRow,
  body: Record<string, unknown>,
): Promise<Response> {
  const envelope = validateStatusEnvelope(body, device.id);
  const result = await applyStatusEnvelope(env, device, envelope);
  if (result.accepted) {
    await env.DB.prepare(
      `UPDATE device_collect_requests SET state = 'completed', completed_at = ?2
       WHERE device_id = ?1 AND state = 'pending'`,
    ).bind(device.id, nowSec()).run();
  }
  return json({ ok: true, server_ts: nowSec(), accepted: result.accepted, reason: result.reason ?? null });
}

async function handleSmsIn(
  env: Env,
  ctx: ExecutionContext,
  device: DeviceRow,
  body: Record<string, unknown>,
): Promise<Response> {
  const sms = await validateInboundSms(body, device.id);
  const now = nowSec();
  const id = `msg_${sms.messageId}`;
  const result = await env.DB.prepare(
    `INSERT INTO sms_messages
      (id, device_id, direction, sender, content, encoding, parts, status, external_id,
       content_hash, created_at, raw_json)
     VALUES (?1, ?2, 'in', ?3, ?4, ?5, ?6, 'received', ?7, ?8, ?9, ?10)
     ON CONFLICT(device_id, external_id) DO NOTHING`,
  ).bind(
    id,
    device.id,
    sms.sender,
    sms.content,
    sms.encoding,
    sms.parts,
    sms.messageId,
    sms.contentHash,
    sms.receivedAt ?? now,
    stringify(sms.raw),
  ).run();

  if ((result.meta.changes ?? 0) === 0) {
    const existing = await env.DB.prepare(
      "SELECT id, content_hash FROM sms_messages WHERE device_id = ?1 AND external_id = ?2",
    ).bind(device.id, sms.messageId).first<{ id: string; content_hash: string | null }>();
    if (!existing) throw new ApiError(500, "INTERNAL_ERROR");
    if (existing.content_hash && existing.content_hash !== sms.contentHash) {
      throw new ApiError(409, "CONTENT_CONFLICT", { message_id: sms.messageId });
    }
    await touchDevice(env, device.id, { ingest: true });
    return json({ ok: true, server_ts: now, duplicate: true });
  }

  await touchDevice(env, device.id, { ingest: true });
  ctx.waitUntil(notifyEvent(env, "sms_in", device.group_id, {
    device_id: device.id,
    device_name: device.name,
    sender: sms.sender,
    content: sms.content,
    message_id: sms.messageId,
    received_at: sms.receivedAt ?? now,
  }).catch((err) => console.error("notify sms_in", err)));

  return json({ ok: true, server_ts: now, id });
}

function jsonOk(serverTs: number): Response {
  return json({ ok: true, server_ts: serverTs });
}

export async function markCollectTimedOut(env: Env): Promise<void> {
  const now = nowSec();
  await env.DB.prepare(
    `UPDATE device_collect_requests SET state = 'timeout', completed_at = ?1, error = 'device_timeout'
     WHERE state = 'pending' AND expires_at < ?1`,
  ).bind(now).run();
}

export function collectRequestView(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    device_id: row.device_id,
    state: row.state,
    requested_at: row.requested_at,
    expires_at: row.expires_at,
    completed_at: row.completed_at,
    error: row.error,
  };
}

export function newRequestId(): string {
  return `col_${randomHex(10)}`;
}
