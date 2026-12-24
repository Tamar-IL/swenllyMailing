/**
 * apps/api/src/jobs/handlers/purge.ts — the retention sweeps as jobs (AC-S5, A4).
 *
 * The job layer schedules; it does not define "expired". Every definition is a SQL function in
 * `db/migrations/0009_retention.sql`, amended by `0140_one_clock_retention_sweeps.sql`.
 *
 * ONE CLOCK (CLAUDE.md §3): every handler below passes `deps.clock.now()` through to its sweep,
 * so the cutoff a scheduled sweep measures against is the SAME clock that stamped the rows it
 * reads — see `domain/subscribe/purge.ts`'s and `domain/jobs/retention.ts`'s file headers for the
 * full reasoning and `docs/lessons.md` (2026-09-10) for the defect this closes.
 */
import type { JobHandler } from '../worker.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import {
  purgeAllTenants, purgeOauthAuthorizationsAllTenants, purgeOutboundSendsAllTenants,
  purgeRawInbound, purgeWebhookNonces,
} from '../../domain/subscribe/purge.ts';
import { purgeExpiredJobs, purgeOldRateCounters } from '../../domain/jobs/retention.ts';
import type { BlobStorePort } from '../../ports/types.ts';
import { purgeHiddenPicturesAllTenants } from '../../domain/pictures/service.ts';
import { purgeAssistantConversationsAllTenants } from '../../domain/assistant/retention.ts';

export function purgePendingSubscribersHandler(deps: { db: Db; logger: Logger; clock: Clock }): JobHandler {
  return async () => {
    const results = await purgeAllTenants(deps.db, deps.clock.now());
    const subscribers = results.reduce((n, r) => n + r.subscribers, 0);
    const consent = results.reduce((n, r) => n + r.consent, 0);
    deps.logger.info({ tenants: results.length, subscribers, consent }, 'purge.tenant_sweep');
  };
}

export function purgeRawInboundHandler(deps: { db: Db; logger: Logger; clock: Clock }): JobHandler {
  return async () => {
    const n = await deps.db.withSystem((tx) => purgeRawInbound(tx, deps.clock.now()));
    deps.logger.info({ purged: n }, 'purge.raw_inbound');
  };
}

/**
 * E4. Same family as `purge_raw_inbound`, one difference that matters: this sweep is TENANT-
 * scoped, because "is this row still consent evidence" is a question only the tenant's own role
 * can ask (`consent_records` is TENANT-class). See `0040`.
 *
 * The pictures nothing uses any more go in the same run: they are held by the messages this account keeps.
 */
export function purgeOutboundSendsHandler(
  deps: { db: Db; logger: Logger; ttlDays: number; clock: Clock; blobStore: BlobStorePort },
): JobHandler {
  return async () => {
    const results = await purgeOutboundSendsAllTenants(deps.db, deps.ttlDays, deps.clock.now());
    const purged = results.reduce((n, r) => n + r.sends, 0);
    deps.logger.info({ tenants: results.length, purged, ttlDays: deps.ttlDays }, 'purge.outbound_sends');
    const pictures = await purgeHiddenPicturesAllTenants(deps.db, deps.blobStore, deps.clock.now(),
      (tenantId, err) => deps.logger.error({ tenantId, err: err instanceof Error ? err.message : String(err) }, 'purge.hidden_pictures_failed'));
    deps.logger.info({ purged: pictures }, 'purge.hidden_pictures');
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
 * `domain/jobs/retention.ts`'s header for why this must always be the LIVE value. `clock` is the
 * fix round 5 / "One clock" amendment: without it this sweep measured `completed_at` (written
 * from the injected clock by `queue.ts`) against SQL `now()`, which could delete a job that had
 * just completed in the SAME tick under a manual-clock test — see `docs/lessons.md` 2026-09-10.
 */
export function purgeJobsHandler(
  deps: { db: Db; logger: Logger; ttlDays: number; purgeIntervalMs: number; clock: Clock },
): JobHandler {
  return async () => {
    const n = await deps.db.withSystem(
      (tx) => purgeExpiredJobs(tx, deps.ttlDays, deps.purgeIntervalMs, deps.clock.now()));
    deps.logger.info({ purged: n, ttlDays: deps.ttlDays }, 'purge.jobs');
  };
}

/**
 * RT4-07 (fix round 7B): `rate_counters` retention — see `domain/jobs/retention.ts#purgeOldRateCounters`
 * for why `ttlHours` (not days) and `db/migrations/0201_purge_old_rate_counters_one_clock.sql`
 * for the One-clock reasoning. SYSTEM-scoped: `rate_counters` carries no `tenant_id` at all
 * (migration 0004 — the rate gate runs BEFORE tenant resolution is trusted) and is granted only
 * to `swenlly_system`, same as `purge_raw_inbound` above.
 */
/** Drive connection tier (architecture §1.3). Same shape and same reasoning as
 *  `purgePendingSubscribersHandler` above — TENANT-scoped, one failing tenant isolated per row. */
export function purgeOauthAuthorizationsHandler(deps: { db: Db; logger: Logger; clock: Clock }): JobHandler {
  return async () => {
    const results = await purgeOauthAuthorizationsAllTenants(deps.db, deps.clock.now());
    const purged = results.reduce((n, r) => n + r.purged, 0);
    deps.logger.debug({ tenants: results.length, purged }, 'purge.oauth_authorizations');
  };
}

export function purgeRateCountersHandler(
  deps: { db: Db; logger: Logger; ttlHours: number; clock: Clock },
): JobHandler {
  return async () => {
    const n = await deps.db.withSystem(
      (tx) => purgeOldRateCounters(tx, deps.ttlHours, deps.clock.now()));
    deps.logger.debug({ purged: n, ttlHours: deps.ttlHours }, 'purge.rate_counters');
  };
}

/** FT-2 Phase 4 (doc 20 section 6.8): assistant conversations older than ASSISTANT_CONVERSATION_RETENTION_DAYS. */
export function purgeAssistantConversationsHandler(
  deps: { db: Db; logger: Logger; clock: Clock; retentionDays: number },
): JobHandler {
  return async () => {
    const results = await purgeAssistantConversationsAllTenants(deps.db, deps.retentionDays, deps.clock.now(), (line) => deps.logger.error(line, 'purge.assistant_conversations'));
    const purged = results.reduce((n, r) => n + r.purged, 0);
    deps.logger.info({ tenants: results.length, purged, retentionDays: deps.retentionDays }, 'purge.assistant_conversations');
  };
}
