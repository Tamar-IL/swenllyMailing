-- 0331_setup_state_details.sql — FT-2 Phase 3: the facts the setup screen shows beside a step's status
-- (expired-at, saved and confirmed counts, latest template name). Raw facts only, no now(). Columns are
-- appended, so the 0330 view keeps its shape.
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
  -- appended in 0331
  -- ① people on the qualifying lists ("saved" = the review's `new` count) and how many confirmed; both stay
  -- true after the list is fully sent, because the batch row is kept.
  (SELECT COALESCE(sum((b.counts ->> 'new')::int), 0) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.owner_ready_at IS NOT NULL AND b.status IN ('ready', 'committing', 'committed', 'halted'))::int AS recipients_saved_total,
  (SELECT COALESCE(sum(b.confirmed), 0) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.owner_ready_at IS NOT NULL AND b.status IN ('ready', 'committing', 'committed', 'halted'))::int AS recipients_confirmed_total,
  -- when the purge deleted the latest saved list (written by the sweep from the injected clock)
  (SELECT max(b.rows_purged_at) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.owner_ready_at IS NOT NULL AND b.status = 'expired')                  AS recipients_expired_at,
  -- ③ the name of the most recently owner-saved template
  (SELECT x.name::text FROM templates x WHERE x.tenant_id = t.id AND x.owner_saved_at IS NOT NULL
      ORDER BY x.owner_saved_at DESC, x.id DESC LIMIT 1)                          AS templates_latest_name
FROM tenants t;
