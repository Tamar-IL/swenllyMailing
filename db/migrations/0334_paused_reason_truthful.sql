-- 0334_paused_reason_truthful.sql — FT-2 Phase 2 fix round (critic 77 P2-m2, gates 76/77).
-- 0328 gave every legacy pause (paused_reason NULL) the code `operator`, and the UI said "stopped by the Swenlly
-- team". No code path ever writes `operator`: those pauses were the send job's own refusals (owner_inactive, an
-- audience check) from before 0327. A label must be true, so:
--   1. rows are re-labelled from the refusal the job audited (`broadcast.send_refused`, step `send_time`), when
--      that audit row names one of the known codes;
--   2. the rest get the neutral code `unrecorded` ("the reason was not recorded"), never `operator`;
--   3. `operator` stays in the allow-list for a hold an operator really places, and nothing else may write it
--      (the send job writes only the codes `pauseForRefusal` knows; a test greps the writers).
-- `owner_inactive` is also resumable from this round on (M-A): a resumable pause is one the owner can re-review.
ALTER TABLE broadcasts DROP CONSTRAINT broadcasts_paused_reason_shape;

-- BACKFILL-BEGIN (tests re-run exactly this statement)
UPDATE broadcasts b SET paused_reason = COALESCE(
    (SELECT a.detail ->> 'reason' FROM audit_log a
      WHERE a.tenant_id = b.tenant_id AND a.broadcast_id = b.id AND a.action = 'broadcast.send_refused'
        AND a.detail ->> 'step' = 'send_time'
        AND a.detail ->> 'reason' IN ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen', 'owner_inactive')
      ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1),
    'unrecorded')
 WHERE b.status = 'paused' AND b.paused_reason = 'operator';
-- BACKFILL-END

ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_paused_reason_shape CHECK (
  (status = 'paused') = (paused_reason IS NOT NULL)
  AND (paused_reason IS NULL OR paused_reason IN
    ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen', 'owner_inactive', 'operator', 'unrecorded')));
