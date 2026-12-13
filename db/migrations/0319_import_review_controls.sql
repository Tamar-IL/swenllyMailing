-- 0319_import_review_controls.sql — FT-2 Phase 1b review-screen controls (doc 21 section 7.1-7.3).
--   owner_excluded (class)  : a row the owner took out of the import on the review screen. Classified from
--                             import_rows.owner_excluded, so a recount keeps it and `new` never includes it.
--   original_filename       : shown on the review screen ("{filename} uploaded at ..."). Owner free text:
--                             nulled with the rows when a staged or held list expires.
--   encoding_override       : the owner's fix for a mis-detected CSV encoding (re-decoded from the stored
--                             cells; the uploaded file itself stays deleted right after the parse).
--   dup_of_row              : for duplicate_in_file rows, the first row with the same address ("appears in row k").
ALTER TYPE import_row_class ADD VALUE IF NOT EXISTS 'owner_excluded';
ALTER TABLE import_batches
  ADD COLUMN original_filename text CHECK (original_filename IS NULL OR length(original_filename) BETWEEN 1 AND 255),
  ADD COLUMN encoding_override text CHECK (encoding_override IS NULL OR encoding_override IN ('utf-8', 'windows-1255'));
ALTER TABLE import_rows
  ADD COLUMN owner_excluded boolean NOT NULL DEFAULT false,
  ADD COLUMN dup_of_row integer CHECK (dup_of_row IS NULL OR dup_of_row >= 1);
