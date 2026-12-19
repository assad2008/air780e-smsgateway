import type { AdminIdentity, DeviceIdentity, Env, GroupRef, Role } from "./types";
import {
  ApiError,
  base64ToBytes,
  bytesToBase64,
  base64UrlEncode,
  base64UrlToBytes,
  getClientIp,
  hmacSha256Hex,
  nowSec,
  readRawBody,
  safeEqualSecret,
  sha256Hex,
  timingSafeEqualStrings,
} from "./util";
import { dbAll, dbFirst, getGroupGrants } from "./db";
import { decryptJson } from "./crypto";

const ROLE_ORDER: Record<Role, number> = { viewer: 1, operator: 2, admin: 3 };

export function roleAtLeast(role: Role, required: Role): boolean {
  return ROLE_ORDER[role] >= ROLE_ORDER[required];
}

export async function authenticateDevice(
  request: Request,
  env: Env,
  rawBody?: Uint8Array,
): Promise<DeviceIdentity> {
  const token = request.headers.get("X-Device-Token")
    || (request.headers.get("Authorization")?.startsWith("Bearer ")
      ? request.headers.get("Authorization")!.slice(7)
      : "");
  if (!token || token.length > 256) throw new ApiError(401, "AUTH_REQUIRED");
  const tokenHash = await sha256Hex(token);
  const row = await dbFirst<{
    token_hash: string;
    device_id: string;
    device_name: string;
    group_id: string;
    active: number;
    hmac_required: number;
    hmac_secret_enc: string | null;
  }>(
    env.DB.prepare(
      `SELECT c.token_hash, c.device_id, c.hmac_required, c.hmac_secret_enc,
              d.name AS device_name, d.group_id, d.active
       FROM device_credentials c JOIN devices d ON d.id = c.device_id
       WHERE c.token_hash = ?1 AND c.revoked_at IS NULL`,
    ).bind(tokenHash),
  );
  if (!row) throw new ApiError(401, "INVALID_TOKEN");
  if (!row.active) throw new ApiError(403, "FORBIDDEN", "设备已禁用");

  const claimedDeviceId = request.headers.get("X-Device-Id");
  if (claimedDeviceId && !deviceIdHeaderMatches(claimedDeviceId, row.device_id)) {
    throw new ApiError(403, "FORBIDDEN");
  }

  const identity: DeviceIdentity = {
    deviceId: row.device_id,
    deviceName: row.device_name,
    groupId: row.group_id,
    active: !!row.active,
    hmacRequired: !!row.hmac_required,
    hmacSecretEnc: row.hmac_secret_enc,
    tokenHash,
  };

  if (identity.hmacRequired) {
    const body = rawBody ?? await readRawBody(request, 262144);
    await verifyDeviceHmac(request, env, identity, body);
  }
  return identity;
}

// LuatOS 的 WebSocket 客户端会对请求头值做 URL 编码（例如 air780e-001 -> air780e%2D001）。
// 设备身份仍以令牌为准，这里只兼容与真实设备 ID 完全等价的百分号编码，其余不匹配继续拒绝。
function deviceIdHeaderMatches(claimed: string, actual: string): boolean {
  if (claimed === actual) return true;
  if (!claimed.includes("%")) return false;
  try {
    return decodeURIComponent(claimed) === actual;
  } catch {
    return false;
  }
}

async function verifyDeviceHmac(
  request: Request,
  env: Env,
  identity: DeviceIdentity,
  rawBody: Uint8Array,
): Promise<void> {
  if (!identity.hmacSecretEnc) throw new ApiError(401, "INVALID_TOKEN");
  const timestamp = request.headers.get("X-Timestamp") || "";
  const nonce = request.headers.get("X-Nonce") || "";
  const signature = request.headers.get("X-Signature") || "";
  if (!/^\d{10}$/.test(timestamp) || nonce.length < 8 || nonce.length > 128 || !/^[0-9a-fA-F]{64}$/.test(signature)) {
    throw new ApiError(401, "INVALID_TOKEN");
  }
  const now = nowSec();
  if (Math.abs(now - Number(timestamp)) > 300) throw new ApiError(401, "INVALID_TOKEN");
  const url = new URL(request.url);
  const bodyHash = await sha256Hex(rawBody);
  const canonical = `${request.method.toUpperCase()}\n${url.pathname}\n${timestamp}\n${nonce}\n${bodyHash}`;
  const secret = await decryptJson<string>(env, identity.hmacSecretEnc);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical));
  const expectedHex = Array.from(new Uint8Array(expected), (b) => b.toString(16).padStart(2, "0")).join("");
  if (!timingSafeEqualStrings(signature.toLowerCase(), expectedHex)) throw new ApiError(401, "INVALID_TOKEN");

  const expires = now + 600;
  try {
    await env.DB.prepare(
      "INSERT INTO request_nonces (device_id, nonce, expires_at) VALUES (?1, ?2, ?3)",
    ).bind(identity.deviceId, nonce, expires).run();
  } catch {
    throw new ApiError(401, "INVALID_TOKEN");
  }
}

export interface BusinessIdentity {
  principal: string;
  auth: "token";
  groups: GroupRef[];
}

export async function authenticateBusiness(request: Request, env: Env): Promise<BusinessIdentity> {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) throw new ApiError(401, "AUTH_REQUIRED");
  const token = auth.slice(7);
  const configured = !!env.SMS_API_TOKEN || !!env.SMS_API_TOKEN_NEXT;
  if (!configured) throw new ApiError(503, "NOT_CONFIGURED", "SMS_API_TOKEN 未配置");
  if (!safeEqualSecret(token, env.SMS_API_TOKEN) && !safeEqualSecret(token, env.SMS_API_TOKEN_NEXT)) {
    throw new ApiError(401, "INVALID_TOKEN");
  }
  const principal = env.SMS_PRINCIPAL || "owner";
  const grants = await dbAll<{ group_id: string; role: Role; name: string }>(
    env.DB.prepare(
      `SELECT g.group_id, g.role, d.name FROM group_grants g
       JOIN device_groups d ON d.id = g.group_id WHERE g.principal = ?1`,
    ).bind(principal),
  );
  return {
    principal,
    auth: "token",
    groups: grants.map((g) => ({ id: g.group_id, name: g.name, role: g.role })),
  };
}

export async function pickBusinessDevice(
  env: Env,
  identity: BusinessIdentity,
  requestedDeviceId: string | null,
): Promise<{ id: string; name: string; group_id: string }> {
  const allowed = new Set(
    identity.groups.filter((g) => roleAtLeast(g.role, "operator")).map((g) => g.id),
  );
  if (!allowed.size) throw new ApiError(403, "FORBIDDEN", "业务身份没有可用设备组");
  if (requestedDeviceId) {
    const device = await dbFirst<{ id: string; name: string; group_id: string; active: number }>(
      env.DB.prepare("SELECT id, name, group_id, active FROM devices WHERE id = ?1").bind(requestedDeviceId),
    );
    if (!device) throw new ApiError(400, "DEVICE_NOT_FOUND");
    if (!device.active) throw new ApiError(400, "DEVICE_NOT_FOUND");
    if (!allowed.has(device.group_id)) throw new ApiError(403, "FORBIDDEN", "无权使用该设备");
    return { id: device.id, name: device.name, group_id: device.group_id };
  }
  const devices = await dbAll<{ id: string; name: string; group_id: string }>(
    env.DB.prepare(
      `SELECT id, name, group_id FROM devices WHERE active = 1 AND group_id IN (${[...allowed].map(() => "?").join(",")}) ORDER BY created_at`,
    ).bind(...allowed),
  );
  if (devices.length === 1) return devices[0]!;
  if (devices.length === 0) throw new ApiError(400, "DEVICE_NOT_FOUND", "没有可用的发送设备");
  throw new ApiError(400, "NO_DEVICE", "存在多台可用设备，必须指定 device_id");
}

export const SESSION_COOKIE = "airsms_session";

export async function authenticateAdmin(request: Request, env: Env): Promise<AdminIdentity> {
  const sessionToken = cookie(request, SESSION_COOKIE);
  if (sessionToken && env.SESSION_SECRET) {
    const username = await verifySessionToken(env, sessionToken);
    if (username) return localAdminIdentity(env, username);
  }

  // 配置了后台账密后，访问管理 API 必须先建立后台会话。
  if (env.ADMIN_PASSWORD_HASH) throw new ApiError(401, "LOGIN_REQUIRED");

  const accessToken = request.headers.get("Cf-Access-Jwt-Assertion") || cookie(request, "CF_Authorization");
  if (accessToken && env.ACCESS_AUD && env.ACCESS_TEAM_DOMAIN) {
    return verifyAccess(request, env, accessToken);
  }

  const adminToken = request.headers.get("X-Admin-Token")
    || (request.headers.get("Authorization")?.startsWith("Bearer ")
      ? request.headers.get("Authorization")!.slice(7)
      : "")
    || cookie(request, "airsms_admin_token");
  if (adminToken && safeEqualSecret(adminToken, env.ADMIN_TOKEN)) {
    return localAdminIdentity(env, "local-admin");
  }
  if (!env.ADMIN_TOKEN && !env.ACCESS_AUD) throw new ApiError(503, "NOT_CONFIGURED", "未配置管理凭证");
  throw new ApiError(401, "AUTH_REQUIRED");
}

async function localAdminIdentity(env: Env, username: string): Promise<AdminIdentity> {
  const groups = await allGroups(env);
  return {
    principal: username,
    role: "admin",
    groups: groups.map((g) => ({ ...g, role: "admin" as Role })),
    auth: "token",
  };
}

export function adminPasswordConfigured(env: Env): boolean {
  return !!env.ADMIN_PASSWORD_HASH;
}

export async function verifyAdminPassword(env: Env, username: string, password: string): Promise<boolean> {
  if (!env.ADMIN_PASSWORD_HASH || !env.SESSION_SECRET) return false;
  const expectedUser = env.ADMIN_USERNAME || "admin";
  if (!timingSafeEqualStrings(username, expectedUser)) return false;
  const parts = env.ADMIN_PASSWORD_HASH.split("$");

  // 免费版 Worker 只有 10ms CPU。后台密码是随机长密码且外层还有 Access，
  // 因此默认使用加盐 SHA-256；仍兼容已有的 PBKDF2 格式。
  if (parts.length === 3 && parts[0] === "sha256") {
    try {
      const salt = base64ToBytes(parts[1]!);
      const pass = new TextEncoder().encode(password);
      const data = new Uint8Array(salt.byteLength + pass.byteLength);
      data.set(salt, 0);
      data.set(pass, salt.byteLength);
      const digest = await crypto.subtle.digest("SHA-256", data as unknown as BufferSource);
      return timingSafeEqualStrings(bytesToBase64(new Uint8Array(digest)), parts[2]!);
    } catch {
      return false;
    }
  }

  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = Number(parts[1]);
  if (!Number.isSafeInteger(iterations) || iterations < 10000 || iterations > 2000000) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password) as unknown as BufferSource,
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: base64ToBytes(parts[2]!) as unknown as BufferSource,
        iterations,
        hash: "SHA-256",
      },
      key,
      256,
    );
    const actual = bytesToBase64(new Uint8Array(bits));
    return timingSafeEqualStrings(actual, parts[3]!);
  } catch {
    return false;
  }
}

export async function createSessionToken(env: Env, username: string): Promise<string> {
  if (!env.SESSION_SECRET) throw new ApiError(503, "NOT_CONFIGURED", "SESSION_SECRET 未配置");
  const now = nowSec();
  const payload = base64UrlEncode(JSON.stringify({ sub: username, iat: now, exp: now + 12 * 3600 }));
  const signature = await hmacSha256Hex(payload, env.SESSION_SECRET);
  return `${payload}.${signature}`;
}

export async function verifySessionToken(env: Env, token: string): Promise<string | null> {
  if (!env.SESSION_SECRET || token.length > 4096) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return null;
  const expected = await hmacSha256Hex(payload, env.SESSION_SECRET);
  if (!timingSafeEqualStrings(signature.toLowerCase(), expected)) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payload))) as { sub?: unknown; exp?: unknown };
    if (typeof claims.sub !== "string" || typeof claims.exp !== "number" || claims.exp <= nowSec()) return null;
    const expectedUser = env.ADMIN_USERNAME || "admin";
    return claims.sub === expectedUser ? claims.sub : null;
  } catch {
    return null;
  }
}

export function requireAdminRole(identity: AdminIdentity, role: Role): void {
  if (!roleAtLeast(identity.role, role)) throw new ApiError(403, "FORBIDDEN");
}

export function adminCanGroup(identity: AdminIdentity, groupId: string, role: Role = "viewer"): boolean {
  if (identity.role === "admin" && identity.auth === "token") return true;
  const grant = identity.groups.find((g) => g.id === groupId);
  return !!grant && roleAtLeast(grant.role, role);
}

export function adminGroupIds(identity: AdminIdentity): string[] {
  if (identity.role === "admin" && identity.auth === "token") return identity.groups.map((g) => g.id);
  return identity.groups.map((g) => g.id);
}

export async function allGroups(env: Env): Promise<Array<{ id: string; name: string }>> {
  return dbAll<{ id: string; name: string }>(env.DB.prepare("SELECT id, name FROM device_groups ORDER BY name"));
}

export function cookie(request: Request, name: string): string {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return "";
}

interface AccessClaims {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  iat?: number;
  email?: string;
  sub?: string;
}

let jwksCache: { issuer: string; until: number; keys: JsonWebKey[] } = { issuer: "", until: 0, keys: [] };

async function verifyAccess(request: Request, env: Env, token: string): Promise<AdminIdentity> {
  const team = (env.ACCESS_TEAM_DOMAIN || "").trim().replace(/\/+$/, "");
  const aud = env.ACCESS_AUD || "";
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !aud) {
    throw new ApiError(503, "NOT_CONFIGURED", "ACCESS_TEAM_DOMAIN 或 ACCESS_AUD 未配置");
  }
  if (token.length > 16000) throw new ApiError(401, "INVALID_TOKEN");
  try {
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("jwt");
    const head = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0]!))) as { alg?: string; kid?: string };
    const claims = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1]!))) as AccessClaims;
    const now = nowSec();
    if (head.alg !== "RS256" || !head.kid) throw new Error("alg");
    if (claims.iss !== team) throw new Error("iss");
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(aud)) throw new Error("aud");
    if (!Number.isFinite(claims.exp) || (claims.exp as number) <= now) throw new Error("exp");
    if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 5)) throw new Error("nbf");
    if (typeof claims.email !== "string" || !claims.email.includes("@")) throw new Error("email");

    if (jwksCache.issuer !== team || jwksCache.until < now) {
      const res = await fetch(`${team}/cdn-cgi/access/certs`, { redirect: "manual" });
      if (!res.ok) throw new Error("jwks");
      const data = await res.json() as { keys?: JsonWebKey[] };
      jwksCache = { issuer: team, until: now + 300, keys: data.keys || [] };
    }
    const jwk = jwksCache.keys.find((k) => (k as { kid?: string }).kid === head.kid && k.kty === "RSA");
    if (!jwk) throw new Error("kid");
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64UrlToBytes(parts[2]!) as unknown as BufferSource,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`) as unknown as BufferSource,
    );
    if (!valid) throw new Error("sig");

    const email = claims.email.toLowerCase();
    const adminEmails = (env.ADMIN_EMAILS || "")
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
    const groups = await allGroups(env);
    if (adminEmails.includes(email)) {
      return {
        principal: email,
        role: "admin",
        groups: groups.map((g) => ({ ...g, role: "admin" as Role })),
        auth: "access",
        email,
      };
    }
    const grants = await getGroupGrants(env, email);
    if (!grants.length) throw new ApiError(403, "FORBIDDEN", "该身份没有设备组授权");
    const role = grants.reduce<Role>((max, g) => (ROLE_ORDER[g.role] > ROLE_ORDER[max] ? g.role : max), "viewer");
    return {
      principal: email,
      role,
      groups: grants.map((g) => ({ id: g.group_id, name: g.name, role: g.role })),
      auth: "access",
      email,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(401, "INVALID_TOKEN");
  }
}

export function clientIp(request: Request): string {
  return getClientIp(request);
}
