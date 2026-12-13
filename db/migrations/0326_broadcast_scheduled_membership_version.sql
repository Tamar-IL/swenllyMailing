-- 0326 (FT-2 Phase 2, AppSec 72 M-1): the group's `membership_version` as it stood when the owner scheduled the
-- send. The send job compares it with the live version BEFORE it materialises; a mismatch pauses the broadcast
-- (`audience_changed`) and the owner reviews again. NULL = scheduled before this column (or no group): not compared.
-- Written by `scheduleSend` only, in the scheduling transaction; the content guard trigger does not touch it.
ALTER TABLE broadcasts ADD COLUMN scheduled_membership_version bigint;
