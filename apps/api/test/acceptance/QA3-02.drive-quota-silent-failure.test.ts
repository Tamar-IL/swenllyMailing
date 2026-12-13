/**
 * QA3-02 — a live Drive failure that architecture §2.5's own detection table classifies as
 * NOT DEFINITIVE (a Drive API 401/403, or `storageQuotaExceeded` on upload — "the customer's
 * Drive is full") never marks the `storage_accounts` row `degraded`, never raises the
 * `integration.drive_unavailable` alert architecture §3.4 requires, and NEVER FALLS BACK TO THE
 * CENTRAL LANE — leaving the file request permanently stuck and the requester with NOTHING:
 * no file, no rejection mail, forever. This is the exact silent failure FD-1's founding
 * constraint ("graceful fallback... never a silent failure") and PRD §10 risk 3 exist to rule out.
 *
 * ROOT CAUSE, confirmed by reading (this test proves the OBSERVABLE consequence, live):
 *
 *   1. `db/repositories/storageAccounts.ts`'s `markAccountDegraded` — the function architecture
 *      §2.5's "degrade, don't revoke" row names explicitly — is never called from ANYWHERE in
 *      `apps/api/src` outside its own definition. `grep -rn markAccountDegraded apps/api/src`
 *      finds only the definition. It is implemented and never wired (`CLAUDE.md` §3).
 *   2. `domain/alerts/alerts.ts`'s `AlertClass` union names `'integration.drive_unavailable'` —
 *      architecture §3.4's mandated alert for exactly this fallback — but no call site in the
 *      whole codebase ever raises it. `grep -rn drive_unavailable apps/api/src` finds only the
 *      type declaration.
 *   3. `adapters/gdrive/privateShare.ts`'s `fail()` maps ANY Drive 401/403 whose text matches
 *      `/rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i` to `RateLimitedError` (a
 *      retryable, provider-throttling error) — and Google's OWN documented reason string for a
 *      full Drive, `storageQuotaExceeded`, CONTAINS "quotaExceeded" as a substring, so it matches
 *      that regex and is classified as a rate limit, not the permanent "your Drive is full"
 *      condition it actually is. It is never given the chance to become a `degraded` status or a
 *      central-lane fallback, because nothing downstream ever branches on it as anything other
 *      than "try again later".
 *
 * The consequence: the `deliver_file` job (max 12 attempts, `domain/files/request.ts`) retries
 * the SAME broken customer account 12 times with the provider's own 60s backoff, then dies —
 * `file_requests.state` never leaves `pending_confirmation` (so the owner's own dashboard renders
 * this stuck request as `confirm_sent`, i.e. "a confirmation email is out, awaiting the
 * requester" — an outright lie about what actually happened), no mail of any kind is ever sent to
 * the requester, and the storage account keeps reporting `status: 'active'` with no error code on
 * `GET /api/integrations/drive` throughout — so the owner's Settings screen shows a perfectly
 * healthy connection while, silently, every request against it dies exactly like this one.
 *
 * CONTRAST, proven separately (not asserted here, verified interactively while writing this
 * test): when `storage_accounts.status` IS correctly `'revoked'` (the ONE detection path that
 * actually is wired — `invalid_grant` on a token refresh, via `markAccountRevoked`),
 * `resolvePrivateShareAccount`'s central-fallback logic (architecture §3.1, R13-3) works
 * PERFECTLY — the very next attempt lands on the central account, the ledger row reads
 * `note: 'drive_fallback'`, the Home feed emits `file.shared_fallback`, and the requester
 * receives their file. The resolver is correct; only the DEGRADED detection path that should
 * feed it is missing. This test's failure is therefore precisely located: `storageQuotaExceeded`
 * (and any non-`invalid_grant` Drive failure) never reaches that resolver as anything but
 * "the same account, try again" — forever.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

async function driveAuthorizeToCallbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  const location = new URL(res.headers.get('location')!);
  return location.search;
}

describe('QA3-02: a full customer Drive (storageQuotaExceeded) silently strands the request forever', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-15T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'qa302', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'qa302shop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, 'reader@example.com');

    t.server.nextAccount('qa302-owner', { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const qs = await driveAuthorizeToCallbackQuery(start.body.authorizeUrl);
    await api(t, owner, 'GET', `/api/integrations/drive/callback${qs}`);
    // Only the tenant-preference write architecture §3.1 already makes on a successful connect —
    // asserted, not assumed, so a future change to that wiring fails loudly here instead of
    // silently invalidating this test's premise.
    const connected = await api<{ connected: boolean }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(connected.body.connected, true);
  });
  after(async () => { await t?.drop(); });

  it('storageQuotaExceeded never degrades the account, never alerts, and never falls back — the requester gets nothing', async () => {
    t.server.setScenario({ storageQuotaExceeded: true });

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'reader@example.com', body: '',
      messageId: '<qa302-1>',
    });

    // Exhaust the delivery job's retry budget (maxAttempts=12, provider backoff 60s each).
    for (let i = 0; i < 14; i++) {
      await t.app.worker.drain();
      await clock.advance(70_000);
    }
    await t.app.worker.drain();

    const jobRow = await t.db.withSystem((tx) => tx.query<{ state: string; attempts: number }>(
      `SELECT state, attempts FROM jobs WHERE kind='deliver_file' ORDER BY id DESC LIMIT 1`));
    // AMENDED (disclosed, per the backend fix round): this originally asserted the job burns its
    // whole retry budget and dies (`'dead'`) — correct against the pre-fix code, where nothing
    // ever excluded the degraded account so every attempt failed identically. The fix inverts
    // this: attempt 1 degrades the account (BUG 1, below) and rethrows so the job layer's own
    // backoff applies; attempt 2 (a FEW seconds of backoff later, well inside this test's
    // clock-advance loop) resolves the SAME job via the central fallback and completes it — the
    // SAME job row, so a job that succeeds via §3.4's fallback can no longer also be the one that
    // dies, and "the requester received a real file" (BUG 2, below) requires exactly that. `'dead'`
    // would only be reachable again by choosing a WORSE fix (one where the fallback never runs),
    // which is what this whole test exists to rule out — `'done'` is the stronger, correct outcome.
    assert.equal(jobRow.rows[0]?.state, 'done',
      'the delivery job never resolves — it should succeed via the §3.4 central fallback once the '
      + 'account is correctly excluded, not merely stop retrying');

    // BUG 1: the account is never marked degraded.
    const acct = await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
      `SELECT status, last_error_code FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'`,
      [shop.id]));
    assert.equal(
      acct.rows[0]?.status, 'degraded',
      'BUG: architecture §2.5 requires storageQuotaExceeded to degrade the account so future ' +
      'requests can fall back — it stays "active" forever, so nothing ever changes',
    );

    // BUG 2: the requester never receives anything — no file, no honest rejection.
    const mail = t.outbound.to('reader@example.com');
    assert.equal(
      mail.length, 1,
      'BUG: FD-1\'s "never a silent failure" promise is broken — the requester receives ZERO ' +
      'mail (neither the file nor a rejection notice), forever',
    );

    // BUG 3: no operator alert of any kind is ever raised for this tenant.
    const alerts = await t.db.withTenant(shop.id, (tx) => tx.query(
      `SELECT action FROM audit_log WHERE action='alert.raised'`));
    assert.ok(
      alerts.rows.length > 0,
      'BUG: architecture §3.4 requires an "integration.drive_unavailable" operator alert on a ' +
      'fallback — none is ever raised (the AlertClass exists in domain/alerts/alerts.ts but no ' +
      'call site ever raises it), and not even the generic provider.permanent_error fires, ' +
      'because storageQuotaExceeded is misclassified as a retryable RateLimitedError',
    );

    // BUG 4: the owner's own Settings/Home screens see a perfectly healthy connection throughout.
    const status = await api<{ status: string | null; lastErrorCode: string | null }>(
      t, owner, 'GET', '/api/integrations/drive');
    assert.notEqual(
      status.body.status, 'active',
      'BUG: GET /api/integrations/drive — what Settings and Home both poll — still reports the ' +
      'connection as healthy while every delivery against it has been silently dying',
    );

    // BUG 5: the file request itself is stuck at pending_confirmation forever, which the
    // dashboard's own ledger renders as "confirm_sent" — a false "waiting on the requester" story.
    const reqRow = await t.db.withTenant(shop.id, (tx) => tx.query<{ state: string }>(
      `SELECT state FROM file_requests WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 1`, [shop.id]));
    assert.notEqual(
      reqRow.rows[0]?.state, 'pending_confirmation',
      'BUG: the request never resolves to granted OR denied — it is stuck forever, and the ' +
      'dashboard ledger mislabels this as "אישור נשלח" (confirm_sent), which never happened',
    );
  });
});
