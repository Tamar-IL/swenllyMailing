/**
 * R19-4 / RT9-04 (db lane): migration 0252's trigger guards the STATE a sticky quota code stands for.
 * `degraded(storage_quota_exceeded)` may leave `degraded` for a state that serves uploads only under
 * `swenlly.quota_clear` = probe | write | operator; to `revoked`/`retired` it may always go (those
 * never hand the Drive to uploads). The setting is a correctness interlock, not a privilege boundary.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';

const AT = new Date('2026-11-28T06:00:00.000Z');

describe('R19-4: degraded(storage_quota_exceeded) leaves degraded only on evidence', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let n = 0;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    ctx = await createTestDatabase('r19guard');
    su = await connectSuperuser(ctx.database);
  });
  after(async () => { await su?.end(); await ctx?.drop(); });

  async function row(status: string, code: string | null): Promise<{ tenantId: string; id: string }> {
    n += 1;
    const tenantId = (await createTenant(ctx.db, `r19g${n}`)).id;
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
  const attempt = (tenantId: string, id: string, status: string, clearer?: string) =>
    ctx.db.withTenant(tenantId, async (tx) => {
      if (clearer) await tx.query(`SELECT set_config('swenlly.quota_clear',$1,true)`, [clearer]);
      await tx.query(`UPDATE storage_accounts SET status=$2::storage_account_status WHERE id=$1`, [id, status]);
    }).then(() => 'accepted', (e: Error) => e.message);

  it('degraded(quota) -> active / suspended without the setting is refused, and the row is unchanged', async () => {
    for (const to of ['active', 'suspended']) {
      const { tenantId, id } = await row('degraded', 'storage_quota_exceeded');
      const r = await attempt(tenantId, id, to);
      assert.match(r, /leaves degraded only via/, `-> ${to}: ${r}`);
      assert.deepEqual(await read(id), { status: 'degraded', last_error_code: 'storage_quota_exceeded' });
    }
  });

  it('an unrecognised setting value is no better than none', async () => {
    const { tenantId, id } = await row('degraded', 'storage_quota_exceeded');
    assert.match(await attempt(tenantId, id, 'active', 'yes'), /leaves degraded only via/);
  });

  for (const clearer of ['probe', 'write', 'operator']) {
    it(`degraded(quota) -> active is allowed under swenlly.quota_clear=${clearer}`, async () => {
      const { tenantId, id } = await row('degraded', 'storage_quota_exceeded');
      assert.equal(await attempt(tenantId, id, 'active', clearer), 'accepted');
      assert.equal((await read(id)).status, 'active');
    });
  }

  for (const to of ['retired', 'revoked']) {
    it(`degraded(quota) -> ${to} is allowed without the setting (the code stays: evidence is not erased)`, async () => {
      const { tenantId, id } = await row('degraded', 'storage_quota_exceeded');
      assert.equal(await attempt(tenantId, id, to), 'accepted');
      assert.deepEqual(await read(id), { status: to, last_error_code: 'storage_quota_exceeded' });
    });
  }

  it('a degraded row with any OTHER code still moves to active without the setting (the guard is about the quota code)', async () => {
    const { tenantId, id } = await row('degraded', 'auth');
    assert.equal(await attempt(tenantId, id, 'active'), 'accepted');
  });
});
