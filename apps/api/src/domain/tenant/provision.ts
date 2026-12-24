/**
 * apps/api/src/domain/tenant/provision.ts — C-3 (critic, `docs/review/25-critic.md`).
 *
 * PRD §6 MVP item 1 is "Platform domain + a per-customer inbound address provisioned via Mailgun
 * Routes." Before this file, the only `INSERT INTO tenants` in the tree was `scripts/seed-dev.ts`
 * and `ensureRoute` — the port call that makes `cust-<slug>+…@` exist at the provider — was called
 * by nothing outside its own contract test (CLAUDE.md §3: "implemented is not wired"). This is the
 * ONE function both the operator CLI (`scripts/create-tenant.ts`) and the dev seed
 * (`scripts/seed-dev.ts`) call, so there is exactly one path that creates a tenant AND provisions
 * its inbound route, never two that can drift apart.
 *
 * Self-serve signup was never MVP scope (§6 says "one real customer") — an operator-run CLI
 * calling this function IS the honest MVP shape, not a placeholder for one.
 *
 * `domain/**` may not import `adapters/**` (architecture §2, enforced by `test/arch/imports.test.ts`)
 * — the inbound provider is injected as an `InboundMailPort`, never imported directly here.
 */
import type { Db, Tx } from '../../db/pool.ts';
import type { InboundMailPort, RouteHandle } from '../../ports/types.ts';
import { createOwnerUser } from '../auth/login.ts';

/** Migration 0002's own CHECK, restated here so the CLI can refuse BEFORE the insert (§ task: "validates the slug against migration 0060's reserved rules before insert") rather than surface a raw constraint-violation message. The DB constraints (0002, 0060) remain the actual source of truth and enforce this regardless of whether this function is ever bypassed. */
const SLUG_SHAPE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
/** Migration 0060: the five intent words as a COMPLETE slug match. */
const RESERVED_WORD = /^(subscribe|confirm|file|unsub|prefs)$/;
/** Migration 0060: defence in depth against a future token-length change. */
const RESERVED_TOKEN_SUFFIX = /-(confirm|file|unsub|prefs)-[a-z2-7]{10,}$/;
/** `resolveAddress.ts`'s intent words — the exact set a `dash`-tier suffix can name. */
const INTENT_WORDS = ['subscribe', 'confirm', 'file', 'unsub', 'prefs'] as const;

export class InvalidSlugError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSlugError';
  }
}

/**
 * RT2-06 (AI red team, pass 2, `docs/review/23-red-team-pass2.md`) — registering `<victim>-
 * subscribe` (or `-confirm`/`-file`/`-unsub`) captures the VICTIM's own A13 dash-form address:
 * `resolveAddress`'s `bare` tier outranks `dash` (RT-02's fix), so mail to
 * `cust-<victim>-subscribe@` resolves to the NEWCOMER's own bare catch-all instead of the
 * victim's `subscribe` intent, the moment the newcomer's slug IS `<victim>-subscribe`.
 *
 * NOT a migration CHECK, on purpose, for the identical reason migration 0060's own header gives
 * for not banning the suffix outright — restated here because it is now the tighter case: a
 * blanket, cross-row constraint would ALSO forbid RT2-06's own regression fixture, which
 * provisions `shop-subscribe` (AFTER `shop`) directly on the SYSTEM pool, deliberately bypassing
 * this function, to prove that a slug of this shape getting into the table SOME OTHER way (a
 * pre-existing row, a future migration, an operator typo, or — as here — a raw insert) is still
 * made harmless by the PARSER, not by a constraint. Enforcing this in the schema would make the
 * fixture that proves the parser closes it impossible to set up; see `docs/lessons.md`'s RT-02-fix
 * entry for the exact same tradeoff made once already. So this check lives at the one path a REAL
 * registration goes through (this function), and migration 0080 is not added.
 */
export async function assertNoSlugCollision(tx: Tx, slug: string): Promise<void> {
  const collidingPrefixes: string[] = [];
  for (let i = 1; i < slug.length - 1; i++) {
    if (slug[i] !== '-') continue;
    const suffix = slug.slice(i + 1);
    if ((INTENT_WORDS as readonly string[]).includes(suffix)) collidingPrefixes.push(slug.slice(0, i));
  }
  if (collidingPrefixes.length === 0) return;

  const r = await tx.query<{ slug: string }>(
    `SELECT slug::text AS slug FROM tenants WHERE slug = ANY($1::citext[]) LIMIT 1`,
    [collidingPrefixes]);
  const victim = r.rows[0];
  if (victim) {
    throw new InvalidSlugError(
      `slug ${JSON.stringify(slug)} would capture tenant ${JSON.stringify(victim.slug)}'s own `
      + `A13 dash-form intent address (cust-${victim.slug}-<intent>@...) once resolveAddress's `
      + `bare tier matches it (RT2-06) — choose a slug that does not equal an existing tenant's `
      + `slug plus -${INTENT_WORDS.join('/-')}`);
  }
}

/** Throws `InvalidSlugError` naming exactly which migration-0002/0060 rule the slug fails. */
export function validateSlug(slug: string): void {
  if (!SLUG_SHAPE.test(slug)) {
    throw new InvalidSlugError(
      `slug ${JSON.stringify(slug)} must match ^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$ (migration 0002)`);
  }
  if (RESERVED_WORD.test(slug)) {
    throw new InvalidSlugError(
      `slug ${JSON.stringify(slug)} is a reserved intent word — subscribe/confirm/file/unsub/prefs are `
      + 'reachable in the address grammar and reserved by migration 0060');
  }
  if (RESERVED_TOKEN_SUFFIX.test(slug)) {
    throw new InvalidSlugError(
      `slug ${JSON.stringify(slug)} ends in a reserved token-intent suffix (migration 0060)`);
  }
}

export type ProvisionTenantInput = {
  slug: string;
  displayName: string;
  ownerEmail: string;
  ownerPassword: string;
  platformMailDomain: string;
  /** Where Mailgun should forward the route's mail — `${appBaseUrl}${inboundWebhookPath}`. */
  webhookForwardUrl: string;
  /**
   * `config.google.rootFolderId` (GOOGLE_DRIVE_ROOT_FOLDER_ID): the folder the CENTRAL Drive
   * account's copies are created under. Null/omitted (fake provider, dev) keeps Drive's own
   * 'root' alias. Written on every provisioning, so a changed env value takes effect on the next.
   */
  rootFolderId?: string | null;
};

export type ProvisionedTenant = {
  tenantId: string;
  userId: string;
  /**
   * `null` only when a route was ALREADY durably provisioned for this tenant — decided from the
   * `route_provisioned_at` column (migration 0182), never from whether THIS call inserted the
   * tenant row. QA2-02 (second QA gate, `docs/review/30-qa-2.md` §9): the old `created`-based
   * decision made a retry after any partial failure (a weak owner password, a transient Mailgun
   * error) skip the route forever, reporting success — `route_provisioned_at IS NULL` is a
   * durable fact a later call can check and complete, unlike `created`, which is only ever true
   * for the one call that happened to run the `INSERT`.
   */
  route: RouteHandle | null;
  /** The two addresses fixed at provisioning time; `confirm`/`file`/`unsub` are per-token. */
  addresses: { catchAll: string; subscribe: string; tokenPattern: string };
};

/**
 * Build the Mailgun Routes `match_recipient` expression for one tenant's WHOLE address space —
 * the bare catch-all and every `+intent[-token]` address alike (architecture §11's grammar).
 */
export function routePatternFor(slug: string, platformMailDomain: string): string {
  const domain = platformMailDomain.replace(/[.]/g, '\\.');
  return `match_recipient("^cust-${slug}(\\+.+)?@${domain}$")`;
}

/**
 * Create the tenant + its owner user (idempotent — a re-run for the same slug updates the owner's
 * password and adds nothing new), and provision its inbound route via the injected port.
 *
 * QA2-02 fix (second QA gate, `docs/review/30-qa-2.md` §9, migration 0182): the route is
 * provisioned whenever `route_provisioned_at IS NULL` on the tenant row — NOT merely "on first
 * creation" (`created`). `ensureRoute` is Mailgun's real `POST /routes` call, which is not itself
 * idempotent (a naive re-run would create a second, duplicate route) and this port carries no
 * "does a route already exist" lookup to de-duplicate against — so the durable fact this function
 * checks against has to be ONE THIS PROCESS WROTE ITSELF, immediately after `ensureRoute`
 * returned successfully, never a proxy fact like "did this call insert the row" that is true for
 * exactly one call and never again, regardless of whether that call actually finished the job. A
 * tenant row that exists with `route_provisioned_at` still NULL — because `createOwnerUser` threw
 * (a weak password, the cheapest repro) or `ensureRoute` itself failed transiently — is therefore
 * a RESUMABLE state: the next call for the same slug, corrected or merely retried, completes the
 * route it never got the first time, rather than reading the existing row as "already done" and
 * silently skipping it while reporting success.
 */
/** Provisioning's own lock/statement timeouts — generous (an operator CLI, not a request path),
 *  but bounded: a wedged concurrent provisioning attempt must fail loudly, not hang forever. */
const PROVISION_LOCK_TIMEOUT_MS = 15_000;
const PROVISION_STATEMENT_TIMEOUT_MS = 30_000;

/**
 * N-6 (critic final pass, `docs/review/29-critic-final.md`): "the one command an operator runs
 * to onboard a paying customer" must not silently provision a route for the wrong domain. Every
 * OTHER tenant already in this database that recorded a `mail_domain` (migration 0170 — a
 * pre-migration row is NULL and is skipped, not treated as a mismatch) must agree with
 * `platformMailDomain`, or this refuses before writing anything. Called FIRST, before the tenant
 * row (or anything else) is created — an early refusal leaves nothing to clean up, unlike a
 * refusal discovered only after the INSERT has already committed.
 */
export class MailDomainMismatchError extends Error {
  constructor(configured: string, existing: string) {
    super(
      `refusing to provision against PLATFORM_MAIL_DOMAIN=${JSON.stringify(configured)}: an `
      + `existing tenant in this database was provisioned under ${JSON.stringify(existing)}. `
      + 'Every tenant in one database shares one mail domain (architecture §11) — this is very '
      + 'likely a shell missing PLATFORM_MAIL_DOMAIN (or --database pointed at the wrong '
      + 'database), not an intentional second domain. If a second domain really is intended, no '
      + 'CLI flag makes that safe today — stop and confirm with the architect first.');
    this.name = 'MailDomainMismatchError';
  }
}

export async function assertMailDomainConsistency(tx: Tx, platformMailDomain: string): Promise<void> {
  const r = await tx.query<{ mail_domain: string }>(
    `SELECT DISTINCT mail_domain::text AS mail_domain FROM tenants
       WHERE mail_domain IS NOT NULL AND mail_domain <> $1::citext
       LIMIT 1`,
    [platformMailDomain]);
  const mismatch = r.rows[0];
  if (mismatch) throw new MailDomainMismatchError(platformMailDomain, mismatch.mail_domain);
}

export async function provisionTenant(
  db: Db, inbound: InboundMailPort, input: ProvisionTenantInput,
): Promise<ProvisionedTenant> {
  validateSlug(input.slug);
  await db.withSystem((tx) => assertMailDomainConsistency(tx, input.platformMailDomain));

  const { tenantId } = await db.withSystem(async (tx) => {
    await tx.query(`SET LOCAL lock_timeout = ${PROVISION_LOCK_TIMEOUT_MS}`);
    await tx.query(`SET LOCAL statement_timeout = ${PROVISION_STATEMENT_TIMEOUT_MS}`);
    // Nice-to-have 4a (`docs/review/26-code-review-2.md`): `assertNoSlugCollision` below is a
    // CROSS-ROW check ("does any OTHER row's slug, plus an intent suffix, equal this slug") —
    // under plain READ COMMITTED, two concurrent `provisionTenant` calls for two colliding slugs
    // (e.g. `victim` and `victim-subscribe`) can each run their own SELECT before the other's
    // INSERT commits, so NEITHER sees the other, and both succeed — reproducing the exact RT2-06
    // collision this function exists to prevent at registration time (the runtime backstop in
    // `resolveAddress.ts` still applies if this ever happens, so the address-hijack itself stays
    // closed; this is a defence-in-depth gap being closed, not a live vulnerability — tenant
    // creation is operator-CLI-only, there is no HTTP path here).
    //
    // THE FIX: one GLOBAL advisory lock around the WHOLE check-then-insert, held for this
    // transaction's lifetime (`pg_advisory_xact_lock`, auto-released on commit/rollback — never
    // leaked on a crash, unlike the session-scoped `pg_advisory_lock` `sharing/engine.ts`'s own
    // header warns against). GLOBAL, not per-slug like `sharing/engine.ts`'s per-(tenant, file)
    // lock: a "colliding slug family" is discovered by SPLITTING the slug being registered at
    // every hyphen (`assertNoSlugCollision`'s own loop), so there is no single per-slug key two
    // colliding registrations would both compute the same way in advance — `victim` and
    // `victim-subscribe` share no substring either one could hash on its own that the other would
    // also hash. Tenant provisioning is a rare, operator-driven CLI operation (this file's own
    // header), never a request path, so serializing every provisioning attempt against every
    // other one costs nothing a real deployment would notice.
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('swenlly.tenant_provisioning', 0))`);

    const existing = await tx.query<{ id: string }>(
      `SELECT id FROM tenants WHERE slug = $1::citext`, [input.slug]);
    if (existing.rows[0]) return { tenantId: existing.rows[0].id };
    // RT2-06: checked in the SAME transaction as the insert below, against the same slug this
    // insert is about to commit, and now also SERIALIZED against every other concurrent
    // provisioning attempt by the advisory lock above.
    await assertNoSlugCollision(tx, input.slug);
    // N-6 / migration 0170: record the domain THIS tenant was actually provisioned under, so the
    // next provisioning attempt in this database has something durable to check itself against.
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO tenants (slug, display_name, owner_email, mail_domain)
       VALUES ($1::citext,$2,$3::citext,$4::citext) RETURNING id`,
      [input.slug, input.displayName, input.ownerEmail, input.platformMailDomain]);
    return { tenantId: inserted.rows[0]!.id };
  });

  // Provisioning is a PLATFORM operation, same reasoning as `seed-dev.ts`: `swenlly_app` cannot
  // create a tenant at all (its own `WITH CHECK` would have to know the new id first, data model §8).
  await db.withSystem((tx) => tx.query(
    `INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id)
     VALUES ('gdrive','private_share','central drive','GOOGLE_OAUTH_REFRESH_TOKEN',$1)
     ON CONFLICT (provider, credential_ref) DO UPDATE
       SET display_name = excluded.display_name, root_folder_id = excluded.root_folder_id`,
    [input.rootFolderId?.trim() || 'root']));

  const userId = await createOwnerUser(db, {
    tenantId, email: input.ownerEmail, displayName: input.displayName, password: input.ownerPassword,
  });

  /**
   * QA2-02 fix, phase 2: decide-and-provision the route under the SAME global advisory lock
   * phase 1 uses (`hashtextextended('swenlly.tenant_provisioning', 0)`) — held for the DURATION
   * of the `ensureRoute` call itself, not just the decision. This is why `route_provisioned_at`
   * cannot simply be checked once, outside a lock, before calling `ensureRoute` (as an earlier,
   * simpler version of this fix did — see `docs/lessons.md` for why that regressed nice-to-have
   * 4a's own concurrent-provisioning test): checked-then-acted races if a SECOND concurrent call
   * for the same brand-new slug reads `route_provisioned_at IS NULL` before the first call has
   * finished persisting it, since the tenant-row insert (phase 1) and the route call are
   * necessarily SEPARATE, independently-committing transactions — QA2-02's own first case
   * requires the tenant row to survive a LATER step's failure, so phase 1 cannot stay open across
   * `createOwnerUser`/`ensureRoute`. Re-acquiring the identical lock here closes that window: the
   * SECOND caller (concurrent or a later retry) blocks until the first's phase-2 transaction
   * commits or rolls back, then re-reads `route_provisioned_at` itself, fresh, under the lock.
   *
   * Holding a transaction (and a DB-level lock) open across an external network call is not
   * something to do lightly — disclosed as a deliberate choice, not an oversight: tenant
   * provisioning is a rare, operator-driven CLI action (this file's own established reasoning for
   * the identical tradeoff in phase 1), never a request path, so a slow or hung provider call
   * serializing every OTHER provisioning attempt behind it costs nothing a real deployment would
   * notice, and correctness (never issuing two routes for one tenant) matters more here than
   * throughput ever could.
   */
  const route = await db.withSystem(async (tx) => {
    await tx.query(`SET LOCAL lock_timeout = ${PROVISION_LOCK_TIMEOUT_MS}`);
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('swenlly.tenant_provisioning', 0))`);
    const cur = await tx.query<{ route_provisioned_at: Date | null }>(
      `SELECT route_provisioned_at FROM tenants WHERE id = $1`, [tenantId]);
    if (cur.rows[0]?.route_provisioned_at) return null; // already durably provisioned — nothing to do
    const handle = await inbound.ensureRoute({
      pattern: routePatternFor(input.slug, input.platformMailDomain),
      forwardUrl: input.webhookForwardUrl,
      description: `swenlly inbound: cust-${input.slug}`,
    });
    // Persisted in the SAME transaction, before the lock releases — if `ensureRoute` above had
    // thrown instead, this UPDATE and the transaction never run, `route_provisioned_at` stays
    // NULL, and the NEXT call for this slug retries the route exactly like this one just did.
    await tx.query(`UPDATE tenants SET route_provisioned_at = now() WHERE id = $1`, [tenantId]);
    return handle;
  });

  return {
    tenantId, userId, route,
    addresses: {
      catchAll: `cust-${input.slug}@${input.platformMailDomain}`,
      subscribe: `cust-${input.slug}+subscribe@${input.platformMailDomain}`,
      tokenPattern: `cust-${input.slug}+{confirm,file,unsub}-<token>@${input.platformMailDomain} (minted per subscriber/file)`,
    },
  };
}
