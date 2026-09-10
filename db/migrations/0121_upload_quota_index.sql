-- 0121_upload_quota_index.sql — the per-tenant upload quota (AppSec L-3, `docs/review/20-appsec.md`):
-- "no per-tenant storage quota on file uploads... an authenticated-but-malicious tenant owner can
-- upload an unbounded number of files and fill the shared blob store / disk... Low severity, fix
-- optional." This closes it.
--
-- `files_by_tenant (tenant_id, created_at DESC) WHERE status='active'` (0006) already indexes
-- "this tenant's active files", but it does not carry `size_bytes` — `getTenantFileUsage`'s
-- `sum(size_bytes)` would still visit the heap for every active row. Every upload now runs that
-- query (`domain/files/upload.ts`), so it goes from "a dashboard read, occasionally" to "a check
-- on the write path, every time" — worth its own INCLUDE index rather than widening 0006's, which
-- is tuned for a different access pattern (ORDER BY created_at, for the file list).
CREATE INDEX files_active_by_tenant_usage ON files (tenant_id) INCLUDE (size_bytes)
  WHERE status = 'active';
