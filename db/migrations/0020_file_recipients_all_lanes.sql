-- 0020_file_recipients_all_lanes.sql — AC-F7's read path must cover EVERY lane.
--
-- DEFECT this fixes, found by `test/acceptance/AC-F7.share-audit.test.ts` (backend, Phase 6):
-- `v_file_recipients` (0008) is driven by `file_shares`, which only the PRIVATE-SHARE lane writes.
-- The ATTACHMENT lane grants no provider permission and creates no `file_shares` row — so the
-- screen UX §2.7 calls "מי קיבל את הקובץ הזה" showed NOTHING for a file delivered as an
-- attachment, which is the default lane for every file under `ATTACHMENT_MAX_BYTES` and therefore
-- most files. AC-F7 says "queryable as who has received this file", and it was not.
--
-- The fix inverts the drive: a DELIVERY is a granted `file_requests` row, whatever the lane, and
-- the provider-side rows hang off it. UX §2.7's own decision vocabulary confirms the intent —
-- `נשלח כקובץ מצורף` is one of its listed outcomes.
--
-- Every existing column keeps its name and meaning, so no consumer changes:
--   tenant_id, file_id, file_name, recipient_email, granted_at, revoked_at,
--   copy_id, copy_state, trust_basis, lane_id
-- `copy_id` and `copy_state` are NULL on the attachment lane, which is the truthful answer:
-- there is no provider object, so there is no copy.
--
-- security_invoker stays TRUE (data model §, `docs/lessons.md` database engineer 2026-09-07:
-- a view without it executes with the OWNER's rights and tunnels through every RLS policy).

DROP VIEW IF EXISTS v_file_recipients;

CREATE VIEW v_file_recipients WITH (security_invoker = true) AS
  SELECT r.tenant_id,
         r.file_id,
         f.name           AS file_name,
         r.requester_email AS recipient_email,
         r.resolved_at    AS granted_at,
         s.revoked_at,
         s.copy_id,
         c.state          AS copy_state,
         r.trust_basis,
         r.lane_id
    FROM file_requests r
    JOIN files f            ON f.tenant_id = r.tenant_id AND f.id = r.file_id
    -- LEFT: the attachment lane has no provider object and no permission to revoke.
    LEFT JOIN file_shares s ON s.tenant_id = r.tenant_id AND s.file_request_id = r.id
    LEFT JOIN file_copies c ON c.tenant_id = s.tenant_id AND c.id = s.copy_id
   WHERE r.state = 'granted'

  UNION ALL

  -- A share granted outside the request flow (a dashboard action, a re-provision, a backfill)
  -- is still a delivery and must appear. `file_request_id IS NULL` is what keeps this disjoint
  -- from the branch above, so no recipient is listed twice.
  SELECT s.tenant_id,
         s.file_id,
         f.name AS file_name,
         s.recipient_email,
         s.granted_at,
         s.revoked_at,
         s.copy_id,
         c.state AS copy_state,
         NULL::requester_trust AS trust_basis,
         NULL::delivery_lane   AS lane_id
    FROM file_shares s
    JOIN files f       ON f.tenant_id = s.tenant_id AND f.id = s.file_id
    JOIN file_copies c ON c.tenant_id = s.tenant_id AND c.id = s.copy_id
   WHERE s.file_request_id IS NULL;

COMMENT ON VIEW v_file_recipients IS
  'AC-F7 "who has received this file", across ALL lanes. Driven by granted file_requests so the '
  'attachment lane is included; file_shares rows with no request are unioned in. '
  'copy_id/copy_state are NULL on the attachment lane: there is no provider object.';

GRANT SELECT ON v_file_recipients TO swenlly_app;
