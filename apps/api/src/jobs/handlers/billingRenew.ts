/**
 * apps/api/src/jobs/handlers/billingRenew.ts — one tenant's due billing step (§5.1).
 *
 * Thin by design: the decision and the money flow live in `domain/billing/renewal.ts`. A provider
 * outage throws out of `processDueAccount`, so the job layer retries it — never counted as a
 * declined attempt against the customer.
 */
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import type { JobRecord } from '../queue.ts';
import type { JobHandler } from '../worker.ts';
import { processDueAccount, type BillingDeps } from '../../domain/billing/renewal.ts';

export function billingRenewHandler(deps: BillingDeps & { clock: Clock; logger: Logger }): JobHandler {
  return async (job: JobRecord) => {
    if (!job.tenantId) throw new Error('billing_renew: the job must carry a tenantId');
    const outcome = await processDueAccount(deps, job.tenantId, deps.clock.now());
    deps.logger.info({ tenantId: job.tenantId, outcome: outcome.kind,
      ...(outcome.kind === 'charged' ? { result: outcome.result.status } : {}) }, 'billing.step');
  };
}
