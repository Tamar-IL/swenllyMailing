-- 0320: true when the decoded CSV text was identical before and after normalisation (NFC, bidi/control stripping),
-- i.e. the cells still determine the uploaded bytes. The encoding override is offered only then (AppSec 68, L-3).
ALTER TABLE import_batches ADD COLUMN decode_exact boolean;
