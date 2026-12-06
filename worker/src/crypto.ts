import type { Env } from "./types";
import { ApiError, base64ToBytes, bytesToBase64 } from "./util";

function keyBytes(value: string | undefined): Uint8Array | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) out[i] = parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  try {
    const bytes = base64ToBytes(trimmed);
    return bytes.byteLength === 32 ? bytes : null;
  } catch {
    return null;
  }
}

async function aesKey(env: Env): Promise<CryptoKey> {
  const bytes = keyBytes(env.CONFIG_ENC_KEY);
  if (!bytes) throw new ApiError(503, "NOT_CONFIGURED", "CONFIG_ENC_KEY 未配置或不是 32 字节");
  return crypto.subtle.importKey("raw", bytes as unknown as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptJson(env: Env, value: unknown): Promise<string> {
  const key = await aesKey(env);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as unknown as BufferSource }, key, plaintext as unknown as BufferSource);
  return `v1.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptJson<T = unknown>(env: Env, value: string): Promise<T> {
  if (!value.startsWith("v1.")) throw new ApiError(500, "NOT_CONFIGURED", "无法识别的加密配置");
  const [, ivB64, ctB64] = value.split(".");
  if (!ivB64 || !ctB64) throw new ApiError(500, "NOT_CONFIGURED", "加密配置格式错误");
  const key = await aesKey(env);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(ivB64) as unknown as BufferSource },
    key,
    base64ToBytes(ctB64) as unknown as BufferSource,
  );
  return JSON.parse(new TextDecoder().decode(plaintext)) as T;
}
