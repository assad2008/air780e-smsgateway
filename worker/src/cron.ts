import type { Env, DeviceRow, SmsTaskRow } from "./types";
import { dbAll, ensureDeviceConfigState, getEffectiveConfig, touchDevice, upsertDailyStats } from "./db";
import { estimateOnline } from "./validate";
import { num } from "./settings";
import { nowSec } from "./util";
import { deliverCallbackEvent, deliverDueCallbacks, insertCallbackEvent } from "./callbacks";
import { deliverDueNotifications, notifyEvent } from "./notifications";
import { notifyDevice } from "./session";

export async function runCron(env: Env, ctx: ExecutionContext, scheduledTime = Date.now()): Promise<void> {
  const now = nowSec();
  await Promise.allSettled([
    expireTaskLeases(env, ctx, now),
    expireCollectRequests(env, now),
    deliverDueCallbacks(env, 5),
    deliverDueNotifications(env, 3),
    cleanupNonces(env, now),
    detectDeviceTransitions(env, now),
  ]);
  if (Math.floor(scheduledTime / 60000) % 5 === 0) {
    await Promise.allSettled([
      upsertDailyStats(env, now - 86400),
      upsertDailyStats(env, now),
    ]);
  }
}

async function expireTaskLeases(env: Env, ctx: ExecutionContext, now: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE sms_tasks SET status = 'pending', lease_id = NULL, lease_until = NULL, claim_request_id = NULL,
       last_error = 'lease_expired', updated_at = ?1
     WHERE status = 'leased' AND lease_until < ?1`,
  ).bind(now).run();

  const sending = await dbAll<SmsTaskRow>(
    env.DB.prepare("SELECT * FROM sms_tasks WHERE status = 'sending' AND lease_until < ?1 LIMIT 50").bind(now),
  );
  for (const task of sending) {
    const rows = await dbAll<SmsTaskRow>(
      env.DB.prepare(
        `UPDATE sms_tasks SET status = 'unknown', last_error = 'sending_lease_expired',
           error_code = 'sending_lease_expired', completed_at = ?2, updated_at = ?2
         WHERE id = ?1 AND status = 'sending'
         RETURNING *`,
      ).bind(task.id, now),
    );
    const updated = rows[0];
    if (!updated) continue;
    const seq = await insertCallbackEvent(env, updated, "unknown", "sending_lease_expired", now, updated.lease_id);
    if (seq) ctx.waitUntil(deliverCallbackEvent(env, seq));
    const device = await env.DB.prepare("SELECT id, name, group_id FROM devices WHERE id = ?1").bind(updated.device_id)
      .first<{ id: string; name: string; group_id: string }>();
    if (device) {
      ctx.waitUntil(notifyEvent(env, "task_unknown", device.group_id, {
        device_id: device.id,
        device_name: device.name,
        task_id: updated.id,
        recipient: updated.recipient,
        error: "发送结果未知",
        ts: now,
      }).catch((err) => console.error("notify task_unknown", err)));
    }
  }
}

async function expireCollectRequests(env: Env, now: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE device_collect_requests SET state = 'timeout', completed_at = ?1, error = 'device_timeout'
     WHERE state = 'pending' AND expires_at < ?1`,
  ).bind(now).run();
}

async function cleanupNonces(env: Env, now: number): Promise<void> {
  await env.DB.prepare("DELETE FROM request_nonces WHERE expires_at < ?1").bind(now).run();
}

async function detectDeviceTransitions(env: Env, now: number): Promise<void> {
  const devices = await dbAll<DeviceRow>(env.DB.prepare("SELECT * FROM devices WHERE active = 1"));
  for (const device of devices) {
    const cfg = await getEffectiveConfig(env, device).catch(() => ({}));
    const { online } = estimateOnline(device, cfg, now);
    if (online && !device.online_state) {
      await env.DB.prepare(
        "UPDATE devices SET online_state = 1, realtime_connected = CASE WHEN realtime_connected = 1 THEN 1 ELSE 0 END WHERE id = ?1",
      ).bind(device.id).run();
      if (device.last_offline_at) {
        await notifyEvent(env, "device_online", device.group_id, {
          device_id: device.id,
          device_name: device.name,
          ts: now,
        }).catch((err) => console.error("notify online", err));
      }
    } else if (!online && device.online_state) {
      await env.DB.prepare(
        "UPDATE devices SET online_state = 0, realtime_connected = 0, last_offline_at = ?2 WHERE id = ?1",
      ).bind(device.id, now).run();
      await notifyEvent(env, "device_offline", device.group_id, {
        device_id: device.id,
        device_name: device.name,
        last_seen: device.last_seen,
        ts: now,
        event_key: `device_offline:${device.id}:${device.last_offline_at || 0}`,
      }).catch((err) => console.error("notify offline", err));
    }
  }
}

export async function bootstrapAfterFirstContact(env: Env, deviceId: string): Promise<void> {
  const device = await env.DB.prepare("SELECT * FROM devices WHERE id = ?1").bind(deviceId).first<DeviceRow>();
  if (!device) return;
  await ensureDeviceConfigState(env, device);
  if (!device.online_state) {
    await env.DB.prepare("UPDATE devices SET online_state = 1 WHERE id = ?1").bind(deviceId).run();
  }
  await touchDevice(env, deviceId, { ingest: true });
}

export async function requestConfigRefresh(env: Env, deviceId: string): Promise<void> {
  const state = await env.DB.prepare("SELECT desired_revision FROM device_config_state WHERE device_id = ?1")
    .bind(deviceId).first<{ desired_revision: number }>();
  await notifyDevice(env, deviceId, { type: "config.changed", revision: state?.desired_revision || 0 });
}
