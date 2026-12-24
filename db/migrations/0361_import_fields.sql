-- 0361_import_fields.sql — the columns of an imported file that go into the owner's own fields.
-- `field_values` is {fieldId: value} already checked against the field's kind; it is cleared with the row like the rest.
-- `field_issues` is {fieldId: how many cells could not be read}: counts only, no cell text.
ALTER TABLE import_rows    ADD COLUMN field_values jsonb CHECK (field_values IS NULL OR jsonb_typeof(field_values) = 'object');
ALTER TABLE import_batches ADD COLUMN field_issues jsonb NOT NULL DEFAULT '{}'::jsonb,
                           ADD COLUMN fields_updated_at timestamptz;
