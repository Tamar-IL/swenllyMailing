/** apps/api/src/jobs/handlers/webhooks.ts — the outgoing webhook job, and the sweep of its log. */
import type { JobHandler } from '../worker.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import { IDEMPOTENCY_HOURS } from '../../domain/publicapi/idempotency.ts';
import { deliverWebhook, type DeliverDeps } from '../../domain/webhooks/deliver.ts';
import { purgeApiRecords } from '../../domain/webhooks/service.ts';

export const deliverWebhookHandler = (deps: DeliverDeps): JobHandler => async (job) => {
  const id = job.payload['deliveryId'];
  if (typeof id !== 'string' || !job.tenantId) throw new Error('deliver_webhook: payload must carry deliveryId, and the job a tenant');
  await deliverWebhook(deps, job.tenantId, id);
};

/** Tenant by tenant: one account's failure is logged and the rest are still swept. */
export const purgeApiRecordsHandler = (deps: { db: Db; clock: Clock; logger: Logger }): JobHandler => async () => {
  const tenants = await deps.db.withSystem(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM tenants ORDER BY created_at`)).rows);
  let deliveries = 0, answers = 0;
  for (const t of tenants) {
    try {
      const r = await deps.db.withTenant(t.id, (tx) => purgeApiRecords(tx, t.id, deps.clock.now(), IDEMPOTENCY_HOURS));
      deliveries += r.deliveries; answers += r.answers;
    } catch (err) { deps.logger.error({ tenantId: t.id, err: err instanceof Error ? err.message : String(err) }, 'purge.api_records_failed'); }
  }
  deps.logger.info({ deliveries, answers }, 'purge.api_records');
};
