-- 0005_subscribers_consent.sql — consent as a state machine in the database.
-- AC-S1, AC-S2, AC-S3, AC-S4, AC-S5, AC-S6, A4, A7, D12.
--
-- The rule this migration exists to make unrepresentable: a subscriber becomes ACTIVE only when a
-- confirmed consent record exists and no permanent suppression covers the address. Application
-- code cannot forget it, because the database refuses the UPDATE.

CREATE TYPE subscriber_status   AS ENUM ('PENDING', 'ACTIVE', 'UNSUBSCRIBED', 'BOUNCED');
CREATE TYPE subscriber_source   AS ENUM ('inbound_email', 'dashboard', 'import', 'self_test');
CREATE TYPE consent_record_state AS ENUM ('pending', 'confirmed', 'revoked');
CREATE TYPE suppression_reason  AS ENUM ('hard_bounce', 'complaint', 'manual', 'unsubscribe');

CREATE TABLE subscribers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  email              citext NOT NULL,
  status             subscriber_status NOT NULL DEFAULT 'PENDING',
  -- Denormalised so it can be an FK target (see broadcast_recipients, AC-S4). GENERATED means it
  -- cannot drift from status, and STORED means it can be indexed.
  is_active          boolean GENERATED ALWAYS AS (status = 'ACTIVE') STORED,

  consent_mode       consent_mode NOT NULL,        -- the mode in force when this row was created
  source             subscriber_source NOT NULL DEFAULT 'inbound_email',
  -- D12: the owner's own self-test address. Excluded from consent counts, legal reporting and
  -- broadcast segmentation, so proving the automation works never pollutes the list.
  is_test            boolean NOT NULL DEFAULT false,

  confirm_token      text UNIQUE CHECK (confirm_token ~ '^[a-z2-7]{26}$'),
  unsubscribe_token  text NOT NULL UNIQUE CHECK (unsubscribe_token ~ '^[a-z2-7]{26}$'),

  pending_expires_at timestamptz,                  -- AC-S5 TTL purge deadline
  activated_at       timestamptz,
  unsubscribed_at    timestamptz,
  bounced_at         timestamptz,
  status_changed_at  timestamptz NOT NULL DEFAULT now(),
  last_sent_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),

  UNIQUE (tenant_id, email),
  -- FK targets. Every FK between two tenant-scoped tables is COMPOSITE on tenant_id, because
  -- PostgreSQL referential-integrity checks deliberately BYPASS row security: a single-column FK
  -- would happily point at another tenant's row. See docs/design/14-data-model.md §RLS.
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, is_active),

  CONSTRAINT subscribers_pending_has_deadline
    CHECK (status <> 'PENDING' OR pending_expires_at IS NOT NULL),
  CONSTRAINT subscribers_active_has_timestamp
    CHECK (status <> 'ACTIVE' OR activated_at IS NOT NULL)
);

CREATE INDEX subscribers_sendable ON subscribers (tenant_id, email)
  WHERE status = 'ACTIVE' AND is_test = false;      -- the broadcast materialisation index
CREATE INDEX subscribers_by_status ON subscribers (tenant_id, status);
CREATE INDEX subscribers_ttl ON subscribers (pending_expires_at) WHERE status = 'PENDING';

CREATE TRIGGER subscribers_set_updated_at BEFORE UPDATE ON subscribers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------------------------
-- consent_records — AC-S3 legal proof, retained on its own clock (A4).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE consent_records (
  id                              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                       uuid NOT NULL,
  subscriber_id                   uuid NOT NULL,
  email                           citext NOT NULL,
  state                           consent_record_state NOT NULL DEFAULT 'pending',
  mode                            consent_mode NOT NULL,

  -- The raw request text is COPIED here, not referenced, precisely so the A4 short-TTL purge of
  -- inbound_messages cannot destroy the legal proof AC-S3 requires.
  request_inbound_message_id      uuid,
  requested_at                    timestamptz NOT NULL,
  request_from_address            citext NOT NULL,
  request_dmarc                   auth_verdict NOT NULL,
  request_raw_text                text NOT NULL,

  confirmation_inbound_message_id uuid,
  confirmed_at                    timestamptz,
  confirmation_from_address       citext,
  confirmation_dmarc              auth_verdict,
  confirmation_raw_text           text,

  revoked_at                      timestamptz,
  revoke_reason                   text,
  retain_until                    timestamptz NOT NULL,     -- A4 / F4: default 7 years
  created_at                      timestamptz NOT NULL DEFAULT now(),

  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE,

  -- PRD §9: no consent record may claim confirmation without the evidence for it, and under
  -- double opt-in the confirmation itself must have been DMARC-verified (a confirmation is a
  -- consent record; it must be as authenticated as the request — architecture §6.2).
  CONSTRAINT consent_records_confirmed_has_evidence CHECK (
    state <> 'confirmed' OR (
      confirmed_at IS NOT NULL AND request_dmarc = 'pass' AND (
        mode = 'single_opt_in'
        OR (confirmation_raw_text IS NOT NULL AND confirmation_dmarc = 'pass')
      )
    )
  ),
  CONSTRAINT consent_records_revoked_has_timestamp
    CHECK (state <> 'revoked' OR revoked_at IS NOT NULL)
);

-- At most one live confirmed consent per subscriber: the row the AC-S4 guard looks for.
CREATE UNIQUE INDEX consent_records_one_live
  ON consent_records (tenant_id, subscriber_id)
  WHERE state = 'confirmed' AND revoked_at IS NULL;
CREATE INDEX consent_records_by_email ON consent_records (tenant_id, email, created_at DESC);
CREATE INDEX consent_records_retention ON consent_records (retain_until);

-- ---------------------------------------------------------------------------------------------
-- suppressions — AC-B5 (hard bounce) and A7 (complaint => permanent).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE suppressions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  email           citext NOT NULL,
  reason          suppression_reason NOT NULL,
  permanent       boolean NOT NULL DEFAULT true,
  source          text,
  source_event_id uuid,
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz,
  UNIQUE (tenant_id, email),
  -- A7 in the schema: a complaint suppression that is not permanent is unrepresentable.
  CONSTRAINT suppressions_complaint_is_permanent CHECK (reason <> 'complaint' OR permanent),
  CONSTRAINT suppressions_permanent_has_no_expiry CHECK (NOT permanent OR expires_at IS NULL)
);
CREATE INDEX suppressions_by_email ON suppressions (tenant_id, email);

-- ---------------------------------------------------------------------------------------------
-- The consent state machine, enforced in the database.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION subscribers_guard_status() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  transition_ok boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- AC-S1: a subscriber is BORN pending. Activation is a transition that must pass the
    -- consent check below; it can never be smuggled in as an INSERT.
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION 'subscribers are created PENDING (got %); activation is a transition (AC-S1)',
        NEW.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  transition_ok := CASE OLD.status
    WHEN 'PENDING'      THEN NEW.status IN ('ACTIVE', 'UNSUBSCRIBED', 'BOUNCED')
    WHEN 'ACTIVE'       THEN NEW.status IN ('UNSUBSCRIBED', 'BOUNCED')
    WHEN 'UNSUBSCRIBED' THEN NEW.status IN ('PENDING', 'BOUNCED')   -- re-opt-in restarts at PENDING
    WHEN 'BOUNCED'      THEN NEW.status IN ('PENDING', 'UNSUBSCRIBED')
  END;

  IF NOT transition_ok THEN
    RAISE EXCEPTION 'illegal consent transition % -> % for subscriber %',
      OLD.status, NEW.status, OLD.id USING ERRCODE = 'check_violation';
  END IF;

  NEW.status_changed_at := now();

  IF NEW.status = 'ACTIVE' THEN
    -- AC-S2 / AC-S4 / PRD §9: ACTIVE requires proof. Never "add then confirm later".
    IF NOT EXISTS (
      SELECT 1 FROM consent_records c
       WHERE c.tenant_id = NEW.tenant_id AND c.subscriber_id = NEW.id
         AND c.state = 'confirmed' AND c.revoked_at IS NULL
    ) THEN
      RAISE EXCEPTION 'cannot activate subscriber % without a live confirmed consent record (AC-S2)',
        NEW.id USING ERRCODE = 'check_violation';
    END IF;
    -- A7: a complaint is permanent. Re-opt-in cannot walk it back.
    IF EXISTS (
      SELECT 1 FROM suppressions s
       WHERE s.tenant_id = NEW.tenant_id AND s.email = NEW.email AND s.permanent
    ) THEN
      RAISE EXCEPTION 'address % is permanently suppressed and cannot be activated (A7)',
        NEW.email USING ERRCODE = 'check_violation';
    END IF;
    NEW.activated_at := coalesce(NEW.activated_at, now());
  ELSIF NEW.status = 'UNSUBSCRIBED' THEN
    NEW.unsubscribed_at := coalesce(NEW.unsubscribed_at, now());
  ELSIF NEW.status = 'BOUNCED' THEN
    NEW.bounced_at := coalesce(NEW.bounced_at, now());
  END IF;

  RETURN NEW;
END
$$;

CREATE TRIGGER subscribers_guard_status BEFORE INSERT OR UPDATE OF status ON subscribers
  FOR EACH ROW EXECUTE FUNCTION subscribers_guard_status();
