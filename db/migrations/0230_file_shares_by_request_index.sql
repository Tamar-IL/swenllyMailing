-- 0230_file_shares_by_request_index.sql — the index `v_file_recipients`'s driving join has always
-- needed, made necessary now that the view is actually wired into a hot read path.
--
-- QA3-01 (`docs/review/34-qa-drive.md` §3, `docs/design/13-orchestrator-decisions.md` Round 14
-- additions): `domain/dashboard/files.ts`'s `FILE_COLUMNS.recipient_count` (one correlated
-- subquery PER ROW of the Files list) and `readFileLedgerSummary` now both query
-- `v_file_recipients` instead of `file_shares` directly, so that the attachment lane (which
-- writes no `file_shares` row at all) stops being invisible to "who has received this file".
--
-- `v_file_recipients` (migrations 0020/0217) joins `file_shares` to `file_requests` on
-- `s.tenant_id = r.tenant_id AND s.file_request_id = r.id` — but `file_shares` has never carried
-- an index on `(tenant_id, file_request_id)`, only on `(tenant_id, file_id, granted_at)` and
-- `(tenant_id, recipient_email)` (migration 0006). Postgres does not index a foreign key column
-- automatically. That join predicate was previously reachable only from `AC-F7.share-audit`'s own
-- direct `v_file_recipients` reads (low volume, test-only); it is now on the Files list, file
-- detail, and the global file-log for every tenant, so a sequential scan of `file_shares` per file
-- row is no longer an acceptable plan.
CREATE INDEX file_shares_by_request ON file_shares (tenant_id, file_request_id)
  WHERE file_request_id IS NOT NULL;
