/**
 * RT5-05 (AI Red Team, pass 5 — **High**) — *a customer whose Google Drive is FULL gets the one
 * outcome the design explicitly rules out: file delivery stalls, indefinitely and invisibly.*
 *
 * Architecture §2.5's detection table gives `storageQuotaExceeded` its own row: *"Not an auth
 * problem at all → `status='degraded'`, a SPECIFIC owner notice ('הדרייב שלכם מלא'), and the §3.4
 * fallback carries the file."* UX §6.5 drafts that card. Round 13's **F8** records the founder
 * decision as *"fall back, notify, and count"*.
 *
 * None of it runs. `adapters/gdrive/privateShare.ts#fail` classifies the 403 by regex, and
 * `/quotaExceeded/i` matches `storageQuotaExceeded` — so a permanently full Drive is reported as
 * `RateLimitedError('gdrive', 60_000)`: RETRYABLE. The worker obediently re-queues the job every
 * 60 s until the attempt budget is spent and it dies in `dead`. Along the way:
 *   - `markAccountDegraded` is never called (it has NO call site anywhere in `src/` — see RT5-06),
 *     so the account stays `status='active'`, `last_error_code=NULL`;
 *   - `GET /api/integrations/drive` therefore reports a perfectly healthy connection, and
 *     `pages/Settings.tsx` renders the green "מחובר" card;
 *   - no `integration.drive_unavailable` alert is raised (a RateLimitedError is not a
 *     `PermanentError`, which is the only class `jobs/worker.ts` alerts on);
 *   - the §3.4 fallback is never consulted, because it is only reached through
 *     `resolvePrivateShareAccount` at ROTATION time, and nothing here rotates.
 *
 * The owner's screen says everything is fine while every file request quietly stops. That is the
 * precise inverse of this codebase's own rule that a failure is never silent.
 *
 * CORRECTED INVARIANT (the §2.5 row): a full Drive marks the account `degraded` with a
 * quota-specific `last_error_code`, the status route reports it so the owner sees §6.5's card, and
 * the request itself is still delivered — from the central account, per the fix round's own
 * `createDriveTestApp()` change (`docs/review/34-qa-drive.md` §4: a real central fake account is
 * now seeded by default, closing the exact gap that used to make this harness unable to prove the
 * fallback half at all).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { makeSubscriber, seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

const BIG = 20_000_000;

async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!).search;
}

type DriveStatus = {
  connected: boolean; status: string | null; lastErrorCode: string | null; degradedDeliveries7d: number;
};

describe('RT5-05: a full customer Drive is visible and does not stall delivery', () => {
  let t: DriveTestApp; let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;
  const clock: ManualClock = manualClock();

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createDriveTestApp({ label: 'rt5-05', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt5five');
    owner = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('storageQuotaExceeded degrades the account and surfaces on the status route', async () => {
    await makeSubscriber(t.db, shop.id, 'member@example.com');

    t.server.nextAccount('rt5-05-owner', { email: 'owner@personal.example' });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);

    t.server.setScenario({ storageQuotaExceeded: true }); // the owner's Drive is full — the
    // auto-seeded central fallback account is exempt from this scenario by construction
    // (`createDriveTestApp`/`fakeGoogleServer.ts`'s own `exemptFromAccountScenarios`).
    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'member@example.com', body: '',
      messageId: '<rt5-05>',
    });
    // The FIRST attempt degrades the account (asserted below) and rethrows so the job layer's own
    // exponential backoff applies (never a tight in-process retry loop against a broken account) —
    // advancing the manual clock past that backoff is what lets the SECOND attempt, which now
    // correctly excludes the degraded account, actually run inside this test.
    for (let i = 0; i < 5; i++) { await t.app.worker.drain(); await clock.advance(65_000); }
    await t.app.worker.drain();

    const status = await api<DriveStatus>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(status.body.status, 'degraded',
      'the account is still reported as healthy while the owner\'s Drive is full: '
      + '`storageQuotaExceeded` is swallowed by `privateShare.ts#fail`\'s `/quotaExceeded/i` '
      + 'rate-limit branch and becomes a retryable RateLimitedError, so §2.5\'s own row for this '
      + 'failure ("status=degraded + a specific owner notice + the §3.4 fallback") never runs — '
      + '`markAccountDegraded` has no call site at all');
    assert.ok((status.body.lastErrorCode ?? '').length > 0,
      '`last_error_code` is NULL after a full-Drive failure, so neither the Home banner nor UX '
      + '§6.5\'s "אין שם מקום פנוי" card can ever be shown: the field the UI reads is never written');

    const jobs = await t.db.withSystem((tx) => tx.query<{ last_error: string | null; state: string }>(
      `SELECT last_error, state::text AS state FROM jobs WHERE kind='deliver_file'`));
    assert.ok(jobs.rows.some((r) => r.state === 'done'),
      `the delivery job never reaches 'done' (rows: ${JSON.stringify(jobs.rows)}) — a full Drive `
      + 'is not a rate limit, and F8 decided this case falls back to the central account rather '
      + 'than retrying the same broken account forever');

    // The positive half: the member actually received their file, via the fallback.
    const mail = t.outbound.to('member@example.com');
    assert.equal(mail.length, 1, 'AC-F5: a working share or an honest refusal — never silence');
    const share = await t.db.withTenant(shop.id, (tx) => tx.query<{ storage_account_id: string }>(
      `SELECT fc.storage_account_id FROM file_shares fs JOIN file_copies fc ON fc.id = fs.copy_id
        WHERE fs.tenant_id=$1 AND fs.recipient_email='member@example.com'::citext`, [shop.id]));
    const centralAccountId = await seedStorageAccounts(t.db).then((a) => a.drive);
    assert.equal(share.rows[0]?.storage_account_id, centralAccountId,
      'the delivered share should land on the CENTRAL account (the §3.4 fallback), not the '
      + 'degraded customer account');
  });
});
