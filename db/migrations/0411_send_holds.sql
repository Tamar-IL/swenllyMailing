-- 0411_send_holds.sql — room taken out of the daily limit BEFORE sending, and why a mailing is waiting.
-- release: compatible
-- A batch takes its room under one lock and each accepted message moves one unit from the hold into outbound_handoffs,
-- so two workers can never both spend the same room. A hold whose worker died expires by itself.
CREATE TABLE capacity_holds (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider   text NOT NULL,
  n          integer NOT NULL CHECK (n >= 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX capacity_holds_by_provider ON capacity_holds (provider, expires_at);

-- 'refused' = the provider said no for now (the time is our guess); 'window' = today's limit is used up.
ALTER TABLE broadcasts ADD COLUMN waiting_until timestamptz;
ALTER TABLE broadcasts ADD COLUMN waiting_reason text CHECK (waiting_reason IN ('refused', 'window'));
