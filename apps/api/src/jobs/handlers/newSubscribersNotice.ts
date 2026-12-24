/** apps/api/src/jobs/handlers/newSubscribersNotice.ts — "N people joined in the last hour" (`domain/mail/ownerNotices.ts`). */
import type { JobHandler } from '../worker.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Queue } from '../queue.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { sendNewSubscribers } from '../../domain/mail/ownerNotices.ts';

export function newSubscribersNoticeHandler(deps: { db: Db; queue: Queue; clock: Clock }): JobHandler {
  return async (job) => {
    const from = new Date(String(job.payload['from'])); const to = new Date(String(job.payload['to']));
    if (!job.tenantId || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new Error('new_subscribers_notice: payload must carry a tenant and the hour');
    await deps.db.withTenant(job.tenantId, async (tx) => {
      const tenant = await findTenantById(tx, job.tenantId!);
      if (tenant) await sendNewSubscribers(tx, deps.queue, tenant, from, to, deps.clock.now());
    });
  };
}
