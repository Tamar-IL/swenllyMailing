/**
 * apps/api/test/integration/tenant-settings-cli.test.ts — S-5 (critic final pass,
 * `docs/review/29-critic-final.md`): `scripts/tenant-settings.ts` is the operator procedure for
 * `consent_mode` (D8) and `unknown_requester_policy` (A3) — until it existed, the critic found
 * no way to set either outside a test's own raw `UPDATE` or hand-editing a production column.
 *
 * Spawns the REAL script as a subprocess against a real, migrated throwaway database (CLAUDE.md
 * §3: "a gate that has never been observed to fail has not been tested") — proving both the CLI's
 * argument handling AND the database-level guarantee it relies on: migration 0002's
 * `tenants_guard_consent_mode` trigger refuses `swenlly_app` outright, so this script running as
 * `swenlly_system` is not a convenience, it is the one role that can do this at all.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clusterIsUp, PGHOST, PGPORT } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function runTenantSettings(args: string[], database: string) {
  return spawnSync('npx', ['tsx', 'scripts/tenant-settings.ts', ...args, '--database', database], {
    cwd: repoRoot,
    env: { ...process.env, PGHOST, PGPORT },
    encoding: 'utf8',
    timeout: 30_000,
  });
}

/** RT4-09: the raw invocation, with no `--database` appended and no env override — the caller
 *  controls DATABASE_URL/PGHOST/PGPORT/--local entirely. */
function runTenantSettingsRaw(args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync('npx', ['tsx', 'scripts/tenant-settings.ts', ...args], {
    cwd: repoRoot, env, encoding: 'utf8', timeout: 30_000,
  });
}

async function readTenantRow(t: TestApp, tenantId: string) {
  return t.db.withSystem(async (tx) => (await tx.query<{
    consent_mode: string; unknown_requester_policy: string;
  }>(
    `SELECT consent_mode::text AS consent_mode, unknown_requester_policy::text AS unknown_requester_policy
       FROM tenants WHERE id = $1`, [tenantId])).rows[0]!);
}

describe('S-5 (CLI): tenant-settings.ts — the support-assisted operator procedure', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 's5-tenant-settings-cli' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('a fresh tenant defaults to double_opt_in / confirm (the D8/A3 safe defaults)', async () => {
    const row = await readTenantRow(t, shop.id);
    assert.equal(row.consent_mode, 'double_opt_in');
    assert.equal(row.unknown_requester_policy, 'confirm');
  });

  it('sets consent_mode to single, past the trigger that refuses swenlly_app', async () => {
    const result = runTenantSettings(
      ['--slug', 'shop', '--operator', 'dina (ticket #4821)', '--consent-mode', 'single'],
      t.database);

    assert.equal(result.status, 0, `expected success; stderr:\n${result.stderr}`);
    assert.match(result.stdout, /consentMode: double_opt_in -> single_opt_in/);
    assert.match(result.stdout, /NOTE \(D8\)/, 'the liability note is printed for a move to single opt-in');

    const row = await readTenantRow(t, shop.id);
    assert.equal(row.consent_mode, 'single_opt_in');
  });

  it('sets unknown_requester_policy to allow, independently of consent_mode', async () => {
    const result = runTenantSettings(
      ['--slug', 'shop', '--operator', 'dina (ticket #4821)', '--unknown-requester-policy', 'allow'],
      t.database);

    assert.equal(result.status, 0, `expected success; stderr:\n${result.stderr}`);
    assert.match(result.stdout, /unknownRequesterPolicy: confirm -> allow/);

    const row = await readTenantRow(t, shop.id);
    assert.equal(row.unknown_requester_policy, 'allow');
    assert.equal(row.consent_mode, 'single_opt_in', 'unrelated to the earlier consent_mode change');
  });

  it('is audited with actor = the operator STRING, not a dashboard user', async () => {
    const rows = await t.db.withSystem(async (tx) => (await tx.query<{
      actor_type: string; actor_user_id: string | null; detail: Record<string, unknown>;
    }>(
      `SELECT actor_type::text AS actor_type, actor_user_id, detail FROM audit_log
         WHERE tenant_id = $1 AND action = 'tenant.settings_changed_by_operator'
         ORDER BY id`, [shop.id])).rows);

    assert.equal(rows.length, 2, 'one audit row per CLI call above');
    for (const row of rows) {
      assert.equal(row.actor_type, 'system', 'no dashboard-user actor — there is no operator role');
      assert.equal(row.actor_user_id, null);
      assert.equal(row.detail['operator'], 'dina (ticket #4821)');
    }
    assert.deepEqual(rows[0]!.detail['changes'],
      { consentMode: { before: 'double_opt_in', after: 'single_opt_in' } });
    assert.deepEqual(rows[1]!.detail['changes'],
      { unknownRequesterPolicy: { before: 'confirm', after: 'allow' } });
  });

  it('re-running with the SAME value is a no-op — no audit row, no error', async () => {
    const before = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit_log
         WHERE tenant_id = $1 AND action = 'tenant.settings_changed_by_operator'`, [shop.id])).rows[0]!.n);

    const result = runTenantSettings(
      ['--slug', 'shop', '--operator', 'dina (ticket #4821)', '--consent-mode', 'single'],
      t.database);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /already at the requested value\(s\) — no change made/);

    const after = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit_log
         WHERE tenant_id = $1 AND action = 'tenant.settings_changed_by_operator'`, [shop.id])).rows[0]!.n);
    assert.equal(after, before, 'no new audit row for a value that was already set');
  });

  it('refuses an unknown slug, and refuses an invalid value, without touching the row', async () => {
    const unknownSlug = runTenantSettings(
      ['--slug', 'does-not-exist', '--operator', 'x', '--consent-mode', 'single'], t.database);
    assert.equal(unknownSlug.status, 65);
    assert.match(unknownSlug.stderr, /no tenant with slug/);

    const badValue = runTenantSettings(
      ['--slug', 'shop', '--operator', 'x', '--consent-mode', 'weird'], t.database);
    assert.equal(badValue.status, 64);
    assert.match(badValue.stderr, /--consent-mode must be "double" or "single"/);

    const noFlags = runTenantSettings(['--slug', 'shop', '--operator', 'x'], t.database);
    assert.equal(noFlags.status, 64);
    assert.match(noFlags.stderr, /nothing to change/);
  });

  // Own case: swenlly_app itself is refused by the trigger — proves the script's use of
  // swenlly_system is load-bearing, not incidental, exactly as migration 0002's own comment says.
  it("own case: swenlly_app cannot make this change directly — the trigger this script relies on genuinely fires", async () => {
    await assert.rejects(
      t.db.withTenant(shop.id, (tx) => tx.query(
        `UPDATE tenants SET consent_mode = 'double_opt_in' WHERE id = $1`, [shop.id])),
      (err: unknown) => {
        assert.match(String(err), /consent_mode is support-assisted/);
        return true;
      });
  });

  it('the audit row names the database this run actually landed in (RT4-09)', async () => {
    const row = await t.db.withSystem(async (tx) => (await tx.query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM audit_log
         WHERE tenant_id = $1 AND action = 'tenant.settings_changed_by_operator'
         ORDER BY id LIMIT 1`, [shop.id])).rows[0]!);
    assert.equal(typeof row.detail['resolvedDatabaseTarget'], 'string');
    assert.match(row.detail['resolvedDatabaseTarget'] as string, new RegExp(`^${t.database}@`));
  });
});

describe('RT4-09 (CLI): tenant-settings.ts refuses to guess the database', () => {
  it('DATABASE_URL unset, no --local, no --database: refused before any connection is attempted', () => {
    const { DATABASE_URL: _u, DATABASE_SYSTEM_URL: _s, PGHOST: _h, PGPORT: _p, ...rest } = process.env;
    const result = runTenantSettingsRaw(
      ['--slug', 'shop', '--operator', 'dina', '--consent-mode', 'single'],
      { ...rest, NODE_ENV: 'test' });

    assert.equal(result.status, 78, `expected EX_CONFIG (78); stderr:\n${result.stderr}`);
    assert.match(result.stderr, /refused: DATABASE_URL is not set/);
    assert.match(result.stderr, /--local/);
    assert.ok(!/ECONNREFUSED|does not exist|password authentication/.test(result.stderr),
      'no database connection attempt of any kind — the refusal is pre-connection');
  });

  it('own case: --database still works with DATABASE_URL unset (unaffected by the new refusal)', () => {
    const { DATABASE_URL: _u, DATABASE_SYSTEM_URL: _s, ...rest } = process.env;
    const result = runTenantSettingsRaw(
      ['--slug', 'shop', '--operator', 'dina', '--consent-mode', 'single',
       '--database', 'swenlly_local_dev_db_that_does_not_exist'],
      { ...rest, PGHOST, PGPORT, NODE_ENV: 'test' });

    assert.notEqual(result.status, 78, 'must not be refused for the RT4-09 reason — --database is an explicit opt-in');
    assert.match(result.stdout, /resolved database target: swenlly_local_dev_db_that_does_not_exist@/);
  });
});
