/**
 * R16-10 / QA4-06 (and the QA4 M6 gap: the byte-write clearer had no test at all). Every writer of
 * `storage_accounts.status` / `last_error_code` is driven against a row in EACH status and must
 * (a) change exactly the legal source states, (b) say so in its return value, and (c) leave a
 * `retired` or `revoked` row untouched -- they are terminal for everything but a new connect.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import {
  findAnyCustomerDriveAccount, markAccountDegraded, markAccountQuotaVerified, markAccountRevoked,
  markAccountVerified, markAccountWriteSucceeded, retireCustomerDriveAccount, type StorageAccountStatus,
} from '../../src/db/repositories/storageAccounts.ts';
import { randomUUID } from 'node:crypto';

const AT = new Date('2026-11-28T06:00:00.000Z');
const STATUSES: StorageAccountStatus[] = ['active', 'degraded', 'revoked', 'retired'];

describe('storage_accounts status writers carry their legal source states in SQL', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let tenantId: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    ctx = await createTestDatabase('r16writers');
    tenantId = (await createTenant(ctx.db, 'r16writersshop')).id;
  });
  after(async () => { await ctx?.drop(); });

  /** One fresh row in `status` / `code`, written as the owner role so no writer under test is involved. */
  async function rowIn(status: StorageAccountStatus, code: string | null): Promise<string> {
    const id = randomUUID();
    // one live connection per tenant (partial unique index): park every earlier row first
    await ctx.db.withTenant(tenantId, (tx) => tx.query(`UPDATE storage_accounts SET status='retired' WHERE tenant_id=$1 AND kind='customer_drive'`, [tenantId]));
    await ctx.db.withTenant(tenantId, (tx) => tx.query(
      `INSERT INTO storage_accounts (id, provider, kind, display_name, credential_ref, status, tenant_id,
          external_account_id, account_email, granted_scopes, connected_at, last_error_code)
       VALUES ($1,'gdrive','customer_drive','t',$2,$3,$4,$5,$6::citext,'{}',$7,$8)`,
      [id, `db:storage_account_secrets/${id}`, status, tenantId, `g-${id}`, `${id}@example.com`, AT, code]));
    return id;
  }
  const read = async (id: string) => (await ctx.db.withTenant(tenantId, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
    `SELECT status::text AS status, last_error_code FROM storage_accounts WHERE id=$1`, [id]))).rows[0]!;

  it('markAccountDegraded: only from active/degraded', async () => {
    for (const status of STATUSES) {
      const id = await rowIn(status, status === 'revoked' ? 'credential_revoked' : null);
      const changed = await ctx.db.withTenant(tenantId, (tx) => markAccountDegraded(tx, tenantId, id, 'storage_quota_exceeded', AT));
      assert.equal(changed, status === 'active' || status === 'degraded', `from ${status}`);
      assert.equal((await read(id)).status, status === 'active' ? 'degraded' : status, `row after, from ${status}`);
    }
  });

  it('markAccountVerified: never touches a revoked or retired row (its code survives)', async () => {
    const revoked = await rowIn('revoked', 'credential_revoked');
    assert.equal(await ctx.db.withTenant(tenantId, (tx) => markAccountVerified(tx, tenantId, revoked, AT)), null);
    assert.deepEqual(await read(revoked), { status: 'revoked', last_error_code: 'credential_revoked' });
    const retired = await rowIn('retired', null);
    assert.equal(await ctx.db.withTenant(tenantId, (tx) => markAccountVerified(tx, tenantId, retired, AT)), null);
    const quota = await rowIn('degraded', 'storage_quota_exceeded');
    await ctx.db.withTenant(tenantId, (tx) => markAccountVerified(tx, tenantId, quota, AT));
    assert.deepEqual(await read(quota), { status: 'degraded', last_error_code: 'storage_quota_exceeded' });
    const auth = await rowIn('degraded', 'auth');
    await ctx.db.withTenant(tenantId, (tx) => markAccountVerified(tx, tenantId, auth, AT));
    assert.deepEqual(await read(auth), { status: 'active', last_error_code: null });
  });

  it('markAccountWriteSucceeded (the byte-write clearer): clears a degraded row, refuses revoked/retired', async () => {
    const degraded = await rowIn('degraded', 'storage_quota_exceeded');
    assert.equal(await ctx.db.withTenant(tenantId, (tx) => markAccountWriteSucceeded(tx, tenantId, degraded, AT)), true);
    assert.deepEqual(await read(degraded), { status: 'active', last_error_code: null });
    for (const status of ['revoked', 'retired'] as const) {
      const id = await rowIn(status, status === 'revoked' ? 'credential_revoked' : null);
      assert.equal(await ctx.db.withTenant(tenantId, (tx) => markAccountWriteSucceeded(tx, tenantId, id, AT)), false);
      assert.equal((await read(id)).status, status);
    }
  });

  it('markAccountQuotaVerified: only a degraded row carrying the quota code', async () => {
    const quota = await rowIn('degraded', 'storage_quota_exceeded');
    assert.equal(await ctx.db.withTenant(tenantId, (tx) => markAccountQuotaVerified(tx, tenantId, quota, AT)), true);
    const auth = await rowIn('degraded', 'auth');
    assert.equal(await ctx.db.withTenant(tenantId, (tx) => markAccountQuotaVerified(tx, tenantId, auth, AT)), false);
    assert.deepEqual(await read(auth), { status: 'degraded', last_error_code: 'auth' });
  });

  it('markAccountRevoked: not from retired or revoked; retire: not from retired', async () => {
    const retired = await rowIn('retired', null);
    assert.equal(await ctx.db.withTenant(tenantId, (tx) => markAccountRevoked(tx, tenantId, retired, AT)), false);
    assert.equal((await read(retired)).status, 'retired');
    const active = await rowIn('active', null);
    assert.equal(await ctx.db.withTenant(tenantId, (tx) => markAccountRevoked(tx, tenantId, active, AT)), true);
    assert.equal(await ctx.db.withTenant(tenantId, (tx) => retireCustomerDriveAccount(tx, tenantId, active, AT)), true);
    assert.equal(await ctx.db.withTenant(tenantId, (tx) => retireCustomerDriveAccount(tx, tenantId, active, AT)), false);
  });

  it('R16-13 findAnyCustomerDriveAccount: a live row wins over a NEWER retired one, and equal timestamps break on id', async () => {
    const retired = await rowIn('retired', null);
    const live = await rowIn('degraded', 'auth');
    // make the retired row strictly newer, and give both the same connected_at on the next check
    // R18-4: fixture back-dating as a superuser -- `swenlly_app` no longer holds UPDATE(connected_at).
    const su = await connectSuperuser(ctx.database);
    try { await su.query(`UPDATE storage_accounts SET connected_at = $2 WHERE id=$1`, [retired, new Date(AT.getTime() + 86_400_000)]); } finally { await su.end(); }
    const picked = await ctx.db.withTenant(tenantId, (tx) => findAnyCustomerDriveAccount(tx, tenantId));
    assert.equal(picked?.id, live, 'a retired row must not be chosen while a live one exists');
    const su2 = await connectSuperuser(ctx.database);
    try { await su2.query(`UPDATE storage_accounts SET connected_at = $1 WHERE tenant_id=$2 AND kind='customer_drive'`, [AT, tenantId]); } finally { await su2.end(); }
    const again = await ctx.db.withTenant(tenantId, (tx) => findAnyCustomerDriveAccount(tx, tenantId));
    assert.equal(again?.id, live, 'equal connected_at: the live row still wins (ties never pick the retired one)');
  });
});
