-- 0366_pause_picture_missing.sql — a message whose picture is gone, or is not the one that was approved, when it leaves.
-- The content is frozen, so the owner cannot put another picture in it: the pause is not resumable, like `operator`. The
-- owner reads why, and starts again from a copy.
ALTER TABLE broadcasts DROP CONSTRAINT broadcasts_paused_reason_shape;
ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_paused_reason_shape CHECK (
  (status = 'paused') = (paused_reason IS NOT NULL)
  AND (paused_reason IS NULL OR paused_reason IN
    ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen', 'plan_limit', 'owner_inactive', 'picture_missing', 'operator', 'unrecorded')));

-- The sweep reads one account's hidden pictures.
CREATE INDEX pictures_hidden ON pictures (tenant_id, deleted_at) WHERE deleted_at IS NOT NULL;
