/**
 * RT-08 (AI Red Team, Step 4 gate) — **the webhook signature authenticates a triple, not a
 * message; the nonce is the only thing binding the two, and it expires on a different clock.**
 *
 * Mailgun's scheme signs `timestamp + token` and nothing else, so a valid
 * `(timestamp, token, signature)` triple authenticates ANY body for the 300 seconds
 * `maxSkewSeconds` allows. Two controls close that, and they are measured against two different
 * clocks:
 *
 *   - freshness — `|clock.epochMs()/1000 - timestamp| <= 300`, on the INJECTED application clock;
 *   - the nonce — `webhook_nonces.seen_at` is written from the injected clock and deleted by
 *     `purge_expired_webhook_nonces()`, whose predicate is `seen_at < now() - interval '600
 *     seconds'` — SQL `now()`, the DATABASE clock.
 *
 * `docs/lessons.md` already carries this exact defect class from Phase 7: "any column that is
 * later COMPARED against an injected-clock window is written from that same clock … mixing
 * `now()` and an injected clock in one comparison is a silent no-op, not a visible failure."
 * Here the mixture is inverted but the consequence is worse than a no-op: the two windows are
 * sized to abut EXACTLY (600 = 2 x 300, with the triple's validity ending at ts+300 = seen+600),
 * so there is no margin at all. Any skew in which the database clock leads the application clock
 * deletes the nonce while the triple is still fresh, and the replay protection is simply gone.
 *
 * The test drives the two clocks apart deliberately, which is the honest way to show the
 * property: the exploit is not "the attacker moves a clock", it is "nothing in the design keeps
 * these two clocks together, and the margin between them is zero". What the attacker needs on top
 * is one observed triple — a proxy log, a mirrored request, an error report with the form fields.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { postInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { purgeWebhookNonces } from '../../src/domain/subscribe/purge.ts';
import { manualClock } from '../../src/lib/clock.ts';
import type { RawRequest } from '../../src/ports/types.ts';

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

describe('RT-08: one observed signature triple authenticates any body once the nonce is gone', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // The application clock lags the database clock by more than the nonce's 600-second life.
    // Nothing in the design forbids this: `seen_at` is written from one and swept by the other.
    const behind = new Date(Date.now() - 45 * 60 * 1000);
    t = await createTestApp({ label: 'rt08', clock: manualClock(behind) });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('a replayed triple carrying a DIFFERENT message must still be refused', async () => {
    const genuine = t.inbound.buildRequest({
      to: shop.address('+subscribe'), from: 'reader@example.com', body: 'הצטרפות',
      messageId: '<rt08-genuine@example.com>',
    });
    const first = await postInbound(t, genuine);
    assert.equal(first.statusCode, 200, 'the genuine delivery is accepted');
    await t.app.worker.drain();

    // The scheduled retention sweep runs. It compares a column written from the app clock against
    // the DATABASE's `now()`.
    const purged = await t.db.withSystem((tx) => purgeWebhookNonces(tx));
    assert.equal(purged, 1,
      'precondition: the sweep deleted a nonce whose signature triple is still inside its '
      + '300-second freshness window — the two windows are measured on different clocks');

    // The attacker re-uses the observed triple to inject a message of their own choosing.
    const forged = withTriple(
      t.inbound.buildRequest({
        to: shop.address('+subscribe'), from: 'never-asked@example.com', body: 'הצטרפות',
        messageId: '<rt08-forged@attacker.example>',
      }),
      genuine);

    const second = await postInbound(t, forged);
    await t.app.worker.drain();

    assert.equal((await subscribers(t.db, shop.id)).some((s) => s.email === 'never-asked@example.com'), false,
      'the forged message must produce no subscriber');
    assert.equal(second.statusCode, 401,
      'and a triple that has already been spent must never authenticate a second, different body');
  });
});
