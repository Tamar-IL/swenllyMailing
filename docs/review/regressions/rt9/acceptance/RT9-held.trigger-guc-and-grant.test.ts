/**
 * RT9 HELD (passing by design) -- the attacks on R18-4/4a that survived, pinned so a regression is
 * visible. Every probe runs as `swenlly_app` (the tenant-bound role), on a dedicated connection where
 * the probe is about connection state.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { clusterIsUp, connectSuperuser, createTestDatabase, url } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { markAccountQuotaVerified, retireCustomerDriveAccount } from '../../../../../apps/api/src/db/repositories/storageAccounts.ts';

const AT = new Date('2026-11-28T06:00:00.000Z');

describe('RT9 held: 0251 trigger, the swenlly.quota_clear GUC and the narrowed grant', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let n = 0;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    ctx = await createTestDatabase('rt9held');
    su = await connectSuperuser(ctx.database);
  });
  after(async () => { await su?.end(); await ctx?.drop(); });

  async function rowIn(status: string, code: string | null): Promise<{ tenantId: string; id: string }> {
    n += 1;
    const tenantId = (await createTenant(ctx.db, `rt9held${n}`)).id;
    const id = randomUUID();
    await su.query(
      `INSERT INTO storage_accounts (id, provider, kind, display_name, credential_ref, status, tenant_id,
          external_account_id, account_email, granted_scopes, connected_at, last_error_code)
       VALUES ($1,'gdrive','customer_drive','t',$2,$3,$4,$5,$6::citext,'{}',$7,$8)`,
      [id, `db:storage_account_secrets/${id}`, status, tenantId, `g-${id}`, `${id}@example.com`, AT, code]);
    return { tenantId, id };
  }
  const read = async (id: string) => (await su.query<{ status: string; last_error_code: string | null }>(
    `SELECT status::text AS status, last_error_code FROM storage_accounts WHERE id=$1`, [id])).rows[0]!;

  it('the GUC is advisory: swenlly_app can declare it (by design -- the operator clearer runs as swenlly_app)', async () => {
    const { tenantId, id } = await rowIn('degraded', 'storage_quota_exceeded');
    await ctx.db.withTenant(tenantId, async (tx) => {
      await tx.query(`SELECT set_config('swenlly.quota_clear','operator',true)`);
      await tx.query(`UPDATE storage_accounts SET status='active', last_error_code=NULL WHERE id=$1`, [id]);
    });
    assert.deepEqual(await read(id), { status: 'active', last_error_code: null });
  });

  it('the GUC is transaction-local: it does not survive COMMIT on a reused connection, nor ROLLBACK', async () => {
    const c = new pg.Client({ connectionString: url('swenlly_app', ctx.database) });
    await c.connect();
    try {
      await c.query('BEGIN'); await c.query(`SELECT set_config('swenlly.quota_clear','probe',true)`); await c.query('COMMIT');
      assert.equal((await c.query<{ v: string | null }>(`SELECT current_setting('swenlly.quota_clear', true) AS v`)).rows[0]!.v ?? '', '');
      await c.query('BEGIN'); await c.query(`SELECT set_config('swenlly.quota_clear','probe',true)`); await c.query('ROLLBACK');
      assert.equal((await c.query<{ v: string | null }>(`SELECT current_setting('swenlly.quota_clear', true) AS v`)).rows[0]!.v ?? '', '');
    } finally { await c.end(); }
  });

  it('withQuotaClear resets the path right after its statement: a later statement in the same transaction is not entitled', async () => {
    const { tenantId, id } = await rowIn('degraded', 'storage_quota_exceeded');
    const other = await rowIn('degraded', 'storage_quota_exceeded');
    await assert.rejects(() => ctx.db.withTenant(tenantId, async (tx) => {
      // probe path on a row that does not match (other tenant's id is invisible under RLS) -> 0 rows, then reset
      await markAccountQuotaVerified(tx, tenantId, other.id, AT);
      await tx.query(`UPDATE storage_accounts SET last_error_code=NULL WHERE id=$1`, [id]);
    }), /cleared only by the quota probe/);
    assert.equal((await read(id)).last_error_code, 'storage_quota_exceeded');
  });

  it('INSERT ... ON CONFLICT DO UPDATE fires the trigger (illegal transition refused)', async () => {
    const { tenantId, id } = await rowIn('revoked', null);
    await assert.rejects(() => ctx.db.withTenant(tenantId, (tx) => tx.query(
      `INSERT INTO storage_accounts (id, provider, kind, display_name, credential_ref, status, tenant_id, external_account_id, account_email, granted_scopes, connected_at)
       VALUES ($1,'gdrive','customer_drive','t',$2,'active',$3,'x','x@example.com','{}',$4)
       ON CONFLICT (id) DO UPDATE SET status='active'`, [id, `db:storage_account_secrets/${id}`, tenantId, AT])), /illegal status transition/);
    assert.equal((await read(id)).status, 'revoked');
  });

  it('INSERT ... ON CONFLICT DO UPDATE cannot write identity columns (no UPDATE privilege)', async () => {
    const { tenantId, id } = await rowIn('active', null);
    await assert.rejects(() => ctx.db.withTenant(tenantId, (tx) => tx.query(
      `INSERT INTO storage_accounts (id, provider, kind, display_name, credential_ref, status, tenant_id, external_account_id, account_email, granted_scopes, connected_at)
       VALUES ($1,'gdrive','customer_drive','t',$2,'active',$3,'x','x@example.com','{}',$4)
       ON CONFLICT (id) DO UPDATE SET external_account_id=EXCLUDED.external_account_id`, [id, `db:storage_account_secrets/${id}`, tenantId, AT])), /permission denied/);
  });

  it('UPDATE ... FROM fires the trigger (sticky code refused)', async () => {
    const { tenantId, id } = await rowIn('degraded', 'storage_quota_exceeded');
    await assert.rejects(() => ctx.db.withTenant(tenantId, (tx) => tx.query(
      `UPDATE storage_accounts t SET last_error_code=NULL FROM (SELECT $1::uuid AS id) s WHERE t.id=s.id`, [id])), /cleared only by the quota probe/);
  });

  for (const col of ['external_account_id', 'kind', 'tenant_id', 'credential_ref', 'root_folder_id', 'provider', 'connected_at', 'account_email', 'granted_scopes']) {
    it(`swenlly_app cannot UPDATE ${col}`, async () => {
      const { tenantId, id } = await rowIn('active', null);
      await assert.rejects(() => ctx.db.withTenant(tenantId, (tx) => tx.query(
        `UPDATE storage_accounts SET ${col}=${col} WHERE id=$1`, [id])), /permission denied/);
    });
  }

  it('swenlly_app cannot DELETE a storage_accounts row (no delete+reinsert rewrite)', async () => {
    const { tenantId, id } = await rowIn('active', null);
    await assert.rejects(() => ctx.db.withTenant(tenantId, (tx) => tx.query(`DELETE FROM storage_accounts WHERE id=$1`, [id])), /permission denied/);
  });

  it('revoked -> retired is the only exit, and the repository disconnect retires a revoked (and revoked+full) row', async () => {
    for (const to of ['active', 'degraded', 'suspended']) {
      const { tenantId, id } = await rowIn('revoked', null);
      await assert.rejects(() => ctx.db.withTenant(tenantId, (tx) => tx.query(`UPDATE storage_accounts SET status=$2 WHERE id=$1`, [id, to])), /illegal status transition/);
    }
    const plain = await rowIn('revoked', 'credential_revoked');
    assert.equal(await ctx.db.withTenant(plain.tenantId, (tx) => retireCustomerDriveAccount(tx, plain.tenantId, plain.id, AT)), true);
    const full = await rowIn('revoked', 'storage_quota_exceeded');
    assert.equal(await ctx.db.withTenant(full.tenantId, (tx) => retireCustomerDriveAccount(tx, full.tenantId, full.id, AT)), true);
    assert.deepEqual(await read(full.id), { status: 'retired', last_error_code: 'storage_quota_exceeded' }, 'retire keeps the evidence for a reconnect');
  });
});
