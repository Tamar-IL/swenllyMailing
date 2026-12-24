-- 0401_signup_forms.sql: sign-up forms on the web.
--
-- `signup_forms` is the form and the owner's working copy (`draft`). What readers see is a row of `signup_form_versions`,
-- which is never changed or deleted: it holds the consent sentence a person was shown, so it is evidence.
--
-- `signup_forms` is DUAL class for one reason: `/f/<token>` arrives with no tenant, and the token has to be turned into
-- one. swenlly_system may read three columns (id, tenant_id, token) and nothing else (db/policies/rls.sql).
CREATE TYPE signup_form_status AS ENUM ('draft', 'active', 'paused', 'archived', 'deleted');

CREATE TABLE signup_forms (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name         citext NOT NULL CHECK (length(name::text) BETWEEN 1 AND 60),
  token        text NOT NULL UNIQUE CHECK (token ~ '^[a-z2-7]{26}$'),
  status       signup_form_status NOT NULL DEFAULT 'draft',
  draft        jsonb NOT NULL,
  -- Goes up with every save of the working copy: two open tabs cannot overwrite each other, and publishing names the copy it saw.
  draft_rev    integer NOT NULL DEFAULT 1,
  -- The version readers see; NULL until the first publish.
  version      integer,
  published_rev integer,
  created_by   uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL,
  updated_at   timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  CONSTRAINT signup_forms_live_has_version CHECK (status NOT IN ('active', 'paused') OR version IS NOT NULL)
);
CREATE UNIQUE INDEX signup_forms_name ON signup_forms (tenant_id, name) WHERE status <> 'deleted';

CREATE TABLE signup_form_versions (
  tenant_id    uuid NOT NULL,
  form_id      uuid NOT NULL,
  version      integer NOT NULL CHECK (version >= 1),
  content      jsonb NOT NULL,
  created_by   uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, form_id, version),
  FOREIGN KEY (tenant_id, form_id) REFERENCES signup_forms (tenant_id, id) ON DELETE CASCADE
);

-- One request through a form. It changes nothing about anybody: what was typed waits here until the person answers the
-- mail sent to that address, and is erased once it was used, refused or ran out (`domain/forms/retention.ts`).
CREATE TYPE signup_state AS ENUM ('received', 'mailed', 'confirmed', 'declined', 'dropped', 'expired');
CREATE TABLE signup_form_submissions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  form_id       uuid NOT NULL,
  form_version  integer NOT NULL,
  state         signup_state NOT NULL DEFAULT 'received',
  is_test       boolean NOT NULL DEFAULT false,
  email         citext,
  display_name  text CHECK (length(display_name) <= 100),
  field_values  jsonb,
  ip            inet,
  confirm_token text UNIQUE CHECK (confirm_token ~ '^[a-z2-7]{26}$'),
  submitted_at  timestamptz NOT NULL,
  expires_at    timestamptz NOT NULL,
  mailed_at     timestamptz,
  clarified_at  timestamptz,
  decided_at    timestamptz,
  subscriber_id uuid,
  -- Groups the person joins once a mailing that is already scheduled to them has gone out as reviewed.
  waiting_groups uuid[] NOT NULL DEFAULT '{}',
  FOREIGN KEY (tenant_id, form_id, form_version) REFERENCES signup_form_versions (tenant_id, form_id, version) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE SET NULL (subscriber_id),
  CONSTRAINT signup_open_is_complete CHECK (state NOT IN ('received', 'mailed') OR (email IS NOT NULL AND confirm_token IS NOT NULL)),
  CONSTRAINT signup_dropped_is_empty CHECK (state NOT IN ('dropped', 'expired')
    OR (email IS NULL AND display_name IS NULL AND field_values IS NULL AND ip IS NULL AND confirm_token IS NULL)),
  CONSTRAINT signup_decided CHECK (state NOT IN ('confirmed', 'declined') OR decided_at IS NOT NULL)
);
CREATE INDEX signup_by_form ON signup_form_submissions (tenant_id, form_id, submitted_at DESC, id);
CREATE INDEX signup_by_email ON signup_form_submissions (tenant_id, email) WHERE email IS NOT NULL;
CREATE INDEX signup_by_subscriber ON signup_form_submissions (tenant_id, subscriber_id, form_id) WHERE subscriber_id IS NOT NULL;
CREATE INDEX signup_open ON signup_form_submissions (tenant_id, expires_at) WHERE email IS NOT NULL;
