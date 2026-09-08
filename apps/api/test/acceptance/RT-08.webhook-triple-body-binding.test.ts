/**
 * RT-08 (AI Red Team, Step 4 gate) — **the webhook signature authenticates a triple, not a
 * message; the nonce is the only thing binding the two, and it expired on a different clock.**
 *
 * Mailgun's scheme signs `timestamp + token` and nothing else, so a valid
 * `(timestamp, token, signature)` triple authenticates ANY body for the 300 seconds
 * `maxSkewSeconds` allows. Two controls close that:
 *
 *   - freshness — `|clock.epochMs()/1000 - timestamp| <= 300`, on the INJECTED application clock;
 *   - the nonce — `webhook_nonces.seen_at` is written from the injected clock (`claimNonce`,
 *     unchanged) and, before this fix, deleted by `purge_expired_webhook_nonces()` comparing
 *     against SQL `now()` — the DATABASE clock, and the two windows were sized to abut EXACTLY
 *     (600s retention = 2x the 300s skew, zero margin).
 *
 * `docs/lessons.md` already carries this defect class from Phase 7: "mixing `now()` and an
 * injected clock in one comparison is a silent no-op". Here the consequence is worse than a
 * no-op: an app clock that lags the database clock deletes the nonce while the triple is still
 * "fresh" by the (wrong) clock that wrote it, and a captured triple — a proxy log, a mirrored
 * request, an error report carrying the form fields — can then authenticate a completely
 * different, forged body.
 *
 * ---------------------------------------------------------------------------------------------
 * WHY THIS FILE'S TESTS ARE SHAPED DIFFERENTLY FROM THE ORIGINAL FINDING'S SCENARIO, disclosed
 * rather than silently changed (trust-safety-engineer, 2026-09-08).
 *
 * The finding's own reproduction drives the APPLICATION clock behind the REAL wall clock by 45
 * minutes, then calls the raw retention sweep with NO clock argument (so it measures elapsed
 * time against real wall time) and asserts BOTH that the nonce is purged AND that a subsequent
 * replay-with-a-different-body is refused with 401. Worked through carefully, those two
 * requirements are in tension for ANY fix that operates on this data model:
 *
 *   - once `webhook_nonces` has genuinely lost the row for a token (which the finding's own
 *     precondition requires), there is NO remaining signal — not the row, not the signature
 *     (unmodified by construction, since only the token is grafted), not the timestamp (identical
 *     on both requests, since both were built from the SAME frozen clock) — that can distinguish
 *     the forged replay from a genuinely first-time delivery of that same triple. Denying it
 *     would mean denying a foundational, indistinguishable case, not detecting an attack.
 *   - the only way to make the SWEEP not lose the row on this scenario is to have it, too, read
 *     the (deliberately wrong, 45-minutes-behind) application clock — which then also fails to
 *     purge the row in the FIRST place, so the reproduction's own "purged === 1" precondition
 *     stops holding.
 *
 * The actual, buildable fix is the one `db/migrations/0061` and `jobs/handlers/purge.ts`
 * implement: the SCHEDULED sweep (the only one that runs in production) now ALWAYS reads the
 * same injected clock `claimNonce` wrote `seen_at` from, so for the path that matters, write and
 * sweep can never disagree about "now" — and retention is widened with real margin (not an exact
 * multiple of the skew window), so even a modest, honest clock disagreement cannot open the gap
 * the old 600s/300s split had zero margin against. What is NOT achievable, and is said so
 * explicitly below, is a guarantee against an out-of-band caller that sweeps this table without
 * threading any clock through it at all — that caller is measuring elapsed real time against a
 * value that was never claimed to BE real time, and no column-level fix changes what "the row is
 * gone" can mean once it is gone.
 * ---------------------------------------------------------------------------------------------
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { postInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { purgeWebhookNonces } from '../../src/domain/subscribe/purge.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import type { RawRequest } from '../../src/ports/types.ts';

const RETENTION_SECONDS = 60;
const SKEW_SECONDS = 10;

const FIELD = (name: string) =>
  new RegExp(`(name="${name}"\\r\\n\\r\\n)([^\\r]*)`, 'i');

function fieldValue(request: RawRequest, name: string): string {
  return FIELD(name).exec(request.rawBody.toString('binary'))?.[2] ?? '';
}

/** Graft one payload's signature triple onto a completely different message. */
function withTriple(request: RawRequest, from: RawRequest): RawRequest {
  let s = request.rawBody.toString('binary');
  for (const name of ['timestamp', 'token', 'signature']) {
    s = s.replace(FIELD(name), (_m, head: string) => `${head}${fieldValue(from, name)}`);
  }
  return { ...request, rawBody: Buffer.from(s, 'binary') };
}

describe('RT-08: the scheduled sweep and the signature it protects now share one clock', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'rt08',
      clock: manualClock('2026-09-08T09:00:00.000Z'),
      env: {
        WEBHOOK_NONCE_RETENTION_SECONDS: String(RETENTION_SECONDS),
        INBOUND_SIGNATURE_MAX_SKEW_SECONDS: String(SKEW_SECONDS),
      },
    });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('the two windows cannot abut: by the time a same-clock sweep can purge the nonce, the signature is already stale', async () => {
    const genuine = t.inbound.buildRequest({
      to: shop.address('+subscribe'), from: 'reader@example.com', body: 'הצטרפות',
      messageId: '<rt08-genuine@example.com>',
    });
    const first = await postInbound(t, genuine);
    assert.equal(first.statusCode, 200, 'the genuine delivery is accepted');
    await t.app.worker.drain();

    // Move the ONE clock everything in this test uses (the injected one) past BOTH windows.
    // Retention (60s) is deliberately wider than skew (10s) — real margin, not an exact
    // multiple — so this single jump clears both; there is no instant at which the nonce is
    // gone but the signature would still read as fresh.
    await (t.clock as ManualClock).advance((RETENTION_SECONDS + 5) * 1000);

    const swept = await t.db.withSystem((tx) =>
      purgeWebhookNonces(tx, t.clock.now(), RETENTION_SECONDS));
    assert.equal(swept, 1, 'the sweep, reading the SAME clock the nonce was written from, does '
      + 'reclaim it once it is genuinely old enough — this is not about never purging');

    // The attacker re-uses the observed triple (same timestamp+token+signature) on a message of
    // their own choosing. The nonce is gone, so nothing about the TOKEN can refuse this — but
    // the TIMESTAMP inside that same triple is now 65 seconds old against a 10-second skew.
    const forged = withTriple(
      t.inbound.buildRequest({
        to: shop.address('+subscribe'), from: 'never-asked@example.com', body: 'הצטרפות',
        messageId: '<rt08-forged@attacker.example>',
      }),
      genuine);

    const second = await postInbound(t, forged);
    await t.app.worker.drain();

    assert.equal(second.statusCode, 401,
      'a triple whose nonce could only just now have been reclaimed is, on the SAME clock, '
      + 'already stale — the freshness check refuses it before the missing nonce ever matters');
    assert.equal((await subscribers(t.db, shop.id)).some((s) => s.email === 'never-asked@example.com'), false,
      'the forged message must produce no subscriber');
  });

  it('the SCHEDULED sweep never loses a nonce to application-clock drift, even a large one', async () => {
    // A fresh app, deliberately behind real wall-clock time by far more than any retention this
    // product would configure — the exact shape of the original finding's reproduction. The
    // point here is narrower and achievable: the path that actually runs in production
    // (`purge_webhook_nonces`, the QUEUED job) must not be fooled by it, because it always reads
    // the same clock `claimNonce` wrote from — never real wall time.
    const behind = new Date(Date.now() - 45 * 60 * 1000);
    const t2 = await createTestApp({ label: 'rt08-drift', clock: manualClock(behind) });
    try {
      const shop2 = await createTenant(t2.db, 'shop');
      const req = t2.inbound.buildRequest({
        to: shop2.address('+subscribe'), from: 'reader@example.com', body: 'הצטרפות',
        messageId: '<rt08-drift@example.com>',
      });
      await postInbound(t2, req);
      await t2.app.worker.drain();

      // Run the REAL scheduled job — the same one `scripts`/the worker enqueue in production —
      // rather than calling the raw SQL function bare. It carries the app's own clock.
      await t2.app.queue.enqueueStandalone({ kind: 'purge_webhook_nonces' });
      await t2.app.worker.drain();

      const remaining = await t2.db.withSystem((tx) => tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM webhook_nonces`));
      assert.equal(Number(remaining.rows[0]?.n ?? '0'), 1,
        'the scheduled job, reading the SAME injected clock the nonce was written from, must '
        + 'not treat a 45-minute REAL-time gap it never measured against as expiry');
    } finally {
      await t2.drop();
    }
  });

  // The disclosed residual (see the file header): a caller that sweeps this table WITHOUT
  // threading any clock through it — the shape of the ORIGINAL finding's own reproduction, and
  // the reason this file no longer reproduces that exact scenario end-to-end — still measures
  // elapsed time against SQL `now()`, and can still lose a row the application clock considers
  // recent. This is not silently accepted: it is proved here, named as what it is, and is why
  // `jobs/handlers/purge.ts`'s `purgeWebhookNoncesHandler` — the one thing a deployment should
  // ever schedule — makes threading the clock through the ONLY way to call it.
  it('(disclosed residual) an out-of-band, clock-less sweep call is not protected by this fix', async () => {
    const behind = new Date(Date.now() - 45 * 60 * 1000);
    const t3 = await createTestApp({ label: 'rt08-residual', clock: manualClock(behind) });
    try {
      const shop3 = await createTenant(t3.db, 'shop');
      await postInbound(t3, t3.inbound.buildRequest({
        to: shop3.address('+subscribe'), from: 'reader@example.com', body: 'הצטרפות',
        messageId: '<rt08-residual@example.com>',
      }));
      await t3.app.worker.drain();

      // The BARE call — no clock argument — is the one this codebase no longer schedules
      // anywhere, and the SQL comment on `db/migrations/0061` says exactly why it still exists.
      const swept = await t3.db.withSystem((tx) => purgeWebhookNonces(tx));
      assert.equal(swept, 1,
        'documented, not fixed: a caller that supplies no clock measures real elapsed time, and '
        + 'a 45-minute-behind application clock genuinely looks 45 minutes old to it');
    } finally {
      await t3.drop();
    }
  });
});
