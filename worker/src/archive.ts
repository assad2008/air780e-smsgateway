import type { AdminIdentity, Env } from "./types";
import { adminCanGroup } from "./auth";
import { audit, dbAll, dbFirst, getDevice } from "./db";
import { ApiError, isoDay, nowSec, randomHex, sha256Hex, stringify } from "./util";
import { truncate } from "./util";

export type ArchiveKind = "sms_messages" | "status_samples" | "audit_logs";
const KINDS: ArchiveKind[] = ["sms_messages", "status_samples", "audit_logs"];

export async function previewArchive(
  env: Env,
  identity: AdminIdentity,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const query = parseArchiveQuery(env, identity, body);
  const count = await countRows(env, query);
  return { kind: query.kind, device_id: query.deviceId, from_ts: query.from, to_ts: query.to, count };
}

export async function createArchive(
  env: Env,
  identity: AdminIdentity,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!env.ARCHIVE) throw new ApiError(503, "ARCHIVE_UNAVAILABLE");
  const query = parseArchiveQuery(env, identity, body);
  const limit = Math.max(100, Math.min(20000, Number(body.limit) || 5000));
  const rows = await fetchRows(env, query, limit + 1);
  if (!rows.length) throw new ApiError(400, "ARCHIVE_EMPTY");
  if (rows.length > limit) throw new ApiError(413, "ARCHIVE_TOO_LARGE", { limit });
  const ndjson = rows.map((row) => stringify(row)).join("\n") + "\n";
  const compressed = await gzip(new TextEncoder().encode(ndjson));
  const sha256 = await sha256Hex(compressed);
  const id = `arc_${randomHex(10)}`;
  const dayFrom = isoDay(query.from);
  const dayTo = isoDay(query.to);
  const objectKey = `archive/${query.kind}/${query.deviceId || "all"}/${dayFrom}_${dayTo}_${id}.ndjson.gz`;
  await env.ARCHIVE.put(objectKey, compressed, {
    httpMetadata: { contentType: "application/gzip" },
    customMetadata: {
      kind: query.kind,
      device_id: query.deviceId || "",
      from_ts: String(query.from),
      to_ts: String(query.to),
      sha256,
      rows: String(rows.length),
    },
  });
  const head = await env.ARCHIVE.head(objectKey);
  if (!head || head.size !== compressed.byteLength) {
    throw new ApiError(500, "ARCHIVE_UNAVAILABLE", "归档对象写入后校验失败");
  }
  const now = nowSec();
  await env.DB.prepare(
    `INSERT INTO archive_index
      (id, device_id, kind, object_key, from_ts, to_ts, row_count, sha256, bytes, state, created_by, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'stored', ?10, ?11)`,
  ).bind(
    id,
    query.deviceId,
    query.kind,
    objectKey,
    query.from,
    query.to,
    rows.length,
    sha256,
    compressed.byteLength,
    identity.principal,
    now,
  ).run();

  let hotDeleted = false;
  if (body.delete_hot === true) {
    const ids = rows.map((row) => row.id).filter((v) => v !== undefined && v !== null);
    await deleteRowsById(env, query.kind, ids);
    await env.DB.prepare("UPDATE archive_index SET hot_deleted_at = ?2 WHERE id = ?1").bind(id, now).run();
    hotDeleted = true;
  }

  await audit(env, identity.principal, "archive.create", {
    id,
    kind: query.kind,
    device_id: query.deviceId,
    rows: rows.length,
    bytes: compressed.byteLength,
    delete_hot: hotDeleted,
  }, query.deviceId, null);

  return {
    id,
    kind: query.kind,
    device_id: query.deviceId,
    from_ts: query.from,
    to_ts: query.to,
    row_count: rows.length,
    bytes: compressed.byteLength,
    sha256,
    hot_deleted: hotDeleted,
  };
}

export async function listArchives(
  env: Env,
  identity: AdminIdentity,
  url: URL,
): Promise<Record<string, unknown>> {
  const groupIds = identity.groups.map((g) => g.id);
  if (!groupIds.length) return { items: [], total: 0 };
  const clauses = ["(a.device_id IS NULL OR d.group_id IN (" + groupIds.map(() => "?").join(",") + "))"];
  const params: unknown[] = [...groupIds];
  const deviceId = url.searchParams.get("device_id");
  if (deviceId) {
    clauses.push("a.device_id = ?");
    params.push(deviceId);
  }
  const kind = url.searchParams.get("kind");
  if (kind && KINDS.includes(kind as ArchiveKind)) {
    clauses.push("a.kind = ?");
    params.push(kind);
  }
  const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 20));
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  const where = clauses.join(" AND ");
  const rows = await dbAll<Record<string, unknown>>(
    env.DB.prepare(
      `SELECT a.*, d.name AS device_name FROM archive_index a
       LEFT JOIN devices d ON d.id = a.device_id
       WHERE ${where} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
    ).bind(...params, limit, offset),
  );
  const total = await dbFirst<{ c: number }>(
    env.DB.prepare(
      `SELECT COUNT(*) AS c FROM archive_index a LEFT JOIN devices d ON d.id = a.device_id WHERE ${where}`,
    ).bind(...params),
  );
  return { items: rows, total: total?.c || 0 };
}

export async function downloadArchive(
  env: Env,
  identity: AdminIdentity,
  id: string,
): Promise<Response> {
  if (!env.ARCHIVE) throw new ApiError(503, "ARCHIVE_UNAVAILABLE");
  const row = await dbFirst<{ object_key: string; device_id: string | null; row_count: number; sha256: string }>(
    env.DB.prepare("SELECT object_key, device_id, row_count, sha256 FROM archive_index WHERE id = ?1").bind(id),
  );
  if (!row) throw new ApiError(404, "NOT_FOUND");
  if (row.device_id) {
    const device = await getDevice(env, row.device_id);
    if (!device || !adminCanGroup(identity, device.group_id)) throw new ApiError(403, "FORBIDDEN");
  }
  const object = await env.ARCHIVE.get(row.object_key);
  if (!object) throw new ApiError(404, "NOT_FOUND");
  return new Response(object.body, {
    headers: {
      "Content-Type": "application/gzip",
      "Content-Disposition": `attachment; filename="${id}.ndjson.gz"`,
      "Cache-Control": "no-store",
      "X-Archive-Sha256": row.sha256,
    },
  });
}

export async function deleteArchive(env: Env, identity: AdminIdentity, id: string): Promise<Record<string, unknown>> {
  if (!env.ARCHIVE) throw new ApiError(503, "ARCHIVE_UNAVAILABLE");
  const row = await dbFirst<{ object_key: string; device_id: string | null }>(
    env.DB.prepare("SELECT object_key, device_id FROM archive_index WHERE id = ?1").bind(id),
  );
  if (!row) throw new ApiError(404, "NOT_FOUND");
  if (row.device_id) {
    const device = await getDevice(env, row.device_id);
    if (!device || !adminCanGroup(identity, device.group_id, "admin")) throw new ApiError(403, "FORBIDDEN");
  }
  await env.ARCHIVE.delete(row.object_key);
  await env.DB.prepare("DELETE FROM archive_index WHERE id = ?1").bind(id).run();
  await audit(env, identity.principal, "archive.delete", { id }, row.device_id, null);
  return { ok: true };
}

interface ArchiveQuery {
  kind: ArchiveKind;
  deviceId: string | null;
  from: number;
  to: number;
  allowedGroups: string[];
}

function parseArchiveQuery(env: Env, identity: AdminIdentity, body: Record<string, unknown>): ArchiveQuery {
  const kind = body.kind;
  if (typeof kind !== "string" || !KINDS.includes(kind as ArchiveKind)) {
    throw new ApiError(400, "INVALID_REQUEST", "kind 必须是 sms_messages / status_samples / audit_logs");
  }
  const from = Number(body.from_ts);
  const to = Number(body.to_ts);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from <= 0 || to <= from) {
    throw new ApiError(400, "INVALID_REQUEST", "from_ts / to_ts 无效");
  }
  if (to - from > 90 * 86400) throw new ApiError(400, "INVALID_REQUEST", "单次归档范围不能超过 90 天");
  const deviceId = typeof body.device_id === "string" && body.device_id ? body.device_id : null;
  if (deviceId) {
    // 设备校验在调用方执行；此处只记录。
  }
  return {
    kind: kind as ArchiveKind,
    deviceId,
    from,
    to,
    allowedGroups: identity.groups.map((g) => g.id),
  };
}

async function countRows(env: Env, query: ArchiveQuery): Promise<number> {
  const { sql, params } = buildQuery(query, "COUNT(*) AS c", "", 1);
  const row = await dbFirst<{ c: number }>(env.DB.prepare(sql).bind(...params));
  return row?.c || 0;
}

async function fetchRows(env: Env, query: ArchiveQuery, limit: number): Promise<Array<Record<string, unknown>>> {
  const { sql, params } = buildQuery(query, "*", "ORDER BY id ASC LIMIT ?", limit);
  const stmt = env.DB.prepare(sql).bind(...params, limit);
  return dbAll<Record<string, unknown>>(stmt);
}

function buildQuery(query: ArchiveQuery, fields: string, suffix: string, _unused: number): { sql: string; params: unknown[] } {
  const timeCol = query.kind === "sms_messages" ? "created_at" : query.kind === "status_samples" ? "received_at" : "ts";
  const clauses = [`${timeCol} >= ?`, `${timeCol} < ?`];
  const params: unknown[] = [query.from, query.to];
  if (query.deviceId) {
    clauses.push("device_id = ?");
    params.push(query.deviceId);
  } else if (query.allowedGroups.length) {
    clauses.push(`device_id IN (SELECT id FROM devices WHERE group_id IN (${query.allowedGroups.map(() => "?").join(",")}))`);
    params.push(...query.allowedGroups);
  }
  const sql = `SELECT ${fields} FROM ${query.kind} WHERE ${clauses.join(" AND ")} ${suffix}`;
  return { sql, params };
}

async function deleteRowsById(env: Env, kind: ArchiveKind, ids: unknown[]): Promise<void> {
  if (!ids.length) return;
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    await env.DB.prepare(
      `DELETE FROM ${kind} WHERE id IN (${chunk.map(() => "?").join(",")})`,
    ).bind(...chunk).run();
  }
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function archiveSummary(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    size_label: `${Math.round((Number(row.bytes) || 0) / 1024)} KB`,
    created_label: row.created_at ? new Date(Number(row.created_at) * 1000).toISOString() : "",
    error: row.error ? truncate(String(row.error), 200) : null,
  };
}
