-- 允许 ON CONFLICT(device_id, external_id) 命中普通唯一索引。
-- SQLite 的 partial index 需要 ON CONFLICT 同时写 WHERE 条件，这里改为普通唯一索引；
-- 多个 NULL 在 SQLite 唯一索引中仍然允许。
DROP INDEX IF EXISTS idx_sms_external;
CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_external
  ON sms_messages(device_id, external_id);
