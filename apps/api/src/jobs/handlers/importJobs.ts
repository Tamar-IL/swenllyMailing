/**
 * jobs/handlers/importJobs.ts — the three FT-2 import jobs. Thin on purpose: every rule lives in
 * `domain/import/service.ts`, which is also what the tests drive.
 */
import type { JobHandler } from '../worker.ts';
import type { Db } from '../../db/pool.ts';
import type { Logger } from '../../lib/logger.ts';
import { commitBatchJob, parseBatchJob, purgeImportsAllTenants, releaseHeldImports, type ImportDeps } from '../../domain/import/service.ts';

type BatchPayload = { batchId: string; blobKey?: string; ownerEmail?: string };

export function importParseHandler(deps: { db: Db; imports: ImportDeps }): JobHandler {
  return async (job) => {
    const p = job.payload as unknown as BatchPayload;
    if (!job.tenantId || !p?.batchId || !p.blobKey) throw new Error('import_parse: payload must carry tenant, batchId and blobKey');
    await parseBatchJob(deps.db, deps.imports, { tenantId: job.tenantId, batchId: p.batchId, blobKey: p.blobKey, lastAttempt: job.attempts >= job.maxAttempts });
  };
}

export function importCommitHandler(deps: { db: Db; imports: ImportDeps }): JobHandler {
  return async (job) => {
    const p = job.payload as unknown as BatchPayload;
    if (!job.tenantId || !p?.batchId) throw new Error('import_commit: payload must carry tenant and batchId');
    await commitBatchJob(deps.db, deps.imports, { tenantId: job.tenantId, batchId: p.batchId, ownerEmail: p.ownerEmail ?? '' });
  };
}

export function releaseHeldImportsHandler(deps: { db: Db; imports: ImportDeps }): JobHandler {
  return async (job) => {
    if (!job.tenantId) throw new Error('release_held_imports: the job must carry a tenant');
    await releaseHeldImports(deps.db, deps.imports, { tenantId: job.tenantId, approved: job.payload['approved'] === true });
  };
}

export function purgeImportRowsHandler(deps: { db: Db; imports: ImportDeps; logger: Logger }): JobHandler {
  return async () => {
    const r = await purgeImportsAllTenants(deps.db, deps.imports);
    deps.logger.info(r, 'purge_import_rows');
  };
}
