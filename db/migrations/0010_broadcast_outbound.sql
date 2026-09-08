-- 0010_broadcast_outbound.sql — Phase 4: the send log, the pacing state, and the lint gate.
-- AC-B1, AC-B3, AC-B4, AC-B5, AC-B6, AC-S4, A7, F1, F6, D12.
--
-- Additive only. 0007 already made an unlinted, unlabelled or non-ACTIVE recipient
-- unrepresentable; this migration adds the three things Phase 4 discovered it needs and that
-- 0007 could not know:
--
--   1. `outbound_sends` — the per-tenant SEND LOG that PRD §5 Flow B step 3 asks for by name and
--      that AC-S4 is worded against ("provable from the SEND LOG against the consent log").
--      It is also the only way a delivery webhook can find its tenant: a Brevo event arrives with
--      an address and a provider message id and NOTHING else, and `delivery_events`,
--      `broadcast_recipients` and `subscribers` are all TENANT-class tables that `swenlly_system`
--      holds no GRANT on. So the send log is DUAL-class, exactly like `inbound_messages`, for
--      exactly the same reason: the pre-resolution path has to be able to resolve.
--
--   2. Pacing state on `broadcasts` (F6). On Brevo's free tier a 1,000-person broadcast is a
--      four-day operation, so "in flight across days" is a first-class state with an honest ETA,
--      not an error (UX §2.5). `next_window_at` and `estimated_completion_at` are the two fields
--      the report needs and cannot derive.
--
--   3. The warning-acknowledgement gate (AC-B4). 0007 made `lint_status <> 'unchecked'` a
--      condition of leaving draft; UX §2.4 also requires that a broadcast with WARNINGS may only
--      be sent after an explicit acknowledgement. That is a send-gate too, so it is a CHECK.

-- ---------------------------------------------------------------------------------------------
-- 1. broadcasts — pacing, the self-test flag, and the warning acknowledgement
-- ---------------------------------------------------------------------------------------------
ALTER TABLE broadcasts
  -- D12: the owner's own self-test. A self-test broadcast addresses ONLY `is_test` subscribers;
  -- an ordinary broadcast addresses only non-test ones. Neither can ever contain both, which is
  -- what keeps "prove the automation works" from polluting a real send.
  ADD COLUMN is_self_test              boolean NOT NULL DEFAULT false,
  -- AC-B4 / UX §2.4: blocking findings prevent a send outright (the composer refuses); warnings
  -- are sendable only after the owner ticks the acknowledgement box.
  ADD COLUMN lint_warnings_acknowledged boolean NOT NULL DEFAULT false,
  ADD COLUMN lint_checked_at            timestamptz,
  -- F6 pacing, surfaced honestly on the list and the report (UX §2.5).
  ADD COLUMN daily_cap                  integer CHECK (daily_cap > 0),
  ADD COLUMN next_window_at             timestamptz,
  ADD COLUMN estimated_completion_at    timestamptz,
  ADD COLUMN cancelled_at               timestamptz,
  ADD COLUMN failure_reason             text;

ALTER TABLE broadcasts
  ADD CONSTRAINT broadcasts_warnings_acknowledged CHECK (
    status IN ('draft', 'cancelled')
    OR lint_status <> 'warn'
    OR lint_warnings_acknowledged);

-- ---------------------------------------------------------------------------------------------
-- 2. broadcast_recipients — the retry accounting the paced sender needs
-- ---------------------------------------------------------------------------------------------
-- DELIVERY SEMANTICS, stated in the schema because it is a product fact and not an
-- implementation detail: a send is at-least-once with a BOUNDED duplicate window. A recipient is
-- moved to `sending` and committed BEFORE the provider call, so a crash between the call and the
-- acknowledgement leaves a row in `sending` rather than a row that silently sends twice. Such a
-- row is only ever re-sent after `sending_at` has aged past the stale window, and every attempt
-- is counted here, so "how many times could this person have received it" is answerable.
ALTER TABLE broadcast_recipients
  ADD COLUMN send_attempts integer NOT NULL DEFAULT 0 CHECK (send_attempts >= 0),
  ADD COLUMN sending_at    timestamptz;

CREATE INDEX broadcast_recipients_stuck ON broadcast_recipients (broadcast_id, sending_at)
  WHERE status = 'sending';

-- ---------------------------------------------------------------------------------------------
-- 3. outbound_sends — the send log (PRD §5 Flow B step 3, AC-S4, AC-B5)
-- ---------------------------------------------------------------------------------------------
CREATE TYPE outbound_message_class AS ENUM ('broadcast', 'system');

CREATE TABLE outbound_sends (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- DUAL class: NOT NULL, because every outbound message belongs to a tenant by the time it is
  -- sent. `swenlly_system` can read the whole table — that is the point, and it is the same
  -- trade `inbound_messages` already makes. What it buys: a delivery event can be attributed to
  -- the tenant that caused it without the webhook path holding a GRANT on a single tenant table.
  tenant_id              uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  provider               text NOT NULL,
  provider_message_id    text NOT NULL,
  message_class          outbound_message_class NOT NULL,
  /** `send_mail` template id for system mail; NULL for a broadcast. */
  template_id            text,
  broadcast_id           uuid,
  broadcast_recipient_id uuid,
  subscriber_id          uuid,
  email                  citext NOT NULL,
  -- AC-S4's evidence, recorded WITH the send rather than reconstructed afterwards: the consent
  -- record that permitted this message. Deliberately not a foreign key — `consent_records` has
  -- no `UNIQUE (tenant_id, id)` to point a composite FK at, and adding one would be a change to
  -- another phase's table. The audit value is the recorded id; the enforcement is upstream, in
  -- the `broadcast_recipients` guard trigger, which is where it belongs.
  consent_record_id      uuid,
  sent_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),

  -- SET NULL on the named column only (PG15+): a broadcast may be deleted, the fact that we sent
  -- a message to a person may not. The send log outlives its subject, like `audit_log`.
  FOREIGN KEY (tenant_id, broadcast_id)
    REFERENCES broadcasts (tenant_id, id) ON DELETE SET NULL (broadcast_id),
  FOREIGN KEY (tenant_id, broadcast_recipient_id)
    REFERENCES broadcast_recipients (tenant_id, id) ON DELETE SET NULL (broadcast_recipient_id),
  FOREIGN KEY (tenant_id, subscriber_id)
    REFERENCES subscribers (tenant_id, id) ON DELETE SET NULL (subscriber_id)
);

-- AC-B5 idempotency at the source: a provider that reports the same message twice, or a send job
-- that is retried after the provider accepted, cannot produce two send-log rows.
CREATE UNIQUE INDEX outbound_sends_provider_message ON outbound_sends (provider, provider_message_id);
CREATE INDEX outbound_sends_by_tenant ON outbound_sends (tenant_id, sent_at DESC);
CREATE INDEX outbound_sends_by_email  ON outbound_sends (tenant_id, email, sent_at DESC);
-- The F6 pacing query: "how many marketing messages has this tenant sent in the current window".
CREATE INDEX outbound_sends_window ON outbound_sends (tenant_id, sent_at)
  WHERE message_class = 'broadcast';
CREATE INDEX outbound_sends_by_broadcast ON outbound_sends (tenant_id, broadcast_id)
  WHERE broadcast_id IS NOT NULL;

-- The send log is evidence. Append-only for everyone, by trigger and (in rls.sql) by GRANT —
-- the same rule `audit_log` obeys, for the same reason: a log that can be edited proves nothing.
CREATE TRIGGER outbound_sends_append_only BEFORE UPDATE OR DELETE ON outbound_sends
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
