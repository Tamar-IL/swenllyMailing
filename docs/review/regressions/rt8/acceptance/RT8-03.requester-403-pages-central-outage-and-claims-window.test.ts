/**
 * RT8-03 (AI Red Team pass 8, Low) -- the same recipient-chosen 403 as RT8-02, against the
 * platform's CENTRAL account (every tenant that never connected a Drive, and every RT8-02 fallback):
 *
 *   `grantShare`'s central branch treats `AuthError` at `addViewer` as "the platform's central Drive
 *   account is unavailable": it raises `integration.central_drive_unavailable` and throws a
 *   `PermanentError{alerted:true}`. The central account is healthy; one stranger's mailbox refused a
 *   share. The operator is paged with a false platform outage, on demand, once per alert window.
 *
 *   R16-5 then keys that alert's dedupe on `(class, account:<id>, window)` with no error code in the
 *   key. The attacker's false `auth` page occupies the slot, so a GENUINE central failure in the same
 *   window from any other tenant (the Drive filling up: `storage_quota_exceeded`, a different
 *   operator action) raises nothing, and `alerted:true` also suppresses the worker's generic
 *   `provider.permanent_error`. The operator is told the wrong thing and not told the right one.
 *
 * PROPERTY. (1) A refusal tied to one recipient is not a platform-account outage. (2) Within one
 * window, a central failure with a different typed code than the one already paged still reaches the
 * operator.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../../../../../apps/api/test/helpers/driveApp.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../../../../../apps/api/test/helpers/files.ts';
import { manualClock, type ManualClock } from '../../../../../apps/api/src/lib/clock.ts';

const ATTACKER = 'mallory@refuses-shares.example';
const READER = 'reader@example.com';

describe('RT8-03: a requester-chosen 403 is not a central outage, and cannot mute a real one', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let a: Awaited<ReturnType<typeof createTenant>>; let b: Awaited<ReturnType<typeof createTenant>>;
  const realFetch = globalThis.fetch;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'rt8three', clock });
    await seedStorageAccounts(t.db);
    a = await createTenant(t.db, 'rt8threea'); b = await createTenant(t.db, 'rt8threeb');
    await makeSubscriber(t.db, a.id, ATTACKER);
    await makeSubscriber(t.db, b.id, READER);
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(typeof input === 'string' ? input : (input as Request).url ?? input);
      if (/\/files\/[^/]+\/permissions/.test(url) && (init?.method ?? 'GET') === 'POST'
          && typeof init?.body === 'string' && init.body.includes(ATTACKER)) {
        return new Response(JSON.stringify({
          error: { code: 403, message: 'The recipient\'s organization does not accept files shared from outside it.',
            errors: [{ reason: 'forbidden', domain: 'global' }] },
        }), { status: 403, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input as Parameters<typeof fetch>[0], init);
    }) as typeof fetch;
  });
  after(async () => { globalThis.fetch = realFetch; await t?.drop(); });

  const centralAlerts = async () => (await t.db.withSystem((tx) => tx.query<{ code: string | null }>(
    `SELECT payload->'detail'->>'errorCode' AS code FROM jobs
      WHERE kind='send_operator_alert' AND payload->>'class'='integration.central_drive_unavailable'
      ORDER BY created_at`))).rows.map((r) => r.code);

  it('(1) one requester\'s refused share does not page "the platform\'s central Drive account is unavailable"', async () => {
    const f = await uploadTestFile(t, a, { name: 'bait.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, { to: a.address(`+file-${f.requestToken}`), from: ATTACKER, body: '', messageId: '<rt8-03-a>' });
    await t.app.worker.drain();
    assert.deepEqual(await centralAlerts(), [],
      'a 403 that only this recipient draws was paged as a central-account outage (`engine.ts` central branch: AuthError => raiseCentralDriveAlert)');
  });

  it('(2) a genuine central storage failure in the same window from another tenant still reaches the operator', async () => {
    t.server.setScenario({ storageQuotaExceeded: ['central-platform-account'] });
    const f = await uploadTestFile(t, b, { name: 'catalogue.pdf', sizeBytes: 20_000_001, fill: 7 });
    await deliverInbound(t, { to: b.address(`+file-${f.requestToken}`), from: READER, body: '', messageId: '<rt8-03-b>' });
    await t.app.worker.drain();
    t.server.resetScenario();
    const codes = await centralAlerts();
    assert.ok(codes.includes('storage_quota_exceeded'),
      `central alerts this window carry only ${JSON.stringify(codes)}: the attacker's false 'auth' page took the `
      + '(class, account, window) slot and the real "central Drive is full" was deduped away');
  });
});
