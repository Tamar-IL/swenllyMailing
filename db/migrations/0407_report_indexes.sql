-- 0407_report_indexes.sql — the reports read a stretch of days. Each number has an index that starts at that stretch.
CREATE INDEX subscribers_joined_at  ON subscribers (tenant_id, activated_at)    WHERE activated_at    IS NOT NULL AND NOT is_test;
CREATE INDEX subscribers_left_at    ON subscribers (tenant_id, unsubscribed_at) WHERE unsubscribed_at IS NOT NULL AND NOT is_test;
CREATE INDEX subscribers_bounced_at ON subscribers (tenant_id, bounced_at)      WHERE bounced_at      IS NOT NULL AND NOT is_test;
CREATE INDEX broadcasts_started     ON broadcasts  (tenant_id, started_at DESC, id DESC) WHERE started_at IS NOT NULL AND NOT is_self_test;
CREATE INDEX file_requests_granted_at ON file_requests (tenant_id, created_at) INCLUDE (requester_email) WHERE state = 'granted';
