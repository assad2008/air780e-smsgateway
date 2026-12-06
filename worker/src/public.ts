import type { DeviceIdentity, Env } from "./types";
import { authenticateBusiness, pickBusinessDevice } from "./auth";
import { ackDeviceConfig, audit, deviceConfigPayload, getDevice, touchDevice } from "./db";
import { ApiError, json, maskPhone, nowSec, readJsonBody, readRawBody, sha256Hex } from "./util";
import { enqueueSms } from "./tasks";
import { storeCallbackSink, verifyCallbackSignature } from "./callbacks";
import { getEffectiveConfig } from "./db";
import { num } from "./settings";

export const SERVICE_VERSION = "0.1.0";

export async function handleSendSms(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const identity = await authenticateBusiness(request, env);
  const body = await readJsonBody(request, 32768);
  const requestedDevice = typeof body.device_id === "string" && body.device_id ? body.device_id : null;
  const device = await pickBusinessDevice(env, identity, requestedDevice);
  const result = await enqueueSms(env, ctx, request, identity, body, device);
  await audit(env, identity.principal, "sms.enqueue", {
    task_id: result.body.task_id,
    device_id: device.id,
    recipient: maskPhone(typeof body.to === "string" ? body.to : ""),
    idempotency_key: body.idempotency_key,
  }, device.id, request.headers.get("CF-Connecting-IP"));
  return json(result.body, result.status);
}

export async function handleDeviceConfig(
  request: Request,
  env: Env,
  identity: DeviceIdentity,
): Promise<Response> {
  const device = await getDevice(env, identity.deviceId);
  if (!device) throw new ApiError(404, "DEVICE_NOT_FOUND");
  await touchDevice(env, device.id);
  const payload = await deviceConfigPayload(env, device);
  const etag = `"rev-${payload.revision}"`;
  const ifNoneMatch = (request.headers.get("If-None-Match") || "").trim().replace(/^W\//i, "");
  if (ifNoneMatch === etag || ifNoneMatch === "*") {
    return new Response(null, {
      status: 304,
      headers: { ETag: etag, "Cache-Control": "no-store" },
    });
  }
  return json(payload, 200, { ETag: etag });
}

export async function handleDeviceConfigAck(
  request: Request,
  env: Env,
  identity: DeviceIdentity,
  body: Record<string, unknown>,
): Promise<Response> {
  const revision = body.revision;
  const result = body.result;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new ApiError(400, "INVALID_REQUEST", "revision 无效");
  }
  if (result !== "applied" && result !== "rejected") throw new ApiError(400, "INVALID_REQUEST", "result 必须是 applied / rejected");
  const error = typeof body.error === "string" ? body.error.slice(0, 200) : null;
  await ackDeviceConfig(env, identity.deviceId, revision, result, error);
  await touchDevice(env, identity.deviceId);
  return json({ ok: true, server_ts: nowSec() });
}

export async function handleCallbackSink(request: Request, env: Env): Promise<Response> {
  const raw = await readRawBody(request, 65536);
  const timestamp = request.headers.get("X-Callback-Timestamp") || "";
  const signature = request.headers.get("X-Callback-Signature") || "";
  const ok = await verifyCallbackSignature(env, request, raw, timestamp, signature);
  return storeCallbackSink(env, request, raw, ok);
}

export async function handleHealth(env: Env): Promise<Response> {
  try {
    await env.DB.prepare("SELECT 1").first();
    return json({ ok: true, service: "airsms-gateway", version: SERVICE_VERSION, time: nowSec() });
  } catch (err) {
    console.error("health db", err);
    return json({ ok: false, service: "airsms-gateway", error: "database_unavailable" }, 503);
  }
}

export async function handleDeviceFota(
  request: Request,
  env: Env,
  identity: DeviceIdentity,
): Promise<Response> {
  const device = await getDevice(env, identity.deviceId);
  if (!device) throw new ApiError(404, "DEVICE_NOT_FOUND");
  const cfg = await getEffectiveConfig(env, device);
  if (cfg.fota_enabled !== true) return json({ enabled: false, reason: "fota_disabled" });
  const release = await env.DB.prepare(
    `SELECT * FROM fota_releases WHERE status = 'published' AND hardware = 'Air780E'
     ORDER BY published_at DESC LIMIT 1`,
  ).first<Record<string, unknown>>();
  if (!release || !release.object_key) return json({ enabled: true, release: null });
  const rollout = Math.max(0, Math.min(100, Number(release.rollout_percent) || 0));
  const hash = await sha256Hex(device.id);
  const bucket = parseInt(hash.slice(0, 8), 16) % 100;
  if (bucket >= rollout) return json({ enabled: true, release: null, reason: "not_in_rollout" });
  const base = (env.PUBLIC_BASE_URL || new URL(request.url).origin).replace(/\/+$/, "");
  return json({
    enabled: true,
    release: {
      id: release.id,
      version: release.version,
      channel: release.channel,
      sha256: release.sha256,
      size: release.size,
      url: `${base}/device/fota/${release.id}/package`,
    },
  });
}

export async function handleDeviceFotaPackage(
  request: Request,
  env: Env,
  identity: DeviceIdentity,
  id: string,
): Promise<Response> {
  if (!env.ARCHIVE) throw new ApiError(503, "ARCHIVE_UNAVAILABLE");
  const release = await env.DB.prepare(
    "SELECT object_key, sha256, size, status FROM fota_releases WHERE id = ?1",
  ).bind(id).first<{ object_key: string | null; sha256: string | null; size: number | null; status: string }>();
  if (!release || release.status !== "published" || !release.object_key) throw new ApiError(404, "NOT_FOUND");
  const object = await env.ARCHIVE.get(release.object_key);
  if (!object) throw new ApiError(404, "NOT_FOUND");
  return new Response(object.body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(release.size || object.size || 0),
      "X-Fota-Sha256": release.sha256 || "",
      "Cache-Control": "no-store",
    },
  });
}
