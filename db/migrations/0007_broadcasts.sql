-- 0007_broadcasts.sql — broadcasts, recipient materialisation, delivery events.
-- AC-B1, AC-B4, AC-B5, AC-B6, AC-S4, A7.
--
-- The invariant this migration exists to make unrepresentable: a broadcast_recipients row that is
-- not an ACTIVE subscriber of the SAME tenant. Both halves are one composite foreign key.

CREATE TYPE broadcast_status      AS ENUM ('draft','scheduled','sending','paused','sent','cancelled','failed');
CREATE TYPE broadcast_lint_status AS ENUM ('unchecked', 'warn', 'pass');
CREATE TYPE recipient_status      AS ENUM ('queued','sending','sent','delivered','bounced','complained','failed','skipped');
CREATE TYPE delivery_event_type   AS ENUM ('delivered','hard_bounce','soft_bounce','complaint','blocked','deferred','unsubscribed','opened','clicked');

CREATE TABLE broadcasts (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  subject                   text NOT NULL CHECK (btrim(subject) <> ''),
  -- Bodies carry LANE PLACEHOLDERS ({{swenlly:file:<id>:lane:public-link}}), never a provider URL
  -- (ADV3). Swapping a lane touches the registry, not a single stored row.
  body_text                 text NOT NULL,
  body_html                 text,
  status                    broadcast_status NOT NULL DEFAULT 'draft',

  -- AC-B4 filter-safety lint, and AC-B6 (Israeli Amendment 40 labelling duties). Both are
  -- send-gates, so they are CHECK constraints rather than a hope about the composer.
  lint_status               broadcast_lint_status NOT NULL DEFAULT 'unchecked',
  lint_findings             jsonb NOT NULL DEFAULT '[]'::jsonb,
  has_advertising_label     boolean NOT NULL DEFAULT false,
  has_sender_identification boolean NOT NULL DEFAULT false,
  has_optout_instructions   boolean NOT NULL DEFAULT false,

  materialized_at           timestamptz,
  scheduled_at              timestamptz,
  started_at                timestamptz,
  completed_at              timestamptz,
  recipient_count           integer NOT NULL DEFAULT 0 CHECK (recipient_count >= 0),
  created_by                uuid REFERENCES users (id),
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),

  CONSTRAINT broadcasts_sending_is_linted CHECK (
    status IN ('draft', 'cancelled') OR lint_status <> 'unchecked'),
  CONSTRAINT broadcasts_sending_is_labelled CHECK (
    status IN ('draft', 'cancelled')
    OR (has_advertising_label AND has_sender_identification AND has_optout_instructions)),
  CONSTRAINT broadcasts_sending_is_materialized CHECK (
    status NOT IN ('sending', 'sent') OR materialized_at IS NOT NULL)
);
CREATE INDEX broadcasts_by_tenant ON broadcasts (tenant_id, created_at DESC);
CREATE INDEX broadcasts_due ON broadcasts (scheduled_at) WHERE status = 'scheduled';
CREATE TRIGGER broadcasts_set_updated_at BEFORE UPDATE ON broadcasts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------------------------
-- broadcast_recipients
-- ---------------------------------------------------------------------------------------------
CREATE TABLE broadcast_recipients (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL,
  broadcast_id         uuid NOT NULL,
  subscriber_id        uuid NOT NULL,
  -- Pinned to true on INSERT by the guard trigger, then kept honest by ON UPDATE CASCADE: the
  -- moment the subscriber leaves ACTIVE this flips to false everywhere, in the same statement.
  subscriber_is_active boolean NOT NULL DEFAULT true,
  email                citext NOT NULL,        -- copied from the subscriber by the guard trigger
  status               recipient_status NOT NULL DEFAULT 'queued',
  provider_message_id  text,
  skip_reason          text,
  queued_at            timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz,
  delivered_at         timestamptz,
  failed_at            timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (broadcast_id, subscriber_id),        -- a subscriber is addressed at most once per broadcast

  FOREIGN KEY (tenant_id, broadcast_id) REFERENCES broadcasts (tenant_id, id) ON DELETE CASCADE,

  -- ===========================================================================================
  -- AC-B1 + AC-S4, declaratively, in ONE constraint:
  --   * tenant_id is part of the key, so a recipient belonging to another tenant's subscriber is
  --     rejected by the FK. (Necessary because PostgreSQL RI checks bypass row security, so a
  --     single-column FK would happily resolve against a row RLS hides.)
  --   * subscriber_is_active is part of the key and pinned true on insert, so a PENDING,
  --     UNSUBSCRIBED or BOUNCED subscriber has no matching parent row and cannot be materialised.
  --   * ON UPDATE CASCADE means a later unsubscribe does not error — it propagates, and the send
  --     path's guard trigger then refuses to mark the row sent.
  -- ===========================================================================================
  FOREIGN KEY (tenant_id, subscriber_id, subscriber_is_active)
    REFERENCES subscribers (tenant_id, id, is_active) ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE INDEX broadcast_recipients_sendable ON broadcast_recipients (broadcast_id, id)
  WHERE status = 'queued' AND subscriber_is_active;
CREATE INDEX broadcast_recipients_by_broadcast ON broadcast_recipients (tenant_id, broadcast_id, status);
CREATE INDEX broadcast_recipients_by_email ON broadcast_recipients (tenant_id, email);

-- The three things a declarative FK cannot say, said once, at materialisation time.
CREATE OR REPLACE FUNCTION broadcast_recipients_guard_insert() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  sub subscribers%ROWTYPE;
BEGIN
  -- 1. The caller does not get to choose this: it is pinned, so the FK above does the work.
  NEW.subscriber_is_active := true;

  SELECT * INTO sub FROM subscribers
   WHERE tenant_id = NEW.tenant_id AND id = NEW.subscriber_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'subscriber % is not visible in tenant % (AC-B1)',
      NEW.subscriber_id, NEW.tenant_id USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- 2. The address is the subscriber's, never the caller's: a recipient row addressed to some
  --    other mailbox is unrepresentable (AC-B1).
  NEW.email := sub.email;

  -- 3. AC-S4, belt and braces over the FK: consent evidence must exist, in both consent modes.
  IF NOT EXISTS (
    SELECT 1 FROM consent_records c
     WHERE c.tenant_id = NEW.tenant_id AND c.subscriber_id = NEW.subscriber_id
       AND c.state = 'confirmed' AND c.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'subscriber % has no live confirmed consent record (AC-S4)', NEW.subscriber_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- 4. AC-B5 / A7: a suppressed address is never materialised into a send list.
  IF EXISTS (
    SELECT 1 FROM suppressions s
     WHERE s.tenant_id = NEW.tenant_id AND s.email = sub.email
       AND (s.permanent OR s.expires_at > now())
  ) THEN
    RAISE EXCEPTION 'address % is suppressed and cannot be added to a broadcast (AC-B5)', sub.email
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END
$$;
CREATE TRIGGER broadcast_recipients_guard_insert BEFORE INSERT ON broadcast_recipients
  FOR EACH ROW EXECUTE FUNCTION broadcast_recipients_guard_insert();

-- AC-S4 at SEND time, not just at materialisation time: between materialisation and the paced
-- send a subscriber may unsubscribe, and that must stop the message.
CREATE OR REPLACE FUNCTION broadcast_recipients_guard_send() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('sending', 'sent', 'delivered')
     AND NEW.status IS DISTINCT FROM OLD.status
     AND NOT NEW.subscriber_is_active THEN
    RAISE EXCEPTION
      'subscriber % is no longer ACTIVE; recipient % may not be marked % (AC-S4/AC-B3)',
      NEW.subscriber_id, NEW.id, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'a recipient address is immutable once materialised (AC-B1)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER broadcast_recipients_guard_send BEFORE UPDATE ON broadcast_recipients
  FOR EACH ROW EXECUTE FUNCTION broadcast_recipients_guard_send();

-- ---------------------------------------------------------------------------------------------
-- delivery_events — AC-B5. Idempotent on the provider's own event id, because webhooks retry.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE delivery_events (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  provider              text NOT NULL DEFAULT 'brevo',
  provider_event_id     text NOT NULL,
  provider_message_id   text,
  event_type            delivery_event_type NOT NULL,
  email                 citext NOT NULL,
  broadcast_id          uuid,
  broadcast_recipient_id uuid,
  occurred_at           timestamptz NOT NULL,
  received_at           timestamptz NOT NULL DEFAULT now(),
  reason                text,
  raw                   jsonb NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY (tenant_id, broadcast_id) REFERENCES broadcasts (tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, broadcast_recipient_id)
    REFERENCES broadcast_recipients (tenant_id, id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX delivery_events_provider_event ON delivery_events (provider, provider_event_id);
CREATE INDEX delivery_events_by_broadcast ON delivery_events (tenant_id, broadcast_id, occurred_at DESC);
CREATE INDEX delivery_events_by_email ON delivery_events (tenant_id, email, occurred_at DESC);
