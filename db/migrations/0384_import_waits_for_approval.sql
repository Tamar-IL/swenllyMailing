-- 0384_import_waits_for_approval.sql — an import the owner already approved goes on by itself once the account is approved.
-- release: compatible
-- The owner's second click is kept when a trial account is still waiting for our approval: when, who, and the digest of exactly
-- what they saw. The approval runs the same commit with the same digest; if anything differs, the click is forgotten and the
-- owner is asked again. Nothing here is a consent: the attestation stays where `ready` put it.
ALTER TABLE import_batches
  ADD COLUMN commit_asked_at     timestamptz,
  ADD COLUMN commit_asked_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN commit_asked_digest text,
  ADD CONSTRAINT import_batches_commit_asked_whole CHECK ((commit_asked_at IS NULL) = (commit_asked_digest IS NULL));

-- The setup steps: which saved list is held, and whether it waits for us or for the owner. Columns are appended.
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
      ORDER BY s.confirmed_at DESC, s.id DESC LIMIT 1)                            AS test_confirmed_to,
  -- appended in 0384
  (SELECT b.id FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL AND b.status = 'ready'
      ORDER BY (b.commit_asked_at IS NOT NULL) DESC, b.ready_expires_at DESC, b.id DESC LIMIT 1) AS recipients_held_batch_id,
  (SELECT count(*) FROM import_batches b WHERE b.tenant_id = t.id AND b.status = 'ready'
      AND b.commit_asked_at IS NOT NULL)::int                                      AS recipients_asked_count
FROM tenants t;
