import { ApiError, isPlainObject, normalizePhone, isSecureUrl, sha256Hex, stringify } from "./util";
import { num } from "./settings";

export interface ContentLimits {
  maxAsciiBytes: number;
  maxUcs2Units: number;
  allowUnicode: boolean;
}

export interface ContentCheck {
  ok: boolean;
  code?: string;
  unicode: boolean;
  bytes: number;
  units: number;
  parts: number;
}

export function checkSmsContent(content: string, limits: ContentLimits): ContentCheck {
  const bytes = new TextEncoder().encode(content).byteLength;
  if (!content.trim()) return { ok: false, code: "INVALID_CONTENT", unicode: false, bytes, units: 0, parts: 0 };
  if (content.length > 4096) return { ok: false, code: "CONTENT_TOO_LONG", unicode: true, bytes, units: content.length, parts: 0 };
  if (typeof content.isWellFormed === "function" && !content.isWellFormed()) {
    return { ok: false, code: "INVALID_CONTENT", unicode: true, bytes, units: content.length, parts: 0 };
  }
  let unicode = false;
  for (const ch of content) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0) return { ok: false, code: "INVALID_CONTENT", unicode: false, bytes, units: 0, parts: 0 };
    if (cp < 0x20 && ch !== "\n" && ch !== "\r" && ch !== "\t") {
      return { ok: false, code: "INVALID_CONTENT", unicode: false, bytes, units: 0, parts: 0 };
    }
    if (cp > 0x7e && ch !== "\n" && ch !== "\r" && ch !== "\t") unicode = true;
  }
  const units = content.length;
  if (!unicode) {
    const parts = Math.max(1, Math.ceil(bytes / 160));
    if (bytes > limits.maxAsciiBytes) return { ok: false, code: "CONTENT_TOO_LONG", unicode, bytes, units, parts };
    return { ok: true, unicode, bytes, units, parts };
  }
  if (!limits.allowUnicode) return { ok: false, code: "CONTENT_UNICODE_DISABLED", unicode, bytes, units, parts: 0 };
  const parts = Math.max(1, Math.ceil(units / 70));
  if (units > limits.maxUcs2Units) return { ok: false, code: "CONTENT_TOO_LONG", unicode, bytes, units, parts };
  return { ok: true, unicode, bytes, units, parts };
}

export function requirePhone(value: unknown): string {
  if (typeof value !== "string") throw new ApiError(400, "INVALID_PHONE");
  const phone = normalizePhone(value);
  if (!phone) throw new ApiError(400, "INVALID_PHONE");
  return phone;
}

export function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string") throw new ApiError(400, "INVALID_IDEMPOTENCY_KEY");
  const key = value.trim();
  if (key.length < 1 || key.length > 128 || !/^[\x21-\x7e]+$/.test(key)) throw new ApiError(400, "INVALID_IDEMPOTENCY_KEY");
  return key;
}

export function requireDeviceId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(value)) {
    throw new ApiError(400, "INVALID_REQUEST", "device_id 必须为 2~64 位字母、数字、点、下划线或连字符");
  }
  return value;
}

export function cleanCallbackUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 500 || !isSecureUrl(value)) {
    throw new ApiError(400, "CALLBACK_NOT_ALLOWED");
  }
  return value;
}

export async function taskRequestHash(input: {
  deviceId: string;
  recipient: string;
  content: string;
}): Promise<string> {
  return sha256Hex(stringify([input.deviceId, input.recipient, input.content]));
}

export interface StatusEnvelope {
  deviceId: string;
  type: "status" | "status_event";
  reportId: string | null;
  bootId: string | null;
  seq: number | null;
  ts: number | null;
  clockSynced: boolean;
  replay: boolean;
  appliedConfigRevision: number | null;
  quality: Record<string, string>;
  data: Record<string, unknown>;
  raw: Record<string, unknown>;
}

const STATUS_NUMBER_KEYS = new Set([
  "csq",
  "rssi_dbm",
  "cereg",
  "voltage_mv",
  "cpu_temp_c",
  "rsrp_dbm",
  "rsrq_db",
  "snr_db",
  "uptime_s",
  "queue_depth",
  "queue_bytes",
  "overflow_count",
  "write_fail_count",
  "ws_reconnects",
  "last_sync_at",
  "sms_channel",
  "sim_reg_status",
  "tx_count",
  "send_fail_count",
  "http_fail_count",
  "battery_mv",
  "sample_ms",
]);

const STATUS_STRING_KEYS = new Set([
  "operator",
  "ip",
  "apn",
  "network_type",
  "mccmnc",
  "cell_id",
  "tac",
  "pci",
  "earfcn",
  "band",
  "last_error",
  "sms_state",
  "sim_state",
  "ws_mode",
  "task_phase",
  "task_id",
  "last_store_error",
  "current_phase",
  "reset_reason",
  "boot_id",
]);

export function validateStatusEnvelope(body: Record<string, unknown>, deviceId: string): StatusEnvelope {
  const type = body.type;
  if (type !== "status" && type !== "status_event") throw new ApiError(400, "INVALID_REQUEST");
  const rawData = body.data;
  if (!isPlainObject(rawData)) throw new ApiError(400, "INVALID_REQUEST", "data 必须是对象");
  const encoded = new TextEncoder().encode(stringify(rawData));
  if (encoded.byteLength > 65536) throw new ApiError(413, "BODY_TOO_LARGE");

  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawData)) {
    if (value === null || value === undefined) {
      data[key] = null;
      continue;
    }
    if (STATUS_NUMBER_KEYS.has(key)) {
      const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
      if (Number.isFinite(n)) data[key] = Math.trunc(n);
      else data[key] = null;
      continue;
    }
    if (STATUS_STRING_KEYS.has(key)) {
      if (typeof value === "string" && value.length <= 128) data[key] = value;
      else if (typeof value === "number") data[key] = String(value);
      else data[key] = null;
      continue;
    }
    if (key === "cell" && isPlainObject(value)) {
      const cell: Record<string, number | string | null> = {};
      for (const [ck, cv] of Object.entries(value)) {
        if (typeof cv === "number" && Number.isFinite(cv)) cell[ck] = cv;
        else if (typeof cv === "string" && cv.length <= 64) cell[ck] = cv;
      }
      data.cell = cell;
      continue;
    }
    if (typeof value === "number" && Number.isFinite(value)) data[key] = value;
    else if (typeof value === "string" && value.length <= 256) data[key] = value;
    else if (typeof value === "boolean") data[key] = value;
    else data[key] = null;
  }

  const quality: Record<string, string> = {};
  if (isPlainObject(body.quality)) {
    for (const [key, value] of Object.entries(body.quality)) {
      if (typeof value === "string" && value.length <= 64) quality[key] = value;
    }
  }

  const tsRaw = body.ts;
  let ts: number | null = null;
  if (typeof tsRaw === "number" && Number.isFinite(tsRaw)) {
    const t = Math.trunc(tsRaw);
    if (t > 946684800 && t < 4102444800) ts = t;
  }
  const clockSynced = body.clock_synced === true || (body.clock_synced === undefined && ts !== null);

  const reportId = typeof body.report_id === "string" && /^[A-Za-z0-9._:-]{1,96}$/.test(body.report_id) ? body.report_id : null;
  const bootId = typeof body.boot_id === "string" && /^[A-Za-z0-9._:-]{1,64}$/.test(body.boot_id) ? body.boot_id : null;
  const seq = typeof body.seq === "number" && Number.isSafeInteger(body.seq) && body.seq >= 0 ? body.seq : null;
  const applied = typeof body.applied_config_revision === "number" && Number.isSafeInteger(body.applied_config_revision) && body.applied_config_revision >= 0
    ? body.applied_config_revision
    : null;

  return {
    deviceId,
    type,
    reportId,
    bootId,
    seq,
    ts,
    clockSynced,
    replay: body.replay === true,
    appliedConfigRevision: applied,
    quality,
    data,
    raw: body,
  };
}

export interface InventoryPayload {
  model?: string;
  hardware?: string;
  board?: string;
  pcb_version?: string;
  firmware?: string;
  luatos_version?: string;
  script_version?: string;
  protocol_version?: number;
  sim_state?: string;
  sim_slot?: number;
  iccid_last4?: string;
  imei_last4?: string;
  imsi_last4?: string;
  number_last4?: string;
  sim_home_mcc?: string;
  sim_home_mnc?: string;
  sim_home_plmn?: string;
  sim_operator?: string;
  operator?: string;
  mcc?: string;
  mnc?: string;
  capabilities?: string[];
  fields?: string[];
  boot_id?: string;
  reported_at?: number;
  [key: string]: unknown;
}

export function sanitizeInventory(input: unknown): InventoryPayload {
  if (!isPlainObject(input)) throw new ApiError(400, "INVALID_REQUEST", "inventory.data 必须是对象");
  const out: InventoryPayload = {};
  const stringKeys = [
    "model",
    "hardware",
    "board",
    "pcb_version",
    "firmware",
    "luatos_version",
    "script_version",
    "sim_state",
    "iccid_last4",
    "imei_last4",
    "imsi_last4",
    "number_last4",
    "sim_home_mcc",
    "sim_home_mnc",
    "sim_home_plmn",
    "sim_operator",
    "operator",
    "mcc",
    "mnc",
    "boot_id",
  ];
  for (const key of stringKeys) {
    const value = input[key];
    if (typeof value === "string" && value.length <= 128) out[key] = value;
  }
  for (const key of ["imei", "iccid", "imsi", "number"]) {
    const value = input[key];
    if (typeof value === "string" && value.length <= 64) {
      out[`${key}_last4`] = value.slice(-4);
    }
  }
  if (typeof input.protocol_version === "number" && Number.isSafeInteger(input.protocol_version)) out.protocol_version = input.protocol_version;
  if (typeof input.sim_slot === "number" && Number.isSafeInteger(input.sim_slot)) out.sim_slot = input.sim_slot;
  if (typeof input.reported_at === "number" && Number.isSafeInteger(input.reported_at)) out.reported_at = input.reported_at;
  if (Array.isArray(input.capabilities)) {
    out.capabilities = input.capabilities.filter((v): v is string => typeof v === "string" && v.length <= 64).slice(0, 64);
  }
  if (Array.isArray(input.fields)) {
    out.fields = input.fields.filter((v): v is string => typeof v === "string" && v.length <= 64).slice(0, 128);
  }
  const json = stringify(out);
  if (new TextEncoder().encode(json).byteLength > 16384) throw new ApiError(413, "BODY_TOO_LARGE");
  return out;
}

export interface InboundSms {
  messageId: string;
  sender: string;
  content: string;
  encoding: string;
  parts: number;
  receivedAt: number | null;
  timeSource: string;
  carrierAt: number | null;
  contentHash: string;
  raw: Record<string, unknown>;
}

export async function validateInboundSms(body: Record<string, unknown>, deviceId: string): Promise<InboundSms> {
  const data = body.data;
  if (!isPlainObject(data)) throw new ApiError(400, "INVALID_REQUEST", "data 必须是对象");
  const messageId = data.message_id;
  if (typeof messageId !== "string" || !/^[0-9a-fA-F]{32}$/.test(messageId)) {
    throw new ApiError(400, "INVALID_REQUEST", "message_id 必须是 32 位十六进制");
  }
  const sender = data.sender;
  if (typeof sender !== "string" || !sender.trim() || sender.length > 96) throw new ApiError(400, "INVALID_PHONE");
  const content = data.content;
  if (typeof content !== "string" || !content.trim() || content.length > 4096) throw new ApiError(400, "INVALID_CONTENT");
  const encoding = typeof data.encoding === "string" && data.encoding.length <= 16 ? data.encoding : "unknown";
  const parts = typeof data.parts === "number" && Number.isSafeInteger(data.parts) && data.parts >= 1 && data.parts <= 255
    ? data.parts
    : 1;
  const receivedAt = typeof data.received_at === "number" && Number.isFinite(data.received_at)
    ? Math.trunc(data.received_at)
    : null;
  if (receivedAt !== null && (receivedAt < 946684800 || receivedAt > 4102444800)) throw new ApiError(400, "INVALID_REQUEST", "received_at 超出范围");
  const timeSource = typeof data.time_source === "string" && ["unknown", "modem", "device", "ntp"].includes(data.time_source)
    ? data.time_source
    : receivedAt === null ? "unknown" : "device";
  const carrierAt = typeof data.carrier_at === "number" && Number.isFinite(data.carrier_at) ? Math.trunc(data.carrier_at) : null;
  const contentHash = await sha256Hex(stringify([deviceId, messageId, sender, content]));
  return {
    messageId: messageId.toLowerCase(),
    sender,
    content,
    encoding,
    parts,
    receivedAt,
    timeSource,
    carrierAt,
    contentHash,
    raw: body,
  };
}

export function estimateOnline(device: {
  last_seen: number | null;
  realtime_connected: number;
  latest_status_json: string | null;
}, cfg: Record<string, unknown>, now: number): { online: boolean; threshold: number } {
  const heartbeat = num(cfg.heartbeat_interval_s) || 120;
  const fallback = num(cfg.fallback_poll_s) || 60;
  const threshold = Math.max(heartbeat, fallback) * 3 + 15;
  if (!device.last_seen) return { online: false, threshold };
  return { online: now - device.last_seen <= threshold + (num(cfg.offline_grace_s) || 0), threshold };
}
