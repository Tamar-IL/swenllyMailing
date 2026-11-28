/**
 * RT7-03 (AI Red Team, pass 7 — **Medium**) — *RT6-05's property, re-opened by RT6-04's fix.
 * R15-5 took Google's prose out of `audit_log.detail` for a CUSTOMER account. R15-4 then made a
 * central-account `AuthError` rethrow as `new PermanentError(err.provider, err.message, …)` —
 * carrying `err.message` (`privateShare.ts#fail`: `${what}: ${text}`, Google's own body, for a
 * call made with an untrusted requester address) — and a `PermanentError` is exactly what
 * `jobs/worker.ts` turns into a `provider.permanent_error` alert with `detail.message:
 * err.message`. `send_operator_alert` writes that detail into the requesting TENANT's
 * `audit_log` (`alert.raised`), the operator mail body, and the webhook payload.*
 *
 * Before R15-4 a central `AuthError` was not a `PermanentError`, so this sink was unreachable from
 * the Drive tier. The fix to "nobody is told" told everybody, verbatim.
 *
 * Driven through the REAL worker (`createWorker`), the REAL engine (`grantShare` →
 * `rotate`'s central branch) and the REAL `send_operator_alert` handler; only the provider port
 * is replaced, with exactly what the gdrive adapter throws for a Drive 403 (RT6-05's own shape).
 *
 * Property that would make it a non-issue: **no provider-authored text reaches an alert payload,
 * the audit trail, the operator mail or the webhook — only typed codes and HTTP statuses.**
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
import { AuthError } from '../../src/lib/errors.ts';
import type { PrivateSharePort } from '../../src/ports/types.ts';
import type { FileRecord } from '../../src/db/repositories/files.ts';

const MARKER = 'RT7-03-PROVIDER-AUTHORED-TEXT-requester-was@attacker.example';
const asTheAdapterWouldThrow = (what: string): AuthError =>
  new AuthError('gdrive', `${what}: ${MARKER} forbidden`, { what, status: 403 });

describe('RT7-03: a central-account failure carries no provider prose into the operator alert', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'rt7three', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt7threeshop');
  });
  after(async () => { await t?.drop(); });

  it('provider.permanent_error / central_drive_unavailable payloads and alert.raised rows never contain Google\'s body', async () => {
    const uploaded = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    const file: FileRecord = {
      id: uploaded.file.id, tenantId: shop.id, name: uploaded.file.name,
      sizeBytes: uploaded.file.sizeBytes, sha256: uploaded.file.sha256,
      blobKey: uploaded.file.blobKey, contentType: uploaded.file.contentType ?? null,
    };
    const failing: PrivateSharePort = {
      provider: 'gdrive',
      addViewer: async () => { throw asTheAdapterWouldThrow('permissions.create'); },
      copy: async () => { throw asTheAdapterWouldThrow('files.copy'); },
      upload: async () => { throw asTheAdapterWouldThrow('files.create'); },
      revokeViewer: async () => { throw asTheAdapterWouldThrow('permissions.delete'); },
      delete: async () => { throw asTheAdapterWouldThrow('files.delete'); },
    };

    // The real worker loop, with the real alert handler, and a delivery handler that is exactly
    // `lanes.ts`'s private-share call into the engine for a tenant on the central lane.
    const worker = createWorker({
      queue: t.app.queue, logger: t.app.logger, clock, workerId: 'rt7-03', batchSize: 10, idleMs: 10,
      staleAfterMs: 600_000, alerts: { windowSeconds: t.config.alerts.windowSeconds },
      handlers: {
        rt7_03_deliver: async () => {
          await grantShare(
            {
              db: t.db, clock, privateShare: failing, blobStore: t.app.ports.blobStore,
              config: { softThreshold: Infinity, pacePerMinute: 0 },
              queue: t.app.queue, alertWindowSeconds: t.config.alerts.windowSeconds,
            },
            { tenantId: shop.id, file, requesterEmail: 'reader@example.com', fileStorage: 'central' },
          );
        },
      } as never,
    });
    await t.app.queue.enqueueStandalone({
      kind: 'rt7_03_deliver' as never, tenantId: shop.id, payload: {}, idempotencyKey: 'rt7-03-1', maxAttempts: 1,
    });
    await worker.drain();
    // Let the app's own worker run the send_operator_alert jobs those raised.
    for (let i = 0; i < 4; i++) { await t.app.worker.drain(); await clock.advance(10_000); }

    const alertJobs = await t.db.withSystem((tx) => tx.query<{ payload: unknown }>(
      `SELECT payload FROM jobs WHERE kind='send_operator_alert'`));
    const classes = alertJobs.rows.map((r) => (r.payload as { class?: string }).class);
    assert.ok(classes.includes('integration.central_drive_unavailable'),
      `setup check: R15-4's central alert fired (classes raised: ${JSON.stringify(classes)})`);

    const payloads = JSON.stringify(alertJobs.rows.map((r) => r.payload));
    const audits = await t.db.withSystem((tx) => tx.query<{ tenant_id: string | null; detail: unknown }>(
      `SELECT tenant_id, detail FROM audit_log WHERE action='alert.raised'`));
    const auditText = JSON.stringify(audits.rows);

    assert.ok(!payloads.includes(MARKER),
      'Google\'s own error body reached an operator-alert payload (mail body + webhook): '
      + 'engine.ts rethrows a central AuthError as new PermanentError(err.provider, err.message, …) '
      + 'and jobs/worker.ts raises provider.permanent_error with detail.message = err.message. '
      + `Payloads: ${payloads.slice(0, 600)}`);
    assert.ok(!auditText.includes(MARKER),
      'the same provider prose was written into the requesting tenant\'s audit_log (alert.raised) — '
      + 'the exact sink R15-5 closed for customer accounts, re-entered through the central branch');
  });
});
