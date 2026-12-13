-- 0322_templates.sql — FT-2 Phase 2 (docs/design/20-ft2-architecture.md §4): text-only templates.
--
-- A template is a saved subject + plain-text body. It has NO `body_html` column and no file block
-- (`{{swenlly:...}}`) is ever stored in one: file blocks are chosen per send in the composer, and
-- the locked footer, the advertising label and the sender identity are appended at render time
-- from tenant settings, so a template cannot override them (FT2-AC-7).
--
-- ONE CLOCK: no column here defaults to `now()`. Every timestamp is written by the application
-- from the injected clock, and `updated_at` is written by it too (no `set_updated_at` trigger).
--
-- Owner-saved templates are immutable to the assistant (decision B4). The `swenlly_assistant` role
-- does not exist yet (doc 20 §9 builds it in Phase 4), so its policy cannot be written here; what
-- Phase 2 ships is everything that policy will stand on: `created_by_actor`, `owner_saved_at`, and
-- a guard that makes the provenance columns write-once for EVERY role.
CREATE TYPE template_actor AS ENUM ('user', 'assistant');

CREATE TABLE templates (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name                    citext NOT NULL CHECK (length(btrim(name::text)) BETWEEN 1 AND 60),
  subject                 text   NOT NULL CHECK (btrim(subject) <> '' AND length(subject) <= 200),
  body_text               text   NOT NULL CHECK (btrim(body_text) <> '' AND length(body_text) <= 50000),
  content_version         integer NOT NULL DEFAULT 1 CHECK (content_version >= 1),
  lint_status             broadcast_lint_status NOT NULL DEFAULT 'unchecked',
  lint_findings           jsonb NOT NULL DEFAULT '[]'::jsonb,
  lint_checked_at         timestamptz,
  created_by_actor        template_actor NOT NULL DEFAULT 'user',
  created_by_user_id      uuid REFERENCES users (id),
  owner_saved_at          timestamptz,
  derived_from_template_id uuid,
  created_at              timestamptz NOT NULL,
  updated_at              timestamptz NOT NULL,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, derived_from_template_id) REFERENCES templates (tenant_id, id)
    ON DELETE SET NULL (derived_from_template_id),
  -- A user-created template is owner-saved by construction; only the assistant may leave one unsaved.
  CONSTRAINT templates_owner_saved_unless_assistant
    CHECK (created_by_actor = 'assistant' OR owner_saved_at IS NOT NULL),
  -- Text only, enforced by the database as well as the service: no file block in subject or body.
  CONSTRAINT templates_no_file_block
    CHECK (subject !~* '\{\{\s*swenlly\s*:' AND body_text !~* '\{\{\s*swenlly\s*:')
);
CREATE INDEX templates_by_tenant ON templates (tenant_id, updated_at DESC);

-- Provenance is write-once; `content_version` moves only with the content (never set by a caller).
CREATE FUNCTION templates_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'templates.tenant_id is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.created_by_actor IS DISTINCT FROM OLD.created_by_actor THEN
    RAISE EXCEPTION 'templates.created_by_actor is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.owner_saved_at IS NOT NULL AND NEW.owner_saved_at IS DISTINCT FROM OLD.owner_saved_at THEN
    RAISE EXCEPTION 'an owner-saved template cannot be un-saved or re-saved' USING ERRCODE = 'check_violation';
  END IF;
  NEW.content_version := OLD.content_version;
  IF NEW.subject IS DISTINCT FROM OLD.subject OR NEW.body_text IS DISTINCT FROM OLD.body_text THEN
    NEW.content_version := OLD.content_version + 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER templates_guard BEFORE UPDATE ON templates
  FOR EACH ROW EXECUTE FUNCTION templates_guard();
