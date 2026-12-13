-- 0310_import_batches_rows.sql — FT-2 Phase 1a: the import pipeline's two tables
-- (docs/design/20-ft2-architecture.md §2.6, §9).
--
-- import_batches is the summary and the AUDIT ANCHOR of one import (the attestation, the consent
-- basis, the breaker counters). import_rows is PII with a short life: staged rows are deleted 72 h
-- after upload, a reviewed-and-held (`ready`) list 30 days after the owner's save (§2.6). Both are
-- TENANT class (rls.sql). Every FK between tenant tables is composite on tenant_id (data-model Trap 1).

CREATE TYPE import_source AS ENUM ('file_csv', 'file_xlsx', 'paste_card', 'chat_paste', 'manual_one');

-- THE one source of truth for import states (§2.6).
CREATE TYPE import_status AS ENUM (
  'uploaded', 'parsing', 'failed', 'staged', 'mapped', 'ready',
  'committing', 'committed', 'halted', 'expired', 'cancelled');

CREATE TYPE import_error_code AS ENUM (
  'file_too_large', 'unsupported_type', 'legacy_excel', 'encrypted_file', 'macro_file',
  'empty_file', 'too_many_rows', 'too_many_columns', 'cell_too_long', 'parse_failed',
  'parse_timeout', 'blob_missing', 'no_header');

-- Founder F-A / decision B2: exactly these four. NO `verbal` (section 30A(b) requires writing).
CREATE TYPE import_consent_basis AS ENUM ('paper_form', 'existing_customers', 'event_signup', 'other');

CREATE TYPE import_row_class AS ENUM (
  'unclassified',                                                  -- staged, no mapping yet
  'new',
  'invalid_syntax', 'role_address', 'platform_domain', 'owner_address',
  'duplicate_in_file', 'already_on_list',
  'suppressed', 'previously_invited', 'platform_blocked');         -- the last three are shown merged (R1)

CREATE TYPE import_halt_reason AS ENUM ('bounce', 'objection', 'operator');

CREATE TABLE import_batches (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  source               import_source NOT NULL,
  status               import_status NOT NULL DEFAULT 'uploaded',
  error_code           import_error_code,
  file_sha256          text CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_bytes           integer CHECK (file_bytes >= 0),
  detected_encoding    text,
  sheet_count          integer,
  row_count            integer NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  -- Integer-only summary per row class (never an address).
  counts               jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- { email: colIdx, name: colIdx|null, group: colIdx|null, allToGroup: string|null } plus the
  -- header row (the owner's own column titles). Nulled when the rows are purged (§2.6 Retention).
  mapping              jsonb,
  headers              jsonb,

  consent_basis        import_consent_basis,
  consent_note         text CHECK (consent_note IS NULL OR length(consent_note) BETWEEN 1 AND 500),
  attestation_version  integer,
  attestation_text     text,
  review_digest        text,
  created_by_user_id   uuid REFERENCES users (id),
  ready_by_user_id     uuid REFERENCES users (id),
  owner_ready_at       timestamptz,
  ready_expires_at     timestamptz,
  committed_by_user_id uuid REFERENCES users (id),
  committed_at         timestamptz,
  halted_at            timestamptz,
  halt_reason          import_halt_reason,

  -- Breaker inputs (§2.7). `objections` is COMPUTED from not_requested + declined + complaints
  -- (critic R6: name the columns once; there is no `objections` column).
  invites_scheduled    integer NOT NULL DEFAULT 0 CHECK (invites_scheduled >= 0),
  invites_sent         integer NOT NULL DEFAULT 0 CHECK (invites_sent >= 0),
  bounces              integer NOT NULL DEFAULT 0 CHECK (bounces >= 0),
  complaints           integer NOT NULL DEFAULT 0 CHECK (complaints >= 0),
  not_requested        integer NOT NULL DEFAULT 0 CHECK (not_requested >= 0),
  declined             integer NOT NULL DEFAULT 0 CHECK (declined >= 0),
  confirmed            integer NOT NULL DEFAULT 0 CHECK (confirmed >= 0),
  last_invite_due_at   timestamptz,
  low_confirm_flagged_at timestamptz,

  created_at           timestamptz NOT NULL DEFAULT now(),
  staged_expires_at    timestamptz NOT NULL,
  rows_purged_at       timestamptz,
  retain_until         timestamptz,

  UNIQUE (tenant_id, id),

  -- The attestation is part of the record, not an optional extra.
  CONSTRAINT import_batches_ready_has_attestation CHECK (
    status NOT IN ('ready', 'committing', 'committed', 'halted')
    OR (owner_ready_at IS NOT NULL AND ready_by_user_id IS NOT NULL AND consent_basis IS NOT NULL
        AND attestation_version IS NOT NULL AND attestation_text IS NOT NULL
        AND ready_expires_at IS NOT NULL AND review_digest IS NOT NULL)),
  CONSTRAINT import_batches_other_basis_has_note CHECK (
    consent_basis IS DISTINCT FROM 'other' OR consent_note IS NOT NULL),
  CONSTRAINT import_batches_committed_has_actor CHECK (
    status NOT IN ('committing', 'committed', 'halted') OR (committed_at IS NOT NULL AND committed_by_user_id IS NOT NULL)),
  CONSTRAINT import_batches_halt_has_reason CHECK ((halted_at IS NULL) = (halt_reason IS NULL)),
  CONSTRAINT import_batches_failed_has_error CHECK (status <> 'failed' OR error_code IS NOT NULL)
);
CREATE INDEX import_batches_by_tenant ON import_batches (tenant_id, created_at DESC);
CREATE INDEX import_batches_by_status ON import_batches (tenant_id, status);
CREATE INDEX import_batches_staged_ttl ON import_batches (staged_expires_at)
  WHERE status IN ('uploaded', 'parsing', 'failed', 'staged', 'mapped');
CREATE INDEX import_batches_ready_ttl ON import_batches (ready_expires_at) WHERE status = 'ready';

-- The attestation is evidence. Once the owner has saved the list (`owner_ready_at` set) the tick,
-- the basis, the note and the exact text can never be rewritten, by any role (§2.7 click 1).
CREATE FUNCTION import_batches_freeze_attestation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.owner_ready_at IS NOT NULL AND (
       NEW.owner_ready_at       IS DISTINCT FROM OLD.owner_ready_at
    OR NEW.ready_by_user_id     IS DISTINCT FROM OLD.ready_by_user_id
    OR NEW.consent_basis        IS DISTINCT FROM OLD.consent_basis
    OR NEW.consent_note         IS DISTINCT FROM OLD.consent_note
    OR NEW.attestation_version  IS DISTINCT FROM OLD.attestation_version
    OR NEW.attestation_text     IS DISTINCT FROM OLD.attestation_text
    OR NEW.source               IS DISTINCT FROM OLD.source) THEN
    RAISE EXCEPTION 'the attestation of import batch % is frozen once saved', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER import_batches_freeze_attestation BEFORE UPDATE ON import_batches
  FOR EACH ROW EXECUTE FUNCTION import_batches_freeze_attestation();

-- ---------------------------------------------------------------------------------------------
-- import_rows — PII, short-lived (§2.6). No `evidence_text` column: founder F-A / B2 says there is
-- no per-row consent evidence.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE import_rows (
  tenant_id     uuid NOT NULL,
  batch_id      uuid NOT NULL,
  row_no        integer NOT NULL CHECK (row_no >= 1),
  raw           jsonb NOT NULL,                     -- the cells; unmapped columns are removed at mapping (O12)
  email         citext,
  display_name  text CHECK (display_name IS NULL OR length(display_name) <= 100),
  group_value   text CHECK (group_value IS NULL OR length(group_value) <= 40),
  class         import_row_class NOT NULL DEFAULT 'unclassified',
  subscriber_id uuid,
  PRIMARY KEY (tenant_id, batch_id, row_no),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES import_batches (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE SET NULL (subscriber_id)
);
CREATE INDEX import_rows_by_class ON import_rows (tenant_id, batch_id, class, row_no);
