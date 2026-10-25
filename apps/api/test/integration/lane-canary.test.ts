/**
 * apps/api/test/integration/lane-canary.test.ts — S-6 (critic, `docs/review/25-critic.md`) /
 * advisor memo §5 (`docs/design/12-advisor-memo.md`): "the delivery lane is pluggable" proven by
 * an actual end-to-end canary, not just architectural readiness.
 *
 * The three required scenarios, run against real fakes and a real database:
 *
 *   1. Healthy pass — all three lanes report `healthy`, each with its own `lane_health` row.
 *   2. A hash mismatch (a filter block page: HTTP 200 with the WRONG bytes) fails the public-link
 *      canary and is recorded — `lane_health`, the audit row, AND the anomaly `reportCanaryFailure`
 *      writes.
 *   3. A lane switched off (the GLOBAL kill switch) is SKIPPED, never FAILED, and raises no anomaly.
 *
 * `deps.fetch` is injected rather than real — see `domain/delivery/canary.ts`'s
 * `createDefaultCanaryFetch` header for why hitting the fakes' placeholder URLs for real would
 * prove nothing.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import { seedStorageAccounts } from '../helpers/files.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import {
  runLaneCanaries, readLatestLaneHealth, type CanaryDeps, type CanaryFetch,
} from '../../src/domain/delivery/canary.ts';
import type { BlobStorePort } from '../../src/ports/types.ts';

const RECIPIENT = 'canary@shop.example';

/** Wraps a real (fake) BlobStorePort and remembers the bytes of the most recent `put()` — the
 *  only way a test can hand `fetch` the "correct" canary bytes without hard-coding a value the
 *  module generates fresh (with a random nonce) on every call. */
function spyOnPuts(inner: BlobStorePort): { blobStore: BlobStorePort; lastPut: () => Buffer | null } {
  let last: Buffer | null = null;
  return {
    lastPut: () => last,
    blobStore: {
      ...inner,
      async put(bytes: Buffer, meta) {
        last = Buffer.from(bytes);
        return inner.put(bytes, meta);
      },
    },
  };
}

async function buildDeps(t: TestApp, overrides: Partial<CanaryDeps> = {}): Promise<CanaryDeps> {
  return {
    db: t.db, clock: t.clock, logger: silentLogger(),
    publicLink: t.app.ports.publicLink, privateShare: t.app.ports.privateShare,
    outboundMail: t.app.ports.outboundMail, blobStore: t.app.ports.blobStore,
    platformMailDomain: t.config.platformMailDomain,
    lanes: t.config.lanes, recipientEmail: RECIPIENT, throughputFloorKBps: 0,
    fetch: (async () => { throw new Error('fetch not stubbed for this test'); }) as CanaryFetch,
    ...overrides,
  };
}

const anomaliesFor = (t: TestApp, laneId: string) => t.db.withSystem(async (tx) => (await tx.query<{
  kind: string; scope_key: string; severity: string; occurrences: number;
}>(
  `SELECT kind::text AS kind, scope_key, severity::text AS severity, occurrences
     FROM anomalies WHERE kind = 'delivery.lane_canary_failed' AND scope_key = $1`,
  [`lane:${laneId}`])).rows);

const auditRowsFor = (t: TestApp, laneId: string) => t.db.withSystem(async (tx) => (await tx.query<{
  decision: string; detail: Record<string, unknown>;
}>(
  `SELECT decision, detail FROM audit_log
     WHERE action = 'delivery.lane_canary_checked' AND detail->>'laneId' = $1
     ORDER BY id DESC`,
  [laneId])).rows);

describe('S-6: the delivery-lane canary — healthy pass', () => {
  let t: TestApp;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'canaryhealthy' });
    await seedStorageAccounts(t.db);
  });
  after(async () => { await t?.drop(); });

  it('all three lanes report healthy, each with a lane_health row', async () => {
    const spy = spyOnPuts(t.app.ports.blobStore);
    const fetchOk: CanaryFetch = async () => {
      const bytes = spy.lastPut();
      assert.ok(bytes, 'the public-link canary must have PUT its bytes into the blob store before fetching them back');
      return { status: 200, bytes: bytes!, elapsedMs: 5 };
    };
    const deps = await buildDeps(t, { blobStore: spy.blobStore, fetch: fetchOk });

    const results = await runLaneCanaries(deps);
    const byLane = Object.fromEntries(results.map((r) => [r.laneId, r.outcome]));

    assert.equal(byLane['public-link']?.status, 'healthy', JSON.stringify(byLane['public-link']));
    assert.equal(byLane['private-share']?.status, 'healthy', JSON.stringify(byLane['private-share']));
    assert.equal(byLane['attachment']?.status, 'healthy', JSON.stringify(byLane['attachment']));

    const snapshot = await readLatestLaneHealth(t.db);
    for (const laneId of ['public-link', 'private-share', 'attachment']) {
      const row = snapshot.find((s) => s.laneId === laneId);
      assert.ok(row, `no lane_health row for ${laneId}`);
      assert.equal(row!.status, 'healthy');
    }

    // A healthy run must never raise an anomaly for any lane.
    for (const laneId of ['public-link', 'private-share', 'attachment']) {
      assert.equal((await anomaliesFor(t, laneId)).length, 0);
    }
  });

  it('the private-share canary sends the recipient email straight through to addViewer', async () => {
    const rows = await auditRowsFor(t, 'private-share');
    assert.ok(rows.length >= 1);
    // The audit detail carries a permissionId (see canary.ts) — proof the grant response was
    // read back and was well-formed, not merely that addViewer did not throw.
    assert.ok(typeof rows[0]!.detail['permissionId'] === 'string' && (rows[0]!.detail['permissionId'] as string).length > 0);
  });
});

describe('S-6: a hash mismatch (a filter block page) fails the public-link canary and records it', () => {
  let t: TestApp;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'canaryblocked' });
    await seedStorageAccounts(t.db);
  });
  after(async () => { await t?.drop(); });

  it('HTTP 200 with the WRONG bytes is a FAILURE, not a pass — status alone is not enough', async () => {
    const blockPage = Buffer.from('<html><body>הגישה לאתר זה חסומה</body></html>', 'utf8');
    const fetchBlocked: CanaryFetch = async () => ({ status: 200, bytes: blockPage, elapsedMs: 5 });
    const deps = await buildDeps(t, { fetch: fetchBlocked });

    const results = await runLaneCanaries(deps);
    const publicLink = results.find((r) => r.laneId === 'public-link')!.outcome;
    assert.equal(publicLink.status, 'failed');
    assert.equal(publicLink.detail['reason'], 'hash_mismatch');

    const snapshot = await readLatestLaneHealth(t.db);
    const row = snapshot.find((s) => s.laneId === 'public-link');
    assert.equal(row?.status, 'failed');

    // reportCanaryFailure's seam: an anomaly row for the alerts engineer to page from.
    const anomalies = await anomaliesFor(t, 'public-link');
    assert.equal(anomalies.length, 1);
    assert.equal(anomalies[0]?.severity, 'critical');

    const audits = await auditRowsFor(t, 'public-link');
    assert.equal(audits[0]?.decision, 'denied');
    assert.equal(audits[0]?.detail['reason'], 'hash_mismatch');
  });

  it('a non-200 status is ALSO a failure (the plainer case), recorded the same way', async () => {
    const fetch404: CanaryFetch = async () => ({ status: 404, bytes: Buffer.alloc(0), elapsedMs: 5 });
    const deps = await buildDeps(t, { fetch: fetch404 });
    const results = await runLaneCanaries(deps);
    const publicLink = results.find((r) => r.laneId === 'public-link')!.outcome;
    assert.equal(publicLink.status, 'failed');
    assert.equal(publicLink.detail['reason'], 'bad_status');
  });
});

describe('S-6: a lane switched off (global kill switch) is SKIPPED, not FAILED', () => {
  let t: TestApp;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'canaryskipped', env: { LANE_ATTACHMENT_ENABLED: 'false' } });
    await seedStorageAccounts(t.db);
  });
  after(async () => { await t?.drop(); });

  it('the disabled lane reports skipped; the still-enabled lanes are unaffected', async () => {
    const spy = spyOnPuts(t.app.ports.blobStore);
    const fetchOk: CanaryFetch = async () => ({ status: 200, bytes: spy.lastPut()!, elapsedMs: 5 });
    const deps = await buildDeps(t, { blobStore: spy.blobStore, fetch: fetchOk });

    const results = await runLaneCanaries(deps);
    const byLane = Object.fromEntries(results.map((r) => [r.laneId, r.outcome]));

    assert.equal(byLane['attachment']?.status, 'skipped');
    assert.equal(byLane['attachment']?.detail['reason'], 'lane_disabled');
    assert.equal(byLane['public-link']?.status, 'healthy');
    assert.equal(byLane['private-share']?.status, 'healthy');

    const snapshot = await readLatestLaneHealth(t.db);
    assert.equal(snapshot.find((s) => s.laneId === 'attachment')?.status, 'skipped');

    // A deliberately-off lane must never page anyone.
    assert.equal((await anomaliesFor(t, 'attachment')).length, 0);
    const audits = await auditRowsFor(t, 'attachment');
    assert.equal(audits[0]?.decision, 'noop');
  });
});
