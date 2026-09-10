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
const RESERVED_WORD = /^(subscribe|confirm|file|unsub)$/;
/** Migration 0060: defence in depth against a future token-length change. */
const RESERVED_TOKEN_SUFFIX = /-(confirm|file|unsub)-[a-z2-7]{10,}$/;
/** `resolveAddress.ts`'s intent words — the exact set a `dash`-tier suffix can name. */
const INTENT_WORDS = ['subscribe', 'confirm', 'file', 'unsub'] as const;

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
      `slug ${JSON.stringify(slug)} is a reserved intent word — subscribe/confirm/file/unsub are `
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
};

export type ProvisionedTenant = {
  tenantId: string;
  userId: string;
  /** `null` on a re-run against an already-provisioned tenant — see the file header on idempotency. */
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
 * password and adds nothing new), and provision its inbound route via the injected port. The
 * route is provisioned ONLY on first creation: `ensureRoute` is Mailgun's real POST /routes call,
 * which is not itself idempotent (a real re-run would create a second, duplicate route), and this
 * port carries no "does a route already exist" lookup to de-duplicate against — so the ONE thing
 * this function can safely make idempotent is "provision once, on the tenant's first creation".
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

  const { tenantId, created } = await db.withSystem(async (tx) => {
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
    if (existing.rows[0]) return { tenantId: existing.rows[0].id, created: false };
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
    return { tenantId: inserted.rows[0]!.id, created: true };
  });

  // Provisioning is a PLATFORM operation, same reasoning as `seed-dev.ts`: `swenlly_app` cannot
  // create a tenant at all (its own `WITH CHECK` would have to know the new id first, data model §8).
  await db.withSystem((tx) => tx.query(
    `INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id)
     VALUES ('gdrive','private_share','central drive','GOOGLE_OAUTH_REFRESH_TOKEN','root')
     ON CONFLICT (provider, credential_ref) DO UPDATE SET display_name = excluded.display_name`));

  const userId = await createOwnerUser(db, {
    tenantId, email: input.ownerEmail, displayName: input.displayName, password: input.ownerPassword,
  });

  const route = created
    ? await inbound.ensureRoute({
        pattern: routePatternFor(input.slug, input.platformMailDomain),
        forwardUrl: input.webhookForwardUrl,
        description: `swenlly inbound: cust-${input.slug}`,
      })
    : null;

  return {
    tenantId, userId, route,
    addresses: {
      catchAll: `cust-${input.slug}@${input.platformMailDomain}`,
      subscribe: `cust-${input.slug}+subscribe@${input.platformMailDomain}`,
      tokenPattern: `cust-${input.slug}+{confirm,file,unsub}-<token>@${input.platformMailDomain} (minted per subscriber/file)`,
    },
  };
}
