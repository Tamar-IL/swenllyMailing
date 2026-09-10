/**
 * apps/api/test/integration/restore-isolation.test.ts — critic item 10
 * (`docs/review/29-critic-final.md` §(a)): "the restore path is the one path no test covers...
 * the exact path an operator is told to walk, and the exact path where test-roles.sql must NOT
 * be applied."
 *
 * This does NOT reuse `helpers/db.ts`'s `createTestDatabase` for the database under test — that
 * helper clones via `CREATE DATABASE ... TEMPLATE`, a filesystem-level copy that never touches
 * `pg_dump`/`pg_restore` at all. The whole point here is the restore path itself:
 *
 *   1. seed two tenants (A, B) into a throwaway database (created FROM the migrated template —
 *      `createTestDatabase` is the right tool for THIS one step, same as every other test file);
 *   2. `pg_dump --format=custom` it — AS THE CLUSTER SUPERUSER, not `swenlly_owner`: this file's
 *      sibling, `scripts/restore-drill.sh`, found that `db/policies/rls.sql` FORCES row-level
 *      security on every dual-scope table (deliberately — that file's own header: "the migration
 *      role cannot read tenant rows either") which makes `pg_dump -U swenlly_owner` fail outright
 *      on tables like `anomalies`;
 *   3. create a BRAND NEW database (never templated, never migrated) and `pg_restore` into it;
 *   4. re-apply `db/policies/rls.sql` — AS `swenlly_owner`, not the superuser: the same drill
 *      found that this file's blanket `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC`
 *      only touches objects the CONNECTING role owns; run by a superuser it also strips PUBLIC's
 *      execute on extension functions like `citext_eq()`, breaking every `citext` comparison
 *      (login, subscriber lookup, tenant slug) with "permission denied". Recorded in
 *      `docs/lessons.md`;
 *   5. `migrate.ts --status`: nothing pending;
 *   6. re-run the coverage half of `apps/api/test/arch/rls.test.ts` (RLS enabled+forced, a
 *      `tenant_isolation` policy scoped to `swenlly_app`, `swenlly_system` holds no grant on
 *      tenant tables, views are `security_invoker`) AND the behavioural half of
 *      `apps/api/test/integration/isolation.test.ts` (A sees only A; B is invisible to A; no
 *      tenant context sees nothing; the system role is refused entirely) — against THIS restored
 *      database, not the migrated template every other test in this suite uses.
 *
 * Never applies `db/roles/test-roles.sql` (Should-fix 1, `docs/review/26-code-review-2.md`) — the
 * production restore runbook (`docs/30-runbook.md` §7) never does either.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { clusterIsUp, createTestDatabase, url, PGHOST, PGPORT } from '../helpers/db.ts';
import { seedStorageAccount, seedSystemRows, seedTenant, type SeededTenant } from '../helpers/seed.ts';
import { createDb, type Db } from '../../src/db/pool.ts';

const PGBIN = process.env.PGBIN ?? '/usr/lib/postgresql/16/bin';
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const TENANT_TABLES = [
  'subscribers', 'consent_records', 'suppressions', 'files', 'file_request_tokens',
  'requester_allowlist', 'file_requests', 'public_links', 'file_copies', 'file_shares',
  'copy_intents', 'broadcasts', 'broadcast_recipients', 'delivery_events',
] as const;

const up = clusterIsUp();
if (!up) console.error('!! local cluster is not running — run `npm run db:up` (tests will FAIL, not skip)');

describe('the restore path preserves RLS (critic item 10, docs/review/29-critic-final.md)', () => {
  let src: Awaited<ReturnType<typeof createTestDatabase>>;
  let A: SeededTenant; let B: SeededTenant;
  let restoredName: string;
  let restoredDb: Db;
  let dumpFile: string;

  before(async () => {
    assert.ok(up, 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');

    // 1. seed a source database (cloned from the migrated template — see file header).
    src = await createTestDatabase('restoresrc');
    const account = await seedStorageAccount(src.db);
    A = await seedTenant(src.db, 'ralpha', account);
    B = await seedTenant(src.db, 'rbeta', account);
    await seedSystemRows(src.db, A.id, 'ralpha');
    await seedSystemRows(src.db, B.id, 'rbeta');

    // 2. pg_dump AS THE SUPERUSER (see file header — swenlly_owner cannot read FORCE-RLS'd
    //    dual-scope tables like `anomalies`).
    dumpFile = join('/tmp', `restore-isolation-${process.pid}-${Date.now().toString(36)}.dump`);
    execFileSync(`${PGBIN}/pg_dump`, [
      '-h', PGHOST, '-p', PGPORT, '-U', 'postgres', '-d', src.database,
      '--format=custom', '-f', dumpFile,
    ]);

    // 3. a BRAND NEW database — never templated, never migrated — and restore into it.
    restoredName = `swenlly_t_restored_${process.pid}_${Date.now().toString(36)}`.toLowerCase();
    const admin = new pg.Client({ connectionString: url('postgres', 'postgres') });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${restoredName}" OWNER swenlly_owner ENCODING 'UTF8'`);
    await admin.end();

    execFileSync(`${PGBIN}/pg_restore`, [
      '-h', PGHOST, '-p', PGPORT, '-U', 'postgres', '-d', restoredName, dumpFile,
    ]);

    // 4. re-apply db/policies/rls.sql AS swenlly_owner (see file header — NOT the superuser).
    //    NEVER db/roles/test-roles.sql: this restore path must stay identical to
    //    docs/30-runbook.md §7's production procedure, which applies roles.sql once (already
    //    present cluster-wide on this shared cluster) and rls.sql alone — never test-roles.sql.
    execFileSync(`${PGBIN}/psql`, [
      '-h', PGHOST, '-p', PGPORT, '-U', 'swenlly_owner', '-d', restoredName,
      '-v', 'ON_ERROR_STOP=1', '-q', '-f', join(repoRoot, 'db/policies/rls.sql'),
    ]);

    // 5. migrate.ts --status: nothing pending.
    const statusOut = execFileSync('npx', ['tsx', join(repoRoot, 'scripts/migrate.ts'),
      '--database', restoredName, '--status'], {
      cwd: repoRoot, env: { ...process.env, PGHOST, PGPORT }, encoding: 'utf8',
    });
    assert.ok(!statusOut.includes('PENDING'),
      `migrate.ts --status reports pending migrations against the restored database:\n${statusOut}`);

    restoredDb = createDb({
      appUrl: url('swenlly_app', restoredName),
      systemUrl: url('swenlly_system', restoredName),
    });
  });

  after(async () => {
    await restoredDb?.close().catch(() => {});
    if (restoredName) {
      const admin = new pg.Client({ connectionString: url('postgres', 'postgres') });
      await admin.connect();
      await admin.query(`DROP DATABASE IF EXISTS "${restoredName}" WITH (FORCE)`).catch(() => {});
      await admin.end();
    }
    if (dumpFile) { try { const { unlinkSync } = await import('node:fs'); unlinkSync(dumpFile); } catch { /* best effort */ } }
    await src?.drop();
  });

  // ---- coverage half (mirrors apps/api/test/arch/rls.test.ts) --------------------------------

  it('RLS coverage survives the restore: every tenant_id table is ENABLED + FORCED with a tenant_isolation policy', async () => {
    const owner = new pg.Client({ connectionString: url('swenlly_owner', restoredName) });
    await owner.connect();
    try {
      const rows = (await owner.query<{ table_name: string; enabled: boolean; forced: boolean }>(`
        SELECT c.relname AS table_name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname='tenant_id' AND NOT a.attisdropped
         WHERE n.nspname='public' AND c.relkind IN ('r','p')`)).rows;
      assert.ok(rows.length >= 14, `expected the tenant-scoped tables to have survived the restore, found ${rows.length}`);
      const bad = rows.filter((r) => !r.enabled || !r.forced);
      assert.deepEqual(bad, [], `tables without ENABLE+FORCE ROW LEVEL SECURITY after restore: ` +
        bad.map((b) => b.table_name).join(', '));

      const policies = (await owner.query<{ tablename: string; policyname: string; roles: string[]; qual: string; withcheck: string }>(`
        SELECT tablename, policyname, roles::text[] AS roles, qual, with_check AS withcheck
          FROM pg_policies WHERE schemaname='public'`)).rows;
      for (const t of rows.map((r) => r.table_name)) {
        const p = policies.find((x) => x.tablename === t && x.policyname === 'tenant_isolation');
        assert.ok(p, `${t} lost its tenant_isolation policy across the restore`);
        assert.deepEqual(p.roles, ['swenlly_app'], `${t}.tenant_isolation must apply to swenlly_app only`);
        assert.match(p.qual ?? '', /app_current_tenant\(\)/, `${t}.tenant_isolation USING lost its app_current_tenant() scoping`);
        assert.match(p.withcheck ?? '', /app_current_tenant\(\)/, `${t}.tenant_isolation WITH CHECK lost its app_current_tenant() scoping`);
      }
    } finally { await owner.end(); }
  });

  it('swenlly_system holds no privilege on any strictly tenant-scoped table after the restore', async () => {
    const owner = new pg.Client({ connectionString: url('swenlly_owner', restoredName) });
    await owner.connect();
    try {
      const rows = (await owner.query<{ table_name: string; priv: string }>(`
        WITH tenant_tables AS (
          SELECT c.oid, c.relname
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped
           WHERE n.nspname='public' AND c.relkind IN ('r','p')),
        dual AS (SELECT DISTINCT tablename FROM pg_policies WHERE policyname='system_access'),
        strict_tables AS (SELECT relname FROM tenant_tables WHERE relname NOT IN (SELECT tablename FROM dual))
        SELECT s.relname AS table_name, p AS priv
          FROM strict_tables s
          CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES']) AS p
         WHERE has_table_privilege('swenlly_system', s.relname, p)`)).rows;
      assert.deepEqual(rows, [], 'swenlly_system holds a GRANT on a strict tenant table after restore: ' +
        rows.map((r) => `${r.table_name}:${r.priv}`).join(', '));
    } finally { await owner.end(); }
  });

  it('every view is still SECURITY INVOKER after the restore', async () => {
    const owner = new pg.Client({ connectionString: url('swenlly_owner', restoredName) });
    await owner.connect();
    try {
      const rows = (await owner.query<{ relname: string; opts: string[] | null }>(`
        SELECT c.relname, c.reloptions AS opts FROM pg_class c
         JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname='public' AND c.relkind='v'`)).rows;
      assert.ok(rows.length > 0, 'expected the dashboard views to have survived the restore');
      for (const v of rows) {
        assert.ok((v.opts ?? []).includes('security_invoker=true'),
          `view ${v.relname} lost WITH (security_invoker = true) across the restore`);
      }
    } finally { await owner.end(); }
  });

  // ---- behavioural half (mirrors apps/api/test/integration/isolation.test.ts) -----------------

  it('under withTenant(A) on the RESTORED database, every tenant-scoped table shows only A rows', async () => {
    await restoredDb.withTenant(A.id, async (tx) => {
      for (const table of TENANT_TABLES) {
        const all = await tx.query<{ n: string }>(`SELECT count(*) n FROM ${table}`);
        const mine = await tx.query<{ n: string }>(
          `SELECT count(*) n FROM ${table} WHERE tenant_id = $1`, [A.id]);
        assert.equal(all.rows[0]!.n, mine.rows[0]!.n,
          `${table}: rows visible under tenant A on the restored db that do not belong to A`);
        assert.ok(Number(all.rows[0]!.n) > 0, `${table}: nothing survived the restore for A — the test would pass vacuously`);
      }
    });
  });

  it('B rows are invisible to A on the restored database, and B is untouched', async () => {
    await restoredDb.withTenant(A.id, async (tx) => {
      const sel = await tx.query(`SELECT id FROM subscribers WHERE id = ANY($1::uuid[])`,
        [B.activeSubscriberIds]);
      assert.equal(sel.rowCount, 0, 'A could SELECT B subscribers on the restored database');
      const files = await tx.query(`SELECT id FROM files WHERE id = $1`, [B.fileId]);
      assert.equal(files.rowCount, 0, "A could read B's file row by id on the restored database");
    });
    await restoredDb.withTenant(B.id, async (tx) => {
      const r = await tx.query<{ n: string }>(`SELECT count(*) n FROM subscribers WHERE status='ACTIVE'`);
      assert.equal(r.rows[0]!.n, '2', 'B subscribers were disturbed by the restore or by tenant A');
    });
  });

  it('with no tenant set, the app role sees nothing at all on the restored database', async () => {
    const raw = new pg.Client({ connectionString: url('swenlly_app', restoredName) });
    await raw.connect();
    try {
      for (const table of TENANT_TABLES) {
        const r = await raw.query<{ n: string }>(`SELECT count(*) n FROM ${table}`);
        assert.equal(r.rows[0]!.n, '0', `${table} leaked rows on the restored db to a connection with no app.tenant_id`);
      }
    } finally { await raw.end(); }
  });

  it('the pre-resolution system role still cannot read tenant data on the restored database', async () => {
    for (const table of ['subscribers', 'files', 'broadcasts']) {
      await assert.rejects(
        restoredDb.withSystem((tx) => tx.query(`SELECT count(*) FROM ${table}`)),
        (err: Error & { code?: string }) => {
          assert.equal(err.code, '42501',
            `swenlly_system reached ${table} on the restored db (expected permission denied, got ${err.code})`);
          return true;
        });
    }
  });
});
