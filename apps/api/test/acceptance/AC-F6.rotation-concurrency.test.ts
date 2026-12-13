/**
 * AC-F6 — "Auto-duplication is **idempotent and serialized per (tenant, file)**: concurrent
 * requests at the cap boundary never create more than one new copy per intent and never overshoot
 * the ceiling (concurrency test)."
 *
 * This is the one component with a real concurrency contract, so the test drives the REAL Sharing
 * Engine against a REAL PostgreSQL cluster with 20 genuinely concurrent callers. A fake database
 * would prove nothing here: the invariants are enforced by `pg_advisory_xact_lock`, a partial
 * unique index and a unique key, and none of those exist outside Postgres.
 *
 * `copyLatencyMs` is not decoration. Without latency the race window is so narrow that this test
 * can pass by accident, so `scenarios.copySlow` widens it on purpose (architecture §4.3).
 *
 * The DATA-LAYER half of this AC is `test/integration/rotation-concurrency.test.ts`, written by
 * the database engineer against a hand-rolled engine to prove the three Postgres mechanisms hold.
 * THIS file proves the shipped engine actually uses them.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { copies, copyIntents, seedStorageAccounts, shares, uploadTestFile } from '../helpers/files.ts';
import { grantShare } from '../../src/domain/sharing/engine.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import type { FileRecord } from '../../src/domain/delivery/lane.ts';

const MB = 1_000_000;
const CAP = 10;
const REQUESTERS = 20;
const COPY_LATENCY_MS = 250;

describe('AC-F6: rotation is serialised and idempotent per (tenant, file)', () => {
  let t: TestApp; let shop: TestTenant; let file: FileRecord;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    const scenario = scenarios.shareCap(CAP);
    scenario.privateShare.copyLatencyMs = COPY_LATENCY_MS;   // widen the race window on purpose

    t = await createTestApp({ label: 'acf6', scenario });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    const up = await uploadTestFile(t, shop, { name: 'concurrent.pdf', sizeBytes: 80 * MB });
    file = up.file;

    const engine = {
      db: t.db, clock: t.clock,
      privateShare: t.app.ports.privateShare, blobStore: t.app.ports.blobStore,
      // The pace must not throttle this test — pacing is AC-F5's mechanism, not AC-F6's, and a
      // paced grant would return `paced` instead of racing, hiding the very race under test.
      config: { softThreshold: Number.POSITIVE_INFINITY, pacePerMinute: Number.POSITIVE_INFINITY },
      queue: t.app.queue, alertWindowSeconds: t.config.alerts.windowSeconds,
    };

    const emails = Array.from({ length: REQUESTERS }, (_, i) => `u${i}@requester.example`);
    const outcomes = await Promise.all(emails.map((email) =>
      grantShare(engine, { tenantId: shop.id, file, requesterEmail: email })));

    for (const [i, outcome] of outcomes.entries()) {
      assert.ok(outcome.kind === 'granted' || outcome.kind === 'already_granted',
        `u${i} did not get a share: ${outcome.kind}`);
    }
  });
  after(async () => { await t?.drop(); });

  it('exactly one rotation — never 3 copies, never 1', async () => {
    const all = await copies(t.db, shop.id, file.id);
    assert.equal(all.length, 2, 'never 3 (double-provisioned), never 1 (overshot)');
    assert.equal(all.filter((c) => c.state === 'active').length, 1,
      'the partial unique index must leave exactly one ACTIVE copy');
  });

  it('one intent per (file, from_copy, reason) — a retry reuses it, never spawns a second', async () => {
    const intents = await copyIntents(t.db, shop.id, file.id);
    assert.equal(intents.filter((i) => i.reason === 'quota').length, 1);
    assert.equal(intents.filter((i) => i.reason === 'first_copy').length, 1);
    for (const i of intents) assert.equal(i.state, 'done');
  });

  it('the advisory lock actually serialised: ONE copy() call, max concurrency 1', async () => {
    assert.equal(t.privateShare.calls('copy'), 1,
      'the lock must let exactly one rotation reach the provider');
    assert.equal(t.privateShare.maxConcurrent('copy'), 1,
      'copy() must never run concurrently for one file');
    // The first copy is an upload, not a `copy` — one of each, and no more.
    assert.equal(t.privateShare.calls('upload'), 1, 'the first provision happened exactly once');
  });

  it('every requester ends with a grant, and no copy overshot the provider cap', async () => {
    const rows = await shares(t.db, shop.id, file.id);
    assert.equal(rows.length, REQUESTERS, 'all 20 requesters hold a share (AC-F5\'s promise)');
    assert.equal(new Set(rows.map((r) => r.recipient)).size, REQUESTERS, 'and each exactly once');
    for (const row of rows) assert.ok(row.permissionId, `${row.recipient} has no provider permission`);

    for (const c of await copies(t.db, shop.id, file.id)) {
      assert.ok(c.shareCount <= CAP, `copy ${c.externalId} recorded ${c.shareCount} > cap ${CAP}`);
    }
    for (const [id, obj] of t.privateShare.objects) {
      assert.ok(obj.grantCount <= CAP, `${id} overshot the PROVIDER cap with ${obj.grantCount}`);
    }
  });

  it('the counts add up: cap on the retired copy, the remainder on the fresh one', async () => {
    const all = await copies(t.db, shop.id, file.id);
    const retired = all.find((c) => c.state === 'retired')!;
    const active = all.find((c) => c.state === 'active')!;
    assert.equal(retired.shareCount, CAP);
    assert.equal(active.shareCount, REQUESTERS - CAP);
    assert.equal(retired.shareCount + active.shareCount, REQUESTERS,
      'no grant was lost and none was double-counted');
  });

  it('no provisional row was left behind by a refused grant', async () => {
    const orphans = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM file_shares
        WHERE tenant_id=$1 AND file_id=$2 AND provider_permission_id IS NULL`,
      [shop.id, file.id])).rows[0]!.n);
    assert.equal(orphans, '0',
      'a leftover provisional row would make the unique index claim a share that does not exist');
  });

  it('a transient copy failure is retried and still yields exactly one new copy', async () => {
    // `copyFailsOnce` throws a TransientError on the first `copy`. The intent row is what makes
    // the retry reuse the same rotation rather than provisioning a second object.
    const scenario = scenarios.shareCap(2);
    scenario.privateShare.copyFailsOnce = true;
    const t2 = await createTestApp({ label: 'acf6retry', scenario });
    try {
      await seedStorageAccounts(t2.db);
      const shop2 = await createTenant(t2.db, 'retryshop');
      const up = await uploadTestFile(t2, shop2, { name: 'retry.pdf', sizeBytes: 80 * MB });
      const engine = {
        db: t2.db, clock: t2.clock,
        privateShare: t2.app.ports.privateShare, blobStore: t2.app.ports.blobStore,
        config: { softThreshold: Number.POSITIVE_INFINITY, pacePerMinute: Number.POSITIVE_INFINITY },
        queue: t2.app.queue, alertWindowSeconds: t2.config.alerts.windowSeconds,
      };

      await grantShare(engine, { tenantId: shop2.id, file: up.file, requesterEmail: 'r1@x.example' });
      await grantShare(engine, { tenantId: shop2.id, file: up.file, requesterEmail: 'r2@x.example' });

      // The third grant forces a rotation whose first `copy` throws.
      await assert.rejects(
        () => grantShare(engine, { tenantId: shop2.id, file: up.file, requesterEmail: 'r3@x.example' }),
        /simulated copy failure/,
        'a transient provider failure surfaces to the job layer, which owns the backoff');

      const afterFailure = await copyIntents(t2.db, shop2.id, up.file.id);
      assert.equal(afterFailure.filter((i) => i.reason === 'quota' && i.state === 'failed').length, 1);

      // The retry — which is what the worker does — reuses the intent and provisions ONCE.
      const retried = await grantShare(engine, {
        tenantId: shop2.id, file: up.file, requesterEmail: 'r3@x.example',
      });
      assert.equal(retried.kind, 'granted');
      assert.equal((await copies(t2.db, shop2.id, up.file.id)).length, 2, 'one new copy, not two');
      assert.equal((await copyIntents(t2.db, shop2.id, up.file.id))
        .filter((i) => i.reason === 'quota').length, 1, 'and one intent, reused');
      assert.equal(t2.privateShare.calls('upload'), 1, 'the failed copy did not fall back to a re-upload');
    } finally { await t2.drop(); }
  });

  it('two tenants rotating the same-named file do not serialise against each other', async () => {
    // The lock key is `swenlly.share:<file_id>`, and `file_id` is already tenant-scoped, so this
    // is per-(tenant, file) BY CONSTRUCTION. Asserted because a key built from the file NAME —
    // an easy mistake — would make one tenant's burst block another's.
    const other = await createTenant(t.db, 'othershop');
    const up = await uploadTestFile(t, other, { name: 'concurrent.pdf', sizeBytes: 80 * MB, fill: 9 });
    assert.notEqual(up.file.id, file.id, 'same name, different identity — files.id is the identity');

    const engine = {
      db: t.db, clock: t.clock,
      privateShare: t.app.ports.privateShare, blobStore: t.app.ports.blobStore,
      config: { softThreshold: Number.POSITIVE_INFINITY, pacePerMinute: Number.POSITIVE_INFINITY },
      queue: t.app.queue, alertWindowSeconds: t.config.alerts.windowSeconds,
    };
    const outcome = await grantShare(engine, {
      tenantId: other.id, file: up.file, requesterEmail: 'x@other.example',
    });
    assert.equal(outcome.kind, 'granted');
    assert.equal((await copies(t.db, other.id, up.file.id)).length, 1,
      'the other tenant provisioned its own first copy, unaffected by the 20-way burst above');
  });
});
