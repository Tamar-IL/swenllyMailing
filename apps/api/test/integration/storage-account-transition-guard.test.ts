/**
 * R18-4 (RT8-05, H2) / R18-2: migration 0251's trigger makes the `storage_accounts` transition rules
 * a DATABASE fact. Every illegal (OLD.status -> NEW.status) is attempted as the tenant-bound role and
 * must be refused; every legal one must pass; and a sticky `storage_quota_exceeded` code may be
 * removed only inside a transaction that declared one of the three entitled paths.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import {
  markAccountDegraded, markAccountQuotaVerified, markAccountRevoked, markAccountVerified, markAccountWriteSucceeded,
  markAccountClearedByOperator,
} from '../../src/db/repositories/storageAccounts.ts';

const AT = new Date('2026-11-28T06:00:00.000Z');
const STATUSES = ['active', 'degraded', 'suspended', 'revoked', 'retired'] as const;
type S = typeof STATUSES[number];
/** The table in the migration's header comment. */
const LEGAL: Record<S, S[]> = {
  active: ['degraded', 'revoked', 'retired', 'suspended'],
  degraded: ['active', 'revoked', 'retired', 'suspended'],
  suspended: ['active', 'retired', 'revoked'],
  revoked: ['retired'],
  retired: [],
};

describe('storage_accounts: the database enforces legal status transitions and the sticky quota code', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let n = 0;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    ctx = await createTestDatabase('r18guard');
    su = await connectSuperuser(ctx.database);
  });
  after(async () => { await su?.end(); await ctx?.drop(); });

  /** A fresh tenant with one customer_drive row in `status`/`code`, inserted as superuser (INSERT is not guarded). */
  async function rowIn(status: S, code: string | null = null): Promise<{ tenantId: string; id: string }> {
    n += 1;
    const tenantId = (await createTenant(ctx.db, `r18guard${n}`)).id;
    const id = randomUUID();
    await su.query(
      `INSERT INTO storage_accounts (id, provider, kind, display_name, credential_ref, status, tenant_id,
          external_account_id, account_email, granted_scopes, connected_at, last_error_code)
       VALUES ($1,'gdrive','customer_drive','t',$2,$3,$4,$5,$6::citext,'{}',$7,$8)`,
      [id, `db:storage_account_secrets/${id}`, status, tenantId, `g-${id}`, `${id}@example.com`, AT, code]);
    return { tenantId, id };
  }
  const setStatus = (tenantId: string, id: string, to: S) => ctx.db.withTenant(tenantId, (tx) => tx.query(
    `UPDATE storage_accounts SET status=$2 WHERE id=$1`, [id, to]));
  const read = async (id: string) => (await su.query<{ status: string; last_error_code: string | null; last_error_detail: string | null }>(
    `SELECT status::text AS status, last_error_code, last_error_detail FROM storage_accounts WHERE id=$1`, [id])).rows[0]!;

  for (const from of STATUSES) {
    for (const to of STATUSES) {
      if (from === to) continue;
      const legal = LEGAL[from].includes(to);
      it(`${from} -> ${to} is ${legal ? 'allowed' : 'refused'}`, async () => {
        const { tenantId, id } = await rowIn(from);
        if (legal) {
          await setStatus(tenantId, id, to);
          assert.equal((await read(id)).status, to);
        } else {
          await assert.rejects(() => setStatus(tenantId, id, to), /illegal status transition/);
          assert.equal((await read(id)).status, from, 'the refused UPDATE changed nothing');
        }
      });
    }
  }

  it('an UPDATE that leaves status unchanged is not a transition (retired -> retired passes)', async () => {
    const { tenantId, id } = await rowIn('retired');
    await ctx.db.withTenant(tenantId, (tx) => tx.query(`UPDATE storage_accounts SET status='retired', disconnected_at=$2 WHERE id=$1`, [id, AT]));
    assert.equal((await read(id)).status, 'retired');
  });

  describe('sticky storage_quota_exceeded', () => {
    const setCode = (tenantId: string, id: string, code: string | null, guc?: string) => ctx.db.withTenant(tenantId, async (tx) => {
      if (guc !== undefined) await tx.query(`SELECT set_config('swenlly.quota_clear', $1, true)`, [guc]);
      await tx.query(`UPDATE storage_accounts SET last_error_code=$2 WHERE id=$1`, [id, code]);
    });

    it('replacing it with another code, or NULL, is refused with no declared path', async () => {
      const { tenantId, id } = await rowIn('degraded', 'storage_quota_exceeded');
      await assert.rejects(() => setCode(tenantId, id, 'auth'), /storage_quota_exceeded is cleared only by/);
      await assert.rejects(() => setCode(tenantId, id, null), /storage_quota_exceeded is cleared only by/);
      await assert.rejects(() => setCode(tenantId, id, 'auth', 'bogus'), /storage_quota_exceeded is cleared only by/);
      assert.equal((await read(id)).last_error_code, 'storage_quota_exceeded');
    });

    for (const path of ['probe', 'write', 'operator']) {
      it(`the declared path '${path}' may remove it`, async () => {
        const { tenantId, id } = await rowIn('degraded', 'storage_quota_exceeded');
        await setCode(tenantId, id, null, path);
        assert.equal((await read(id)).last_error_code, null);
      });
    }

    it('an UPDATE that keeps the code is always allowed', async () => {
      const { tenantId, id } = await rowIn('degraded', 'storage_quota_exceeded');
      await ctx.db.withTenant(tenantId, (tx) => tx.query(`UPDATE storage_accounts SET last_verified_at=$2 WHERE id=$1`, [id, AT]));
      assert.equal((await read(id)).last_error_code, 'storage_quota_exceeded');
    });

    it('markAccountDegraded and markAccountRevoked keep the code and park the newer one in last_error_detail', async () => {
      const a = await rowIn('degraded', 'storage_quota_exceeded');
      assert.ok(await ctx.db.withTenant(a.tenantId, (tx) => markAccountDegraded(tx, a.tenantId, a.id, 'sharing_forbidden', AT)));
      assert.deepEqual(await read(a.id), { status: 'degraded', last_error_code: 'storage_quota_exceeded', last_error_detail: 'sharing_forbidden' });
      assert.ok(await ctx.db.withTenant(a.tenantId, (tx) => markAccountRevoked(tx, a.tenantId, a.id, AT)));
      assert.deepEqual(await read(a.id), { status: 'revoked', last_error_code: 'storage_quota_exceeded', last_error_detail: 'credential_revoked' });
      // and a non-quota code is still replaced normally
      const b = await rowIn('degraded', 'auth');
      assert.ok(await ctx.db.withTenant(b.tenantId, (tx) => markAccountDegraded(tx, b.tenantId, b.id, 'sharing_forbidden', AT)));
      assert.equal((await read(b.id)).last_error_code, 'sharing_forbidden');
    });

    it('markAccountVerified cannot remove it; the probe, a byte write and the operator can, each via its own writer', async () => {
      const v = await rowIn('degraded', 'storage_quota_exceeded');
      await ctx.db.withTenant(v.tenantId, (tx) => markAccountVerified(tx, v.tenantId, v.id, AT));
      assert.equal((await read(v.id)).last_error_code, 'storage_quota_exceeded');

      const p = await rowIn('degraded', 'storage_quota_exceeded');
      assert.ok(await ctx.db.withTenant(p.tenantId, (tx) => markAccountQuotaVerified(tx, p.tenantId, p.id, AT)));
      assert.deepEqual(await read(p.id), { status: 'active', last_error_code: null, last_error_detail: null });

      const w = await rowIn('degraded', 'storage_quota_exceeded');
      assert.ok(await ctx.db.withTenant(w.tenantId, (tx) => markAccountWriteSucceeded(tx, w.tenantId, w.id, AT)));
      assert.equal((await read(w.id)).status, 'active');

      const o = await rowIn('degraded', 'storage_quota_exceeded');
      const cleared = await ctx.db.withTenant(o.tenantId, (tx) => markAccountClearedByOperator(tx, o.tenantId, AT));
      assert.deepEqual(cleared, { id: o.id, previousCode: 'storage_quota_exceeded' });
      assert.equal((await read(o.id)).status, 'active');
    });

    it('the declared path does not leak to a later statement in the same transaction', async () => {
      const a = await rowIn('degraded', 'storage_quota_exceeded');
      await assert.rejects(() => ctx.db.withTenant(a.tenantId, async (tx) => {
        await markAccountQuotaVerified(tx, a.tenantId, a.id, AT); // clears; sets then resets the GUC
        await tx.query(`UPDATE storage_accounts SET status='degraded', last_error_code='storage_quota_exceeded' WHERE id=$1`, [a.id]);
        await tx.query(`UPDATE storage_accounts SET last_error_code='auth' WHERE id=$1`, [a.id]);
      }), /storage_quota_exceeded is cleared only by/);
    });
  });
});
