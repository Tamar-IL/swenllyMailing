/**
 * apps/api/src/jobs/handlers/deliverFile.ts — run one file delivery (Phase 6/7).
 *
 * Thin on purpose: the decision lives in `domain/files/deliver.ts`, and this file exists only to
 * turn a job payload into that call. A `RateLimitedError` thrown by the pacing path or by the
 * provider is re-thrown so the worker applies its `retryAfterMs` to `jobs.run_after` — which is
 * exactly the mechanism architecture §4.2 specifies for pacing.
 */
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import type { Db } from '../../db/pool.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { deliverFileRequest, type DeliverDeps, type DeliverFilePayload } from '../../domain/files/deliver.ts';

export function deliverFileHandler(deps: DeliverDeps & { db: Db }): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as DeliverFilePayload;
    if (!payload?.tenantId || !payload.fileRequestId) {
      throw new Error('deliver_file: payload must carry tenantId and fileRequestId');
    }
    const tenant = await deps.db.withSystem((tx) => findTenantById(tx, payload.tenantId));
    if (!tenant) throw new Error(`deliver_file: tenant ${payload.tenantId} no longer exists`);
    await deliverFileRequest(deps, tenant, payload);
  };
}
