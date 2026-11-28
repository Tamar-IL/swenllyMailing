/**
 * RT9-04 (AI Red Team pass 9, Low) -- migration 0251 makes "a full Drive is cleared only by evidence
 * of free space" a database fact by refusing any change to a sticky `last_error_code =
 * 'storage_quota_exceeded'` outside the probe/write/operator paths. But what makes a full Drive
 * UNUSABLE is `status`, not the code: the resolver (`resolvePrivateShareAccount`) selects
 * `status='active'` and never reads `last_error_code`. The trigger lets any writer move
 * `degraded -> active` (directly, or `degraded -> suspended -> active`) while leaving the sticky code
 * in place, producing `active` + `storage_quota_exceeded`: the row is selected for uploads into a
 * full Drive and the trigger -- whose stated purpose (R18-4/R18-4a) is to make an UNINTENDED writer
 * fail loudly -- says nothing. No current repository writer does this (`markAccountVerified`'s CASE
 * keeps such a row degraded), so this is a defence-in-depth gap in the interlock, not a live path.
 *
 * PROPERTY. While `last_error_code = 'storage_quota_exceeded'`, the row may not leave `degraded` for
 * `active` outside the entitled paths -- the interlock binds the STATE the code stands for.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant } from '../../../../../apps/api/test/helpers/app.ts';

const AT = new Date('2026-11-28T06:00:00.000Z');

describe('RT9-04: the sticky quota code also pins the status it stands for', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let n = 0;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    ctx = await createTestDatabase('rt9four');
    su = await connectSuperuser(ctx.database);
  });
  after(async () => { await su?.end(); await ctx?.drop(); });

  async function fullDrive(): Promise<{ tenantId: string; id: string }> {
    n += 1;
    const tenantId = (await createTenant(ctx.db, `rt9four${n}`)).id;
    const id = randomUUID();
    await su.query(
      `INSERT INTO storage_accounts (id, provider, kind, display_name, credential_ref, status, tenant_id,
          external_account_id, account_email, granted_scopes, connected_at, last_error_code)
       VALUES ($1,'gdrive','customer_drive','t',$2,'degraded',$3,$4,$5::citext,'{}',$6,'storage_quota_exceeded')`,
      [id, `db:storage_account_secrets/${id}`, tenantId, `g-${id}`, `${id}@example.com`, AT]);
    return { tenantId, id };
  }
  const read = async (id: string) => (await su.query<{ status: string; last_error_code: string | null }>(
    `SELECT status::text AS status, last_error_code FROM storage_accounts WHERE id=$1`, [id])).rows[0]!;

  it('degraded -> active with the code left in place is refused outside probe/write/operator', async () => {
    const { tenantId, id } = await fullDrive();
    const r = await ctx.db.withTenant(tenantId, (tx) => tx.query(`UPDATE storage_accounts SET status='active' WHERE id=$1`, [id]))
      .then(() => 'accepted', (e: Error) => e.message);
    const row = await read(id);
    assert.notEqual(r, 'accepted',
      `swenlly_app moved a full Drive to ${JSON.stringify(row)} with no swenlly.quota_clear path: the resolver now hands a FULL Drive `
      + 'to uploads and migration 0251 did not object (it guards last_error_code, not the status the code stands for)');
  });

  it('degraded -> suspended -> active with the code left in place is refused too', async () => {
    const { tenantId, id } = await fullDrive();
    const r = await ctx.db.withTenant(tenantId, async (tx) => {
      await tx.query(`UPDATE storage_accounts SET status='suspended' WHERE id=$1`, [id]);
      await tx.query(`UPDATE storage_accounts SET status='active' WHERE id=$1`, [id]);
    }).then(() => 'accepted', (e: Error) => e.message);
    assert.notEqual(r, 'accepted', `two legal hops laundered a full Drive to ${JSON.stringify(await read(id))}`);
  });
});
