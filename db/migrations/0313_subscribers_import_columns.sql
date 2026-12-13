-- 0313_subscribers_import_columns.sql — FT-2 Phase 1a (docs/design/20-ft2-architecture.md §2.7, §2.9).
--
-- `display_name` and `import_batch_id` for imported people, and the guard that makes
-- `subscribers.source` IMMUTABLE after insert: the reply routing (§2.9) keys on `source = 'import'`,
-- so "may we mail this person" must never depend on a second, racy read or on a later UPDATE.
ALTER TABLE subscribers
  ADD COLUMN display_name    text CHECK (display_name IS NULL OR length(display_name) <= 100),
  ADD COLUMN import_batch_id uuid,
  ADD CONSTRAINT subscribers_import_batch_fkey
    FOREIGN KEY (tenant_id, import_batch_id) REFERENCES import_batches (tenant_id, id)
    ON DELETE SET NULL (import_batch_id);

CREATE INDEX subscribers_by_import_batch ON subscribers (tenant_id, import_batch_id)
  WHERE import_batch_id IS NOT NULL;

CREATE FUNCTION subscribers_freeze_source() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source IS DISTINCT FROM OLD.source THEN
    RAISE EXCEPTION 'subscribers.source is immutable after insert (subscriber %)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER subscribers_freeze_source BEFORE UPDATE OF source ON subscribers
  FOR EACH ROW EXECUTE FUNCTION subscribers_freeze_source();
