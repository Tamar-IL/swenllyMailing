-- 0300_billing.sql — monthly subscription billing (`docs/06-prd-subscription-billing.md`).
--
-- FOUR TABLES, and why each sits in the RLS class it does (`db/policies/rls.sql`):
--
--   billing_plans             GLOBAL. The versioned plan catalog (§4): no tenant data at all.
--                             A price change is a NEW ROW (code, version+1), never an UPDATE, so
--                             an existing account's price cannot move under it (AC-P2).
--
--   billing_accounts          DUAL. One row per tenant (AC-P1), created by the AFTER INSERT
--                             trigger below so no tenant can exist without one — every path that
--                             creates a tenant (provisionTenant, seed-dev, the test harness's raw
--                             INSERT) gets a trial account without having to remember to.
--                             DUAL because the renewal scheduler (`domain/billing/schedule.ts`)
--                             enumerates due accounts from the worker tick on the system pool,
--                             with no tenant context — the same reason `jobs` is DUAL.
--
--   billing_send_reservations TENANT. The monthly-quota ledger (§5.3): one row per broadcast,
--                             written in the SAME transaction as `scheduleSend` flips the
--                             broadcast to `scheduled`, under a per-tenant advisory lock (AC-Q2).
--
--   billing_charges           DUAL. Every charge attempt, keyed on an idempotency key (§7.3,
--                             AC-C2): a re-run renewal job or a retried provider call finds its
--                             own row instead of charging twice.
--
-- MONEY IS INTEGER AGOROT (§7.3). Prices are stored VAT-INCLUSIVE (§4: what the customer is shown
-- is what they pay); each charge stores the VAT split as computed at the time, so a later VAT
-- rate change cannot rewrite history.

CREATE TYPE billing_state AS ENUM (
  'trialing', 'trial_expired', 'active', 'past_due', 'suspended', 'canceled'
);

CREATE TABLE billing_plans (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                     text    NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,30}$'),
  version                  integer NOT NULL CHECK (version > 0),
  name_he                  text    NOT NULL CHECK (btrim(name_he) <> ''),
  price_agorot             integer NOT NULL CHECK (price_agorot >= 0),
  max_active_subscribers   integer NOT NULL CHECK (max_active_subscribers > 0),
  -- For a trial plan this is the TOTAL for the whole trial (§4); for a paid plan, per period.
  period_broadcast_sends   integer NOT NULL CHECK (period_broadcast_sends > 0),
  -- NULL = no plan-level daily cap beyond the platform's own pacing (F6). The trial sets one.
  daily_broadcast_sends    integer CHECK (daily_broadcast_sends > 0),
  storage_bytes            bigint  NOT NULL CHECK (storage_bytes > 0),
  is_trial                 boolean NOT NULL DEFAULT false,
  trial_days               integer CHECK (trial_days > 0),
  -- Offered to new customers. An old version stays for the accounts already on it.
  is_offered               boolean NOT NULL DEFAULT true,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version),
  CHECK (is_trial = (trial_days IS NOT NULL)),
  CHECK (NOT is_trial OR price_agorot = 0)
);
CREATE TRIGGER billing_plans_append_only BEFORE UPDATE OR DELETE ON billing_plans
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

-- §4, founder decisions 2026-10-25: a 30-day, 500-subscriber trial; prices incl. VAT. The numbers
-- are the PRD's PROPOSAL (§11 Q1) — changing one is a new version row, never an edit of these.
INSERT INTO billing_plans (code, version, name_he, price_agorot, max_active_subscribers,
                           period_broadcast_sends, daily_broadcast_sends, storage_bytes,
                           is_trial, trial_days)
VALUES
  ('trial',    1, 'ניסיון',     0, 500,     2500,  500, 2::bigint  * 1024 * 1024 * 1024, true, 30),
  ('basic',    1, 'בסיסי',  8900, 500,     5000, NULL, 2::bigint  * 1024 * 1024 * 1024, false, NULL),
  ('business', 1, 'עסקי',  17900, 2500,   25000, NULL, 10::bigint * 1024 * 1024 * 1024, false, NULL),
  ('pro',      1, 'מקצועי', 34900, 10000, 100000, NULL, 50::bigint * 1024 * 1024 * 1024, false, NULL);

CREATE TABLE billing_accounts (
  tenant_id               uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  state                   billing_state NOT NULL,
  plan_id                 uuid NOT NULL REFERENCES billing_plans(id),
  -- The quota window. For TRIALING it is the trial itself (start → trial end), so ONE usage
  -- formula serves both: "reservations stamped with current_period_start".
  current_period_start    timestamptz NOT NULL,
  current_period_end      timestamptz NOT NULL,
  -- §5.1: the anniversary day-of-month, kept so a 31st anniversary clamps to the 30th in April
  -- and returns to the 31st in May, instead of drifting to the 30th forever.
  anchor_day              smallint CHECK (anchor_day BETWEEN 1 AND 31),
  cancel_at_period_end    boolean NOT NULL DEFAULT false,
  -- The next instant the scheduler must look at this account (renewal, retry, trial end, the
  -- 30-day suspended/expired → canceled step). NULL = nothing scheduled (CANCELED).
  next_action_at          timestamptz,
  failed_attempts         smallint NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  past_due_since          timestamptz,
  suspended_at            timestamptz,
  trial_expired_at        timestamptz,
  canceled_at             timestamptz,
  -- §5.4: a trial account cannot send its first broadcast until an operator approves it.
  sends_approved_at       timestamptz,
  sends_approved_by       text,
  -- The provider's handles. NEVER card data (§8): a token reference and a display label only.
  payment_provider        text,
  provider_customer_ref   text,
  payment_method_ref      text,
  -- §8: a display label ("Visa ····4242"), never card data. The CHECK is the last line behind the
  -- Luhn guard in `domain/billing/cardData.ts`: no run of more than four digits, whatever the
  -- separators, so a pasted card number cannot be stored here even if every code path forgot.
  payment_method_label    text CHECK (payment_method_label IS NULL OR (
                            length(payment_method_label) <= 32
                            AND payment_method_label !~ '[0-9][ .-]?[0-9][ .-]?[0-9][ .-]?[0-9][ .-]?[0-9]')),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (current_period_end > current_period_start),
  CHECK (state <> 'past_due'  OR past_due_since IS NOT NULL),
  CHECK (state <> 'suspended' OR suspended_at   IS NOT NULL),
  CHECK (state <> 'canceled'  OR canceled_at    IS NOT NULL),
  CHECK (payment_method_ref IS NULL OR payment_provider IS NOT NULL)
);
CREATE TRIGGER billing_accounts_set_updated_at BEFORE UPDATE ON billing_accounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX billing_accounts_due ON billing_accounts (next_action_at) WHERE next_action_at IS NOT NULL;

-- AC-P1: every tenant gets exactly one account, in TRIALING, on the newest offered trial plan.
-- Uses now(): a tenant row is itself stamped with now() (`tenants.created_at`), and the One-Clock
-- tests that care about trial timing move `current_period_end` explicitly.
CREATE OR REPLACE FUNCTION billing_accounts_open_trial() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  p billing_plans%ROWTYPE;
BEGIN
  SELECT * INTO p FROM billing_plans
   WHERE is_trial AND is_offered ORDER BY version DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no offered trial plan in billing_plans (migration 0300)';
  END IF;
  INSERT INTO billing_accounts (tenant_id, state, plan_id, current_period_start,
                                current_period_end, next_action_at)
  VALUES (NEW.id, 'trialing', p.id, now(), now() + make_interval(days => p.trial_days),
          now() + make_interval(days => p.trial_days));
  RETURN NEW;
END $$;
CREATE TRIGGER tenants_open_billing_account AFTER INSERT ON tenants
  FOR EACH ROW EXECUTE FUNCTION billing_accounts_open_trial();

-- Tenants that existed before this migration get their trial now, so AC-P1 holds for every row.
INSERT INTO billing_accounts (tenant_id, state, plan_id, current_period_start, current_period_end, next_action_at)
SELECT t.id, 'trialing', p.id, now(), now() + make_interval(days => p.trial_days),
       now() + make_interval(days => p.trial_days)
  FROM tenants t
 CROSS JOIN LATERAL (SELECT * FROM billing_plans WHERE is_trial AND is_offered
                      ORDER BY version DESC LIMIT 1) p
ON CONFLICT (tenant_id) DO NOTHING;

CREATE TABLE billing_send_reservations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  broadcast_id    uuid NOT NULL,
  -- The period this broadcast counts against, stamped once at scheduling time (§5.3: a paced
  -- broadcast that crosses the anniversary still counts in the period it was created in).
  period_start    timestamptz NOT NULL,
  reserved        integer NOT NULL CHECK (reserved >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (broadcast_id),
  FOREIGN KEY (tenant_id, broadcast_id) REFERENCES broadcasts (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX billing_send_reservations_by_period ON billing_send_reservations (tenant_id, period_start);

CREATE TABLE billing_charges (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  idempotency_key     text NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  kind                text NOT NULL CHECK (kind IN ('initial', 'renewal', 'upgrade_proration')),
  plan_id             uuid NOT NULL REFERENCES billing_plans(id),
  period_start        timestamptz NOT NULL,
  period_end          timestamptz NOT NULL,
  amount_agorot       integer NOT NULL CHECK (amount_agorot >= 0),
  vat_rate_bp         integer NOT NULL CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  net_agorot          integer NOT NULL CHECK (net_agorot >= 0),
  vat_agorot          integer NOT NULL CHECK (vat_agorot >= 0),
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  provider            text NOT NULL,
  provider_charge_ref text,
  failure_code        text CHECK (failure_code IS NULL OR length(failure_code) <= 100),
  attempted_at        timestamptz NOT NULL,
  settled_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  -- AC-P3: net + VAT is always exactly the charged amount.
  CHECK (net_agorot + vat_agorot = amount_agorot),
  CHECK (status = 'pending' OR settled_at IS NOT NULL)
);
CREATE INDEX billing_charges_by_tenant ON billing_charges (tenant_id, attempted_at DESC);

-- A settled charge is evidence: once `succeeded` or `failed`, no column may change, for anyone.
-- The only legal UPDATE is the one-way pending → settled transition `renewal.ts#settleCharge` makes.
CREATE OR REPLACE FUNCTION billing_charges_settle_once() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'billing_charges row % is already %, and a settled charge is immutable', OLD.id, OLD.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.amount_agorot <> OLD.amount_agorot OR NEW.net_agorot <> OLD.net_agorot
     OR NEW.vat_agorot <> OLD.vat_agorot OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.tenant_id <> OLD.tenant_id OR NEW.plan_id <> OLD.plan_id THEN
    RAISE EXCEPTION 'billing_charges: only status/settlement columns may change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billing_charges_settle_once BEFORE UPDATE ON billing_charges
  FOR EACH ROW EXECUTE FUNCTION billing_charges_settle_once();
CREATE TRIGGER billing_charges_no_delete BEFORE DELETE ON billing_charges
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
