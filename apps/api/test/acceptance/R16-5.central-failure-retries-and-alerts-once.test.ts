/**
 * R16-4 / R16-5 (`docs/design/13-orchestrator-decisions.md` Round 16; RT7-03 and observation O-2
 * of `docs/review/37-red-team-drive-pass3.md`):
 *
 *   - one failed CENTRAL Drive account hit by N tenants pages the operator ONCE per window
 *     (`integration.central_drive_unavailable` dedupes on the account, not the tenant), and the
 *     worker's generic `provider.permanent_error` is suppressed for a failure that alert covered;
 *   - the job is still RETRIED with backoff to `dead` (kept deliberately; the old comments saying
 *     it "stops retrying" were false);
 *   - a `provider.permanent_error` that IS raised carries exactly `{ code, status, jobKind }`.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { uploadTestFile, seedStorageAccounts } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { grantShare } from '../../src/domain/sharing/engine.ts';
import { createWorker } from '../../src/jobs/worker.ts';
import { AuthError, PermanentError } from '../../src/lib/errors.ts';
import type { PrivateSharePort } from '../../src/ports/types.ts';
import type { FileRecord } from '../../src/domain/delivery/lane.ts';

const MARKER = 'R16-PROVIDER-AUTHORED-TEXT';
const failure = (what: string) => new AuthError('gdrive', `${what}: ${MARKER}`, { what, status: 403, text: MARKER });

describe('R16-4/5: a central Drive failure retries, alerts once, and carries typed fields only', () => {
  let t: DriveTestApp; let clock: ManualClock;
  const shops: Awaited<ReturnType<typeof createTenant>>[] = [];

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'r16five', clock });
    await seedStorageAccounts(t.db);
    for (const n of ['a', 'b', 'c']) shops.push(await createTenant(t.db, `r16five${n}`));
  });
  after(async () => { await t?.drop(); });

  const failing: PrivateSharePort = {
    provider: 'gdrive',
    addViewer: async () => { throw failure('permissions.create'); },
    copy: async () => { throw failure('files.copy'); },
    upload: async () => { throw failure('files.create'); },
    revokeViewer: async () => { throw failure('permissions.delete'); },
    delete: async () => { throw failure('files.delete'); },
  };

  it('three tenants on one failed central account raise ONE central alert, zero generic ones, and retry to dead', async () => {
    const worker = createWorker({
      queue: t.app.queue, logger: t.app.logger, clock, workerId: 'r16-5', batchSize: 10, idleMs: 10,
      staleAfterMs: 600_000, alerts: { windowSeconds: t.config.alerts.windowSeconds },
      handlers: {
        r16_deliver: async (job: { tenantId: string | null; payload: Record<string, unknown> }) => {
          const tenantId = job.tenantId!;
          const uploaded = await uploadTestFile(t, shops.find((s) => s.id === tenantId)!, { name: 'big.pdf', sizeBytes: 20_000_000 });
          const file: FileRecord = {
            id: uploaded.file.id, tenantId, name: uploaded.file.name, sizeBytes: uploaded.file.sizeBytes,
            sha256: uploaded.file.sha256, blobKey: uploaded.file.blobKey, contentType: uploaded.file.contentType ?? null,
          };
          await grantShare(
            {
              db: t.db, clock, privateShare: failing, blobStore: t.app.ports.blobStore,
              config: { softThreshold: Infinity, pacePerMinute: 0 }, queue: t.app.queue,
              alertWindowSeconds: t.config.alerts.windowSeconds,
            },
            { tenantId, file, requesterEmail: 'reader@example.com', fileStorage: 'central' });
        },
      } as never,
    });
    for (const s of shops) {
      await t.app.queue.enqueueStandalone({
        kind: 'r16_deliver' as never, tenantId: s.id, payload: {}, idempotencyKey: `r16-5-${s.id}`, maxAttempts: 3,
      });
    }
    for (let i = 0; i < 6; i++) { await worker.drain(); await clock.advance(120_000); }

    const jobs = await t.db.withSystem((tx) => tx.query<{ state: string; attempts: number }>(
      `SELECT state::text AS state, attempts FROM jobs WHERE kind='r16_deliver'`));
    assert.deepEqual(jobs.rows.map((r) => `${r.state}/${r.attempts}`), ['dead/3', 'dead/3', 'dead/3'],
      'central failures are retried with backoff until the attempt budget is spent (R16-5: kept, deliberately)');

    const alerts = await t.db.withSystem((tx) => tx.query<{ payload: { class: string; detail: Record<string, unknown> } }>(
      `SELECT payload FROM jobs WHERE kind='send_operator_alert'`));
    const byClass = (c: string) => alerts.rows.filter((r) => r.payload.class === c);
    assert.equal(byClass('integration.central_drive_unavailable').length, 1,
      'three tenants, one central account, one window: ONE alert (it deduped per tenant before R16-5)');
    assert.equal(byClass('provider.permanent_error').length, 0,
      'the generic permanent-error alert is suppressed for a failure the central alert already covered');
    assert.ok(!JSON.stringify(alerts.rows).includes(MARKER), 'no provider prose in any alert payload');
  });

  it('a provider.permanent_error that IS raised carries exactly { code, status, jobKind }', async () => {
    const worker = createWorker({
      queue: t.app.queue, logger: t.app.logger, clock, workerId: 'r16-4', batchSize: 10, idleMs: 10,
      staleAfterMs: 600_000, alerts: { windowSeconds: t.config.alerts.windowSeconds },
      handlers: {
        r16_plain: async () => { throw new PermanentError('gdrive', `files.create returned HTTP 400 ${MARKER}`, {}, { status: 400 }); },
      } as never,
    });
    await t.app.queue.enqueueStandalone({ kind: 'r16_plain' as never, tenantId: shops[0]!.id, payload: {}, idempotencyKey: 'r16-4-plain', maxAttempts: 1 });
    await worker.drain();
    for (let i = 0; i < 3; i++) { await t.app.worker.drain(); await clock.advance(10_000); }

    const alerts = await t.db.withSystem((tx) => tx.query<{ payload: { class: string; detail: Record<string, unknown> } }>(
      `SELECT payload FROM jobs WHERE kind='send_operator_alert'`));
    const permanent = alerts.rows.filter((r) => r.payload.class === 'provider.permanent_error');
    assert.equal(permanent.length, 1);
    assert.deepEqual(permanent[0]!.payload.detail, { code: 'permanent', status: 400, jobKind: 'r16_plain' });

    const audited = await t.db.withSystem((tx) => tx.query<{ detail: unknown }>(
      `SELECT detail FROM audit_log WHERE action='alert.raised'`));
    assert.ok(!JSON.stringify(audited.rows).includes(MARKER), 'the alert.raised audit rows carry no provider prose');
  });
});
