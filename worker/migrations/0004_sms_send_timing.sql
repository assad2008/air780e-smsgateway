ALTER TABLE sms_tasks ADD COLUMN claimed_at INTEGER;
ALTER TABLE sms_tasks ADD COLUMN device_received_at INTEGER;
ALTER TABLE sms_tasks ADD COLUMN before_modem_ms INTEGER;
ALTER TABLE sms_tasks ADD COLUMN modem_wait_ms INTEGER;
