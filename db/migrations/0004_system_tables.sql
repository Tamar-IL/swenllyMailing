-- 0004_system_tables.sql — the tables the PRE-TENANT-RESOLUTION path and the queue touch.
--
-- These are the "dual-scope" tables of architecture §5: tenant_id is nullable because at ingest
-- time the tenant is not yet known (an unresolvable local-part never gets one, AC-I1). They carry
-- BOTH policies in db/policies/rls.sql — tenant_isolation for swenlly_app and system_access for
-- swenlly_system — which is exactly why swenlly_system can be granted nothing at all on
-- subscribers / files / consent_records / broadcasts.

CREATE TYPE auth_verdict    AS ENUM ('pass','fail','softfail','neutral','none','absent','unparseable');
CREATE TYPE auth_source     AS ENUM ('field', 'header', 'none');
CREATE TYPE inbound_status  AS ENUM ('received', 'processing', 'processed', 'quarantined', 'dropped');
CREATE TYPE job_state       AS ENUM ('queued', 'running', 'done', 'failed', 'dead');
CREATE TYPE anomaly_severity AS ENUM ('info', 'warn', 'critical');
CREATE TYPE audit_actor     AS ENUM ('system', 'user', 'inbound');

-- --------------------------------------------------------------------------------------------
-- webhook_nonces — AC-I3 replay protection. token is the PK, so a second delivery of the same
-- (timestamp, token, signature) triple is a unique violation, i.e. a replay, i.e. do nothing.
-- No tenant_id: the nonce is checked before anything is resolved.
-- --------------------------------------------------------------------------------------------
CREATE TABLE webhook_nonces (
  token   text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_nonces_seen_at ON webhook_nonces (seen_at);   -- janitor: delete > 600 s

-- --------------------------------------------------------------------------------------------
-- rate_counters — AC-I4 fixed-window counters. tenant/sender/file are folded into scope_key
-- (e.g. 'sender:<sha256>|tenant:<uuid>'), so the table is deliberately tenant-agnostic: the rate
-- gate runs BEFORE tenant resolution is trusted and must not need a tenant to count.
-- --------------------------------------------------------------------------------------------
CREATE TABLE rate_counters (
  scope_key    text NOT NULL,
  window_start timestamptz NOT NULL,
  count        integer NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (scope_key, window_start)
);
CREATE INDEX rate_counters_window ON rate_counters (window_start);

-- --------------------------------------------------------------------------------------------
-- inbound_messages — one row per accepted webhook delivery.
-- A4: the raw body purges on a short TTL; only the two consent-bearing messages are copied into
-- consent_records for legal proof. purge_after is NOT NULL so a row cannot escape the purge by
-- omission — a missing retention deadline is unrepresentable.
-- --------------------------------------------------------------------------------------------
CREATE TABLE inbound_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider            text NOT NULL DEFAULT 'mailgun',
  provider_message_id text NOT NULL,
  recipient           text NOT NULL,             -- the full cust-<slug>+intent@ address as received
  tenant_id           uuid REFERENCES tenants (id),  -- NULL until (or unless) resolution succeeds
  from_address        citext,
  from_domain         text,
  subject             text,
  text_body           text,
  stripped_text       text,
  headers             jsonb NOT NULL DEFAULT '[]'::jsonb,
  attachment_count    integer NOT NULL DEFAULT 0 CHECK (attachment_count >= 0),
  raw_blob_key        text,                      -- canonical bytes in the blob store, purged with the row
  size_bytes          integer CHECK (size_bytes >= 0),

  spf                 auth_verdict NOT NULL DEFAULT 'absent',
  dkim                auth_verdict NOT NULL DEFAULT 'absent',
  dmarc               auth_verdict NOT NULL DEFAULT 'absent',   -- default is fail-closed, AC-I2
  dmarc_from_domain   text,
  auth_source         auth_source NOT NULL DEFAULT 'none',
  auth_raw            text,
  auth_ambiguous      boolean NOT NULL DEFAULT false,           -- two headers claiming our authserv-id

  status              inbound_status NOT NULL DEFAULT 'received',
  intent              text,                                     -- subscribe|confirm|file|unsub|bare
  received_at         timestamptz NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  purge_after         timestamptz NOT NULL,                     -- A4 short TTL
  purged_at           timestamptz,
  -- AC-I3 / §6.1 step 6: provider-side retries cannot produce two subscribes or two file shares.
  UNIQUE (provider, provider_message_id, recipient)
);
CREATE INDEX inbound_messages_purge    ON inbound_messages (purge_after) WHERE purged_at IS NULL;
CREATE INDEX inbound_messages_by_tenant ON inbound_messages (tenant_id, received_at DESC);
CREATE INDEX inbound_messages_by_sender ON inbound_messages (from_address, received_at DESC);

-- --------------------------------------------------------------------------------------------
-- inbound_quarantine — AC-I2. A quarantined message produces zero side effects; this row and an
-- anomaly row are the ONLY things that happen. No mail is sent to the purported sender.
-- --------------------------------------------------------------------------------------------
CREATE TABLE inbound_quarantine (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inbound_message_id  uuid NOT NULL REFERENCES inbound_messages (id) ON DELETE CASCADE,
  tenant_id           uuid REFERENCES tenants (id),
  from_address        citext,
  dmarc               auth_verdict NOT NULL,
  auth_source         auth_source NOT NULL,
  auth_raw            text,
  reason              text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inbound_message_id)
);
CREATE INDEX inbound_quarantine_by_tenant ON inbound_quarantine (tenant_id, created_at DESC);

-- --------------------------------------------------------------------------------------------
-- anomalies — the dashboard surface for AC-I2 / AC-I4 / AC-D1.
-- --------------------------------------------------------------------------------------------
CREATE TABLE anomalies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid REFERENCES tenants (id),
  kind            text NOT NULL,
  severity        anomaly_severity NOT NULL DEFAULT 'warn',
  scope_key       text,
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurrences     integer NOT NULL DEFAULT 1 CHECK (occurrences > 0),
  first_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid REFERENCES users (id)
);
-- Collapses a bomb into one dashboard row instead of 200 (AC-I4 + AC-D1 legibility).
CREATE UNIQUE INDEX anomalies_open_key ON anomalies (tenant_id, kind, scope_key)
  NULLS NOT DISTINCT WHERE acknowledged_at IS NULL;
CREATE INDEX anomalies_by_tenant ON anomalies (tenant_id, last_seen_at DESC);

-- --------------------------------------------------------------------------------------------
-- audit_log — AC-F7 and PRD §9. APPEND-ONLY: no UPDATE, no DELETE, for anyone including the
-- schema owner (trigger below; the GRANTs in rls.sql do not include UPDATE/DELETE either).
-- Deliberately carries no FKs to tenant-scoped rows: the log must outlive its subject.
-- --------------------------------------------------------------------------------------------
CREATE TABLE audit_log (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id          uuid REFERENCES tenants (id),
  occurred_at        timestamptz NOT NULL DEFAULT now(),
  action             text NOT NULL,                 -- e.g. 'file_share.granted', 'inbound.quarantined'
  decision           text,                          -- granted | denied | quarantined | dropped | …
  actor_type         audit_actor NOT NULL,
  actor_user_id      uuid,
  actor_email        citext,                        -- AC-F7 "sender"
  dmarc_result       auth_verdict,                  -- AC-F7 "DMARC result"
  trust_basis        text,                          -- AC-F7 "allowlist/confirm status"
  subject_type       text,
  subject_id         uuid,
  file_id            uuid,                          -- AC-F7 "who has received this file"
  subscriber_id      uuid,
  broadcast_id       uuid,
  inbound_message_id uuid,
  detail             jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_by_tenant ON audit_log (tenant_id, occurred_at DESC);
CREATE INDEX audit_log_by_file   ON audit_log (tenant_id, file_id, occurred_at DESC)
  WHERE file_id IS NOT NULL;
CREATE INDEX audit_log_by_subscriber ON audit_log (tenant_id, subscriber_id, occurred_at DESC)
  WHERE subscriber_id IS NOT NULL;
CREATE INDEX audit_log_by_actor  ON audit_log (tenant_id, actor_email, occurred_at DESC)
  WHERE actor_email IS NOT NULL;

CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

-- --------------------------------------------------------------------------------------------
-- jobs — the Postgres-backed queue (no Redis in the test loop). Transactional enqueue is the
-- point: the state change and the job that acts on it commit together.
-- --------------------------------------------------------------------------------------------
CREATE TABLE jobs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind            text NOT NULL,
  tenant_id       uuid REFERENCES tenants (id),   -- NULL for pre-resolution work
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text,
  state           job_state NOT NULL DEFAULT 'queued',
  run_after       timestamptz NOT NULL DEFAULT now(),   -- pacing (§4.2) lives here
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts    integer NOT NULL DEFAULT 6 CHECK (max_attempts > 0),
  last_error      text,
  locked_at       timestamptz,
  locked_by       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz
);
-- The claim query: ... WHERE state='queued' AND run_after<=now() ORDER BY run_after, id
--                     FOR UPDATE SKIP LOCKED LIMIT n
CREATE INDEX jobs_ready ON jobs (run_after, id) WHERE state = 'queued';
CREATE INDEX jobs_by_tenant ON jobs (tenant_id, created_at DESC);
CREATE UNIQUE INDEX jobs_idempotency ON jobs (kind, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND state IN ('queued', 'running');

CREATE TRIGGER jobs_set_updated_at BEFORE UPDATE ON jobs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
