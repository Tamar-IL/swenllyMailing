/** apps/api/src/jobs/handlers/preferences.ts: group changes a reader asked for that waited for an approved mailing to get its list. */
import type { JobHandler } from '../worker.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Queue } from '../queue.ts';
import { syncAndWait } from '../../domain/preferences/service.ts';

export function syncPreferenceGroupsHandler(deps: { db: Db; queue: Queue; clock: Clock }): JobHandler {
  return async (job) => {
    const subscriberId = (job.payload as { subscriberId?: string }).subscriberId;
    if (!job.tenantId || !subscriberId) throw new Error('sync_preference_groups: tenantId and subscriberId are required');
    await deps.db.withTenant(job.tenantId, (tx) => syncAndWait(tx, deps.queue, job.tenantId!, subscriberId, deps.clock.now()));
  };
}
