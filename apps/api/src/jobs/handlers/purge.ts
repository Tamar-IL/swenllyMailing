/**
 * apps/api/src/jobs/handlers/purge.ts — the retention sweeps as jobs (AC-S5, A4).
 *
 * The job layer schedules; it does not define "expired". Every definition is a SQL function in
 * `db/migrations/0009_retention.sql`.
 */
import type { JobHandler } from '../worker.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import {
  purgeAllTenants, purgeOutboundSendsAllTenants, purgeRawInbound, purgeWebhookNonces,
} from '../../domain/subscribe/purge.ts';
import { purgeExpiredJobs } from '../../domain/jobs/retention.ts';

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

/**
 * E4. Same family as `purge_raw_inbound`, one difference that matters: this sweep is TENANT-
 * scoped, because "is this row still consent evidence" is a question only the tenant's own role
 * can ask (`consent_records` is TENANT-class). See `0040`.
 */
export function purgeOutboundSendsHandler(deps: { db: Db; logger: Logger; ttlDays: number }): JobHandler {
  return async () => {
    const results = await purgeOutboundSendsAllTenants(deps.db, deps.ttlDays);
    const purged = results.reduce((n, r) => n + r.sends, 0);
    deps.logger.info({ tenants: results.length, purged, ttlDays: deps.ttlDays }, 'purge.outbound_sends');
  };
}

/**
 * RT-08: `at` is REQUIRED here — the whole point of this amendment is that the scheduled sweep
 * measures elapsed time on the SAME clock `claimNonce` wrote `seen_at` from, so the two can never
 * disagree about "now" for the path that actually runs in production.
 */
export function purgeWebhookNoncesHandler(
  deps: { db: Db; logger: Logger; clock: Clock; retentionSeconds: number },
): JobHandler {
  return async () => {
    const n = await deps.db.withSystem((tx) => purgeWebhookNonces(tx, deps.clock.now(), deps.retentionSeconds));
    deps.logger.debug({ purged: n }, 'purge.webhook_nonces');
  };
}

/**
 * Fix-round-4 follow-up (`docs/progress.md`): the `jobs` table itself has no retention. SYSTEM-
 * scoped (`jobs` is DUAL-class, architecture §5) because a sweep of the queue reaches every
 * tenant's rows, exactly like `purge_raw_inbound` above. `purgeIntervalMs` is threaded through
 * from the SAME config value `jobs/worker.ts` schedules windows with — see
 * `domain/jobs/retention.ts`'s header for why this must always be the LIVE value.
 */
export function purgeJobsHandler(
  deps: { db: Db; logger: Logger; ttlDays: number; purgeIntervalMs: number },
): JobHandler {
  return async () => {
    const n = await deps.db.withSystem((tx) => purgeExpiredJobs(tx, deps.ttlDays, deps.purgeIntervalMs));
    deps.logger.info({ purged: n, ttlDays: deps.ttlDays }, 'purge.jobs');
  };
}
