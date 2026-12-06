ALTER TABLE sms_tasks ADD COLUMN claim_request_id TEXT;
CREATE UNIQUE INDEX idx_tasks_claim_request
  ON sms_tasks(device_id, claim_request_id) WHERE claim_request_id IS NOT NULL;
