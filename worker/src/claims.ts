import type { DeviceRow, Env, SmsTaskRow } from "./types";
import { ApiError, nowSec, randomHex } from "./util";
import { dbAll, getEffectiveConfig } from "./db";
import { num } from "./settings";

export function validClaimId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}

export function leasePayload(task: SmsTaskRow) {
  return {
    id: task.id, lease_id: task.lease_id!, lease_until: task.lease_until!,
    recipient: task.recipient, content: task.content, created_at: task.created_at,
    content_bytes: task.content_bytes, parts_estimate: task.parts_estimate,
  };
}

export type LeasedTask = ReturnType<typeof leasePayload>;

export async function claimTask(env: Env, device: DeviceRow, requestId: unknown = null): Promise<LeasedTask[]> {
  if (requestId !== null && !validClaimId(requestId)) {
    throw new ApiError(400, "INVALID_REQUEST", "claim_id 格式无效");
  }
  const now = nowSec();
  const config = await getEffectiveConfig(env, device);
  const leaseSeconds = Math.max(60, Math.min(900, num(config.task_lease_s) || 300));

  await env.DB.prepare(
    `UPDATE sms_tasks SET status = 'pending', lease_id = NULL, lease_until = NULL, claim_request_id = NULL,
       last_error = 'lease_expired', updated_at = ?2
     WHERE device_id = ?1 AND status = 'leased' AND lease_until <= ?3`,
  ).bind(device.id, now, now).run();

  const leaseId = `lease_${randomHex(8)}`;
  const leaseUntil = now + leaseSeconds;
  const rows = await dbAll<SmsTaskRow>(
    env.DB.prepare(
      `UPDATE sms_tasks
       SET status = 'leased', lease_id = ?2, lease_until = ?3,
           attempts = attempts + 1, updated_at = ?4, claim_request_id = ?5, claimed_at = ?4
       WHERE id = (
         SELECT id FROM sms_tasks
         WHERE device_id = ?1 AND status = 'pending'
         ORDER BY created_at ASC, rowid ASC LIMIT 1
       ) AND status = 'pending'
       AND (?5 IS NULL OR NOT EXISTS (
         SELECT 1 FROM sms_tasks WHERE device_id = ?1 AND claim_request_id = ?5
       ))
       RETURNING *`,
    ).bind(device.id, leaseId, leaseUntil, now, requestId),
  );
  const task = rows[0] ?? (requestId ? await env.DB.prepare(
    "SELECT * FROM sms_tasks WHERE device_id = ?1 AND claim_request_id = ?2 AND status = 'leased' AND lease_until > ?3",
  ).bind(device.id, requestId, now).first<SmsTaskRow>() : null);
  return task ? [leasePayload(task)] : [];
}
