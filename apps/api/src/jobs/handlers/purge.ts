/**
 * apps/api/src/jobs/handlers/purge.ts — the retention sweeps as jobs (AC-S5, A4).
 *
 * The job layer schedules; it does not define "expired". Every definition is a SQL function in
 * `db/migrations/0009_retention.sql`.
 */
import type { JobHandler } from '../worker.ts';
import type { Db } from '../../db/pool.ts';
import type { Logger } from '../../lib/logger.ts';
import { purgeAllTenants, purgeRawInbound, purgeWebhookNonces } from '../../domain/subscribe/purge.ts';

export function purgePendingSubscribersHandler(deps: { db: Db; logger: Logger }): JobHandler {
  return async () => {
    const results = await purgeAllTenants(deps.db);
    const subscribers = results.reduce((n, r) => n + r.subscribers, 0);
    const consent = results.reduce((n, r) => n + r.consent, 0);
    deps.logger.info({ tenants: results.length, subscribers, consent }, 'purge.tenant_sweep');
  };
}

export function purgeRawInboundHandler(deps: { db: Db; logger: Logger }): JobHandler {
  return async () => {
    const n = await deps.db.withSystem((tx) => purgeRawInbound(tx));
    deps.logger.info({ purged: n }, 'purge.raw_inbound');
  };
}

export function purgeWebhookNoncesHandler(deps: { db: Db; logger: Logger }): JobHandler {
  return async () => {
    const n = await deps.db.withSystem((tx) => purgeWebhookNonces(tx));
    deps.logger.debug({ purged: n }, 'purge.webhook_nonces');
  };
}
