-- 0410_send_limits.sql — the provider's daily limit.
-- release: compatible
-- outbound_handoffs: one row for EVERY message a provider accepted (mailing, test, confirmation, owner notice, alert).
-- Pacing counts these: the provider counts everything, not only mailings. No address and no content.
CREATE TABLE outbound_handoffs (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,  -- NULL = platform mail
  provider  text NOT NULL,
  mailing   boolean NOT NULL,
  at        timestamptz NOT NULL
);
CREATE INDEX outbound_handoffs_by_time ON outbound_handoffs (provider, at);
CREATE INDEX outbound_handoffs_by_tenant ON outbound_handoffs (tenant_id, at);
-- So that today's mail is not forgotten on the day of the upgrade.
INSERT INTO outbound_handoffs (tenant_id, provider, mailing, at)
  SELECT tenant_id, provider, message_class = 'broadcast', sent_at FROM outbound_sends
   WHERE sent_at > now() - interval '2 days';

-- A job the provider told to wait is put back without spending an attempt.
ALTER TABLE jobs ADD COLUMN deferrals integer NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN deferred_since timestamptz;

-- A mailing waiting on the provider, and how often the safety net restarted it.
ALTER TABLE broadcasts ADD COLUMN limit_hits integer NOT NULL DEFAULT 0;
ALTER TABLE broadcasts ADD COLUMN limit_since timestamptz;
ALTER TABLE broadcasts ADD COLUMN rescues integer NOT NULL DEFAULT 0;
ALTER TABLE broadcasts ADD COLUMN rescued_at timestamptz;
