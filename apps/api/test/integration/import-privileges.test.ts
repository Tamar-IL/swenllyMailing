/**
 * FT-2 Phase 1a privilege snapshot (QA m10, AppSec L-6): who may execute the SECURITY DEFINER
 * block-list functions, and that the block-list table itself has no runtime grant at all.
 * An unexpected grant is a way for one tenant's code to read or poison the platform-wide list.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, createTestDatabase } from '../helpers/db.ts';

describe('import block list: privilege snapshot', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  before(async () => { assert.ok(clusterIsUp(), 'cluster must be up'); ctx = await createTestDatabase('importpriv'); });
  after(async () => { await ctx?.drop(); });

  const roles = ['swenlly_app', 'swenlly_system', 'swenlly_secrets', 'public'];
  const canExecute = async (fn: string, role: string) => ctx.db.withSystem(async (tx) =>
    (await tx.query<{ ok: boolean }>(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, fn])).rows[0]!.ok);

  const expected: Record<string, string[]> = {
    'record_import_objection(bytea, text, timestamptz)': ['swenlly_app'],
    'is_import_blocked(bytea[])': ['swenlly_app'],
    'import_blocked_hmacs(bytea[])': ['swenlly_app'],
    'import_hmac_key_ids_in_use(timestamptz)': ['swenlly_app', 'swenlly_system'],
  };
  for (const [fn, allowed] of Object.entries(expected)) {
    it(`${fn}: executable by exactly ${allowed.join(', ')}`, async () => {
      const got: string[] = [];
      for (const r of roles) if (await canExecute(fn, r)) got.push(r);
      assert.deepEqual(got.sort(), [...allowed].sort());
    });
  }

  it('the block-list table itself has NO grant for any runtime role', async () => {
    for (const r of ['swenlly_app', 'swenlly_system', 'swenlly_secrets']) {
      const ok = await ctx.db.withSystem(async (tx) => (await tx.query<{ ok: boolean }>(
        `SELECT has_table_privilege($1, 'import_invite_blocklist', 'SELECT,INSERT,UPDATE,DELETE') AS ok`, [r])).rows[0]!.ok);
      assert.equal(ok, false, `${r} must hold no privilege on import_invite_blocklist`);
    }
  });
});
