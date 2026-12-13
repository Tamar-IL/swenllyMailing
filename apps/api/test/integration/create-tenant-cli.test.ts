/**
 * apps/api/test/integration/create-tenant-cli.test.ts — N-6 (critic final pass,
 * `docs/review/29-critic-final.md`): "the one command an operator runs to onboard a paying
 * customer" must refuse, not just warn, when `--database` is given alongside a live provider.
 *
 * This spawns the REAL script (`npx tsx scripts/create-tenant.ts`) as a subprocess rather than
 * calling a function — CLAUDE.md §3: "a gate that has never been observed to fail has not been
 * tested," and the failure this test proves is specifically in the CLI's own argument/env wiring
 * (`scripts/create-tenant.ts`), not only in the `isAnyProviderLive` helper it calls. No database
 * connection is ever attempted: the refusal fires before `createDb` is even called, which this
 * test also pins (a bogus, obviously-nonexistent database name is passed and never touched).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** A base env with no live provider and no `--database` conflict — every case below overrides
 *  only what it needs to, starting from process.env with DATABASE_URL/DATABASE_SYSTEM_URL
 *  stripped (the exact shell shape N-6 reproduced: an operator's real shell that carries live
 *  provider credentials but not the production database URL, reaching for `--database` out of
 *  habit from local dev). */
function liveProviderEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const { DATABASE_URL: _u, DATABASE_SYSTEM_URL: _s, ...rest } = process.env;
  return {
    ...rest,
    NODE_ENV: 'production',
    PROVIDER_OUTBOUND: 'brevo',
    BREVO_API_KEY: 'live-key',
    BREVO_WEBHOOK_TOKEN: 'live-token',
    SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
    INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment',
    DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
    OPERATOR_ALERT_EMAIL: 'ops@swenlly.example',
    PLATFORM_MAIL_DOMAIN: 'mg.swenlly.com',
    // A live production config must state its billing decision (config.ts refuses billing ON with
    // the fake payment provider); this suite is about --database, not billing.
    BILLING_ENABLED: 'false',
    IMPORT_COMMIT_ENABLED: 'false',          // a live config must state the import decision (AppSec M-1)
    ...overrides,
  };
}

function runCreateTenant(args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync('npx', ['tsx', 'scripts/create-tenant.ts', ...args], {
    cwd: repoRoot, env, encoding: 'utf8', timeout: 30_000,
  });
}

describe('N-6 (CLI): create-tenant.ts refuses --database alongside a live provider', () => {
  it('exits EX_DATAERR (65) with a clear message, and never reaches the database', () => {
    const result = runCreateTenant([
      '--slug', 'cishop', '--name', 'CI Shop', '--owner-email', 'owner@ci.example',
      '--owner-password', 'a-strong-password-123',
      '--database', 'swenlly_should_never_be_touched_by_this_test',
    ], liveProviderEnv());

    assert.equal(result.status, 65, `expected EX_DATAERR (65); stderr:\n${result.stderr}`);
    assert.match(result.stderr, /refused: --database/);
    assert.match(result.stderr, /swenlly_should_never_be_touched_by_this_test/);
    assert.match(result.stderr, /LIVE provider/);
    // If this ever regressed into attempting a real connection, pg's own error text ("ECONNREFUSED"
    // or "does not exist") would show up in stderr instead — asserting its ABSENCE catches that.
    assert.ok(!/ECONNREFUSED|does not exist|password authentication/.test(result.stderr),
      'no database connection attempt of any kind — the refusal is pre-connection');
  });

  it('own case: the SAME live provider with NO --database (the ordinary real-deployment shape) is not refused by this check', () => {
    // DATABASE_URL/DATABASE_SYSTEM_URL are deliberately still absent, and no PGHOST/PGPORT either
    // — so this run WILL fail, but on RT4-09's refusal (DATABASE_URL unset, no --local), never on
    // the --database/live-provider message. Proves the N-6 fix above is specific to the
    // `--database` flag, not a blanket "no live provider may ever run this CLI" — see the RT4-09
    // describe block below for that refusal pinned on its own terms.
    const result = runCreateTenant([
      '--slug', 'cishop', '--name', 'CI Shop', '--owner-email', 'owner@ci.example',
      '--owner-password', 'a-strong-password-123',
    ], liveProviderEnv());

    assert.notEqual(result.status, 65, 'must not be refused for the --database/live-provider reason');
    assert.ok(!/--database.*LIVE provider/.test(result.stderr ?? ''),
      `the --database refusal message must not appear here; stderr:\n${result.stderr}`);
  });

  it('own case: --database with NO live provider (the ordinary local-dev shape) is unaffected', () => {
    const { DATABASE_URL: _u, DATABASE_SYSTEM_URL: _s, ...rest } = process.env;
    const result = runCreateTenant([
      '--slug', 'cishop', '--name', 'CI Shop', '--owner-email', 'owner@ci.example',
      '--owner-password', 'a-strong-password-123',
      '--database', 'swenlly_local_dev_db_that_does_not_exist',
    ], { ...rest, NODE_ENV: 'test' });

    // No live provider is configured, so this must NOT be refused by the N-6 check — it proceeds
    // far enough to attempt a real (failing, since the database does not exist) connection,
    // proving the refusal above is genuinely conditioned on liveness, not on --database alone.
    assert.notEqual(result.status, 65, 'must not be refused for the --database/live-provider reason');
  });
});

describe('RT4-09 (CLI): create-tenant.ts refuses to guess the database', () => {
  it('DATABASE_URL unset, no --local, no --database: refused before any connection is attempted', () => {
    const { DATABASE_URL: _u, DATABASE_SYSTEM_URL: _s, ...rest } = process.env;
    const result = runCreateTenant([
      '--slug', 'cishop', '--name', 'CI Shop', '--owner-email', 'owner@ci.example',
      '--owner-password', 'a-strong-password-123',
    ], { ...rest, NODE_ENV: 'test' });

    assert.equal(result.status, 78, `expected EX_CONFIG (78); stderr:\n${result.stderr}`);
    assert.match(result.stderr, /refused: DATABASE_URL is not set/);
    assert.match(result.stderr, /--local/);
    // Same "never touched the database" proof N-6's own test above makes for its refusal.
    assert.ok(!/ECONNREFUSED|does not exist|password authentication/.test(result.stderr),
      'no database connection attempt of any kind — the refusal is pre-connection');
  });

  it('own case: --database still works with DATABASE_URL unset (unaffected by the new refusal)', () => {
    const { DATABASE_URL: _u, DATABASE_SYSTEM_URL: _s, ...rest } = process.env;
    const result = runCreateTenant([
      '--slug', 'cishop', '--name', 'CI Shop', '--owner-email', 'owner@ci.example',
      '--owner-password', 'a-strong-password-123',
      '--database', 'swenlly_local_dev_db_that_does_not_exist',
    ], { ...rest, NODE_ENV: 'test' });

    assert.notEqual(result.status, 78, 'must not be refused for the RT4-09 reason — --database is an explicit opt-in');
    // Proceeds far enough to print the resolved target and then fail on the nonexistent database.
    assert.match(result.stdout, /resolved database target: swenlly_local_dev_db_that_does_not_exist@/);
  });
});
