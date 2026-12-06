import type { DeviceRow, Env } from "./types";
import { ApiError, isoDay, jsonParse, nowSec, stringify } from "./util";
import { mergeOverrides, pickDeviceConfig, type Overrides } from "./settings";
import type { StatusEnvelope } from "./validate";

export async function dbFirst<T = Record<string, unknown>>(stmt: D1PreparedStatement): Promise<T | null> {
  const row = await stmt.first<T>();
  return row ?? null;
}

export async function dbAll<T = Record<string, unknown>>(stmt: D1PreparedStatement): Promise<T[]> {
  const result = await stmt.all<T>();
  return result.results ?? [];
}

export async function getDevice(env: Env, id: string): Promise<DeviceRow | null> {
  return dbFirst<DeviceRow>(env.DB.prepare("SELECT * FROM devices WHERE id = ?1").bind(id));
}

export async function requireDevice(env: Env, id: string): Promise<DeviceRow> {
  const device = await getDevice(env, id);
  if (!device) throw new ApiError(404, "DEVICE_NOT_FOUND");
  return device;
}

export async function getGroup(env: Env, id: string): Promise<{ id: string; name: string } | null> {
  return dbFirst<{ id: string; name: string }>(env.DB.prepare("SELECT id, name FROM device_groups WHERE id = ?1").bind(id));
}

export async function getGroupGrants(env: Env, principal: string): Promise<Array<{ group_id: string; role: "viewer" | "operator" | "admin"; name: string }>> {
  return dbAll(
    env.DB.prepare(
      `SELECT g.group_id, g.role, d.name
       FROM group_grants g JOIN device_groups d ON d.id = g.group_id
       WHERE g.principal = ?1 ORDER BY d.name`,
    ).bind(principal),
  );
}

export async function audit(
  env: Env,
  actor: string,
  action: string,
  detail?: unknown,
  deviceId?: string | null,
  ip?: string | null,
): Promise<void> {
  try {
    await env.DB.prepare(
      "INSERT INTO audit_logs (device_id, actor, action, detail, ip, ts) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    ).bind(
      deviceId ?? null,
      actor,
      action,
      detail === undefined ? null : stringify(detail),
      ip ?? null,
      nowSec(),
    ).run();
  } catch (err) {
    console.error("audit failed", err);
  }
}

export async function touchDevice(env: Env, deviceId: string, opts: { ingest?: boolean } = {}): Promise<void> {
  const now = nowSec();
  if (opts.ingest) {
    await env.DB.prepare("UPDATE devices SET last_seen = ?2, last_ingest_at = ?2, online_state = 1 WHERE id = ?1").bind(deviceId, now).run();
  } else {
    await env.DB.prepare("UPDATE devices SET last_seen = ?2, online_state = 1 WHERE id = ?1").bind(deviceId, now).run();
  }
}

export interface LatestStatus {
  values: Record<string, unknown>;
  field_ts: Record<string, number>;
  quality: Record<string, string>;
  sampled_at: number | null;
  received_at: number;
  report_id: string | null;
  boot_id: string | null;
  seq: number | null;
  applied_config_revision: number | null;
}

export async function applyStatusEnvelope(env: Env, device: DeviceRow, envelope: StatusEnvelope): Promise<{ accepted: boolean; reason?: string }> {
  const now = nowSec();
  const receivedAt = now;
  const sampledAt = envelope.ts ?? receivedAt;
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO status_samples
      (device_id, ts, report_id, boot_id, seq, sampled_at, received_at, quality_json,
       csq, rssi_dbm, cereg, operator, ip, voltage_mv, uptime_s, queue_depth, raw_json)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
  ).bind(
    device.id,
    sampledAt,
    envelope.reportId,
    envelope.bootId,
    envelope.seq,
    envelope.ts,
    receivedAt,
    stringify(envelope.quality),
    intOrNull(envelope.data.csq),
    intOrNull(envelope.data.rssi_dbm),
    intOrNull(envelope.data.cereg),
    strOrNull(envelope.data.operator),
    strOrNull(envelope.data.ip),
    intOrNull(envelope.data.voltage_mv),
    intOrNull(envelope.data.uptime_s),
    intOrNull(envelope.data.queue_depth),
    stringify(envelope.raw),
  ).run();

  if ((inserted.meta.changes ?? 0) === 0 && envelope.reportId) {
    return { accepted: false, reason: "duplicate_report" };
  }

  const latest: LatestStatus = jsonParse<LatestStatus>(
    device.latest_status_json,
    {
      values: {},
      field_ts: {},
      quality: {},
      sampled_at: null,
      received_at: 0,
      report_id: null,
      boot_id: null,
      seq: null,
      applied_config_revision: null,
    },
  );
  const sameBoot = !!envelope.bootId && envelope.bootId === (device.current_boot_id || latest.boot_id);
  let acceptCurrent = true;
  let newBoot = false;

  if (envelope.replay) {
    acceptCurrent = false;
  } else if (!sameBoot) {
    if (!device.current_boot_id && !latest.boot_id) {
      newBoot = true;
    } else {
      const previousSampled = latest.sampled_at || 0;
      const previousReceived = latest.received_at || 0;
      // 新启动通常时间更新；旧启动补传的包通常采样时间更早。
      if ((envelope.ts ?? 0) >= previousSampled && receivedAt >= previousReceived) {
        newBoot = true;
      } else {
        acceptCurrent = false;
      }
    }
  } else if (envelope.seq !== null && latest.seq !== null && envelope.seq < latest.seq) {
    acceptCurrent = false;
  }

  if (acceptCurrent) {
    const values = newBoot ? {} : { ...(latest.values || {}) };
    const fieldTs = newBoot ? {} : { ...(latest.field_ts || {}) };
    for (const [key, value] of Object.entries(envelope.data)) {
      if (value === null) continue;
      values[key] = value;
      fieldTs[key] = sampledAt;
    }
    const next: LatestStatus = {
      values,
      field_ts: fieldTs,
      quality: { ...(newBoot ? {} : latest.quality || {}), ...envelope.quality },
      sampled_at: sampledAt,
      received_at: receivedAt,
      report_id: envelope.reportId || latest.report_id,
      boot_id: envelope.bootId || latest.boot_id,
      seq: envelope.seq ?? latest.seq,
      applied_config_revision: envelope.appliedConfigRevision ?? latest.applied_config_revision,
    };
    await env.DB.prepare(
      `UPDATE devices SET latest_status_json = ?2, last_seen = ?3, last_ingest_at = ?3,
        last_snapshot_received_at = ?3, current_boot_id = COALESCE(?4, current_boot_id),
        online_state = 1, updated_at = ?3
       WHERE id = ?1`,
    ).bind(device.id, stringify(next), receivedAt, envelope.bootId).run();

    if (envelope.appliedConfigRevision !== null) {
      await env.DB.prepare(
        `UPDATE device_config_state
         SET applied_revision = CASE
               WHEN ?2 > desired_revision THEN applied_revision
               WHEN ?2 > applied_revision THEN ?2
               ELSE applied_revision END,
             updated_at = ?3
         WHERE device_id = ?1`,
      ).bind(device.id, envelope.appliedConfigRevision, receivedAt).run();
    }
  } else {
    await env.DB.prepare("UPDATE devices SET last_seen = ?2, last_ingest_at = ?2 WHERE id = ?1").bind(device.id, receivedAt).run();
  }
  return { accepted: acceptCurrent, reason: acceptCurrent ? undefined : "history_only" };
}

function intOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

interface ConfigScopeRevisions {
  global: { revision: number; overrides: Overrides };
  group: { revision: number; overrides: Overrides };
  device: { revision: number; overrides: Overrides };
  effective: Record<string, unknown>;
}

export async function latestRevisions(env: Env, device: DeviceRow): Promise<ConfigScopeRevisions> {
  const rows = await dbAll<{ scope: string; scope_id: string; revision: number; overrides_json: string }>(
    env.DB.prepare(
      `SELECT scope, scope_id, revision, overrides_json FROM settings_revisions
       WHERE (scope = 'global' AND scope_id = 'global')
          OR (scope = 'group' AND scope_id = ?1)
          OR (scope = 'device' AND scope_id = ?2)
       ORDER BY scope, revision DESC`,
    ).bind(device.group_id, device.id),
  );
  const picked: Record<string, { revision: number; overrides: Overrides }> = {
    global: { revision: 0, overrides: {} },
    group: { revision: 0, overrides: {} },
    device: { revision: 0, overrides: {} },
  };
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.scope)) continue;
    seen.add(row.scope);
    picked[row.scope] = {
      revision: row.revision,
      overrides: jsonParse<Overrides>(row.overrides_json, {}),
    };
  }
  return {
    global: picked.global!,
    group: picked.group!,
    device: picked.device!,
    effective: mergeOverrides([picked.global!.overrides, picked.group!.overrides, picked.device!.overrides]),
  };
}

export async function ensureDeviceConfigState(env: Env, device: DeviceRow): Promise<{
  desired_revision: number;
  effective_json: string;
  applied_revision: number;
  last_ack_at: number | null;
  last_error: string | null;
  updated_at: number;
}> {
  const existing = await dbFirst<{
    device_id: string;
    desired_revision: number;
    effective_json: string;
    applied_revision: number;
    last_ack_at: number | null;
    last_error: string | null;
    updated_at: number;
  }>(env.DB.prepare("SELECT * FROM device_config_state WHERE device_id = ?1").bind(device.id));
  if (existing) return existing;

  const revisions = await latestRevisions(env, device);
  const now = nowSec();
  const desired = Math.max(revisions.global.revision, revisions.group.revision, revisions.device.revision);
  await env.DB.prepare(
    `INSERT INTO device_config_state
      (device_id, desired_revision, effective_json, applied_revision, updated_at)
     VALUES (?1, ?2, ?3, 0, ?4)
     ON CONFLICT(device_id) DO NOTHING`,
  ).bind(device.id, desired, stringify(revisions.effective), now).run();
  const row = await dbFirst<{
    desired_revision: number;
    effective_json: string;
    applied_revision: number;
    last_ack_at: number | null;
    last_error: string | null;
    updated_at: number;
  }>(env.DB.prepare("SELECT * FROM device_config_state WHERE device_id = ?1").bind(device.id));
  return row!;
}

export async function getEffectiveConfig(env: Env, device: DeviceRow): Promise<Record<string, unknown>> {
  const state = await ensureDeviceConfigState(env, device);
  return jsonParse<Record<string, unknown>>(state.effective_json, mergeOverrides([]));
}

export async function deviceConfigPayload(env: Env, device: DeviceRow): Promise<{
  revision: number;
  config: Record<string, unknown>;
  applied_revision: number;
  updated_at: number;
}> {
  const state = await ensureDeviceConfigState(env, device);
  const effective = jsonParse<Record<string, unknown>>(state.effective_json, mergeOverrides([]));
  const base = (env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  const wsBase = base ? base.replace(/^https:/, "wss:") : "";
  return {
    revision: state.desired_revision,
    applied_revision: state.applied_revision,
    updated_at: state.updated_at,
    config: pickDeviceConfig(effective, wsBase ? `${wsBase}/device/ws` : ""),
  };
}

export async function publishSettings(
  env: Env,
  scope: "global" | "group" | "device",
  scopeId: string,
  overrides: Overrides,
  changedBy: string,
  note: string | null,
  expectedRevision: number | null,
): Promise<{ revision: number; affected: number }> {
  const latest = await dbFirst<{ revision: number }>(
    env.DB.prepare(
      "SELECT revision FROM settings_revisions WHERE scope = ?1 AND scope_id = ?2 ORDER BY revision DESC LIMIT 1",
    ).bind(scope, scopeId),
  );
  const currentRevision = latest?.revision ?? 0;
  if (expectedRevision !== null && expectedRevision !== currentRevision) {
    throw new ApiError(409, "SETTINGS_CONFLICT", { expected: expectedRevision, actual: currentRevision });
  }
  const revision = currentRevision + 1;
  const now = nowSec();
  try {
    await env.DB.prepare(
      `INSERT INTO settings_revisions (scope, scope_id, revision, overrides_json, changed_by, note, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    ).bind(scope, scopeId, revision, stringify(overrides), changedBy, note, now).run();
  } catch (err) {
    if (String(err).includes("UNIQUE")) throw new ApiError(409, "SETTINGS_CONFLICT");
    throw err;
  }

  let devices: DeviceRow[] = [];
  if (scope === "global") {
    devices = await dbAll<DeviceRow>(env.DB.prepare("SELECT * FROM devices"));
  } else if (scope === "group") {
    devices = await dbAll<DeviceRow>(env.DB.prepare("SELECT * FROM devices WHERE group_id = ?1").bind(scopeId));
  } else {
    const device = await getDevice(env, scopeId);
    if (device) devices = [device];
  }

  for (const device of devices) {
    await recomputeDeviceConfigState(env, device, true);
  }

  return { revision, affected: devices.length };
}

export async function recomputeDeviceConfigState(
  env: Env,
  device: DeviceRow,
  bump: boolean,
): Promise<{ revision: number; effective: Record<string, unknown> }> {
  const revisions = await latestRevisions(env, device);
  const state = await ensureDeviceConfigState(env, device);
  const nextDesired = bump
    ? Math.max(state.desired_revision + 1, revisions.global.revision, revisions.group.revision, revisions.device.revision)
    : Math.max(revisions.global.revision, revisions.group.revision, revisions.device.revision);
  const now = nowSec();
  await env.DB.prepare(
    `UPDATE device_config_state
     SET desired_revision = ?2, effective_json = ?3, updated_at = ?4,
         last_error = CASE WHEN ?2 = applied_revision THEN NULL ELSE last_error END
     WHERE device_id = ?1`,
  ).bind(device.id, nextDesired, stringify(revisions.effective), now).run();
  return { revision: nextDesired, effective: revisions.effective };
}

export async function ackDeviceConfig(
  env: Env,
  deviceId: string,
  revision: number,
  result: "applied" | "rejected",
  error: string | null,
): Promise<void> {
  const now = nowSec();
  if (result === "applied") {
    await env.DB.prepare(
      `UPDATE device_config_state
       SET applied_revision = CASE
             WHEN ?2 > desired_revision THEN applied_revision
             WHEN ?2 > applied_revision THEN ?2
             ELSE applied_revision END,
           last_ack_at = ?3, last_error = NULL, updated_at = ?3
       WHERE device_id = ?1`,
    ).bind(deviceId, revision, now).run();
  } else {
    await env.DB.prepare(
      "UPDATE device_config_state SET last_ack_at = ?2, last_error = ?3, updated_at = ?2 WHERE device_id = ?1",
    ).bind(deviceId, now, error || "rejected").run();
  }
}

export async function upsertDailyStats(env: Env, ts: number): Promise<void> {
  const day = isoDay(ts);
  const now = nowSec();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO daily_stats (day, device_id, received, snapshots, updated_at)
       SELECT ?1, d.id,
         (SELECT COUNT(*) FROM sms_messages m WHERE m.device_id = d.id AND m.direction = 'in'
            AND m.created_at >= strftime('%s', ?1) AND m.created_at < strftime('%s', ?1, '+1 day')),
         (SELECT COUNT(*) FROM status_samples s WHERE s.device_id = d.id
            AND s.received_at >= strftime('%s', ?1) AND s.received_at < strftime('%s', ?1, '+1 day')),
         ?2
       FROM devices d
       ON CONFLICT(day, device_id) DO UPDATE SET
         received = excluded.received, snapshots = excluded.snapshots, updated_at = excluded.updated_at`,
    ).bind(day, now),
    env.DB.prepare(
      `INSERT INTO daily_stats (day, device_id, sent, delivered, failed, unknown, updated_at)
       SELECT ?1, d.id,
         (SELECT COUNT(*) FROM sms_tasks t WHERE t.device_id = d.id AND t.created_at >= strftime('%s', ?1) AND t.created_at < strftime('%s', ?1, '+1 day')),
         (SELECT COUNT(*) FROM sms_tasks t WHERE t.device_id = d.id AND t.status = 'delivered' AND t.updated_at >= strftime('%s', ?1) AND t.updated_at < strftime('%s', ?1, '+1 day')),
         (SELECT COUNT(*) FROM sms_tasks t WHERE t.device_id = d.id AND t.status = 'failed' AND t.updated_at >= strftime('%s', ?1) AND t.updated_at < strftime('%s', ?1, '+1 day')),
         (SELECT COUNT(*) FROM sms_tasks t WHERE t.device_id = d.id AND t.status = 'unknown' AND t.updated_at >= strftime('%s', ?1) AND t.updated_at < strftime('%s', ?1, '+1 day')),
         ?2
       FROM devices d
       ON CONFLICT(day, device_id) DO UPDATE SET
         sent = excluded.sent, delivered = excluded.delivered, failed = excluded.failed,
         unknown = excluded.unknown, updated_at = excluded.updated_at`,
    ).bind(day, now),
  ]);
}
