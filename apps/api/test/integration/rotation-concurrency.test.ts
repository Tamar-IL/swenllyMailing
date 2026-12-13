/**
 * apps/api/test/integration/rotation-concurrency.test.ts — the DATA-LAYER half of AC-F6.
 *
 * The Sharing Engine itself is Phase 7 (backend). What is proved here is that the three database
 * mechanisms it will stand on actually hold under REAL committed concurrency on a real cluster:
 *
 *   1. pg_advisory_xact_lock keyed on (tenant, file) genuinely serialises rotation;
 *   2. the copy_intents unique key makes a concurrent second rotation reuse the first one's copy;
 *   3. the file_copies partial unique index makes two ACTIVE copies impossible even if 1 and 2
 *      were both wrong.
 *
 * The provider is a deterministic in-memory fake with a per-ref share cap and a copy latency,
 * because latency is what widens the race window — without it this test can pass by accident.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant, type SeededTenant } from '../helpers/seed.ts';
import type { Db } from '../../src/db/pool.ts';

class QuotaExceeded extends Error {}

/** Models Google's per-file, velocity-based share ceiling: it throws for that ref, forever. */
class FakePrivateShare {
  readonly viewers = new Map<string, Set<string>>();
  copyCalls = 0; concurrentCopies = 0; maxConcurrentCopies = 0;
  constructor(private readonly cap: number, private readonly copyLatencyMs = 150) {}
  addViewer(ref: string, email: string): void {
    const set = this.viewers.get(ref) ?? new Set<string>();
    if (!set.has(email) && set.size >= this.cap) throw new QuotaExceeded(ref);
    set.add(email); this.viewers.set(ref, set);
  }
  async copy(from: string): Promise<string> {
    this.copyCalls += 1;
    this.maxConcurrentCopies = Math.max(this.maxConcurrentCopies, ++this.concurrentCopies);
    try {
      await new Promise((r) => setTimeout(r, this.copyLatencyMs));
      return `${from}-c${this.copyCalls}`;
    } finally { this.concurrentCopies -= 1; }
  }
}

describe('AC-F6: rotation is serialised and idempotent per (tenant, file)', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Db; let account: string; let A: SeededTenant;
  let fileId: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    ctx = await createTestDatabase('rot');
    db = ctx.db;
    account = await seedStorageAccount(db);
    A = await seedTenant(db, 'delta', account);
    fileId = await db.withTenant(A.id, async (tx) => {
      const f = await tx.query<{ id: string }>(
        `INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key)
         VALUES ($1,'big.pdf',80000000,repeat('b',64),'blob/delta/2') RETURNING id`, [A.id]);
      const id = f.rows[0]!.id;
      await tx.query(
        `INSERT INTO file_copies (tenant_id, file_id, storage_account_id, external_id, state, activated_at)
         VALUES ($1,$2,$3,'drive-delta-origin','active', now())`, [A.id, id, account]);
      return id;
    });
  });
  after(async () => { await ctx?.drop(); });

  const CAP = 10;
  const REQUESTERS = 20;

  it(`${REQUESTERS} concurrent grants across a cap of ${CAP} produce exactly one rotation`, async () => {
    const share = new FakePrivateShare(CAP);

    const activeCopy = () => db.withTenant(A.id, async (tx) => (await tx.query<{ id: string; external_id: string }>(
      `SELECT id, external_id FROM file_copies WHERE file_id=$1 AND state='active'`, [fileId])).rows[0]);

    async function rotate(fromCopyId: string | null): Promise<void> {
      await db.withTenant(A.id, async (tx) => {
        // Transaction-scoped: released on COMMIT/ROLLBACK/crash. No leak path.
        await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('swenlly.share:' || $1::text, 0))`, [fileId]);
        const cur = (await tx.query<{ id: string; external_id: string }>(
          `SELECT id, external_id FROM file_copies WHERE file_id=$1 AND state='active'`, [fileId])).rows[0];
        if (!cur || (fromCopyId !== null && cur.id !== fromCopyId)) return;  // someone else already rotated

        const intent = (await tx.query<{ id: string; state: string }>(
          `INSERT INTO copy_intents (tenant_id, file_id, from_copy_id, reason, state)
           VALUES ($1,$2,$3,'quota','provisioning')
           ON CONFLICT (file_id, from_copy_id, reason) DO UPDATE SET updated_at = now()
           RETURNING id, state`, [A.id, fileId, cur.id])).rows[0]!;
        if (intent.state === 'done') return;                                 // reuse the prior copy

        const newRef = await share.copy(cur.external_id);
        await tx.query(`UPDATE file_copies SET state='retired', retired_at=now() WHERE tenant_id=$1 AND id=$2`,
          [A.id, cur.id]);
        const nc = await tx.query<{ id: string }>(
          `INSERT INTO file_copies (tenant_id, file_id, storage_account_id, external_id, state, activated_at)
           VALUES ($1,$2,$3,$4,'active', now()) RETURNING id`, [A.id, fileId, account, newRef]);
        await tx.query(`UPDATE copy_intents SET state='done', new_copy_id=$3 WHERE tenant_id=$1 AND id=$2`,
          [A.id, intent.id, nc.rows[0]!.id]);
      });
    }

    async function grantShare(email: string): Promise<void> {
      for (let attempt = 0; attempt < 8; attempt++) {
        const active = await activeCopy();
        if (!active) { await rotate(null); continue; }

        const provisional = await db.withTenant(A.id, async (tx) => (await tx.query<{ id: string }>(
          `INSERT INTO file_shares (tenant_id, file_id, copy_id, recipient_email)
           VALUES ($1,$2,$3,$4) ON CONFLICT (copy_id, recipient_email) DO NOTHING RETURNING id`,
          [A.id, fileId, active.id, email])).rows[0]);
        if (!provisional) return;                                            // already granted: idempotent

        try {
          share.addViewer(active.external_id, email);
        } catch (err) {
          if (!(err instanceof QuotaExceeded)) throw err;
          await db.withTenant(A.id, (tx) => tx.query(
            `DELETE FROM file_shares WHERE tenant_id=$1 AND id=$2`, [A.id, provisional.id]));
          await rotate(active.id);                                           // REACTIVE rotation
          continue;
        }
        await db.withTenant(A.id, (tx) => tx.query(
          `UPDATE file_copies SET share_count = share_count + 1, last_share_at = now()
            WHERE tenant_id=$1 AND id=$2`, [A.id, active.id]));
        return;
      }
      throw new Error(`gave up granting ${email}`);
    }

    const emails = Array.from({ length: REQUESTERS }, (_, i) => `u${i}@requester.example`);
    await Promise.all(emails.map(grantShare));

    const state = await db.withTenant(A.id, async (tx) => ({
      copies: (await tx.query<{ n: string }>(`SELECT count(*) n FROM file_copies WHERE file_id=$1`, [fileId])).rows[0]!.n,
      active: (await tx.query<{ n: string }>(`SELECT count(*) n FROM file_copies WHERE file_id=$1 AND state='active'`, [fileId])).rows[0]!.n,
      intents: (await tx.query<{ n: string }>(`SELECT count(*) n FROM copy_intents WHERE file_id=$1 AND reason='quota'`, [fileId])).rows[0]!.n,
      shares: (await tx.query<{ n: string }>(`SELECT count(*) n FROM file_shares WHERE file_id=$1`, [fileId])).rows[0]!.n,
      maxCount: (await tx.query<{ m: number }>(`SELECT max(share_count) m FROM file_copies WHERE file_id=$1`, [fileId])).rows[0]!.m,
    }));

    assert.equal(state.copies, '2', 'exactly one rotation: never 3 (double-provisioned), never 1 (overshot)');
    assert.equal(state.active, '1', 'the partial unique index must leave exactly one ACTIVE copy');
    assert.equal(state.intents, '1', 'one intent per (file, from_copy, reason) — a retry reuses it');
    assert.equal(state.shares, String(REQUESTERS), 'every requester ends with a working share (AC-F5)');
    assert.equal(share.copyCalls, 1, 'the advisory lock must let exactly one rotation call the provider');
    assert.equal(share.maxConcurrentCopies, 1, 'copy() must never run concurrently for one file');
    assert.ok(state.maxCount <= CAP, `no copy may exceed the cap (max was ${state.maxCount})`);
    for (const [ref, set] of share.viewers) assert.ok(set.size <= CAP, `${ref} overshot the provider cap`);
  });
});
