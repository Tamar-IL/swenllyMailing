/**
 * RT6-04 (AI Red Team, pass 6 — **High**) — *measuring the non-closure R14-6 disclosed and F10
 * asked the founder about. When the PLATFORM's own central Drive is the thing that fails, every
 * signal the fix round built is switched off by a `kind === 'customer_drive'` guard: no degrade,
 * no `last_error_code`, no `integration.drive_unavailable`, no owner card — the delivery job
 * retries into `dead` and the requester gets nothing. This is not one tenant's problem; the
 * central account is the fallback for EVERY tenant, including every tenant that never connected a
 * Drive at all.*
 *
 * THE TWO GUARDS, both added by the fix round:
 *
 *   `domain/sharing/engine.ts#grantShare` (the recovery branch)
 *       if (currentAccount.kind === 'customer_drive' && (err instanceof NotFoundError || …
 *           || err instanceof StorageExhaustedError || err instanceof AuthError)) { rotate(…) }
 *
 *   `domain/sharing/engine.ts#rotate`     (the degrade + detection branch)
 *       if (choice.kind === 'customer_drive'
 *           && (err instanceof StorageExhaustedError || err instanceof AuthError)) {
 *         await recordAccountDegradation(…)
 *       }
 *
 * Both comments say the same thing — "a central-kind account keeps its pre-existing behaviour
 * (rethrow)" — and `StorageExhaustedError` is `retryable: false` but is NOT a `PermanentError`, so
 * `jobs/worker.ts`'s `provider.permanent_error` alert does not fire for it either. The result is a
 * failure with no owner signal, no operator signal, and no tenant-visible cause.
 *
 * WHY THIS IS A FINDING AND NOT MERELY A DISCLOSED SCOPE CUT. Three things make R14-6's "pre-
 * existing platform gap, not worsened" reading incomplete:
 *
 *   1. It IS worsened, in relative terms. Before the fix round every one of these conditions was
 *      silent for both account kinds. After it, the customer path is loud and the platform path is
 *      silent — and the platform path is the one whose blast radius is every tenant at once. The
 *      §3.4 fallback that all of the new customer-side handling ROUTES INTO is itself unmonitored:
 *      the fix round's recovery story terminates in an account nobody watches.
 *   2. The gap is structurally unobservable in the suite. `test/helpers/driveApp.ts` seeds the
 *      default central fake with `exemptFromAccountScenarios: true`, so the one account every
 *      committed Drive test falls back to is an account that CANNOT fail. `CLAUDE.md` §3: "a gate
 *      that has never been observed to fail has not been tested." The fallback has never been
 *      observed to fail. (This test reaches it only by naming the account key explicitly, which
 *      `fakeGoogleServer.ts`'s scoped-array form still honours for an exempt account.)
 *   3. The failure violates a requirement that is not scoped to a storage kind. AC-F5 — "a
 *      requester always receives a working share… never a silent drop" — and FD-1's "graceful
 *      fallback… never a silent failure" are stated about the REQUESTER's experience, not about
 *      which Google account happened to be serving them.
 *
 * THE REQUIREMENT ASSERTED BELOW, deliberately the weakest one that still has teeth: when a file
 * request cannot be served at all, SOMEONE is told. Either the requester receives an honest
 * refusal, or an operator alert is raised. Silence in both directions is the one outcome this
 * codebase says it is built against. A fix may satisfy this by extending the degrade/alert
 * treatment to the central account (F10's "yes"), or by raising a platform alert on a dead
 * `deliver_file`, or by sending the requester an honest refusal — this test does not prescribe
 * which.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

describe('RT6-04: a full CENTRAL Drive is not a silent failure', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-09-16T06:00:00.000Z');
    // R15-4's supported escape hatch (`test/helpers/driveApp.ts`'s `central.failWith`): the
    // seeded central fake is otherwise `exemptFromAccountScenarios` on purpose (a blanket
    // `storageQuotaExceeded: true` scenario models "the CUSTOMER's Drive is full" and must not
    // ALSO break the platform's own fallback) — this is the named way to make THIS ONE account
    // fail anyway, without the test having to know the helper's internal default account key.
    t = await createDriveTestApp({ label: 'rt6four', clock, central: { failWith: 'storageQuotaExceeded' } });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt6fourshop');
    await makeSubscriber(t.db, shop.id, 'reader@example.com');
  });
  after(async () => { await t?.drop(); });

  it('a tenant on the central lane whose platform Drive is full gets a refusal or an operator alert — not silence', async () => {
    // This tenant never connected a Drive: `tenants.file_storage` is 'central', the default. The
    // account that fails here is the PLATFORM's, and it is the fallback for every other tenant too.
    const lane = await t.db.withTenant(shop.id, (tx) => tx.query<{ file_storage: string }>(
      `SELECT file_storage::text AS file_storage FROM tenants WHERE id=$1`, [shop.id]));
    assert.equal(lane.rows[0]?.file_storage, 'central', 'setup check: this tenant is on the central lane');

    const file = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'reader@example.com', body: '',
      messageId: '<rt6-04-1>',
    });
    // R16-5: long enough (backoff caps at 300 s) for the whole attempt budget to be spent.
    for (let i = 0; i < 60; i++) {
      await t.app.worker.drain();
      await clock.advance(300_000);
    }
    await t.app.worker.drain();

    const job = await t.db.withSystem((tx) => tx.query<{ state: string; attempts: number; last_error: string | null }>(
      `SELECT state::text AS state, attempts, last_error FROM jobs
        WHERE kind='deliver_file' ORDER BY id DESC LIMIT 1`));

    const alerts = await t.db.withSystem((tx) => tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM jobs WHERE kind='send_operator_alert'`));
    const mail = t.outbound.to('reader@example.com');

    // TIGHTENED 2026-11-28 (R16-5 / QA4-04): this accepted "mail OR any alert", so removing the
    // named alert class, the call that raises it, or the retry-to-dead behaviour left it green
    // (QA gate mutations M8a/M8b/M8c). It now asserts the NAMED class exactly once, no generic
    // `provider.permanent_error` for the same failure, and the retry-to-`dead` shape R16-5 decided
    // (every attempt spent -- the queue retries a central failure with backoff -- then `dead`).
    const classes = (await t.db.withSystem((tx) => tx.query<{ c: string }>(
      `SELECT payload->>'class' AS c FROM jobs WHERE kind='send_operator_alert'`))).rows.map((r) => r.c);
    assert.deepEqual(classes, ['integration.central_drive_unavailable'],
      `expected exactly one named alert and no generic permanent_error; got ${JSON.stringify(classes)}`);
    const maxAttempts = (await t.db.withSystem((tx) => tx.query<{ m: number }>(
      `SELECT max_attempts AS m FROM jobs WHERE kind='deliver_file' ORDER BY id DESC LIMIT 1`))).rows[0]!.m;
    assert.deepEqual({ state: job.rows[0]?.state, attempts: job.rows[0]?.attempts }, { state: 'dead', attempts: maxAttempts },
      'a central failure retries with backoff until the attempt budget is spent, then ends `dead`');

    assert.ok(
      mail.length > 0 || alerts.rows[0]!.n !== '0',
      'the platform\'s own Drive is full and NOBODY is told. The delivery job ended '
      + `'${job.rows[0]?.state}' after ${job.rows[0]?.attempts} attempts with `
      + `last_error=${JSON.stringify(job.rows[0]?.last_error)}; the requester received `
      + `${mail.length} mails and ${alerts.rows[0]!.n} operator alerts were raised. `
      + 'Both of the fix round\'s new signals are gated on `kind === \'customer_drive\'` '
      + '(`engine.ts#grantShare`\'s recovery branch and `engine.ts#rotate`\'s degrade branch), and '
      + '`StorageExhaustedError` is not a `PermanentError`, so `worker.ts`\'s own '
      + '`provider.permanent_error` alert does not fire either. AC-F5 and FD-1 are stated about '
      + 'the requester, not about which Google account was serving them.');
  });
});
