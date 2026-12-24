-- 0381_approved_identity.sql — the sender details a message was approved with.
-- The footer and the "from" name are built from the business's details at send time. Without a copy, renaming the business
-- would silently change a message the owner had already read and approved. Written when a message is scheduled or an
-- automation is switched on ({name, line, extra}); NULL (every message approved before this) means the live details.
ALTER TABLE broadcasts ADD COLUMN approved_identity jsonb
  CHECK (approved_identity IS NULL OR jsonb_typeof(approved_identity) = 'object');
