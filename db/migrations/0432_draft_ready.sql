-- 0432_draft_ready.sql — an editor says a draft is ready, and an owner sends it or gives it back with a note.
-- release: compatible
-- `ready_at` asks an owner to look. It is never a permission: the send gate does not read it. The database clears it with
-- every change of the content or the audience, on its own trigger, so no path can leave it standing.
ALTER TABLE broadcasts
  ADD COLUMN ready_at    timestamptz,
  ADD COLUMN ready_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN returned_at timestamptz,
  ADD COLUMN returned_by uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN return_note text CHECK (length(return_note) <= 500);

CREATE INDEX broadcasts_ready ON broadcasts (tenant_id, ready_at) WHERE ready_at IS NOT NULL;

CREATE FUNCTION broadcasts_no_longer_ready() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.ready_at := NULL;
  NEW.ready_by := NULL;
  RETURN NEW;
END $$;

CREATE TRIGGER broadcasts_no_longer_ready BEFORE UPDATE ON broadcasts
  FOR EACH ROW WHEN (OLD.ready_at IS NOT NULL AND (NEW.subject IS DISTINCT FROM OLD.subject OR NEW.subject_b IS DISTINCT FROM OLD.subject_b
    OR NEW.body_text IS DISTINCT FROM OLD.body_text OR NEW.body_html IS DISTINCT FROM OLD.body_html
    OR NEW.design IS DISTINCT FROM OLD.design OR NEW.unfinished IS DISTINCT FROM OLD.unfinished
    OR NEW.audience_kind IS DISTINCT FROM OLD.audience_kind
    OR NEW.audience_group_id IS DISTINCT FROM OLD.audience_group_id
    OR NEW.status IS DISTINCT FROM OLD.status))
  EXECUTE FUNCTION broadcasts_no_longer_ready();
