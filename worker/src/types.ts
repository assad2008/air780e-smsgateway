export interface Env {
  DB: D1Database;
  KV?: KVNamespace;
  ARCHIVE?: R2Bucket;
  DEVICE_SESSIONS: DurableObjectNamespace;

  PUBLIC_BASE_URL?: string;
  ENVIRONMENT?: string;

  SMS_API_TOKEN?: string;
  SMS_API_TOKEN_NEXT?: string;
  SMS_PRINCIPAL?: string;
  ADMIN_TOKEN?: string;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD_HASH?: string;
  SESSION_SECRET?: string;
  ADMIN_EMAILS?: string;
  ACCESS_AUD?: string;
  ACCESS_TEAM_DOMAIN?: string;

  CALLBACK_SECRET?: string;
  CONFIG_ENC_KEY?: string;
  DEFAULT_CALLBACK_URL?: string;
  CALLBACK_ALLOWLIST?: string;
  CALLBACK_TIMEOUT_MS?: string;
  CALLBACK_MAX_ATTEMPTS?: string;
  OFFLINE_GRACE_S?: string;

  RESEND_API_KEY?: string;
  NOTIFY_EMAIL_FROM?: string;
}

export type Role = "viewer" | "operator" | "admin";

export interface GroupRef {
  id: string;
  name: string;
  role: Role;
}

export interface AdminIdentity {
  principal: string;
  role: Role;
  groups: GroupRef[];
  auth: "access" | "token";
  email?: string;
}

export interface DeviceIdentity {
  deviceId: string;
  deviceName: string;
  groupId: string;
  active: boolean;
  hmacRequired: boolean;
  hmacSecretEnc: string | null;
  tokenHash: string;
}

export type TaskStatus =
  | "pending"
  | "leased"
  | "sending"
  | "sent"
  | "delivered"
  | "unknown"
  | "failed"
  | "canceled";

export interface SmsTaskRow {
  id: string;
  device_id: string;
  recipient: string;
  content: string;
  status: TaskStatus;
  attempts: number;
  last_error: string | null;
  error_code: string | null;
  principal: string;
  idempotency_key: string;
  request_hash: string;
  callback_url: string;
  callback_endpoint_id: string | null;
  content_bytes: number;
  parts_estimate: number;
  lease_id: string | null;
  lease_until: number | null;
  created_at: number;
  updated_at: number;
  accepted_at: number | null;
  sent_at: number | null;
  delivered_at: number | null;
  completed_at: number | null;
  raw_json: string | null;
}

export interface DeviceRow {
  id: string;
  name: string;
  group_id: string;
  active: number;
  notes: string | null;
  last_seen: number | null;
  last_ingest_at: number | null;
  last_snapshot_received_at: number | null;
  current_boot_id: string | null;
  inventory_json: string | null;
  latest_status_json: string | null;
  online_state: number;
  realtime_connected: number;
  last_offline_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}
