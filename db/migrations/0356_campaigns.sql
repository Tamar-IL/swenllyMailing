-- 0356_campaigns.sql — the campaigns screen: a private name, folders, archive, "last edited".
--
-- None of these columns is CONTENT. They are not read by the renderer, are not in the review digest, and do not
-- appear in `broadcasts_content_change`, so naming or filing a mailing never invalidates a review and is allowed in any
-- state. The assistant's column grants do not include them: the owner's private name never reaches the model.
CREATE TABLE campaign_folders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name        citext NOT NULL CHECK (btrim(name::text) <> '' AND length(name::text) <= 40),
  created_at  timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

ALTER TABLE broadcasts
  ADD COLUMN internal_name text CHECK (internal_name IS NULL OR (btrim(internal_name) <> '' AND length(internal_name) <= 100)),
  ADD COLUMN folder_id     uuid,
  ADD COLUMN archived_at   timestamptz,
  -- Same source as `created_at` (the column default), which it is sorted beside. Moves only with content or audience.
  ADD COLUMN edited_at     timestamptz,
  ADD CONSTRAINT broadcasts_folder_fk FOREIGN KEY (tenant_id, folder_id)
    REFERENCES campaign_folders (tenant_id, id) ON DELETE SET NULL (folder_id),
  -- Only a finished mailing can be put away. A draft or a running send can therefore never be hidden, whatever races.
  ADD CONSTRAINT broadcasts_archived_is_finished CHECK (archived_at IS NULL OR status IN ('sent', 'cancelled', 'failed'));

CREATE INDEX broadcasts_by_folder ON broadcasts (tenant_id, folder_id) WHERE folder_id IS NOT NULL;

CREATE FUNCTION broadcasts_edited() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.edited_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER broadcasts_edited BEFORE UPDATE ON broadcasts
  FOR EACH ROW WHEN (NEW.subject IS DISTINCT FROM OLD.subject OR NEW.subject_b IS DISTINCT FROM OLD.subject_b
    OR NEW.body_text IS DISTINCT FROM OLD.body_text OR NEW.body_html IS DISTINCT FROM OLD.body_html
    OR NEW.design IS DISTINCT FROM OLD.design OR NEW.audience_kind IS DISTINCT FROM OLD.audience_kind
    OR NEW.audience_group_id IS DISTINCT FROM OLD.audience_group_id)
  EXECUTE FUNCTION broadcasts_edited();

-- A mailing that left draft is evidence of what was sent to whom. The application may delete a draft and nothing else,
-- and not a draft that reached a person (a message of a paused automation reads `draft`). The cascades that remove a whole
-- account run as the table owner and are not affected.
CREATE FUNCTION broadcasts_guard_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' OR EXISTS (
       SELECT 1 FROM broadcast_recipients r WHERE r.tenant_id = OLD.tenant_id AND r.broadcast_id = OLD.id
          AND r.status IN ('sending', 'sent', 'delivered', 'bounced', 'complained')) THEN
    RAISE EXCEPTION 'broadcast % is evidence of a send (%): it can be archived, not deleted', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER broadcasts_guard_delete BEFORE DELETE ON broadcasts
  FOR EACH ROW WHEN (current_user IN ('swenlly_app', 'swenlly_assistant')) EXECUTE FUNCTION broadcasts_guard_delete();
