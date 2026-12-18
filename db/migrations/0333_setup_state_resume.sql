-- 0333_setup_state_resume.sql — FT-2 Phase 3 fix round (QA 76, critic 77, founder F-H). Raw facts only, no now();
-- columns are appended, so 0331's shape is kept.
--  * F-H: `active_subscribers_count` — ACTIVE, non-test subscribers however they got there (an email sign-up counts).
--    Step ① is done when it is above zero.
--  * P3-L1: `recipients_ready_count` — saved lists still in status `ready`, so the derivation can compare the
--    list's `ready_expires_at` with the injected clock instead of waiting for the hourly sweep.
--  * P3-S2 (resume): `recipients_open_batch_id` — the live staged batch the owner can continue (the one with the
--    latest `staged_expires_at`; whether it is still live is decided against the injected clock); and the pending
--    test send (id, status facts, the address it went to) so step ④ can land on the "הגיע" button.
--  * P3-S3: `test_confirmed_to` — the address of the latest CONFIRMED test, so "נשלח אל" names a real address.
CREATE OR REPLACE VIEW v_setup_state WITH (security_invoker = true) AS
SELECT
  t.id AS tenant_id,
  (SELECT count(*) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
      AND b.status IN ('ready', 'committing', 'committed', 'halted'))::int        AS recipients_done_count,
  (SELECT count(*) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
      AND b.status = 'expired')::int                                              AS recipients_expired_count,
  (SELECT max(b.staged_expires_at) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.status IN ('uploaded', 'parsing', 'staged', 'mapped'))                AS recipients_staged_expires_at,
  (SELECT max(b.ready_expires_at) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.owner_ready_at IS NOT NULL AND b.status = 'ready')                    AS recipients_ready_expires_at,
  (SELECT count(*) FROM groups g WHERE g.tenant_id = t.id AND g.archived_at IS NULL
      AND g.owner_saved_at IS NOT NULL)::int                                      AS groups_done_count,
  (SELECT count(*) FROM groups g WHERE g.tenant_id = t.id AND g.archived_at IS NULL
      AND g.name_origin = 'assistant' AND g.owner_saved_at IS NULL)::int          AS groups_pending_count,
  (SELECT count(*) FROM templates x WHERE x.tenant_id = t.id
      AND x.owner_saved_at IS NOT NULL)::int                                      AS templates_done_count,
  (SELECT count(*) FROM templates x WHERE x.tenant_id = t.id
      AND x.created_by_actor = 'assistant' AND x.owner_saved_at IS NULL)::int     AS templates_pending_count,
  (SELECT count(*) FROM broadcasts d WHERE d.tenant_id = t.id AND d.status = 'draft')::int AS drafts_count,
  (SELECT count(*) FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NOT NULL)::int AS test_done_count,
  (SELECT count(*) FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NULL
      AND s.failed_at IS NULL)::int                                               AS test_pending_count,
  (SELECT COALESCE(sum((b.counts ->> 'new')::int), 0) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.owner_ready_at IS NOT NULL AND b.status IN ('ready', 'committing', 'committed', 'halted'))::int AS recipients_saved_total,
  (SELECT COALESCE(sum(b.confirmed), 0) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.owner_ready_at IS NOT NULL AND b.status IN ('ready', 'committing', 'committed', 'halted'))::int AS recipients_confirmed_total,
  (SELECT max(b.rows_purged_at) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.owner_ready_at IS NOT NULL AND b.status = 'expired')                  AS recipients_expired_at,
  (SELECT x.name::text FROM templates x WHERE x.tenant_id = t.id AND x.owner_saved_at IS NOT NULL
      ORDER BY x.owner_saved_at DESC, x.id DESC LIMIT 1)                          AS templates_latest_name,
  -- appended in 0333
  (SELECT count(*) FROM subscribers s WHERE s.tenant_id = t.id AND s.status = 'ACTIVE' AND NOT s.is_test)::int AS active_subscribers_count,
  (SELECT count(*) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
      AND b.status = 'ready')::int                                                AS recipients_ready_count,
  (SELECT b.id FROM import_batches b WHERE b.tenant_id = t.id
      AND b.status IN ('uploaded', 'parsing', 'staged', 'mapped')
      ORDER BY b.staged_expires_at DESC NULLS LAST, b.id DESC LIMIT 1)            AS recipients_open_batch_id,
  (SELECT s.id FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NULL AND s.failed_at IS NULL
      ORDER BY s.requested_at DESC, s.id DESC LIMIT 1)                            AS test_pending_id,
  (SELECT s.sent_at IS NOT NULL FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NULL AND s.failed_at IS NULL
      ORDER BY s.requested_at DESC, s.id DESC LIMIT 1)                            AS test_pending_sent,
  (SELECT s.sent_to::text FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NULL AND s.failed_at IS NULL
      ORDER BY s.requested_at DESC, s.id DESC LIMIT 1)                            AS test_pending_sent_to,
  (SELECT s.sent_to::text FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NOT NULL
      ORDER BY s.confirmed_at DESC, s.id DESC LIMIT 1)                            AS test_confirmed_to
FROM tenants t;
