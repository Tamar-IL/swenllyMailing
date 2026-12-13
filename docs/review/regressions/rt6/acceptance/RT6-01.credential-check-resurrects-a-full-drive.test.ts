/**
 * RT6-01 (AI Red Team, pass 6 — **High**) — *architecture §5.3's daily, deliberately TOKEN-ONLY
 * liveness check clears a `degraded` status it never tested, so a Drive that is FULL is marked
 * healthy again within 24 hours — re-arming the exact green-card lie RT5-05/QA3-02 closed.*
 *
 * THE MECHANISM, in two lines of product code that the fix round changed one of and not the other.
 *
 *   `domain/sharing/engine.ts#recordAccountDegradation`      → markAccountDegraded(…, err.code …)
 *                                                              // NEW in the fix round:
 *                                                              // `storage_quota_exceeded` is now
 *                                                              // a reason an account is `degraded`
 *   `db/repositories/storageAccounts.ts#markAccountVerified` → status = CASE WHEN status='degraded'
 *                                                                THEN 'active' ELSE status END,
 *                                                              last_error_code = NULL
 *
 * `jobs/handlers/customerCredentialCheck.ts` enumerates `status IN ('active','degraded')`, does
 * ONE call to Google's token endpoint, and on success calls `markAccountVerified`. That is correct
 * for the only degradation reason that existed when it was written (a 401/403 auth blip, where a
 * successful refresh really is evidence the blip passed). The fix round then added a SECOND reason
 * — `StorageExhaustedError` ⇒ `last_error_code='storage_quota_exceeded'` — and did not teach the
 * one job that CLEARS `degraded` about it. A full Drive has a perfectly valid refresh token: the
 * check passes, and the account is resurrected.
 *
 * WHY IT MATTERS — it is not merely a stale row:
 *
 *   1. `readStatus` (`domain/integrations/driveConnect.ts`) reports `connected: true`,
 *      `status: 'active'`, `lastErrorCode: null`. `apps/web/src/pages/Settings.tsx` and
 *      `Home.tsx`'s `driveHomeCardKind` both key the UX §6.5 "הדרייב שלכם מלא" card off exactly
 *      those fields, so the owner's ONLY notice that their Drive is full disappears. There is no
 *      owner *mail* for this condition anywhere in `apps/api/src` — the card is the whole notice.
 *   2. `resolvePrivateShareAccount` selects `status='active'` — so the resurrected, still-full
 *      account is chosen again for the next file, fails again, degrades again, and falls back
 *      again. A permanent flip-flop that spends one wasted upload per file per day and, per
 *      `alerts.ts`'s (class, tenant, window) dedupe, re-pages the operator once per window forever.
 *
 * THE REQUIREMENT THIS IS WRITTEN AGAINST — architecture §5.3's own words, quoted in the handler's
 * file header: "a daily, token-ONLY liveness check... one call to Google's token endpoint, no
 * Drive write, NO QUOTA, no velocity". A check that deliberately does not test quota must not
 * clear a quota failure. Stated as an invariant:
 *
 *   **A successful token refresh may only clear a degradation that a token refresh can disprove.**
 *   `last_error_code='storage_quota_exceeded'` is not one of them.
 *
 * Either of two fixes satisfies this test: scope `markAccountVerified`'s status reset to
 * credential-caused degradations (e.g. `AND last_error_code IS DISTINCT FROM
 * 'storage_quota_exceeded'`), or have the check re-probe quota before clearing. What must NOT
 * remain true is a Drive that is still full reporting itself healthy.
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

const OWNER_ACCOUNT = 'rt6-01-owner';

/** Drive the real authorize URL and hand back the app's own callback query string. */
async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302, 'the fake Google must accept the authorize request');
  return new URL(res.headers.get('location')!).search;
}

describe('RT6-01: the token-only credential check never clears a degradation it did not test', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-09-16T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'rt6one', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt6oneshop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, 'reader@example.com');

    t.server.nextAccount(OWNER_ACCOUNT, { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);
    const connected = await api<{ connected: boolean }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(connected.body.connected, true, 'setup check: the customer Drive really is connected');
  });
  after(async () => { await t?.drop(); });

  it('a Drive that is still full is not marked healthy again by a successful token refresh', async () => {
    // The CUSTOMER's Drive is full; the platform's central fallback account is untouched (the
    // helper seeds it `exemptFromAccountScenarios`, and this scopes the scenario by key anyway).
    t.server.setScenario({ storageQuotaExceeded: [OWNER_ACCOUNT] });

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'reader@example.com', body: '',
      messageId: '<rt6-01-1>',
    });
    for (let i = 0; i < 14; i++) {
      await t.app.worker.drain();
      await clock.advance(70_000);
    }
    await t.app.worker.drain();

    // ---- SETUP CHECK: the fix round's own behaviour, asserted rather than assumed ------------
    const degraded = await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
      `SELECT status::text AS status, last_error_code FROM storage_accounts
        WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]));
    assert.equal(degraded.rows[0]?.status, 'degraded',
      'setup check: a full Drive degrades the account (the fix round\'s own R14-2 outcome)');
    assert.equal(degraded.rows[0]?.last_error_code, 'storage_quota_exceeded',
      'setup check: with the typed code the UX §6.5 "your Drive is full" card is keyed on');

    // ---- THE ATTACK: one day passes and §5.3's daily liveness check runs --------------------
    // Nothing about the Drive changed — it is still full. Only the TOKEN is checked.
    await clock.advance(24 * 60 * 60_000);
    await t.app.queue.enqueueStandalone({
      kind: 'customer_credential_check', tenantId: null, payload: {},
      idempotencyKey: 'rt6-01-daily-check',
    });
    await t.app.worker.drain();

    const after = await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string; last_error_code: string | null }>(
      `SELECT status::text AS status, last_error_code FROM storage_accounts
        WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]));

    assert.notEqual(after.rows[0]?.status, 'active',
      'the daily TOKEN-ONLY liveness check (architecture §5.3: "no Drive write, no quota, no '
      + 'velocity") reset a `storage_quota_exceeded` degradation back to `active`. The Drive is '
      + 'still full: `markAccountVerified` clears any `degraded` row on a successful refresh, and '
      + 'the fix round added a degradation reason a refresh cannot disprove without teaching the '
      + 'one job that clears it. `resolvePrivateShareAccount` will now pick this account again.');

    assert.equal(after.rows[0]?.last_error_code, 'storage_quota_exceeded',
      '`last_error_code` was nulled while the condition it describes still holds — this is the '
      + 'field UX §6.5\'s "הדרייב שלכם מלא" card is rendered from (`explainDriveError`, '
      + '`apps/web/src/components/drive.tsx`), and there is no owner MAIL for this condition, so '
      + 'clearing it removes the owner\'s only notice that their Drive is full');

    // The owner-facing consequence, asserted at the API the two cards actually read.
    const status = await api<{ connected: boolean; status: string | null; lastErrorCode: string | null }>(
      t, owner, 'GET', '/api/integrations/drive');
    assert.notDeepEqual(
      { connected: status.body.connected, lastErrorCode: status.body.lastErrorCode },
      { connected: true, lastErrorCode: null },
      'Settings and Home now render a healthy green "מחובר" connection for a Drive that cannot '
      + 'accept a single further upload — the precise state RT5-05 and QA3-02 were filed to '
      + 'eliminate, restored on a 24-hour timer');
  });
});
