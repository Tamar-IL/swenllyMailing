/**
 * RT-03 (AI Red Team, Step 4 gate) — **anyone can make the owner's self-test say "blocked".**
 *
 * The self-test (L2) is, in the design document's own words, "the highest-leverage thing in the
 * whole design"; it is how the owner learns to trust the automation. `readSelfTest` narrates it
 * from `inbound_messages WHERE from_address = <owner> AND received_at >= armed - 2min`, ordered
 * ASC and capped at 20 rows, and sets `status = 'blocked'` if ANY of those rows failed the auth
 * gate.
 *
 * `inbound_messages.from_address` is the CLAIMED From, written at webhook time — before the auth
 * gate has run and regardless of its verdict. And the inbound rate gate sits BEHIND the auth gate
 * (pipeline stages ② then ③), so a message that fails DMARC is never counted against any limit:
 * spoofing the owner's own address is both free and unmetered.
 *
 * An attacker who knows the owner's address and the tenant slug — both are printed on the
 * dashboard and embedded in every address the product publishes — can therefore:
 *
 *   1. paint the owner's trust-building screen with "we could not verify your identity", and
 *   2. push the owner's REAL message out of the 20-row window entirely, so the run they are
 *      watching never narrates at all.
 *
 * Neither costs the attacker a valid signature, a token, or a DMARC pass. The quarantine is
 * correct; using an unauthenticated row to drive an owner-facing verdict is not.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import type { SelfTestState } from '../../src/domain/dashboard/selfTest.ts';

/** One more than `readSelfTest`'s `LIMIT 20`, so the genuine message falls off the end. */
const FLOOD = 21;

describe('RT-03: the owner\'s self-test can be poisoned by unauthenticated spoofed mail', () => {
  let t: TestApp; let shop: TestTenant; let session: Session; let clock: ManualClock;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // A driven clock, so `received_at` is distinct per message and the ASC/LIMIT 20 window is a
    // fact rather than a tie-break: without it every message shares one second and the order is
    // whatever the planner returns.
    clock = manualClock('2026-09-08T09:00:00.000Z');
    t = await createTestApp({ label: 'rt03', clock });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('a stranger\'s spoofed mail must not decide what the owner\'s self-test reports', async () => {
    // The owner arms the card and starts watching.
    const armed = await api<SelfTestState>(t, session, 'POST', '/api/self-test');
    assert.equal(armed.status, 200);
    assert.equal(armed.body.status, 'waiting');

    // The attacker forges the owner's From. Nothing here authenticates: no DMARC, no token, no
    // relationship with the tenant at all.
    for (let i = 0; i < FLOOD; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: shop.ownerEmail, body: 'הצטרפות',
        messageId: `<rt03-spoof-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
      await clock.advance(1000);
    }

    // …and now the owner sends the real message the screen told them to send.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: shop.ownerEmail, body: 'הצטרפות',
      messageId: '<rt03-genuine@owner.example>',
    });

    const view = await api<SelfTestState>(t, session, 'GET', '/api/self-test');
    assert.equal(view.status, 200);

    // Two separate failures, asserted in the order the owner would notice them.
    const verified = view.body.lines.filter((l) => l.step === 'verified');
    assert.ok(verified.length > 0,
      `the owner's own genuine message must appear in the narration it was sent for, but the `
      + `${FLOOD}-row spoof flood filled the LIMIT 20 window: ${view.body.lines.length} lines, `
      + `all of them '${[...new Set(view.body.lines.map((l) => l.step))].join(',')}'`);

    assert.notEqual(view.body.status, 'blocked',
      'a spoofed message the platform correctly refused must not report the OWNER as unverifiable');

    // Extra negative case, beyond the red team's own suite (trust-safety-engineer, RT-03): the
    // flood must not be swallowed silently either — an owner being impersonated should still be
    // told, just never by unauthenticated ROWS that can outnumber or displace the real ones.
    assert.equal(view.body.unverifiedAttempts, FLOOD,
      'the spoof flood must be visible as a bounded COUNT, not as narration rows');
    assert.ok(view.body.lines.every((l) => l.step !== 'blocked'),
      'no unauthenticated row may appear in the narration at all, not even one');
  });
});
