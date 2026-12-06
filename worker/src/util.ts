export class ApiError extends Error {
  status: number;
  code: string;
  detail?: unknown;

  constructor(status: number, code: string, detail?: unknown) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export function text(body: string, status = 200, contentType = "text/plain; charset=utf-8", extraHeaders: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) {
    return json(
      {
        error: {
          code: err.code,
          message: errorMessage(err.code),
          ...(err.detail === undefined ? {} : { detail: err.detail }),
        },
      },
      err.status,
      err.status === 429 ? { "Retry-After": "60" } : {},
    );
  }
  console.error("unhandled", err);
  return json({ error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } }, 500);
}

const ERROR_MESSAGES: Record<string, string> = {
  AUTH_REQUIRED: "缺少凭证",
  LOGIN_REQUIRED: "请先登录管理后台",
  LOGIN_FAILED: "用户名或密码错误",
  INVALID_TOKEN: "凭证无效",
  FORBIDDEN: "无权执行此操作",
  NOT_FOUND: "资源不存在",
  METHOD_NOT_ALLOWED: "请求方法不允许",
  INVALID_JSON: "请求体不是有效 JSON",
  BODY_TOO_LARGE: "请求体过大",
  INVALID_REQUEST: "请求参数不正确",
  INVALID_PHONE: "接收号码格式不正确",
  INVALID_CONTENT: "短信正文为空或包含不支持的字符",
  CONTENT_TOO_LONG: "短信正文超出当前已验证上限",
  CONTENT_UNICODE_DISABLED: "当前配置不允许发送中文或 Unicode 短信",
  INVALID_IDEMPOTENCY_KEY: "缺少或无效的 idempotency_key",
  IDEMPOTENCY_CONFLICT: "同一幂等键对应了不同的发送内容",
  DEVICE_NOT_FOUND: "设备不存在或已禁用",
  DEVICE_OFFLINE: "设备当前不在线",
  NO_DEVICE: "无法确定目标设备",
  NO_CALLBACK: "没有可用的回调地址",
  CALLBACK_NOT_ALLOWED: "回调地址未登记或不被允许",
  RATE_LIMITED: "发送过于频繁",
  QUEUE_FULL: "发送任务积压过多",
  TASK_NOT_FOUND: "任务不存在",
  TASK_CONFLICT: "任务状态或租约不匹配",
  LEASE_EXPIRED: "租约已过期",
  INVALID_STATUS: "结果状态无效",
  SETTINGS_INVALID: "配置值不在允许范围",
  SETTINGS_CONFLICT: "配置已被其他管理员更新",
  CONTENT_CONFLICT: "同一消息 ID 对应了不同内容",
  ARCHIVE_UNAVAILABLE: "归档存储未配置",
  ARCHIVE_EMPTY: "指定范围内没有可归档记录",
  ARCHIVE_TOO_LARGE: "单次归档记录过多，请缩小时间范围",
  NOT_CONFIGURED: "服务尚未完成配置",
};

export function errorMessage(code: string): string {
  return ERROR_MESSAGES[code] || code;
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function randomHex(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomId(prefix: string, bytes = 12): string {
  return `${prefix}${randomHex(bytes)}`;
}

function toBytes(value: string | ArrayBuffer | Uint8Array): Uint8Array {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  return new Uint8Array(value);
}

function bufferSource(value: Uint8Array): BufferSource {
  return value as unknown as BufferSource;
}

export async function sha256Hex(value: string | ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bufferSource(toBytes(value)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Base64(value: string | ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bufferSource(toBytes(value)));
  return bytesToBase64(new Uint8Array(digest));
}

export async function hmacSha256Hex(message: string | Uint8Array, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    bufferSource(new TextEncoder().encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const data = typeof message === "string" ? new TextEncoder().encode(message) : message;
  const sig = await crypto.subtle.sign("HMAC", key, bufferSource(data));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacSha256Base64(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    bufferSource(new TextEncoder().encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, bufferSource(new TextEncoder().encode(message)));
  return bytesToBase64(new Uint8Array(sig));
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function readRawBody(request: Request, maxBytes = 131072): Promise<Uint8Array> {
  const declared = request.headers.get("content-length");
  if (declared && Number(declared) > maxBytes) throw new ApiError(413, "BODY_TOO_LARGE");
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(413, "BODY_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function readJsonBody(request: Request, maxBytes = 131072): Promise<Record<string, unknown>> {
  return parseJsonBytes(await readRawBody(request, maxBytes));
}

export function parseJsonBytes(raw: Uint8Array): Record<string, unknown> {
  if (!raw.byteLength) throw new ApiError(400, "INVALID_JSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new ApiError(400, "INVALID_JSON");
  }
  if (!isPlainObject(parsed)) throw new ApiError(400, "INVALID_JSON");
  return parsed;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown, max = 1000): string | null {
  if (typeof value !== "string") return null;
  if (value.length > max) return null;
  return value;
}

export function asInt(value: unknown, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const n = Math.trunc(value);
    return n >= min && n <= max ? n : null;
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
  }
  return null;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function base64UrlEncode(value: string): string {
  return bytesToBase64(new TextEncoder().encode(value))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
  return base64ToBytes(padded);
}

export function base64UrlDecode(value: string): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(base64UrlToBytes(value));
  } catch {
    return null;
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function base64ToBytes(value: string): Uint8Array {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function normalizePhone(input: string): string | null {
  const raw = input.trim();
  if (!raw || raw.length > 40) return null;
  let value = raw.replace(/[\s().-]/g, "");
  if (value.startsWith("00")) value = `+${value.slice(2)}`;
  const plus = value.startsWith("+");
  const digits = plus ? value.slice(1) : value;
  if (!/^\d{5,20}$/.test(digits)) return null;
  if (!plus) {
    if (/^1\d{10}$/.test(digits)) return `+86${digits}`;
    if (/^86\d{11}$/.test(digits)) return `+${digits}`;
    return digits;
  }
  return `+${digits}`;
}

export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  if (phone.length <= 7) return phone;
  return `${phone.slice(0, 4)}****${phone.slice(-4)}`;
}

export function maskIdentifier(value: string | null | undefined): string | null {
  if (!value) return null;
  const s = String(value);
  return s.length <= 4 ? s : s.slice(-4);
}

export function jsonParse<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function stringify(value: unknown): string {
  return JSON.stringify(value);
}

export function getHeader(request: Request, name: string): string {
  return request.headers.get(name) || "";
}

export function getClientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() || "";
}

export function isSecureUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (url.username || url.password || url.hash) return false;
    if (url.port && url.port !== "443") return false;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    if (host === "::1" || host === "[::1]") return false;
    if (host.includes(":") && (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd"))) return false;
    return true;
  } catch {
    return false;
  }
}

export function isoDay(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

export function startOfUtcDay(ts = nowSec()): number {
  return Math.floor(ts / 86400) * 86400;
}

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] || ch));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

export function safeEqualSecret(candidate: string, expected: string | undefined): boolean {
  if (!expected) return false;
  return timingSafeEqualStrings(candidate, expected);
}
