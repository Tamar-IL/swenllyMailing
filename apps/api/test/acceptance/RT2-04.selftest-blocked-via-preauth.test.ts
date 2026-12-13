/**
 * RT2-04 (AI Red Team, pass 2) — **RT-03 is back, through the RT-04 fix, and now it also stops
 * the owner's real message from arriving.**
 *
 * RT-03 was closed inside `selfTest.ts`: the per-message narration now reads only rows that
 * PASSED the auth gate, and a spoof flood is reported as a bounded `unverifiedAttempts` count.
 * That fix is correct as far as it goes. What it does not cover is the SECOND source the same
 * function narrates from — `audit_log` — which it still filters by `actor_email` alone:
 *
 *     WHERE occurred_at >= $1 AND actor_email = $2::citext
 *       AND action IN (..., 'inbound.rate_limited', ...)          -> step 'rate_limited'
 *                                                                 -> status: 'blocked'
 *
 * The new pre-auth meter (`pipeline.ts` stage ①.5, added for RT-04) writes exactly that action
 * with `actorEmail: message.fromAddress` — the CLAIMED `From`, before any verification. So an
 * attacker who spoofs the owner's own address past `RATE_LIMIT_TENANT` puts `inbound.rate_limited`
 * rows carrying the owner's address into the audit log, and the owner's trust-building screen
 * reports `status: 'blocked'` again — the exact symptom RT-03 named, reached by a different road.
 *
 * And it is now strictly worse than RT-03 was. Because the pre-auth meter is keyed on the CLAIMED
 * sender's domain, the same flood also drops the owner's GENUINE, DMARC-passing self-test message
 * at stage ①.5 — before the auth gate, before classification, before anything. The owner is told
 * "blocked", their real message never arrives, and no line explains why.
 *
 * The rule this asserts: no unauthenticated row may decide what the self-test says, whatever
 * table it lives in. `dmarc = 'pass'` is a filter the message query has and the decision query
 * does not.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (fix round 6A, RT3-04, `docs/review/28-red-team-pass3.md`). Stage ①.5 no longer
 * writes an `inbound.rate_limited` audit row AT ALL — it counts and, past a threshold, alerts,
 * but it never drops (see `pipeline.ts` stage ①.5 and `rateGate.ts`'s `checkPreAuthRate`). So the
 * SPECIFIC exploit this file names — a claimed-From row poisoning the self-test's `actor_email`
 * filter, and the same flood dropping the owner's genuine message — is now closed at the SOURCE:
 * there is no pre-auth-stage `inbound.rate_limited` row for any query to read, and the owner's
 * genuine message is never at risk of being dropped by this stage regardless of flood size. Both
 * assertions below still hold, and are KEPT as a regression pin (not weakened, not removed):
 * `selfTest.ts`'s own `stage: 'pre_auth'` exclusion is now belt-and-suspenders rather than the
 * only thing standing between an attacker and a poisoned screen, and this file is what would
 * catch a future regression that reintroduces pre-auth drops without restoring that filter.
 * ---------------------------------------------------------------------------------------------
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { readArmedAt, readSelfTest, startSelfTest } from '../../src/domain/dashboard/selfTest.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

const TENANT_LIMIT = 5;

describe('RT2-04: an unauthenticated flood paints the owner\'s self-test "blocked"', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({
      label: 'rt2-04',
      env: {
        RATE_LIMIT_TENANT: String(TENANT_LIMIT),
        RATE_LIMIT_DOMAIN_TENANT: '1000', RATE_LIMIT_SENDER: '1000',
        RATE_LIMIT_SENDER_TENANT: '1000', RATE_LIMIT_PLATFORM: '10000',
        RATE_WINDOW_SECONDS: '3600',
      },
    });
    shop = await createTenant(t.db, 'shop');

    // The owner clicks "אני צופה עכשיו" and reaches for their phone.
    await t.db.withTenant(shop.id, (tx) => startSelfTest(tx, {
      tenantId: shop.id, actorUserId: '00000000-0000-0000-0000-000000000001',
      actorEmail: shop.ownerEmail, at: new Date(),
    }));

    // Meanwhile: spoofed mail claiming the owner's own address. The owner's address and slug are
    // printed on the dashboard and embedded in every address the product publishes.
    for (let i = 0; i <= TENANT_LIMIT; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: shop.ownerEmail, body: 'הצטרפות',
        messageId: `<rt2-04-spoof-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }

    // Now the owner actually sends their own, genuine, DMARC-passing message.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: shop.ownerEmail, body: 'הצטרפות',
      messageId: '<rt2-04-genuine@owner.example>',
    });
  });
  after(async () => { await t?.drop(); });

  it('the owner\'s own genuine message still reaches the pipeline', async () => {
    assert.equal((await subscribers(t.db, shop.id)).filter((r) => r.email === shop.ownerEmail).length, 1,
      'the self-test subscriber (is_test, D12) must be created from the owner\'s real message');
  });

  it('the screen must not say "blocked" because of rows that never authenticated', async () => {
    const view = await t.db.withTenant(shop.id, async (tx) => readSelfTest(tx, {
      tenantId: shop.id, tenantSlug: shop.slug, ownerEmail: shop.ownerEmail,
      platformMailDomain: t.config.platformMailDomain,
      armedAt: await readArmedAt(tx, shop.id), now: new Date(),
    }));

    assert.notEqual(view.status, 'blocked',
      'the highest-leverage trust mechanism in the product must not be paintable by a stranger');
    assert.deepEqual(view.lines.filter((l) => l.step === 'rate_limited'), [],
      'a rate-limit line attributed to the owner came from a CLAIMED From, not a verified one');
    assert.ok(view.unverifiedAttempts > 0,
      'the spoofing itself must still be surfaced — as the bounded count RT-03\'s fix introduced');
  });
});
