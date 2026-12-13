-- 0321: an exclusion belongs to the ADDRESS, not to a row number (doc 24, CR-4 / CR-6). The set lives on the batch,
-- is pruned to addresses still present after every remap, and is emptied whenever the rows are purged or cancelled.
ALTER TABLE import_batches ADD COLUMN excluded_emails text[] NOT NULL DEFAULT '{}';
UPDATE import_batches b SET excluded_emails = COALESCE((
  SELECT array_agg(DISTINCT r.email::text) FROM import_rows r
   WHERE r.tenant_id = b.tenant_id AND r.batch_id = b.id AND r.owner_excluded AND r.email IS NOT NULL), '{}');
ALTER TABLE import_rows DROP COLUMN owner_excluded;
