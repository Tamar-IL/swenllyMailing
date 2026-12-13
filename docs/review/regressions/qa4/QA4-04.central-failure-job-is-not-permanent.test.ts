/**
 * QA4-04 (QA follow-up gate, **Medium**) — *R15-4 says a central-Drive failure raises an operator
 * alert "on the first failure, and the job stops retrying into silence". The alert exists; the
 * "stops retrying" half does not: the job is retried to exhaustion (12 attempts, each a fresh
 * 20 MB upload attempt at the failing account) and the only committed test accepts EITHER mail
 * OR any alert, so it is satisfied by the generic worker alert alone.*
 *
 * `engine.ts` converts the error to `PermanentError`, but `jobs/queue.ts#fail` ignores the error
 * class: it re-queues with exponential backoff until `attempts >= maxAttempts`. `PermanentError`
 * only triggers the worker's separate `provider.permanent_error` alert.
 *
 * Also asserted: the NAMED class the decision promised (`integration.central_drive_unavailable`) is
 * what reached the operator, not just the generic one — removing `raiseCentralDriveAlert` from
 * `rotate` leaves RT6-04 green today (mutation M8b).
 *
 * CORRECT BEHAVIOUR: a permanent central failure ends the job (`dead`) on the first attempt.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

describe('QA4-04: a full central Drive ends the delivery job instead of retrying it', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-09-16T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'qa4four', clock, central: { failWith: 'storageQuotaExceeded' } });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'qa4fourshop');
    await makeSubscriber(t.db, shop.id, 'reader@example.com');
  });
  after(async () => { await t?.drop(); });

  it('is dead after one attempt and the central-specific alert class was raised', async () => {
    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'reader@example.com', body: '',
      messageId: '<qa4-04>',
    });
    for (let i = 0; i < 60; i++) { await t.app.worker.drain(); await clock.advance(300_000); }

    const job = (await t.db.withSystem((tx) => tx.query<{ state: string; attempts: number }>(
      `SELECT state::text AS state, attempts FROM jobs WHERE kind='deliver_file'`))).rows[0]!;
    const classes = (await t.db.withSystem((tx) => tx.query<{ c: string }>(
      `SELECT DISTINCT payload->>'class' AS c FROM jobs WHERE kind='send_operator_alert'`))).rows.map((r) => r.c);

    assert.ok(classes.includes('integration.central_drive_unavailable'),
      `the named alert class was not raised (classes: ${JSON.stringify(classes)})`);
    assert.equal(job.state, 'dead', 'the job should have been ended');
    assert.equal(job.attempts, 1,
      `the job ran ${job.attempts} attempts before dying — "permanent" is not enforced by the queue, `
      + 'so every attempt re-uploads 20 MB at the failing central account');
  });
});
