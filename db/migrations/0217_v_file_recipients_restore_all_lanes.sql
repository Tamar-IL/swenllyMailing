-- 0217_v_file_recipients_restore_all_lanes.sql — restores `0020`'s driving table after `0215`
-- silently reverted it.
--
-- REGRESSION this fixes, found by `AC-F7.share-audit.test.ts` ("who has received this file
-- answers per file, under RLS") going red after the Drive-backend merge, though it was green
-- (422/422 acceptance) at the merge base:
--
-- `0215_v_file_recipients_storage_kind.sql` added the `storage_kind` column architecture §3.3
-- asked for, but it rebuilt the view `FROM file_shares` — re-deriving `v_file_recipients` from
-- memory (0008's ORIGINAL definition) instead of from its CURRENT one (`0020`). That silently
-- reverted the exact defect `0020` fixed: `file_shares` is written ONLY by the private-share
-- lane, so a file delivered on the ATTACHMENT lane — no provider permission, no `file_shares`
-- row, and the DEFAULT lane for every file under `ATTACHMENT_MAX_BYTES`, i.e. most files —
-- disappeared from "who has received this file" entirely. The Drive engineer's report called
-- this pre-existing; it is not — it is `0020` undone by `0215`, three months to the day after
-- `0020` was written to fix the identical symptom (docs/lessons.md, 2026-09-08).
--
-- THE FIX: drive the view from granted `file_requests` again (every lane produces one), and hang
-- `storage_kind` off the delivery via LEFT JOINs to `file_shares` -> `file_copies` ->
-- `storage_accounts`, so it is NULL wherever there is no provider object to have a kind:
--   - attachment lane: no `file_shares` row at all -> `storage_kind` NULL (same truthful-NULL
--     rule `0020` already applied to `copy_id`/`copy_state` for this lane; `lane_id='attachment'`
--     already says how it was delivered, so overloading `storage_kind` with a non-enum literal
--     would be a second, redundant vocabulary for the same fact).
--   - private-share lane on a RETIRED/rotated copy, or any row whose `file_copies` predates
--     `storage_account_id` being resolvable: still LEFT JOIN, still NULL rather than a query
--     failure — `docs/32-api.md` never promises `storage_kind` is non-null.
--   - private-share lane, normal case: the owning `storage_accounts.kind` — `'customer_drive'`
--     for a tenant's own connected Drive, `'private_share'` for the platform account (the
--     dashboard read model maps every non-`customer_drive` kind to "central"; this view hands
--     back the raw enum text, same contract `0215` set).
--
-- Every column keeps its name and meaning, matching `0020`'s own guarantee plus `0215`'s addition:
--   tenant_id, file_id, file_name, recipient_email, granted_at, revoked_at,
--   copy_id, copy_state, trust_basis, lane_id, storage_kind
--
-- security_invoker stays TRUE (docs/lessons.md, database engineer 2026-09-07: a view without it
-- executes with the OWNER's rights and tunnels through every RLS policy) — unchanged by this
-- migration, restated here only so the next rewrite of this view copies it forward too.

DROP VIEW IF EXISTS v_file_recipients;

CREATE VIEW v_file_recipients WITH (security_invoker = true) AS
  SELECT r.tenant_id,
         r.file_id,
         f.name            AS file_name,
         r.requester_email AS recipient_email,
         r.resolved_at     AS granted_at,
         s.revoked_at,
         s.copy_id,
         c.state           AS copy_state,
         r.trust_basis,
         r.lane_id,
         sa.kind::text     AS storage_kind
    FROM file_requests r
    JOIN files f            ON f.tenant_id = r.tenant_id AND f.id = r.file_id
    -- LEFT: the attachment lane has no provider object and no permission to revoke.
    LEFT JOIN file_shares s ON s.tenant_id = r.tenant_id AND s.file_request_id = r.id
    LEFT JOIN file_copies c ON c.tenant_id = s.tenant_id AND c.id = s.copy_id
    -- LEFT: no copy (attachment lane) means no storage account and a NULL, truthful, storage_kind.
    LEFT JOIN storage_accounts sa ON sa.id = c.storage_account_id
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
         NULL::delivery_lane   AS lane_id,
         sa.kind::text         AS storage_kind
    FROM file_shares s
    JOIN files f       ON f.tenant_id = s.tenant_id AND f.id = s.file_id
    JOIN file_copies c ON c.tenant_id = s.tenant_id AND c.id = s.copy_id
    LEFT JOIN storage_accounts sa ON sa.id = c.storage_account_id
   WHERE s.file_request_id IS NULL;

COMMENT ON VIEW v_file_recipients IS
  'AC-F7 "who has received this file", across ALL lanes. Driven by granted file_requests so the '
  'attachment lane is included; file_shares rows with no request are unioned in. '
  'copy_id/copy_state/storage_kind are NULL on the attachment lane: there is no provider object.';

GRANT SELECT ON v_file_recipients TO swenlly_app;
