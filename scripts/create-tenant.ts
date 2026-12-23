/**
 * scripts/create-tenant.ts — C-3 (critic, `docs/review/25-critic.md`): the operator onboarding CLI.
 *
 * PRD §6 MVP item 1 is "Platform domain + a per-customer inbound address provisioned via Mailgun
 * Routes." Before this file, there was no way to onboard a customer outside `scripts/seed-dev.ts`
 * (dev only) and no way to provision `ensureRoute` at all outside its own contract test. This
 * script and `scripts/seed-dev.ts` both call the ONE function that does both,
 * `domain/tenant/provision.ts#provisionTenant` — so there is exactly one code path that creates a
 * tenant AND its inbound route, never two that can drift apart.
 *
 * Self-serve signup was never MVP scope (§6: "one real customer"); an operator running this by
 * hand IS the honest MVP shape.
 *
 *   PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/create-tenant.ts \
 *     --slug shop --name "בית עסק" --owner-email owner@shop.example --owner-password '...'
 *
 * `--owner-password` may be omitted — a random one is generated and printed ONCE, never stored
 * anywhere this script does not also print it.
 *
 * Idempotent: running it twice for the same `--slug` updates the owner's password and does not
 * create a second tenant, a second user, or a second inbound route (see `provisionTenant`'s own
 * header for why the route call itself is only made on first creation).
 *
 * This talks to the SAME database the running server does. In production, point it at the real
 * `DATABASE_URL`/`DATABASE_SYSTEM_URL`/`MAILGUN_*` env the server runs with (`loadConfig()`, the
 * same schema `main.ts` boots from) so `--slug`'s route is provisioned against the REAL Mailgun
 * account, not a fake. For local dev, `PGHOST`/`PGPORT`/`--database` (matching `seed-dev.ts`) plus
 * no Mailgun credentials falls back to the fake inbound port, exactly like every other local run.
 */
import { randomBytes } from 'node:crypto';
import { isAnyProviderLive } from '../apps/api/src/config.ts';
import { buildPorts } from '../apps/api/src/composition.ts';
import { createDb } from '../apps/api/src/db/pool.ts';
import { systemClock } from '../apps/api/src/lib/clock.ts';
import {
  provisionTenant, InvalidSlugError, MailDomainMismatchError,
} from '../apps/api/src/domain/tenant/provision.ts';
import { audit } from '../apps/api/src/domain/audit/log.ts';
import { resolveDbTarget, DatabaseTargetRefusedError } from './lib/dbTarget.ts';

const arg = (name: string, fallback?: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};

const randomPassword = (): string => randomBytes(18).toString('base64url');

async function main(): Promise<void> {
  const slug = arg('slug');
  const displayName = arg('name');
  const ownerEmail = arg('owner-email');
  if (!slug || !displayName || !ownerEmail) {
    process.stderr.write(
      'usage: create-tenant.ts --slug <slug> --name <display name> --owner-email <email> '
      + '[--owner-password <password>] [--database <name>]\n');
    process.exit(64); // EX_USAGE
    return;
  }
  const generatedPassword = arg('owner-password') === undefined;
  const ownerPassword = arg('owner-password') ?? randomPassword();

  // Local-dev convenience, mirroring `seed-dev.ts`: `--database <name>` or the bare `--local`
  // flag resolve via PGHOST/PGPORT the same way the dev harness does ("swenlly" is what
  // `db-up.sh` actually creates — "swenlly_dev" was the old, wrong default here). Otherwise this
  // reads the real deployment's own env exactly as `main.ts` does.
  //
  // RT4-09 (fix round 7B, `docs/review/31-red-team-pass4.md`): DATABASE_URL being merely UNSET is
  // no longer read as permission to fall back to the local convenience — see
  // `scripts/lib/dbTarget.ts`'s header for the live reproduction this closes. `--local` is the
  // explicit opt-in that convenience now requires.
  const explicitDatabase = arg('database');
  const local = process.argv.includes('--local');
  let resolved;
  try {
    resolved = resolveDbTarget({ explicitDatabase, local });
  } catch (err) {
    if (err instanceof DatabaseTargetRefusedError) {
      process.stderr.write(`refused: ${err.message}\n`);
      process.exit(78); // EX_CONFIG
      return;
    }
    throw err;
  }
  const { config, description: resolvedDatabaseTarget } = resolved;
  // Printed BEFORE anything runs (RT4-09: "print the resolved target before acting").
  process.stdout.write(`resolved database target: ${resolvedDatabaseTarget}\n`);

  // N-6 (critic final pass, `docs/review/29-critic-final.md`): "passing --database in a
  // production shell silently discards the real DATABASE_URL/DATABASE_SYSTEM_URL and rebuilds
  // them from PGHOST/PGPORT" — reproduced live, provisioning a real Mailgun route against the
  // wrong database because `--database` was meant as a LOCAL-DEV convenience (mirroring
  // `seed-dev.ts`) and nothing stopped it being used against a shell that also happens to carry
  // live provider credentials. `--database`'s only legitimate use is a local/test database with
  // fake providers; refuse outright rather than let the two combine.
  if (explicitDatabase !== undefined && isAnyProviderLive(config.providers)) {
    process.stderr.write(
      `refused: --database ${JSON.stringify(explicitDatabase)} was given alongside a LIVE `
      + 'provider (PROVIDER_INBOUND/OUTBOUND/PRIVATE_SHARE/PUBLIC_LINK/BLOB) — --database is a '
      + 'local-dev convenience only (it silently discards DATABASE_URL/DATABASE_SYSTEM_URL and '
      + 'rebuilds them from PGHOST/PGPORT). For a real deployment, unset --database and point '
      + 'DATABASE_URL/DATABASE_SYSTEM_URL at the real database directly.\n');
    process.exit(65); // EX_DATAERR
    return;
  }

  const db = createDb({ appUrl: config.db.appUrl, systemUrl: config.db.systemUrl });
  const clock = systemClock;
  const { inboundMail } = buildPorts({ config, clock });

  try {
    const result = await provisionTenant(db, inboundMail, {
      slug, displayName, ownerEmail, ownerPassword,
      platformMailDomain: config.platformMailDomain,
      rootFolderId: config.google.rootFolderId,
      webhookForwardUrl: `${config.appBaseUrl}/hooks/inbound/${config.inbound.webhookPathSecret}/mime`,
    });

    process.stdout.write(`tenant ${slug} (${result.tenantId}); owner ${ownerEmail}`
      + (generatedPassword ? ` / ${ownerPassword} (generated — this is the only time it is printed)` : '') + '\n');
    process.stdout.write(`  catch-all : ${result.addresses.catchAll}\n`);
    process.stdout.write(`  subscribe : ${result.addresses.subscribe}\n`);
    process.stdout.write(`  per-token : ${result.addresses.tokenPattern}\n`);
    process.stdout.write(result.route
      ? `  inbound route provisioned: ${result.route.id} (${result.route.pattern})\n`
      : '  inbound route: already provisioned on an earlier run — not re-created\n');

    // RT4-09: the resolved database target is part of the accountability record, not just the
    // terminal's scrollback — "the audit row lands in the wrong database too" is exactly the
    // finding's own point, so the row itself names where it landed.
    await db.withSystem((tx) => audit(tx, {
      tenantId: result.tenantId, action: 'tenant.provisioned_by_operator', decision: 'accepted',
      actorType: 'system', actorEmail: null,
      detail: { slug, ownerEmail, resolvedDatabaseTarget },
    }));
  } catch (err) {
    if (err instanceof InvalidSlugError || err instanceof MailDomainMismatchError) {
      process.stderr.write(`refused: ${err.message}\n`);
      process.exit(65); // EX_DATAERR
      return;
    }
    throw err;
  } finally {
    await db.close();
  }
}

await main();
