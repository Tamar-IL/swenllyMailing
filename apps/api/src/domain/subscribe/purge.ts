/**
 * apps/api/src/domain/subscribe/purge.ts — AC-S5 and the A4 retention split.
 *
 * The definitions of "expired" are SQL functions written by the database engineer
 * (`db/migrations/0009_retention.sql`, amended by `0140_one_clock_retention_sweeps.sql`). This
 * module schedules them; it does not get to decide what expired means, and it must not grow a
 * `DELETE` of its own.
 *
 * The split matters: the two tenant-scoped purges run inside `withTenant()` and are therefore
 * bounded by RLS to one tenant, and the system-scoped ones run on the system pool, which has no
 * reach into a tenant table at all.
 *
 * ONE CLOCK (CLAUDE.md §3, `docs/lessons.md` 2026-09-10): every deadline column these sweeps
 * read (`pending_expires_at`, `purge_after`, `retain_until`, `sent_at`) is written by
 * application code from the INJECTED clock, never a bare `now()` default (`subscribe.ts`,
 * `webhooks.inbound.ts`, `consent/records.ts`, `sendMail.ts`/`broadcast/send.ts`). Every function
 * below therefore takes the SAME clock as an optional `at` — omitted, the SQL function's own
 * `p_now timestamptz DEFAULT now()` applies, for any caller with no application clock to hand (an
 * ops script, a one-off `psql` check). The SCHEDULED path (`jobs/handlers/purge.ts`) always
 * supplies one, exactly like `purgeWebhookNonces` has since the RT-08 fix (migration 0061), which
 * this follows.
 */
import type { Db, Tx } from '../../db/pool.ts';
import { purgeGroupDepartures } from '../automations/departures.ts';
import { sweepSubmissions } from '../forms/confirm.ts';

/** AC-S5: forged / never-confirmed sign-ups do not accumulate. */
export async function purgePendingSubscribers(tx: Tx, at?: Date): Promise<number> {
  const r = at
    ? await tx.query<{ n: number }>(`SELECT purge_expired_pending_subscribers($1) AS n`, [at])
    : await tx.query<{ n: number }>(`SELECT purge_expired_pending_subscribers() AS n`);
  return r.rows[0]?.n ?? 0;
}

/** F4: consent evidence is never purged out from under an ACTIVE subscriber — the SQL enforces it. */
export async function purgeConsentRecords(tx: Tx, at?: Date): Promise<number> {
  const r = at
    ? await tx.query<{ n: number }>(`SELECT purge_expired_consent_records($1) AS n`, [at])
    : await tx.query<{ n: number }>(`SELECT purge_expired_consent_records() AS n`);
  return r.rows[0]?.n ?? 0;
}

/**
 * E4: the send log's retention. TENANT-SCOPED, so it must run inside `withTenant()` — the SQL
 * joins `consent_records`, which `swenlly_system` holds no grant on, and that is deliberate: the
 * rule it enforces is "never delete a send row while the consent evidence for that address is
 * still retained", and the only role that can see both halves is the tenant's own.
 */
export async function purgeOutboundSends(tx: Tx, ttlDays: number, at?: Date): Promise<number> {
  const r = at
    ? await tx.query<{ n: number }>(
        `SELECT purge_expired_outbound_sends(make_interval(days => $1), $2) AS n`, [ttlDays, at])
    : await tx.query<{ n: number }>(
        `SELECT purge_expired_outbound_sends(make_interval(days => $1)) AS n`, [ttlDays]);
  return r.rows[0]?.n ?? 0;
}

/** Drive connection tier (architecture §1.3): expired OAuth `state` rows. TENANT-scoped, same
 *  reasoning as `purgePendingSubscribers` above — `oauth_authorizations` carries no swenlly_system
 *  grant at all. */
export async function purgeOauthAuthorizations(tx: Tx, at?: Date): Promise<number> {
  const r = at
    ? await tx.query<{ n: number }>(`SELECT purge_expired_oauth_authorizations($1) AS n`, [at])
    : await tx.query<{ n: number }>(`SELECT purge_expired_oauth_authorizations() AS n`);
  return r.rows[0]?.n ?? 0;
}

/** A4: the raw body goes; the row skeleton stays, so a late provider retry still cannot replay. */
export async function purgeRawInbound(tx: Tx, at?: Date): Promise<number> {
  const r = at
    ? await tx.query<{ n: number }>(`SELECT purge_expired_raw_inbound($1) AS n`, [at])
    : await tx.query<{ n: number }>(`SELECT purge_expired_raw_inbound() AS n`);
  return r.rows[0]?.n ?? 0;
}

/**
 * RT-08 amendment (2026-09-08): `at`, when given, is the clock this sweep measures elapsed time
 * against — pass the SAME injected clock `claimNonce` wrote `seen_at` from, so write and sweep
 * can never disagree about "now" for this call. Omitted, the SQL default (`now()`) applies,
 * which is what a caller with no application clock to hand — an ops script, or this function's
 * own callers before this amendment — gets. See `db/migrations/0061` and the scheduled handler
 * in `jobs/handlers/purge.ts`, which always supplies one.
 */
export async function purgeWebhookNonces(tx: Tx, at?: Date, retentionSeconds?: number): Promise<number> {
  const r = at
    ? await tx.query<{ n: number }>(
        `SELECT purge_expired_webhook_nonces($1, $2) AS n`,
        [at, retentionSeconds ?? 1500])
    : await tx.query<{ n: number }>(`SELECT purge_expired_webhook_nonces() AS n`);
  return r.rows[0]?.n ?? 0;
}

/** Sweep every active tenant. Each tenant gets its own transaction, so one failure is one tenant. */
export async function purgeAllTenants(
  db: Db, at?: Date,
): Promise<{ tenantId: string; subscribers: number; consent: number }[]> {
  const tenants = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(
    `SELECT id FROM tenants WHERE status = 'active' ORDER BY created_at`)).rows.map((r) => r.id));

  const out: { tenantId: string; subscribers: number; consent: number }[] = [];
  for (const tenantId of tenants) {
    // Sign-up form requests nobody answered: what a stranger typed goes with the same sweep, on the same clock.
    if (at) await db.withTenant(tenantId, (tx) => sweepSubmissions(tx, tenantId, at));
    // Who left a group whose leaving starts an automation, once it is too late to start anything.
    if (at) await db.withTenant(tenantId, (tx) => purgeGroupDepartures(tx, tenantId, at));
    const result = await db.withTenant(tenantId, async (tx) => ({
      subscribers: await purgePendingSubscribers(tx, at),
      consent: await purgeConsentRecords(tx, at),
    }));
    out.push({ tenantId, ...result });
  }
  return out;
}

/** Drive connection tier's own sweep, over every active tenant — same shape as
 *  `purgeOutboundSendsAllTenants` (its own job, its own failure isolation per tenant). */
export async function purgeOauthAuthorizationsAllTenants(
  db: Db, at?: Date,
): Promise<{ tenantId: string; purged: number }[]> {
  const tenants = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(
    `SELECT id FROM tenants WHERE status = 'active' ORDER BY created_at`)).rows.map((r) => r.id));

  const out: { tenantId: string; purged: number }[] = [];
  for (const tenantId of tenants) {
    out.push({ tenantId, purged: await db.withTenant(tenantId, (tx) => purgeOauthAuthorizations(tx, at)) });
  }
  return out;
}

/**
 * E4's sweep, over every active tenant. Its own job rather than a fourth line inside
 * `purgeAllTenants`: the send log is on a different clock from the consent and pending sweeps,
 * and one failing tenant's send purge must not take the AC-S5 purge down with it.
 */
export async function purgeOutboundSendsAllTenants(
  db: Db, ttlDays: number, at?: Date,
): Promise<{ tenantId: string; sends: number }[]> {
  const tenants = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(
    `SELECT id FROM tenants WHERE status = 'active' ORDER BY created_at`)).rows.map((r) => r.id));

  const out: { tenantId: string; sends: number }[] = [];
  for (const tenantId of tenants) {
    out.push({ tenantId, sends: await db.withTenant(tenantId, (tx) => purgeOutboundSends(tx, ttlDays, at)) });
  }
  return out;
}
