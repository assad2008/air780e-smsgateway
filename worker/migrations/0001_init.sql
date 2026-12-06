PRAGMA foreign_keys = ON;

-- 设备分组
CREATE TABLE IF NOT EXISTS device_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  created_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO device_groups (id, name, description, created_at)
VALUES ('default', '默认分组', '首次部署自动创建', unixepoch());

-- 身份授权。principal 可以是邮箱、业务身份名或 local-admin。
CREATE TABLE IF NOT EXISTS group_grants (
  principal TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES device_groups(id),
  role TEXT NOT NULL CHECK (role IN ('viewer', 'operator', 'admin')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (principal, group_id)
);
INSERT OR IGNORE INTO group_grants (principal, group_id, role, created_at)
VALUES ('owner', 'default', 'admin', unixepoch());

-- 设备主表
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  group_id TEXT NOT NULL DEFAULT 'default' REFERENCES device_groups(id),
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  last_seen INTEGER,
  last_ingest_at INTEGER,
  last_snapshot_received_at INTEGER,
  current_boot_id TEXT,
  inventory_json TEXT,
  latest_status_json TEXT,
  online_state INTEGER NOT NULL DEFAULT 0,
  realtime_connected INTEGER NOT NULL DEFAULT 0,
  last_offline_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_devices_group ON devices(group_id, active);
CREATE INDEX IF NOT EXISTS idx_devices_last_seen ON devices(last_seen DESC);

-- 设备凭证。只保存令牌摘要；HMAC 密钥使用 CONFIG_ENC_KEY 加密后保存。
CREATE TABLE IF NOT EXISTS device_credentials (
  token_hash TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  token_hint TEXT,
  hmac_secret_enc TEXT,
  hmac_required INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_device_credentials_device ON device_credentials(device_id, revoked_at);

-- 可选 HMAC 的防重放 nonce
CREATE TABLE IF NOT EXISTS request_nonces (
  device_id TEXT NOT NULL REFERENCES devices(id),
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, nonce)
);
CREATE INDEX IF NOT EXISTS idx_request_nonces_expiry ON request_nonces(expires_at);

-- 状态采样
CREATE TABLE IF NOT EXISTS status_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL REFERENCES devices(id),
  ts INTEGER NOT NULL,
  report_id TEXT,
  boot_id TEXT,
  seq INTEGER,
  sampled_at INTEGER,
  received_at INTEGER,
  quality_json TEXT,
  csq INTEGER,
  rssi_dbm INTEGER,
  cereg INTEGER,
  operator TEXT,
  ip TEXT,
  voltage_mv INTEGER,
  uptime_s INTEGER,
  queue_depth INTEGER,
  raw_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_status_device_ts ON status_samples(device_id, ts DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_status_report ON status_samples(device_id, report_id);

-- 短信记录（入站；出站以任务表为准，列表接口会合并）
CREATE TABLE IF NOT EXISTS sms_messages (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  sender TEXT,
  recipient TEXT,
  content TEXT NOT NULL,
  encoding TEXT DEFAULT 'text',
  parts INTEGER DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'received',
  external_id TEXT,
  content_hash TEXT,
  created_at INTEGER NOT NULL,
  raw_json TEXT,
  CHECK (direction <> 'in' OR external_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_sms_device_created ON sms_messages(device_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_external
  ON sms_messages(device_id, external_id);

-- 发送任务
CREATE TABLE IF NOT EXISTS sms_tasks (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  recipient TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'leased', 'sending', 'sent', 'delivered', 'unknown', 'failed', 'canceled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  error_code TEXT,
  principal TEXT NOT NULL DEFAULT 'owner',
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  callback_url TEXT NOT NULL,
  callback_endpoint_id TEXT,
  content_bytes INTEGER NOT NULL DEFAULT 0,
  parts_estimate INTEGER NOT NULL DEFAULT 1,
  lease_id TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  accepted_at INTEGER,
  sent_at INTEGER,
  delivered_at INTEGER,
  completed_at INTEGER,
  raw_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_device_status ON sms_tasks(device_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_created ON sms_tasks(created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_idem ON sms_tasks(principal, idempotency_key);

-- 已登记的回调目标。内部测试接收器不需要登记。
CREATE TABLE IF NOT EXISTS callback_endpoints (
  id TEXT PRIMARY KEY,
  principal TEXT NOT NULL,
  url TEXT NOT NULL,
  label TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (principal, url)
);

-- 发送状态变化与回调事件同事务/同批次提交
CREATE TABLE IF NOT EXISTS callback_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL REFERENCES sms_tasks(id),
  sms_status TEXT NOT NULL CHECK (sms_status IN ('sent', 'delivered', 'failed', 'unknown', 'canceled')),
  event_ts INTEGER NOT NULL,
  payload TEXT NOT NULL,
  delivery_state TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_state IN ('pending', 'in_flight', 'delivered', 'exhausted')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  last_http_status INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (task_id, sms_status)
);
CREATE INDEX IF NOT EXISTS idx_callback_due ON callback_events(delivery_state, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_callback_task ON callback_events(task_id, sms_status);

-- 内置回调测试接收器，便于没有业务系统时验证回调签名和重试
CREATE TABLE IF NOT EXISTS callback_sink_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT,
  received_at INTEGER NOT NULL,
  signature_ok INTEGER NOT NULL,
  remote_ip TEXT,
  payload TEXT NOT NULL,
  headers_json TEXT
);

-- 配置修订：只存本作用域的非敏感覆盖
CREATE TABLE IF NOT EXISTS settings_revisions (
  scope TEXT NOT NULL CHECK (scope IN ('global', 'group', 'device')),
  scope_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  overrides_json TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_id, revision)
);

-- 设备有效配置状态
CREATE TABLE IF NOT EXISTS device_config_state (
  device_id TEXT PRIMARY KEY REFERENCES devices(id),
  desired_revision INTEGER NOT NULL DEFAULT 0,
  effective_json TEXT NOT NULL DEFAULT '{}',
  applied_revision INTEGER NOT NULL DEFAULT 0,
  last_ack_at INTEGER,
  last_error TEXT,
  updated_at INTEGER NOT NULL,
  CHECK (applied_revision BETWEEN 0 AND desired_revision)
);

-- 临时采集请求
CREATE TABLE IF NOT EXISTS device_collect_requests (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'accepted', 'completed', 'timeout', 'canceled')),
  completed_at INTEGER,
  error TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_collect_one_pending
  ON device_collect_requests(device_id) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS idx_collect_device_time ON device_collect_requests(device_id, requested_at DESC);

-- 审计日志
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT,
  actor TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts DESC);
CREATE INDEX IF NOT EXISTS idx_audit_device_ts ON audit_logs(device_id, ts DESC);

-- R2 归档索引
CREATE TABLE IF NOT EXISTS archive_index (
  id TEXT PRIMARY KEY,
  device_id TEXT,
  kind TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  from_ts INTEGER NOT NULL,
  to_ts INTEGER NOT NULL,
  row_count INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'stored'
    CHECK (state IN ('stored', 'deleting', 'deleted', 'failed')),
  created_by TEXT,
  created_at INTEGER NOT NULL,
  hot_deleted_at INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_archive_device_time
  ON archive_index(device_id, kind, from_ts, to_ts);

-- 通知渠道
CREATE TABLE IF NOT EXISTS notification_channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('telegram', 'wecom', 'dingtalk', 'email')),
  group_id TEXT NOT NULL DEFAULT '*',
  events_json TEXT NOT NULL DEFAULT '[]',
  config_enc TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notify_channels_group ON notification_channels(group_id, enabled);

-- 通知投递记录
CREATE TABLE IF NOT EXISTS notification_deliveries (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id),
  payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'in_flight', 'delivered', 'exhausted')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  last_http_status INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (event_key, channel_id)
);
CREATE INDEX IF NOT EXISTS idx_notify_due ON notification_deliveries(state, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_notify_channel_time ON notification_deliveries(channel_id, created_at DESC);

-- 按日统计，供监控页快速读取
CREATE TABLE IF NOT EXISTS daily_stats (
  day TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  received INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  delivered INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  unknown INTEGER NOT NULL DEFAULT 0,
  snapshots INTEGER NOT NULL DEFAULT 0,
  callbacks_delivered INTEGER NOT NULL DEFAULT 0,
  callbacks_failed INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, device_id)
);

-- FOTA 发布元数据（首版仅登记与分发清单）
CREATE TABLE IF NOT EXISTS fota_releases (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  hardware TEXT NOT NULL DEFAULT 'Air780E',
  source_version TEXT,
  object_key TEXT,
  sha256 TEXT,
  size INTEGER,
  channel TEXT NOT NULL DEFAULT 'test' CHECK (channel IN ('test', 'gray', 'stable')),
  rollout_percent INTEGER NOT NULL DEFAULT 0 CHECK (rollout_percent BETWEEN 0 AND 100),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'paused', 'archived')),
  notes TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_fota_status ON fota_releases(status, channel, created_at DESC);
