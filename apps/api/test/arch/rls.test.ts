/**
 * apps/api/test/arch/rls.test.ts — the RLS coverage gate.
 *
 * Architecture §5 calls this "the highest-value one": it iterates the live catalog rather than a
 * list someone maintains, so a table added in six months WITHOUT a policy fails the build on the
 * commit that adds it. Nothing here asserts behaviour; it asserts that the mechanism is present
 * and cannot have been bypassed. Behaviour is apps/api/test/integration/*.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url, TEMPLATE } from '../helpers/db.ts';

const up = clusterIsUp();
if (!up) console.error('!! local cluster is not running — run `npm run db:up` (tests will FAIL, not skip)');

describe('arch: row-level security coverage', () => {
  let db: pg.Client;

  before(async () => {
    assert.ok(up, 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    db = new pg.Client({ connectionString: url('swenlly_owner', TEMPLATE) });
    await db.connect();
  });
  after(async () => { await db?.end().catch(() => {}); });

  /** Every ordinary base table that carries a tenant_id column. */
  const tenantScoped = async () => (await db.query<{ table_name: string }>(`
    SELECT c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND a.attnum > 0
     WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT a.attisdropped
     ORDER BY 1`)).rows.map((r) => r.table_name);

  it('every table carrying tenant_id has RLS ENABLED and FORCED', async () => {
    const rows = (await db.query<{ table_name: string; enabled: boolean; forced: boolean }>(`
      SELECT c.relname AS table_name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname='tenant_id' AND NOT a.attisdropped
       WHERE n.nspname='public' AND c.relkind IN ('r','p')`)).rows;
    // Drive connection tier (docs/design/17-…md §2.1/§2.3): the floor rises from 14 to 17 —
    // oauth_authorizations, storage_account_secrets (both tenant_id NOT NULL) and storage_accounts
    // itself (tenant_id NULLABLE, but the column now exists, so pg_attribute picks it up too).
    // Raised DELIBERATELY, per CLAUDE.md §3 / the build's own D0 phase note — not absorbed quietly.
    assert.ok(rows.length >= 17, `expected the tenant-scoped tables to exist, found ${rows.length}`);
    const bad = rows.filter((r) => !r.enabled || !r.forced);
    assert.deepEqual(bad, [], `tables with tenant_id but without ENABLE+FORCE ROW LEVEL SECURITY: ` +
      bad.map((b) => b.table_name).join(', '));
  });

  it('every table carrying tenant_id has a tenant_isolation policy bound to swenlly_app', async () => {
    const tables = await tenantScoped();
    const policies = (await db.query<{ tablename: string; policyname: string; roles: string[]; qual: string; withcheck: string }>(`
      SELECT tablename, policyname, roles::text[] AS roles, qual, with_check AS withcheck
        FROM pg_policies WHERE schemaname='public'`)).rows;
    for (const t of tables) {
      const p = policies.find((x) => x.tablename === t && x.policyname === 'tenant_isolation');
      assert.ok(p, `${t} has no tenant_isolation policy (add it to db/policies/rls.sql)`);
      assert.deepEqual(p.roles, ['swenlly_app'], `${t}.tenant_isolation must apply to swenlly_app only`);
      assert.match(p.qual ?? '', /app_current_tenant\(\)/, `${t}.tenant_isolation USING must scope by app_current_tenant()`);
      assert.match(p.withcheck ?? '', /app_current_tenant\(\)/, `${t}.tenant_isolation needs a WITH CHECK (else a cross-tenant INSERT is allowed)`);
    }
  });

  it('tenants itself is scoped (its column is id, not tenant_id, so it is easy to miss)', async () => {
    const r = (await db.query(`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class
       WHERE oid='tenants'::regclass`)).rows[0] as { enabled: boolean; forced: boolean };
    assert.ok(r.enabled && r.forced, 'tenants must have RLS enabled and forced');
    const p = (await db.query(`SELECT qual FROM pg_policies WHERE tablename='tenants' AND policyname='tenant_self'`)).rows[0] as { qual: string };
    assert.match(p.qual, /app_current_tenant\(\)/);
  });

  it('users has RLS enabled AND forced (RT4-05: it carries no tenant_id, so the generic ' +
     'tenant_id-driven loop above never sees it)', async () => {
    const r = (await db.query(`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class
       WHERE oid='users'::regclass`)).rows[0] as { enabled: boolean; forced: boolean };
    assert.ok(r.enabled && r.forced,
      'users must have RLS ENABLED and FORCED — round 7A left it un-FORCEd, which is exactly '
      + 'what let swenlly_owner read the whole table unconditionally (RT4-05)');
  });

  it('tenant_members: swenlly_app can write nothing (RT4-05: the team is written by the system role only), and its ' +
     'tenant_isolation WITH CHECK requires the acting user to already be an owner', async () => {
    for (const table of ['tenant_members', 'team_invites']) {
      const w = (await db.query(
        `SELECT has_any_column_privilege('swenlly_app',$1,'INSERT') OR has_any_column_privilege('swenlly_app',$1,'UPDATE') OR has_table_privilege('swenlly_app',$1,'DELETE') AS ok`, [table]))
        .rows[0] as { ok: boolean };
      assert.equal(w.ok, false, `swenlly_app must hold no write on ${table}: a tenant-bound query could make itself an owner (RT4-05)`);
    }
    const code = (await db.query(`SELECT has_column_privilege('swenlly_app','team_invites','code_hash','SELECT') AS ok`)).rows[0] as { ok: boolean };
    assert.equal(code.ok, false, "swenlly_app must not be able to read an invitation's code hash");

    const p = (await db.query(
      `SELECT with_check AS withcheck FROM pg_policies
        WHERE tablename='tenant_members' AND policyname='tenant_isolation'`))
      .rows[0] as { withcheck: string };
    assert.match(p.withcheck, /app_current_user\(\)/,
      'tenant_members.tenant_isolation WITH CHECK must consult app_current_user() — a bare '
      + 'tenant_id check is what RT4-05 found self-authorizing');
    assert.match(p.withcheck, /role\s*=\s*'owner'/,
      "tenant_members.tenant_isolation WITH CHECK must require the acting membership's role to "
      + "be 'owner', not just any existing membership");
  });

  it('all FOUR roles exist and are NOSUPERUSER and NOBYPASSRLS (architecture §5, amended by ' +
     'docs/design/17-…md §2.3 from three roles to four)', async () => {
    const roles = (await db.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(`
      SELECT rolname, rolsuper, rolbypassrls FROM pg_roles
       WHERE rolname IN ('swenlly_app','swenlly_system','swenlly_owner','swenlly_secrets')`)).rows;
    assert.equal(roles.length, 4, 'the FOUR roles of §5/§2.3 must exist');
    for (const r of roles) {
      assert.equal(r.rolsuper, false, `${r.rolname} must not be a superuser`);
      assert.equal(r.rolbypassrls, false, `${r.rolname} must not have BYPASSRLS — it would make every policy decorative`);
    }
  });

  it('the token vault (storage_account_secrets): swenlly_app and swenlly_system hold NO ' +
     'privilege at all; swenlly_secrets holds exactly what it needs (architecture §2.3)', async () => {
    for (const role of ['swenlly_app', 'swenlly_system']) {
      for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        const r = (await db.query(
          `SELECT has_table_privilege($1,'storage_account_secrets',$2) AS ok`, [role, priv]))
          .rows[0] as { ok: boolean };
        assert.equal(r.ok, false, `${role} must hold no ${priv} on storage_account_secrets — the vault's second lock`);
      }
    }
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      const r = (await db.query(
        `SELECT has_table_privilege('swenlly_secrets','storage_account_secrets',$1) AS ok`, [priv]))
        .rows[0] as { ok: boolean };
      assert.equal(r.ok, true, `swenlly_secrets must hold ${priv} on storage_account_secrets`);
    }
    // swenlly_secrets gets only the IDENTITY columns of storage_accounts, never credential_ref,
    // granted_scopes, account_email or the error/timestamp columns.
    const forbidden = ['credential_ref', 'granted_scopes', 'account_email', 'last_error_code', 'notes'];
    for (const col of forbidden) {
      const r = (await db.query(
        `SELECT has_column_privilege('swenlly_secrets','storage_accounts',$1,'SELECT') AS ok`, [col]))
        .rows[0] as { ok: boolean };
      assert.equal(r.ok, false, `swenlly_secrets must not be able to read storage_accounts.${col}`);
    }
    const r = (await db.query(
      `SELECT has_column_privilege('swenlly_secrets','storage_accounts','tenant_id','SELECT') AS ok`))
      .rows[0] as { ok: boolean };
    assert.equal(r.ok, true, 'swenlly_secrets must be able to read storage_accounts.tenant_id (an identity column)');
  });

  it('storage_accounts: swenlly_app gets column-level UPDATE only — never kind/provider/' +
     'credential_ref/tenant_id (security review #10)', async () => {
    for (const col of [
      'kind', 'provider', 'credential_ref', 'tenant_id',
      // R18-4 / H2: set once at INSERT, never UPDATEd by any code path.
      'connected_at', 'connected_by', 'account_email', 'external_account_id', 'granted_scopes', 'root_folder_id',
    ]) {
      const r = (await db.query(
        `SELECT has_column_privilege('swenlly_app','storage_accounts',$1,'UPDATE') AS ok`, [col]))
        .rows[0] as { ok: boolean };
      assert.equal(r.ok, false, `swenlly_app must not be able to UPDATE storage_accounts.${col}`);
    }
    const r = (await db.query(
      `SELECT has_column_privilege('swenlly_app','storage_accounts','status','UPDATE') AS ok`))
      .rows[0] as { ok: boolean };
    assert.equal(r.ok, true, 'swenlly_app must be able to UPDATE storage_accounts.status (a lifecycle column)');
    for (const col of ['disconnected_at', 'last_verified_at', 'last_error_code', 'last_error_at', 'last_error_detail']) {
      const w = (await db.query(
        `SELECT has_column_privilege('swenlly_app','storage_accounts',$1,'UPDATE') AS ok`, [col])).rows[0] as { ok: boolean };
      assert.equal(w.ok, true, `swenlly_app must be able to UPDATE storage_accounts.${col} (a column the repository writes)`);
    }
  });

  it('storage_accounts: swenlly_system sees only PLATFORM rows (tenant_id IS NULL) — a ' +
     'customer_drive row is invisible to the pre-auth ingest path', async () => {
    const p = (await db.query(
      `SELECT qual FROM pg_policies WHERE tablename='storage_accounts' AND policyname='system_access'`))
      .rows[0] as { qual: string } | undefined;
    assert.ok(p, 'storage_accounts must carry a system_access policy');
    assert.match(p!.qual, /tenant_id IS NULL/, 'system_access must be scoped to tenant_id IS NULL, not USING(true)');
  });

  it('oauth_authorizations carries no swenlly_system grant at all', async () => {
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      const r = (await db.query(
        `SELECT has_table_privilege('swenlly_system','oauth_authorizations',$1) AS ok`, [priv]))
        .rows[0] as { ok: boolean };
      assert.equal(r.ok, false, `swenlly_system must hold no ${priv} on oauth_authorizations`);
    }
  });

  it('swenlly_system holds NO privilege on any tenant-scoped table that is not declared dual-scope', async () => {
    // Dual-scope is declared IN THE DATABASE by the presence of a `system_access` policy, so this
    // test cannot drift from db/policies/rls.sql.
    const rows = (await db.query<{ table_name: string; priv: string }>(`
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
    assert.deepEqual(rows, [],
      'swenlly_system must hold no GRANT on tenant-scoped tables (architecture §5): ' +
      rows.map((r) => `${r.table_name}:${r.priv}`).join(', '));
  });

  it('the strict set actually contains the tables that matter', async () => {
    const dual = (await db.query<{ tablename: string }>(
      `SELECT DISTINCT tablename FROM pg_policies WHERE policyname='system_access'`)).rows.map((r) => r.tablename);
    for (const t of ['subscribers', 'consent_records', 'files', 'file_copies', 'file_shares',
                     'broadcasts', 'broadcast_recipients', 'delivery_events', 'suppressions']) {
      assert.ok(!dual.includes(t), `${t} must NOT be dual-scope: the pre-resolution path has no business reading it`);
    }
  });

  it('every view is SECURITY INVOKER (an owner-rights view would tunnel straight through RLS)', async () => {
    const rows = (await db.query<{ relname: string; opts: string[] | null }>(`
      SELECT c.relname, c.reloptions AS opts FROM pg_class c
       JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND c.relkind='v'`)).rows;
    assert.ok(rows.length > 0, 'expected the dashboard views to exist');
    for (const v of rows) {
      assert.ok((v.opts ?? []).includes('security_invoker=true'),
        `view ${v.relname} is missing WITH (security_invoker = true)`);
    }
  });

  it('every FK between two strictly tenant-scoped tables includes tenant_id', async () => {
    // PostgreSQL referential-integrity checks BYPASS row security by design, so a single-column FK
    // can resolve happily against a row RLS hides. Composite keys are the fix; this test is the
    // guard rail that keeps the next engineer from writing `REFERENCES files(id)`.
    const rows = (await db.query<{ conname: string; src: string; dst: string; cols: string }>(`
      WITH strict_tables AS (
        SELECT c.oid, c.relname
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='tenant_id'
                             AND a.attnotnull AND NOT a.attisdropped
         WHERE n.nspname='public' AND c.relkind IN ('r','p'))
      SELECT con.conname, s.relname AS src, d.relname AS dst,
             (SELECT string_agg(att.attname, ',') FROM unnest(con.conkey) k
               JOIN pg_attribute att ON att.attrelid=con.conrelid AND att.attnum=k) AS cols
        FROM pg_constraint con
        JOIN strict_tables s ON s.oid = con.conrelid
        JOIN strict_tables d ON d.oid = con.confrelid
       WHERE con.contype='f'`)).rows;
    const bad = rows.filter((r) => !r.cols.split(',').includes('tenant_id'));
    assert.deepEqual(bad, [], 'FKs between tenant-scoped tables must be composite on tenant_id: ' +
      bad.map((b) => `${b.src}.${b.conname} -> ${b.dst} (${b.cols})`).join('; '));
    assert.ok(rows.length >= 10, `expected the composite FK web to exist, found ${rows.length}`);
  });

  it('audit_log is append-only by grant as well as by trigger', async () => {
    for (const role of ['swenlly_app', 'swenlly_system']) {
      for (const priv of ['UPDATE', 'DELETE']) {
        const r = (await db.query(`SELECT has_table_privilege($1,'audit_log',$2) AS ok`, [role, priv])).rows[0] as { ok: boolean };
        assert.equal(r.ok, false, `${role} must not hold ${priv} on audit_log (AC-F7)`);
      }
    }
  });
});
