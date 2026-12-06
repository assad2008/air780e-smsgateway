import type { AdminIdentity, DeviceRow, Env, SmsTaskRow } from "./types";
import {
  adminCanGroup,
  allGroups,
  pickBusinessDevice,
  requireAdminRole,
} from "./auth";
import { enqueueSms } from "./tasks";
import {
  audit,
  dbAll,
  dbFirst,
  deviceConfigPayload,
  ensureDeviceConfigState,
  getDevice,
  getEffectiveConfig,
  getGroup,
  publishSettings,
  recomputeDeviceConfigState,
} from "./db";
import {
  ApiError,
  base64UrlDecode,
  base64UrlEncode,
  isPlainObject,
  isSecureUrl,
  isoDay,
  json,
  jsonParse,
  maskPhone,
  nowSec,
  randomHex,
  sha256Hex,
  startOfUtcDay,
  truncate,
} from "./util";
import {
  DEFAULTS,
  SETTINGS_DEFS,
  mergeOverrides,
  num,
  validateOverrides,
  type Overrides,
} from "./settings";
import { estimateOnline, requireDeviceId } from "./validate";
import { devicePresence, notifyDevice } from "./session";
import { encryptJson } from "./crypto";
import { cancelTask } from "./tasks";
import {
  NOTIFICATION_EVENTS,
  NOTIFICATION_TYPES,
  channelView,
  createChannel,
  deliverDueNotifications,
  testChannel,
  updateChannel,
  validateChannelConfig,
  type ChannelRow,
  type NotificationType,
} from "./notifications";
import {
  createArchive,
  deleteArchive,
  downloadArchive,
  listArchives,
  previewArchive,
} from "./archive";

export async function adminMe(env: Env, identity: AdminIdentity): Promise<Response> {
  return json({ principal: identity.principal, role: identity.role, groups: identity.groups, auth: identity.auth });
}

export async function adminMeta(env: Env, identity: AdminIdentity): Promise<Response> {
  const groups = await allGroups(env);
  const devices = await dbAll<{ id: string; name: string; group_id: string; active: number }>(
    env.DB.prepare(
      `SELECT id, name, group_id, active FROM devices
       WHERE group_id IN (${identity.groups.map(() => "?").join(",")}) ORDER BY name`,
    ).bind(...identity.groups.map((g) => g.id)),
  );
  return json({
    definitions: SETTINGS_DEFS,
    defaults: DEFAULTS,
    groups: groups.filter((g) => identity.groups.some((x) => x.id === g.id) || identity.auth === "token"),
    devices,
    notification_events: NOTIFICATION_EVENTS,
    notification_types: NOTIFICATION_TYPES,
    server_ts: nowSec(),
  });
}

export async function adminOverview(env: Env, identity: AdminIdentity): Promise<Response> {
  const groupIds = identity.groups.map((g) => g.id);
  if (!groupIds.length) return json(emptyOverview());
  const groupNames = new Map((await allGroups(env)).map((g) => [g.id, g.name]));
  const ph = placeholders(groupIds);
  const devices = await dbAll<DeviceRow>(
    env.DB.prepare(`SELECT * FROM devices WHERE group_id IN (${ph}) ORDER BY created_at`).bind(...groupIds),
  );
  if (!devices.length) return json(emptyOverview());

  const deviceIds = devices.map((d) => d.id);
  const stateRows = await dbAll<{ device_id: string; desired_revision: number; effective_json: string; applied_revision: number; last_error: string | null; last_ack_at: number | null }>(
    env.DB.prepare(`SELECT * FROM device_config_state WHERE device_id IN (${placeholders(deviceIds)})`).bind(...deviceIds),
  );
  const states = new Map(stateRows.map((s) => [s.device_id, s]));
  const today = startOfUtcDay();
  const rxRows = await dbAll<{ device_id: string; c: number }>(
    env.DB.prepare(
      `SELECT device_id, COUNT(*) AS c FROM sms_messages
       WHERE direction = 'in' AND created_at >= ? AND device_id IN (${placeholders(deviceIds)})
       GROUP BY device_id`,
    ).bind(today, ...deviceIds),
  );
  const txRows = await dbAll<{ device_id: string; c: number }>(
    env.DB.prepare(
      `SELECT device_id, COUNT(*) AS c FROM sms_tasks
       WHERE created_at >= ? AND device_id IN (${placeholders(deviceIds)})
       GROUP BY device_id`,
    ).bind(today, ...deviceIds),
  );
  const pendingRows = await dbAll<{ device_id: string; c: number }>(
    env.DB.prepare(
      `SELECT device_id, COUNT(*) AS c FROM sms_tasks
       WHERE status IN ('pending', 'leased', 'sending') AND device_id IN (${placeholders(deviceIds)})
       GROUP BY device_id`,
    ).bind(...deviceIds),
  );
  const rx = new Map(rxRows.map((r) => [r.device_id, r.c]));
  const tx = new Map(txRows.map((r) => [r.device_id, r.c]));
  const pending = new Map(pendingRows.map((r) => [r.device_id, r.c]));
  const now = nowSec();

  const items = devices.map((device) => {
    const latest = jsonParse<Record<string, unknown>>(device.latest_status_json, {});
    const inventory = jsonParse<Record<string, unknown>>(device.inventory_json, {});
    const state = states.get(device.id);
    const cfg = jsonParse<Record<string, unknown>>(state?.effective_json, DEFAULTS);
    const online = estimateOnline(device, cfg, now).online;
    const values = isPlainObject(latest.values) ? latest.values : {};
    const quality = isPlainObject(latest.quality) ? latest.quality : {};
    return {
      id: device.id,
      name: device.name,
      group_id: device.group_id,
      group_name: groupNames.get(device.group_id) || device.group_id,
      active: !!device.active,
      online,
      online_state: !!device.online_state,
      last_seen: device.last_seen,
      last_snapshot_received_at: device.last_snapshot_received_at,
      sampled_at: latest.sampled_at ?? null,
      received_at: latest.received_at ?? null,
      status: values,
      quality,
      inventory,
      config: {
        desired_revision: state?.desired_revision ?? 0,
        applied_revision: state?.applied_revision ?? 0,
        last_error: state?.last_error ?? null,
        last_ack_at: state?.last_ack_at ?? null,
      },
      queue_depth: num(values.queue_depth),
      voltage_mv: values.voltage_mv ?? null,
      csq: values.csq ?? null,
      rsrp_dbm: values.rsrp_dbm ?? null,
      operator: values.operator ?? null,
      ip: values.ip ?? null,
      pending_tasks: pending.get(device.id) || 0,
      received_today: rx.get(device.id) || 0,
      sent_today: tx.get(device.id) || 0,
    };
  });

  const cb = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN e.delivery_state IN ('pending', 'in_flight') THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN e.delivery_state = 'exhausted' THEN 1 ELSE 0 END) AS exhausted,
       SUM(CASE WHEN e.delivery_state = 'delivered' THEN 1 ELSE 0 END) AS delivered
     FROM callback_events e JOIN sms_tasks t ON t.id = e.task_id
     WHERE t.device_id IN (${placeholders(deviceIds)})`,
  ).bind(...deviceIds).first<{ pending: number | null; exhausted: number | null; delivered: number | null }>();

  const recentTasks = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      `SELECT t.id, t.device_id, t.recipient, t.content, t.status, t.created_at, t.last_error, d.name AS device_name
       FROM sms_tasks t JOIN devices d ON d.id = t.device_id
       WHERE t.device_id IN (${placeholders(deviceIds)}) ORDER BY t.created_at DESC LIMIT 8`,
    ).bind(...deviceIds),
  );
  const recentMessages = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      `SELECT m.id, m.device_id, m.sender, m.content, m.created_at, d.name AS device_name
       FROM sms_messages m JOIN devices d ON d.id = m.device_id
       WHERE m.direction = 'in' AND m.device_id IN (${placeholders(deviceIds)})
       ORDER BY m.created_at DESC LIMIT 8`,
    ).bind(...deviceIds),
  );

  const totals = {
    devices: items.length,
    online: items.filter((d) => d.online).length,
    pending_tasks: items.reduce((sum, d) => sum + d.pending_tasks, 0),
    received_today: items.reduce((sum, d) => sum + d.received_today, 0),
    sent_today: items.reduce((sum, d) => sum + d.sent_today, 0),
    failed_today: await countTodayTasks(env, deviceIds, "failed", today),
    unknown_today: await countTodayTasks(env, deviceIds, "unknown", today),
    callback_pending: cb?.pending || 0,
    callback_exhausted: cb?.exhausted || 0,
    callback_delivered: cb?.delivered || 0,
  };
  return json({
    server_ts: now,
    devices: items,
    totals,
    recent_tasks: recentTasks.map((t) => ({ ...t, content: truncate(String(t.content || ""), 80) })),
    recent_messages: recentMessages.map((m) => ({ ...m, content: truncate(String(m.content || ""), 80) })),
  });
}

function emptyOverview(): Record<string, unknown> {
  return {
    server_ts: nowSec(),
    devices: [],
    totals: {
      devices: 0, online: 0, pending_tasks: 0, received_today: 0, sent_today: 0,
      failed_today: 0, unknown_today: 0, callback_pending: 0, callback_exhausted: 0, callback_delivered: 0,
    },
    recent_tasks: [],
    recent_messages: [],
  };
}

async function countTodayTasks(env: Env, deviceIds: string[], status: string, today: number): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM sms_tasks WHERE status = ? AND updated_at >= ? AND device_id IN (${placeholders(deviceIds)})`,
  ).bind(status, today, ...deviceIds).first<{ c: number }>();
  return row?.c || 0;
}

export async function adminDevicesList(env: Env, identity: AdminIdentity): Promise<Response> {
  const overview = await adminOverview(env, identity);
  const data = await overview.json() as Record<string, unknown>;
  return json({ items: data.devices || [] });
}

export async function adminDeviceDetail(env: Env, identity: AdminIdentity, deviceId: string): Promise<Response> {
  const device = await requireAdminDevice(env, identity, deviceId);
  const state = await ensureDeviceConfigState(env, device);
  const config = jsonParse<Record<string, unknown>>(state.effective_json, DEFAULTS);
  const samples = await dbAll<Record<string, unknown>>(
    env.DB.prepare("SELECT * FROM status_samples WHERE device_id = ?1 ORDER BY received_at DESC LIMIT 50").bind(deviceId),
  );
  const tasks = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      `SELECT id, recipient, content, status, attempts, last_error, created_at, updated_at,
              (SELECT delivery_state FROM callback_events e WHERE e.task_id = sms_tasks.id ORDER BY sequence DESC LIMIT 1) AS callback_state
       FROM sms_tasks WHERE device_id = ?1 ORDER BY created_at DESC LIMIT 20`,
    ).bind(deviceId),
  );
  const messages = await dbAll<Record<string, unknown>>(
    env.DB.prepare("SELECT id, sender, content, status, created_at FROM sms_messages WHERE device_id = ?1 AND direction = 'in' ORDER BY created_at DESC LIMIT 20").bind(deviceId),
  );
  const collect = await dbAll<Record<string, unknown>>(
    env.DB.prepare("SELECT * FROM device_collect_requests WHERE device_id = ?1 ORDER BY requested_at DESC LIMIT 5").bind(deviceId),
  );
  const credentials = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      "SELECT token_hint, hmac_required, created_at, revoked_at FROM device_credentials WHERE device_id = ?1 ORDER BY created_at DESC LIMIT 5",
    ).bind(deviceId),
  );
  const presence = await devicePresence(env, deviceId);
  const now = nowSec();
  return json({
    device: {
      ...device,
      group_name: (await getGroup(env, device.group_id))?.name || device.group_id,
      online: estimateOnline(device, config, now).online,
      ws_connected: presence.connected,
      ws_sockets: presence.sockets,
    },
    inventory: jsonParse<Record<string, unknown>>(device.inventory_json, {}),
    latest_status: jsonParse<Record<string, unknown>>(device.latest_status_json, {}),
    config: {
      desired_revision: state.desired_revision,
      applied_revision: state.applied_revision,
      last_ack_at: state.last_ack_at,
      last_error: state.last_error,
      effective: config,
    },
    samples,
    tasks: tasks.map((t) => ({ ...t, content: truncate(String(t.content || ""), 120) })),
    messages: messages.map((m) => ({ ...m, content: truncate(String(m.content || ""), 120) })),
    collect_requests: collect,
    credentials,
  });
}

export async function adminDeviceCreate(
  env: Env,
  ctx: ExecutionContext,
  identity: AdminIdentity,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 96) : "Air780E 短信网关";
  const groupId = typeof body.group_id === "string" && body.group_id ? body.group_id : "default";
  const group = await getGroup(env, groupId);
  if (!group) throw new ApiError(400, "INVALID_REQUEST", "设备组不存在");
  if (!adminCanGroup(identity, groupId, "admin")) throw new ApiError(403, "FORBIDDEN");
  const id = body.id === undefined || body.id === "" ? `air780e-${randomHex(2)}` : requireDeviceId(body.id);
  const hmacRequired = body.hmac_required === true;
  if (hmacRequired && !env.CONFIG_ENC_KEY) throw new ApiError(503, "NOT_CONFIGURED", "启用 HMAC 需要 CONFIG_ENC_KEY");
  if (await getDevice(env, id)) throw new ApiError(400, "INVALID_REQUEST", "设备 ID 已存在");

  const token = randomHex(32);
  const tokenHash = await sha256(token);
  const hmacSecret = hmacRequired ? randomHex(32) : null;
  const hmacEnc = hmacSecret ? await encryptJson(env, hmacSecret) : null;
  const now = nowSec();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO devices (id, name, group_id, active, notes, created_at, updated_at)
       VALUES (?1, ?2, ?3, 1, ?4, ?5, ?5)`,
    ).bind(id, name, groupId, typeof body.notes === "string" ? body.notes.slice(0, 500) : null, now),
    env.DB.prepare(
      `INSERT INTO device_credentials (token_hash, device_id, token_hint, hmac_secret_enc, hmac_required, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    ).bind(tokenHash, id, token.slice(-6), hmacEnc, hmacRequired ? 1 : 0, now),
  ]);
  const device = await getDevice(env, id);
  await ensureDeviceConfigState(env, device!);
  await audit(env, identity.principal, "device.create", { id, name, group_id: groupId, hmac_required: hmacRequired }, id, null);
  return json({
    device: { id, name, group_id: groupId, active: true },
    token,
    token_hint: token.slice(-6),
    hmac_required: hmacRequired,
    hmac_secret: hmacSecret,
    warning: "令牌和 HMAC 密钥只在本次响应中显示一次，请立即保存。",
  }, 201);
}

export async function adminDevicePatch(
  env: Env,
  ctx: ExecutionContext,
  identity: AdminIdentity,
  deviceId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const device = await requireAdminDevice(env, identity, deviceId, "admin");
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 96) : device.name;
  let groupId = device.group_id;
  if (typeof body.group_id === "string" && body.group_id && body.group_id !== device.group_id) {
    if (!(await getGroup(env, body.group_id))) throw new ApiError(400, "INVALID_REQUEST", "设备组不存在");
    if (!adminCanGroup(identity, body.group_id, "admin")) throw new ApiError(403, "FORBIDDEN");
    groupId = body.group_id;
  }
  const active = body.active === undefined ? device.active : body.active ? 1 : 0;
  const notes = body.notes === undefined ? device.notes : (typeof body.notes === "string" ? body.notes.slice(0, 500) : null);
  await env.DB.prepare(
    "UPDATE devices SET name = ?2, group_id = ?3, active = ?4, notes = ?5, updated_at = ?6 WHERE id = ?1",
  ).bind(deviceId, name, groupId, active, notes, nowSec()).run();
  if (groupId !== device.group_id) {
    const updated = await getDevice(env, deviceId);
    if (updated) await recomputeDeviceConfigState(env, updated, true);
  }
  if (!active) ctx.waitUntil(notifyDevice(env, deviceId, { type: "revoked", reason: "device_disabled" }).then(() => undefined));
  await audit(env, identity.principal, "device.update", { name, group_id: groupId, active }, deviceId, null);
  return json({ ok: true, device: { id: deviceId, name, group_id: groupId, active: !!active } });
}

export async function adminDeviceRotate(
  env: Env,
  ctx: ExecutionContext,
  identity: AdminIdentity,
  deviceId: string,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const device = await requireAdminDevice(env, identity, deviceId, "admin");
  const current = await env.DB.prepare(
    "SELECT hmac_required, hmac_secret_enc FROM device_credentials WHERE device_id = ?1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1",
  ).bind(device.id).first<{ hmac_required: number; hmac_secret_enc: string | null }>();
  const token = randomHex(32);
  const tokenHash = await sha256(token);
  const now = nowSec();
  await env.DB.batch([
    env.DB.prepare("UPDATE device_credentials SET revoked_at = ?2 WHERE device_id = ?1 AND revoked_at IS NULL").bind(device.id, now),
    env.DB.prepare(
      `INSERT INTO device_credentials (token_hash, device_id, token_hint, hmac_secret_enc, hmac_required, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    ).bind(tokenHash, device.id, token.slice(-6), current?.hmac_secret_enc || null, current?.hmac_required || 0, now),
  ]);
  ctx.waitUntil(notifyDevice(env, device.id, { type: "revoked", reason: "token_rotated" }).then(() => undefined));
  await audit(env, identity.principal, "device.rotate_token", { token_hint: token.slice(-6) }, device.id, null);
  return json({ token, token_hint: token.slice(-6), hmac_required: !!current?.hmac_required });
}

export async function adminDeviceCollect(
  env: Env,
  ctx: ExecutionContext,
  identity: AdminIdentity,
  deviceId: string,
): Promise<Response> {
  requireAdminRole(identity, "operator");
  const device = await requireAdminDevice(env, identity, deviceId, "operator");
  const existing = await env.DB.prepare(
    "SELECT * FROM device_collect_requests WHERE device_id = ?1 AND state = 'pending' ORDER BY requested_at DESC LIMIT 1",
  ).bind(device.id).first<Record<string, unknown>>();
  if (existing) throw new ApiError(409, "TASK_CONFLICT", { reason: "collect_already_pending", request_id: existing.id });
  const cfg = await getEffectiveConfig(env, device);
  const now = nowSec();
  const id = `col_${randomHex(10)}`;
  const expires = now + Math.max(30, Math.min(600, num(cfg.collect_timeout_s) || 120));
  try {
    await env.DB.prepare(
      `INSERT INTO device_collect_requests (id, device_id, requested_by, requested_at, expires_at, state)
       VALUES (?1, ?2, ?3, ?4, ?5, 'pending')`,
    ).bind(id, device.id, identity.principal, now, expires).run();
  } catch {
    throw new ApiError(409, "TASK_CONFLICT", { reason: "collect_already_pending" });
  }
  ctx.waitUntil(notifyDevice(env, device.id, { type: "collect", request_id: id, expires_at: expires }).then(() => undefined));
  await audit(env, identity.principal, "device.collect", { request_id: id }, device.id, null);
  return json({ ok: true, request_id: id, expires_at: expires });
}

export async function adminGroups(env: Env, identity: AdminIdentity): Promise<Response> {
  const groups = await allGroups(env);
  const visible = identity.auth === "token" ? groups : groups.filter((g) => adminCanGroup(identity, g.id));
  const counts = await dbAll<{ group_id: string; c: number }>(
    env.DB.prepare("SELECT group_id, COUNT(*) AS c FROM devices GROUP BY group_id"),
  );
  const countMap = new Map(counts.map((r) => [r.group_id, r.c]));
  const grants = await dbAll<{ principal: string; group_id: string; role: string }>(
    env.DB.prepare("SELECT principal, group_id, role FROM group_grants ORDER BY principal"),
  );
  return json({
    items: visible.map((g) => ({
      ...g,
      device_count: countMap.get(g.id) || 0,
      grants: identity.auth === "token" ? grants.filter((x) => x.group_id === g.id) : [],
    })),
  });
}

export async function adminGroupCreate(
  env: Env,
  identity: AdminIdentity,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 64) : "";
  if (!name) throw new ApiError(400, "INVALID_REQUEST", "分组名称必填");
  const id = typeof body.id === "string" && body.id
    ? body.id
    : `g_${randomHex(3)}`;
  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(id)) throw new ApiError(400, "INVALID_REQUEST", "分组 ID 只能是小写字母、数字、下划线或连字符");
  if (await getGroup(env, id)) throw new ApiError(400, "INVALID_REQUEST", "分组已存在");
  const now = nowSec();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO device_groups (id, name, created_at) VALUES (?1, ?2, ?3)").bind(id, name, now),
    env.DB.prepare("INSERT INTO group_grants (principal, group_id, role, created_at) VALUES (?1, ?2, 'admin', ?3)")
      .bind(identity.principal, id, now),
  ]);
  await audit(env, identity.principal, "group.create", { id, name }, null, null);
  return json({ id, name }, 201);
}

export async function adminGroupGrants(env: Env, identity: AdminIdentity, groupId: string): Promise<Response> {
  requireAdminRole(identity, "admin");
  if (!adminCanGroup(identity, groupId, "admin")) throw new ApiError(403, "FORBIDDEN");
  const rows = await dbAll<Record<string, unknown>>(
    env.DB.prepare("SELECT principal, role, created_at FROM group_grants WHERE group_id = ?1 ORDER BY principal").bind(groupId),
  );
  return json({ items: rows });
}

export async function adminGroupGrantPut(
  env: Env,
  identity: AdminIdentity,
  groupId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  if (!adminCanGroup(identity, groupId, "admin")) throw new ApiError(403, "FORBIDDEN");
  const principal = typeof body.principal === "string" ? body.principal.trim().toLowerCase().slice(0, 200) : "";
  const role = body.role;
  if (!principal || (role !== "viewer" && role !== "operator" && role !== "admin")) {
    throw new ApiError(400, "INVALID_REQUEST", "principal / role 无效");
  }
  await env.DB.prepare(
    `INSERT INTO group_grants (principal, group_id, role, created_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(principal, group_id) DO UPDATE SET role = excluded.role`,
  ).bind(principal, groupId, role, nowSec()).run();
  await audit(env, identity.principal, "grant.update", { principal, role }, null, null);
  return json({ ok: true });
}

export async function adminSettingsGet(
  env: Env,
  identity: AdminIdentity,
  scope: string,
  scopeId: string,
): Promise<Response> {
  const target = await validateSettingsScope(env, identity, scope, scopeId, "viewer");
  const latest = await dbFirst<{ revision: number; overrides_json: string; changed_by: string; note: string | null; created_at: number }>(
    env.DB.prepare(
      "SELECT * FROM settings_revisions WHERE scope = ?1 AND scope_id = ?2 ORDER BY revision DESC LIMIT 1",
    ).bind(target.scope, target.scopeId),
  );
  const history = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      "SELECT revision, overrides_json, changed_by, note, created_at FROM settings_revisions WHERE scope = ?1 AND scope_id = ?2 ORDER BY revision DESC LIMIT 20",
    ).bind(target.scope, target.scopeId),
  );
  const overrides = jsonParse<Overrides>(latest?.overrides_json, {});
  let effective: Record<string, unknown>;
  let appliedRevision = 0;
  let lastAckAt: number | null = null;
  let lastError: string | null = null;
  if (target.scope === "device" && target.device) {
    const state = await ensureDeviceConfigState(env, target.device);
    effective = jsonParse<Record<string, unknown>>(state.effective_json, DEFAULTS);
    appliedRevision = state.applied_revision;
    lastAckAt = state.last_ack_at;
    lastError = state.last_error;
  } else {
    const parts: Overrides[] = [];
    if (target.scope === "group") {
      const global = await latestOverrides(env, "global", "global");
      parts.push(global);
    }
    parts.push(overrides);
    effective = mergeOverrides(parts);
  }
  const sources: Record<string, string> = {};
  const globalOverrides = await latestOverrides(env, "global", "global");
  const groupOverrides = target.device ? await latestOverrides(env, "group", target.device.group_id) : {};
  for (const def of SETTINGS_DEFS) {
    if (def.key in overrides) sources[def.key] = target.scope;
    else if (groupOverrides[def.key] !== undefined) sources[def.key] = "group";
    else if (globalOverrides[def.key] !== undefined) sources[def.key] = "global";
    else sources[def.key] = "default";
  }
  return json({
    scope: target.scope,
    scope_id: target.scopeId,
    revision: latest?.revision || 0,
    overrides,
    effective,
    applied_revision: appliedRevision,
    last_ack_at: lastAckAt,
    last_error: lastError,
    history: history.map((h) => ({ ...h, overrides_json: undefined, overrides: jsonParse<Overrides>(String(h.overrides_json || "{}"), {}) })),
    sources,
    definitions: SETTINGS_DEFS,
    defaults: DEFAULTS,
  });
}

export async function adminSettingsPut(
  env: Env,
  ctx: ExecutionContext,
  identity: AdminIdentity,
  scope: string,
  scopeId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  const target = await validateSettingsScope(env, identity, scope, scopeId, "admin");
  const rawOverrides = body.overrides;
  const { overrides, issues } = validateOverrides(rawOverrides);
  if (issues.length) throw new ApiError(400, "SETTINGS_INVALID", issues);
  const expected = typeof body.expected_revision === "number" && Number.isSafeInteger(body.expected_revision)
    ? body.expected_revision
    : null;
  const note = typeof body.note === "string" ? body.note.slice(0, 200) : null;
  const result = await publishSettings(env, target.scope, target.scopeId, overrides, identity.principal, note, expected);
  await audit(env, identity.principal, "settings.publish", {
    scope: target.scope,
    scope_id: target.scopeId,
    revision: result.revision,
    affected: result.affected,
    overrides,
  }, target.device?.id || null, null);

  const devices = target.scope === "global"
    ? await dbAll<{ id: string }>(env.DB.prepare("SELECT id FROM devices"))
    : target.scope === "group"
      ? await dbAll<{ id: string }>(env.DB.prepare("SELECT id FROM devices WHERE group_id = ?1").bind(target.scopeId))
      : [{ id: target.scopeId }];
  for (const device of devices.slice(0, 100)) {
    ctx.waitUntil(notifyDevice(env, device.id, { type: "config.changed", revision: result.revision }).then(() => undefined));
  }
  const state = target.device ? await ensureDeviceConfigState(env, target.device) : null;
  return json({
    ok: true,
    revision: result.revision,
    affected: result.affected,
    desired_revision: state?.desired_revision ?? result.revision,
  });
}

async function latestOverrides(env: Env, scope: string, scopeId: string): Promise<Overrides> {
  const row = await env.DB.prepare(
    "SELECT overrides_json FROM settings_revisions WHERE scope = ?1 AND scope_id = ?2 ORDER BY revision DESC LIMIT 1",
  ).bind(scope, scopeId).first<{ overrides_json: string }>();
  return jsonParse<Overrides>(row?.overrides_json, {});
}

async function validateSettingsScope(
  env: Env,
  identity: AdminIdentity,
  scope: string,
  scopeId: string,
  role: "viewer" | "operator" | "admin",
): Promise<{ scope: "global" | "group" | "device"; scopeId: string; device?: DeviceRow }> {
  if (scope === "global") {
    requireAdminRole(identity, role);
    return { scope, scopeId: "global" };
  }
  if (scope === "group") {
    if (!adminCanGroup(identity, scopeId, role)) throw new ApiError(403, "FORBIDDEN");
    if (!(await getGroup(env, scopeId))) throw new ApiError(404, "NOT_FOUND");
    return { scope, scopeId };
  }
  if (scope === "device") {
    const device = await requireAdminDevice(env, identity, scopeId, role);
    return { scope, scopeId, device };
  }
  throw new ApiError(400, "INVALID_REQUEST", "scope 必须是 global / group / device");
}

export async function adminSendSms(
  env: Env,
  ctx: ExecutionContext,
  request: Request,
  identity: AdminIdentity,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "operator");
  const business = { principal: env.SMS_PRINCIPAL || "owner", auth: "token" as const, groups: identity.groups };
  const requestedDevice = typeof body.device_id === "string" && body.device_id ? body.device_id : null;
  const device = await pickBusinessDevice(env, business, requestedDevice);
  const result = await enqueueSms(env, ctx, request, business, body, device);
  await audit(env, identity.principal, "sms.enqueue", {
    task_id: result.body.task_id,
    device_id: device.id,
    recipient: maskPhone(typeof body.to === "string" ? body.to : ""),
    idempotency_key: body.idempotency_key,
    via: "admin",
  }, device.id, request.headers.get("CF-Connecting-IP"));
  return json(result.body, result.status);
}

export async function adminCallbackEndpoints(env: Env, identity: AdminIdentity): Promise<Response> {
  requireAdminRole(identity, "viewer");
  const principal = env.SMS_PRINCIPAL || "owner";
  const rows = await dbAll<Record<string, unknown>>(
    env.DB.prepare("SELECT * FROM callback_endpoints WHERE principal = ?1 ORDER BY created_at DESC").bind(principal),
  );
  return json({ items: rows, principal });
}

export async function adminCallbackEndpointCreate(
  env: Env,
  identity: AdminIdentity,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (!isSecureUrl(url) || url.length > 500) throw new ApiError(400, "CALLBACK_NOT_ALLOWED");
  const principal = env.SMS_PRINCIPAL || "owner";
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 96) : null;
  const id = `cb_${randomHex(8)}`;
  try {
    await env.DB.prepare(
      "INSERT INTO callback_endpoints (id, principal, url, label, active, created_at) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
    ).bind(id, principal, url, label, nowSec()).run();
  } catch (err) {
    throw new ApiError(409, "INVALID_REQUEST", "该回调地址已登记");
  }
  await audit(env, identity.principal, "callback_endpoint.create", { id, url, label }, null, null);
  return json({ id, principal, url, label, active: true }, 201);
}

export async function adminCallbackEndpointDelete(
  env: Env,
  identity: AdminIdentity,
  id: string,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const principal = env.SMS_PRINCIPAL || "owner";
  const result = await env.DB.prepare("DELETE FROM callback_endpoints WHERE id = ?1 AND principal = ?2")
    .bind(id, principal).run();
  if ((result.meta.changes ?? 0) === 0) throw new ApiError(404, "NOT_FOUND");
  await audit(env, identity.principal, "callback_endpoint.delete", { id }, null, null);
  return json({ ok: true });
}

export async function adminSmsList(env: Env, identity: AdminIdentity, url: URL): Promise<Response> {
  const groupIds = identity.groups.map((g) => g.id);
  if (!groupIds.length) return json({ items: [], next_cursor: null });
  const direction = url.searchParams.get("direction") || "all";
  const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 20));
  const cursor = url.searchParams.get("cursor");
  const deviceId = url.searchParams.get("device_id");
  const search = (url.searchParams.get("q") || "").trim();
  const union: string[] = [];
  const params: unknown[] = [];
  const base = (cols: string, table: string, where: string, args: unknown[]) => {
    params.push(...args);
    return `SELECT ${cols} FROM ${table} WHERE ${where}`;
  };
  if (direction === "all" || direction === "in") {
    union.push(base(
      `m.id, 'in' AS direction, m.sender, NULL AS recipient, m.content, m.status, m.created_at,
       m.device_id, d.name AS device_name, m.external_id, NULL AS last_error, NULL AS task_id,
       (SELECT delivery_state FROM callback_events e WHERE e.task_id = m.id LIMIT 1) AS callback_state`,
      "sms_messages m JOIN devices d ON d.id = m.device_id",
      `m.direction = 'in' AND d.group_id IN (${placeholders(groupIds)}) ${deviceId ? "AND m.device_id = ?" : ""} ${search ? "AND (m.content LIKE ? OR m.sender LIKE ?)" : ""}`,
      [...groupIds, ...(deviceId ? [deviceId] : []), ...(search ? [`%${search}%`, `%${search}%`] : [])],
    ));
  }
  if (direction === "all" || direction === "out") {
    union.push(base(
      `t.id, 'out' AS direction, NULL AS sender, t.recipient, t.content, t.status, t.created_at,
       t.device_id, d.name AS device_name, NULL AS external_id, t.last_error, t.id AS task_id,
       (SELECT delivery_state FROM callback_events e WHERE e.task_id = t.id ORDER BY sequence DESC LIMIT 1) AS callback_state`,
      "sms_tasks t JOIN devices d ON d.id = t.device_id",
      `d.group_id IN (${placeholders(groupIds)}) ${deviceId ? "AND t.device_id = ?" : ""} ${search ? "AND (t.content LIKE ? OR t.recipient LIKE ?)" : ""}`,
      [...groupIds, ...(deviceId ? [deviceId] : []), ...(search ? [`%${search}%`, `%${search}%`] : [])],
    ));
  }
  if (!union.length) return json({ items: [], next_cursor: null });
  let where = "1=1";
  const outerParams: unknown[] = [];
  const decoded = cursor ? decodeCursor(cursor) : null;
  if (decoded) {
    where = "(created_at < ? OR (created_at = ? AND id < ?))";
    outerParams.push(decoded.ts, decoded.ts, decoded.id);
  }
  const sql = `SELECT * FROM (${union.join(" UNION ALL ")}) WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`;
  const rows = await dbAll<Record<string, unknown>>(env.DB.prepare(sql).bind(...params, ...outerParams, limit + 1));
  const more = rows.length > limit;
  const items: Array<Record<string, unknown>> = rows.slice(0, limit).map((r) => ({
    ...r,
    content: truncate(String(r.content || ""), 160),
  }));
  const last = items[items.length - 1];
  return json({
    items,
    next_cursor: more && last ? encodeCursor(Number(last.created_at), String(last.id)) : null,
  });
}

export async function adminSmsDetail(env: Env, identity: AdminIdentity, id: string): Promise<Response> {
  if (id.startsWith("msg_")) {
    const row = await env.DB.prepare(
      "SELECT m.*, d.name AS device_name, d.group_id FROM sms_messages m JOIN devices d ON d.id = m.device_id WHERE m.id = ?1",
    ).bind(id).first<Record<string, unknown>>();
    if (!row) throw new ApiError(404, "NOT_FOUND");
    if (!adminCanGroup(identity, String(row.group_id))) throw new ApiError(403, "FORBIDDEN");
    return json({ message: { ...row, direction: "in" } });
  }
  const row = await env.DB.prepare(
    "SELECT t.*, d.name AS device_name, d.group_id FROM sms_tasks t JOIN devices d ON d.id = t.device_id WHERE t.id = ?1",
  ).bind(id).first<Record<string, unknown>>();
  if (!row) throw new ApiError(404, "NOT_FOUND");
  if (!adminCanGroup(identity, String(row.group_id))) throw new ApiError(403, "FORBIDDEN");
  const callbacks = await dbAll<Record<string, unknown>>(
    env.DB.prepare("SELECT * FROM callback_events WHERE task_id = ?1 ORDER BY sequence").bind(id),
  );
  return json({ message: { ...row, direction: "out", callbacks } });
}

export async function adminTasksList(env: Env, identity: AdminIdentity, url: URL): Promise<Response> {
  const groupIds = identity.groups.map((g) => g.id);
  if (!groupIds.length) return json({ items: [], next_cursor: null });
  const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 20));
  const deviceId = url.searchParams.get("device_id");
  const status = url.searchParams.get("status");
  const cursor = url.searchParams.get("cursor");
  const clauses = [`d.group_id IN (${placeholders(groupIds)})`];
  const params: unknown[] = [...groupIds];
  if (deviceId) {
    clauses.push("t.device_id = ?");
    params.push(deviceId);
  }
  if (status && /^(pending|leased|sending|sent|delivered|unknown|failed|canceled)$/.test(status)) {
    clauses.push("t.status = ?");
    params.push(status);
  }
  const decoded = cursor ? decodeCursor(cursor) : null;
  if (decoded) {
    clauses.push("(t.created_at < ? OR (t.created_at = ? AND t.id < ?))");
    params.push(decoded.ts, decoded.ts, decoded.id);
  }
  const rows = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      `SELECT t.*, d.name AS device_name, d.group_id,
        (SELECT delivery_state FROM callback_events e WHERE e.task_id = t.id ORDER BY sequence DESC LIMIT 1) AS callback_state,
        (SELECT attempts FROM callback_events e WHERE e.task_id = t.id ORDER BY sequence DESC LIMIT 1) AS callback_attempts
       FROM sms_tasks t JOIN devices d ON d.id = t.device_id
       WHERE ${clauses.join(" AND ")} ORDER BY t.created_at DESC, t.id DESC LIMIT ?`,
    ).bind(...params, limit + 1),
  );
  const more = rows.length > limit;
  const items: Array<Record<string, unknown>> = rows.slice(0, limit).map((r) => ({ ...r, content: truncate(String(r.content || ""), 160), raw_json: undefined }));
  const last = items[items.length - 1];
  return json({
    items,
    next_cursor: more && last ? encodeCursor(Number(last.created_at), String(last.id)) : null,
  });
}

export async function adminTaskCancel(
  env: Env,
  ctx: ExecutionContext,
  identity: AdminIdentity,
  taskId: string,
): Promise<Response> {
  requireAdminRole(identity, "operator");
  const row = await env.DB.prepare("SELECT t.*, d.group_id FROM sms_tasks t JOIN devices d ON d.id = t.device_id WHERE t.id = ?1")
    .bind(taskId).first<SmsTaskRow & { group_id: string }>();
  if (!row) throw new ApiError(404, "TASK_NOT_FOUND");
  if (!adminCanGroup(identity, row.group_id, "operator")) throw new ApiError(403, "FORBIDDEN");
  const result = await cancelTask(env, ctx, identity.principal, taskId);
  await audit(env, identity.principal, "task.cancel", { status: result.status }, row.device_id, null);
  return json({ ok: true, ...result });
}

export async function adminCallbacksList(env: Env, identity: AdminIdentity, url: URL): Promise<Response> {
  const groupIds = identity.groups.map((g) => g.id);
  if (!groupIds.length) return json({ items: [] });
  const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 20));
  const state = url.searchParams.get("state");
  const deviceId = url.searchParams.get("device_id");
  const clauses = [`d.group_id IN (${placeholders(groupIds)})`];
  const params: unknown[] = [...groupIds];
  if (state && /^(pending|in_flight|delivered|exhausted)$/.test(state)) {
    clauses.push("e.delivery_state = ?");
    params.push(state);
  }
  if (deviceId) {
    clauses.push("t.device_id = ?");
    params.push(deviceId);
  }
  const rows = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      `SELECT e.*, t.device_id, t.recipient, t.status AS task_status, d.name AS device_name
       FROM callback_events e JOIN sms_tasks t ON t.id = e.task_id JOIN devices d ON d.id = t.device_id
       WHERE ${clauses.join(" AND ")} ORDER BY e.sequence DESC LIMIT ?`,
    ).bind(...params, limit),
  );
  return json({
    items: rows.map((r) => ({ ...r, payload: undefined })),
    totals: await callbackTotals(env, groupIds),
  });
}

async function callbackTotals(env: Env, groupIds: string[]): Promise<Record<string, number>> {
  const row = await env.DB.prepare(
    `SELECT
      SUM(CASE WHEN e.delivery_state = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN e.delivery_state = 'in_flight' THEN 1 ELSE 0 END) AS in_flight,
      SUM(CASE WHEN e.delivery_state = 'delivered' THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN e.delivery_state = 'exhausted' THEN 1 ELSE 0 END) AS exhausted
     FROM callback_events e JOIN sms_tasks t ON t.id = e.task_id
     WHERE EXISTS (SELECT 1 FROM devices d WHERE d.id = t.device_id AND d.group_id IN (${placeholders(groupIds)}))`,
  ).bind(...groupIds).first<Record<string, number | null>>();
  return {
    pending: row?.pending || 0,
    in_flight: row?.in_flight || 0,
    delivered: row?.delivered || 0,
    exhausted: row?.exhausted || 0,
  };
}

export async function adminCallbackRedeliver(
  env: Env,
  ctx: ExecutionContext,
  identity: AdminIdentity,
  eventId: string,
): Promise<Response> {
  requireAdminRole(identity, "operator");
  const row = await env.DB.prepare(
    `SELECT e.sequence, e.event_id, e.delivery_state, t.device_id, d.group_id
     FROM callback_events e JOIN sms_tasks t ON t.id = e.task_id JOIN devices d ON d.id = t.device_id
     WHERE e.event_id = ?1`,
  ).bind(eventId).first<{ sequence: number; event_id: string; delivery_state: string; device_id: string; group_id: string }>();
  if (!row) throw new ApiError(404, "NOT_FOUND");
  if (!adminCanGroup(identity, row.group_id, "operator")) throw new ApiError(403, "FORBIDDEN");
  await env.DB.prepare(
    `UPDATE callback_events SET delivery_state = 'pending', attempts = 0, next_attempt_at = ?2,
       lease_token = NULL, lease_until = NULL, last_error = NULL, updated_at = ?2 WHERE sequence = ?1`,
  ).bind(row.sequence, nowSec()).run();
  ctx.waitUntil(import("./callbacks").then(({ deliverCallbackEvent }) => deliverCallbackEvent(env, row.sequence)));
  await audit(env, identity.principal, "callback.redeliver", { event_id: eventId }, row.device_id, null);
  return json({ ok: true });
}

export async function adminSinkList(env: Env, identity: AdminIdentity): Promise<Response> {
  requireAdminRole(identity, "viewer");
  const rows = await dbAll<Record<string, unknown>>(
    env.DB.prepare("SELECT id, event_id, received_at, signature_ok, remote_ip, payload FROM callback_sink_events ORDER BY id DESC LIMIT 50"),
  );
  return json({
    items: rows.map((r) => {
      let payload: unknown = r.payload;
      try { payload = JSON.parse(String(r.payload)); } catch { /* keep raw */ }
      return { ...r, payload };
    }),
  });
}

export async function adminNotifications(
  env: Env,
  identity: AdminIdentity,
  url: URL,
): Promise<Response> {
  const groupIds = identity.groups.map((g) => g.id);
  const rows = await dbAll<ChannelRow>(
    env.DB.prepare("SELECT * FROM notification_channels ORDER BY created_at DESC"),
  );
  const visible = rows.filter((r) => r.group_id === "*" ? (identity.auth === "token" || identity.role === "admin") : groupIds.includes(r.group_id));
  const items = [];
  for (const row of visible) items.push(await channelView(env, row));
  const deliveries = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      `SELECT d.*, c.name AS channel_name, c.type AS channel_type
       FROM notification_deliveries d JOIN notification_channels c ON c.id = d.channel_id
       ORDER BY d.created_at DESC LIMIT ?`,
    ).bind(Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 30))),
  );
  return json({ items, deliveries });
}

export async function adminNotificationCreate(
  env: Env,
  identity: AdminIdentity,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 96) : "";
  const type = body.type;
  const groupId = typeof body.group_id === "string" && body.group_id ? body.group_id : "*";
  if (!name) throw new ApiError(400, "INVALID_REQUEST", "渠道名称必填");
  if (!NOTIFICATION_TYPES.includes(type as NotificationType)) throw new ApiError(400, "INVALID_REQUEST", "渠道类型无效");
  if (groupId !== "*" && !adminCanGroup(identity, groupId, "admin")) throw new ApiError(403, "FORBIDDEN");
  const events = Array.isArray(body.events)
    ? body.events.filter((v): v is string => typeof v === "string" && (NOTIFICATION_EVENTS as readonly string[]).includes(v))
    : [];
  if (!events.length) throw new ApiError(400, "INVALID_REQUEST", "至少选择一个订阅事件");
  const config = validateChannelConfig(type as NotificationType, body.config);
  const row = await createChannel(env, { name, type: type as NotificationType, groupId, events, config });
  await audit(env, identity.principal, "notification.create", { id: row.id, type, group_id: groupId, events }, null, null);
  return json(await channelView(env, row), 201);
}

export async function adminNotificationPatch(
  env: Env,
  identity: AdminIdentity,
  channelId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const channel = await env.DB.prepare("SELECT * FROM notification_channels WHERE id = ?1").bind(channelId).first<ChannelRow>();
  if (!channel) throw new ApiError(404, "NOT_FOUND");
  if (channel.group_id !== "*" && !adminCanGroup(identity, channel.group_id, "admin")) throw new ApiError(403, "FORBIDDEN");
  const patch: Parameters<typeof updateChannel>[2] = {};
  if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim().slice(0, 96);
  if (typeof body.group_id === "string" && body.group_id) {
    if (body.group_id !== "*" && !adminCanGroup(identity, body.group_id, "admin")) throw new ApiError(403, "FORBIDDEN");
    patch.groupId = body.group_id;
  }
  if (Array.isArray(body.events)) {
    patch.events = body.events.filter((v): v is string => typeof v === "string" && (NOTIFICATION_EVENTS as readonly string[]).includes(v));
  }
  if (body.config !== undefined) patch.config = validateChannelConfig(channel.type, body.config);
  if (body.enabled !== undefined) patch.enabled = body.enabled === true;
  const row = await updateChannel(env, channelId, patch);
  await audit(env, identity.principal, "notification.update", { id: channelId }, null, null);
  return json(await channelView(env, row));
}

export async function adminNotificationDelete(
  env: Env,
  identity: AdminIdentity,
  channelId: string,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const channel = await env.DB.prepare("SELECT * FROM notification_channels WHERE id = ?1").bind(channelId).first<ChannelRow>();
  if (!channel) throw new ApiError(404, "NOT_FOUND");
  if (channel.group_id !== "*" && !adminCanGroup(identity, channel.group_id, "admin")) throw new ApiError(403, "FORBIDDEN");
  const used = await env.DB.prepare("SELECT COUNT(*) AS c FROM notification_deliveries WHERE channel_id = ?1")
    .bind(channelId).first<{ c: number }>();
  if ((used?.c || 0) > 0) {
    await env.DB.prepare("UPDATE notification_channels SET enabled = 0, updated_at = ?2 WHERE id = ?1")
      .bind(channelId, nowSec()).run();
    await audit(env, identity.principal, "notification.disable", { id: channelId }, null, null);
    return json({ ok: true, disabled: true });
  }
  await env.DB.prepare("DELETE FROM notification_channels WHERE id = ?1").bind(channelId).run();
  await audit(env, identity.principal, "notification.delete", { id: channelId }, null, null);
  return json({ ok: true, deleted: true });
}

export async function adminNotificationTest(
  env: Env,
  identity: AdminIdentity,
  channelId: string,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const result = await testChannel(env, channelId);
  return json(result);
}

export async function adminMetrics(env: Env, identity: AdminIdentity, url: URL): Promise<Response> {
  const groupIds = identity.groups.map((g) => g.id);
  if (!groupIds.length) return json({ series: [], by_device: [], status_counts: {}, online: 0, devices: 0 });
  const days = Math.max(1, Math.min(90, Number(url.searchParams.get("days")) || 7));
  const now = nowSec();
  const since = now - days * 86400;
  const deviceFilter = url.searchParams.get("device_id");
  const deviceRows = await dbAll<DeviceRow>(
    env.DB.prepare(
      `SELECT * FROM devices WHERE group_id IN (${placeholders(groupIds)}) ${deviceFilter ? "AND id = ?" : ""}`,
    ).bind(...groupIds, ...(deviceFilter ? [deviceFilter] : [])),
  );
  const deviceIds = deviceRows.map((d) => d.id);
  if (!deviceIds.length) return json({ series: [], by_device: [], status_counts: {}, online: 0, devices: 0 });
  const rx = await dbAll<{ day: string; c: number }>(
    env.DB.prepare(
      `SELECT strftime('%Y-%m-%d', created_at, 'unixepoch') AS day, COUNT(*) AS c
       FROM sms_messages WHERE direction = 'in' AND created_at >= ?1 AND device_id IN (${placeholders(deviceIds)})
       GROUP BY day`,
    ).bind(since, ...deviceIds),
  );
  const tx = await dbAll<{ day: string; c: number }>(
    env.DB.prepare(
      `SELECT strftime('%Y-%m-%d', created_at, 'unixepoch') AS day, COUNT(*) AS c
       FROM sms_tasks WHERE created_at >= ?1 AND device_id IN (${placeholders(deviceIds)})
       GROUP BY day`,
    ).bind(since, ...deviceIds),
  );
  const status = await dbAll<{ status: string; c: number }>(
    env.DB.prepare(
      `SELECT status, COUNT(*) AS c FROM sms_tasks WHERE created_at >= ?1 AND device_id IN (${placeholders(deviceIds)}) GROUP BY status`,
    ).bind(since, ...deviceIds),
  );
  const byDevice = await dbAll<{ device_id: string; name: string; rx: number; tx: number }>(
    env.DB.prepare(
      `SELECT d.id AS device_id, d.name,
        (SELECT COUNT(*) FROM sms_messages m WHERE m.device_id = d.id AND m.direction = 'in' AND m.created_at >= ?1) AS rx,
        (SELECT COUNT(*) FROM sms_tasks t WHERE t.device_id = d.id AND t.created_at >= ?1) AS tx
       FROM devices d WHERE d.id IN (${placeholders(deviceIds)}) ORDER BY d.name`,
    ).bind(since, ...deviceIds),
  );
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = isoDay(now - i * 86400);
    series.push({
      day,
      received: rx.find((r) => r.day === day)?.c || 0,
      sent: tx.find((r) => r.day === day)?.c || 0,
    });
  }
  let online = 0;
  for (const device of deviceRows) {
    const cfg = await getEffectiveConfig(env, device);
    if (estimateOnline(device, cfg, now).online) online++;
  }
  return json({
    series,
    by_device: byDevice,
    status_counts: Object.fromEntries(status.map((s) => [s.status, s.c])),
    online,
    devices: deviceRows.length,
    since,
    until: now,
  });
}

export async function adminAudit(env: Env, identity: AdminIdentity, url: URL): Promise<Response> {
  const groupIds = identity.groups.map((g) => g.id);
  if (!groupIds.length) return json({ items: [] });
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit")) || 50));
  const deviceId = url.searchParams.get("device_id");
  const clauses = [`(a.device_id IS NULL OR d.group_id IN (${placeholders(groupIds)}))`];
  const params: unknown[] = [...groupIds];
  if (deviceId) {
    clauses.push("a.device_id = ?");
    params.push(deviceId);
  }
  const rows = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      `SELECT a.*, d.name AS device_name FROM audit_logs a LEFT JOIN devices d ON d.id = a.device_id
       WHERE ${clauses.join(" AND ")} ORDER BY a.ts DESC LIMIT ?`,
    ).bind(...params, limit),
  );
  return json({ items: rows });
}

export async function adminStatusApi(env: Env, identity: AdminIdentity, url: URL): Promise<Response> {
  const deviceId = url.searchParams.get("device_id");
  if (!deviceId) throw new ApiError(400, "INVALID_REQUEST", "device_id 必填");
  const device = await requireAdminDevice(env, identity, deviceId);
  const state = await ensureDeviceConfigState(env, device);
  const cfg = jsonParse<Record<string, unknown>>(state.effective_json, DEFAULTS);
  const latest = jsonParse<Record<string, unknown>>(device.latest_status_json, {});
  const inventory = jsonParse<Record<string, unknown>>(device.inventory_json, {});
  const values = isPlainObject(latest.values) ? latest.values : {};
  const quality = isPlainObject(latest.quality) ? latest.quality : {};
  const today = startOfUtcDay();
  const sms = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM sms_messages WHERE device_id = ?1 AND direction = 'in' AND created_at >= ?2) AS received_today,
       (SELECT COUNT(*) FROM sms_tasks WHERE device_id = ?1 AND created_at >= ?2) AS sent_today,
       (SELECT COUNT(*) FROM sms_tasks WHERE device_id = ?1 AND status IN ('pending', 'leased', 'sending')) AS pending_tasks`,
  ).bind(deviceId, today).first<{ received_today: number; sent_today: number; pending_tasks: number }>();
  const sampledAt = typeof latest.sampled_at === "number" ? latest.sampled_at : null;
  const staleAfter = num(cfg.stale_after_s) > 0 ? num(cfg.stale_after_s) : Math.max(120, num(cfg.report_interval_s) || 600) * 2;
  return json({
    device_id: device.id,
    online: estimateOnline(device, cfg, nowSec()).online,
    last_seen: device.last_seen,
    sampled_at: sampledAt,
    received_at: latest.received_at ?? null,
    stale: !sampledAt || nowSec() - sampledAt > staleAfter,
    inventory,
    config: { desired_revision: state.desired_revision, applied_revision: state.applied_revision },
    quality,
    status: values,
    sms: {
      received_today: sms?.received_today || 0,
      sent_today: sms?.sent_today || 0,
      pending_tasks: sms?.pending_tasks || 0,
    },
  });
}

export async function adminArchives(env: Env, identity: AdminIdentity, url: URL): Promise<Response> {
  return json(await listArchives(env, identity, url));
}

export async function adminArchivePreview(
  env: Env,
  identity: AdminIdentity,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  await checkArchiveDevice(env, identity, body);
  return json(await previewArchive(env, identity, body));
}

export async function adminArchiveCreate(
  env: Env,
  identity: AdminIdentity,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  await checkArchiveDevice(env, identity, body);
  return json(await createArchive(env, identity, body), 201);
}

async function checkArchiveDevice(env: Env, identity: AdminIdentity, body: Record<string, unknown>): Promise<void> {
  if (typeof body.device_id === "string" && body.device_id) {
    const device = await getDevice(env, body.device_id);
    if (!device || !adminCanGroup(identity, device.group_id, "admin")) throw new ApiError(403, "FORBIDDEN");
  }
}

export async function adminArchiveDownload(env: Env, identity: AdminIdentity, id: string): Promise<Response> {
  return downloadArchive(env, identity, id);
}

export async function adminArchiveDelete(env: Env, identity: AdminIdentity, id: string): Promise<Response> {
  requireAdminRole(identity, "admin");
  return json(await deleteArchive(env, identity, id));
}

export async function adminFotaList(env: Env, identity: AdminIdentity): Promise<Response> {
  requireAdminRole(identity, "viewer");
  const rows = await dbAll<Record<string, unknown>>(
    env.DB.prepare("SELECT * FROM fota_releases ORDER BY created_at DESC LIMIT 100"),
  );
  const global = await latestOverrides(env, "global", "global");
  return json({ items: rows, enabled: global.fota_enabled === true });
}

export async function adminFotaCreate(env: Env, identity: AdminIdentity, body: Record<string, unknown>): Promise<Response> {
  requireAdminRole(identity, "admin");
  const version = typeof body.version === "string" ? body.version.trim().slice(0, 64) : "";
  const channel = body.channel === "stable" || body.channel === "gray" ? body.channel : "test";
  const rollout = Math.max(0, Math.min(100, Number(body.rollout_percent) || 0));
  if (!version) throw new ApiError(400, "INVALID_REQUEST", "version 必填");
  const id = `fota_${randomHex(8)}`;
  const now = nowSec();
  await env.DB.prepare(
    `INSERT INTO fota_releases (id, version, hardware, source_version, channel, rollout_percent, status, notes, created_by, created_at)
     VALUES (?1, ?2, 'Air780E', ?3, ?4, ?5, 'draft', ?6, ?7, ?8)`,
  ).bind(
    id,
    version,
    typeof body.source_version === "string" ? body.source_version.slice(0, 64) : null,
    channel,
    rollout,
    typeof body.notes === "string" ? body.notes.slice(0, 1000) : null,
    identity.principal,
    now,
  ).run();
  await audit(env, identity.principal, "fota.create", { id, version, channel, rollout }, null, null);
  return json({ id, version, channel, rollout_percent: rollout, status: "draft" }, 201);
}

export async function adminFotaPatch(
  env: Env,
  identity: AdminIdentity,
  id: string,
  body: Record<string, unknown>,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  const row = await env.DB.prepare("SELECT * FROM fota_releases WHERE id = ?1").bind(id).first<Record<string, unknown>>();
  if (!row) throw new ApiError(404, "NOT_FOUND");
  const status = body.status === "published" || body.status === "paused" || body.status === "archived" ? body.status : row.status;
  const rollout = body.rollout_percent === undefined ? row.rollout_percent : Math.max(0, Math.min(100, Number(body.rollout_percent) || 0));
  await env.DB.prepare(
    "UPDATE fota_releases SET status = ?2, rollout_percent = ?3, published_at = CASE WHEN ?2 = 'published' AND published_at IS NULL THEN ?4 ELSE published_at END WHERE id = ?1",
  ).bind(id, status, rollout, nowSec()).run();
  await audit(env, identity.principal, "fota.update", { id, status, rollout }, null, null);
  return json({ ok: true, id, status, rollout_percent: rollout });
}

export async function adminFotaUpload(
  env: Env,
  identity: AdminIdentity,
  request: Request,
  id: string,
): Promise<Response> {
  requireAdminRole(identity, "admin");
  if (!env.ARCHIVE) throw new ApiError(503, "ARCHIVE_UNAVAILABLE");
  const row = await env.DB.prepare("SELECT * FROM fota_releases WHERE id = ?1").bind(id).first<Record<string, unknown>>();
  if (!row) throw new ApiError(404, "NOT_FOUND");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.byteLength || bytes.byteLength > 8 * 1024 * 1024) throw new ApiError(400, "INVALID_REQUEST", "升级包大小必须在 1 字节到 8 MB 之间");
  const sha256 = await sha256Hex(bytes);

  const key = `fota/${id}/${String(row.version)}.bin`;
  await env.ARCHIVE.put(key, bytes, { httpMetadata: { contentType: "application/octet-stream" } });
  await env.DB.prepare("UPDATE fota_releases SET object_key = ?2, sha256 = ?3, size = ?4 WHERE id = ?1")
    .bind(id, key, sha256, bytes.byteLength).run();
  await audit(env, identity.principal, "fota.upload", { id, bytes: bytes.byteLength, sha256 }, null, null);
  return json({ ok: true, id, sha256, size: bytes.byteLength, object_key: key });
}

export async function adminDeviceSession(
  env: Env,
  identity: AdminIdentity,
  deviceId: string,
): Promise<Response> {
  await requireAdminDevice(env, identity, deviceId);
  const presence = await devicePresence(env, deviceId);
  return json(presence);
}

export async function adminDeviceCollectList(
  env: Env,
  identity: AdminIdentity,
  deviceId: string,
): Promise<Response> {
  await requireAdminDevice(env, identity, deviceId);
  const rows = await dbAll<Record<string, unknown>>(
    env.DB.prepare("SELECT * FROM device_collect_requests WHERE device_id = ?1 ORDER BY requested_at DESC LIMIT 20").bind(deviceId),
  );
  return json({ items: rows });
}

export async function adminNotificationsTick(env: Env): Promise<void> {
  await deliverDueNotifications(env);
}

async function requireAdminDevice(
  env: Env,
  identity: AdminIdentity,
  deviceId: string,
  role: "viewer" | "operator" | "admin" = "viewer",
): Promise<DeviceRow> {
  const device = await getDevice(env, deviceId);
  if (!device) throw new ApiError(404, "DEVICE_NOT_FOUND");
  if (!adminCanGroup(identity, device.group_id, role)) throw new ApiError(403, "FORBIDDEN");
  return device;
}

async function sha256(value: string): Promise<string> {
  return sha256Hex(value);
}

function placeholders(values: unknown[]): string {
  return values.map(() => "?").join(",");
}

function encodeCursor(ts: number, id: string): string {
  return base64UrlEncode(JSON.stringify({ ts, id }));
}

function decodeCursor(cursor: string): { ts: number; id: string } | null {
  const text = base64UrlDecode(cursor);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as { ts?: unknown; id?: unknown };
    if (typeof parsed.ts === "number" && typeof parsed.id === "string") return { ts: parsed.ts, id: parsed.id };
  } catch {
    // ignore
  }
  return null;
}
