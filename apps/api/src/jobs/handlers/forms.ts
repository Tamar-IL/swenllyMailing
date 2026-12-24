/** apps/api/src/jobs/handlers/forms.ts: the jobs of a sign-up form, one transaction each; the rules are in `domain/forms/`. */
import type { Db } from '../../db/pool.ts';
import type { Queue } from '../queue.ts';
import type { JobHandler } from '../worker.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import { joinWaitingGroups } from '../../domain/forms/confirm.ts';
import { creditYes, type Yes } from '../../domain/forms/limits.ts';
import { processSignup } from '../../domain/forms/submit.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';

export function processFormSignupHandler(deps: { db: Db; queue: Queue; clock: Clock; logger: Logger; platformMailDomain: string; pendingTtlDays: number }): JobHandler {
  return async (job) => {
    const submissionId = String(job.payload['submissionId'] ?? '');
    if (!job.tenantId || submissionId === '') throw new Error('process_form_signup: tenantId and submissionId are required');
    const outcome = await deps.db.withTenant(job.tenantId, async (tx) => {
      const tenant = await findTenantById(tx, job.tenantId!);
      if (!tenant || tenant.status !== 'active') return 'gone' as const;
      return processSignup(tx, deps.queue, { tenant, submissionId, overAddress: job.payload['overAddress'] === true, at: deps.clock.now(), platformMailDomain: deps.platformMailDomain, ttlDays: tenant.pendingSubscriberTtlDays ?? deps.pendingTtlDays });
    });
    deps.logger.info({ tenantId: job.tenantId, submissionId, outcome }, 'form.processed');
  };
}

export function joinFormGroupsHandler(deps: { db: Db; queue: Queue; clock: Clock }): JobHandler {
  return async (job) => {
    if (!job.tenantId) throw new Error('join_form_groups: tenantId is required');
    await deps.db.withTenant(job.tenantId, (tx) => joinWaitingGroups(tx, deps.queue, job.tenantId!, String(job.payload['submissionId'] ?? ''), deps.clock.now()));
  };
}

export function creditFormYesHandler(deps: { db: Db; clock: Clock }): JobHandler {
  return async (job) => {
    if (!job.tenantId) throw new Error('credit_form_yes: tenantId is required');
    await deps.db.withSystem((tx) => creditYes(tx, job.tenantId!, job.payload as unknown as Yes, deps.clock.now()));
  };
}
