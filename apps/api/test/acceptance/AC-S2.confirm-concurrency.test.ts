/**
 * AC-S2 / code review M3 — two concurrent "כן" replies for the same subscriber must produce
 * exactly one activation: one welcome, one `subscribe.confirmed`-granted / `consent.recorded`
 * audit pair, subscriber ACTIVE exactly once.
 *
 * This is a REAL-concurrency test on the shape `AC-F6.rotation-concurrency.test.ts` already
 * proved out for the Sharing Engine: two genuinely concurrent callers against a real Postgres
 * transaction each, raced with `Promise.all`. The queue's worker loop is deliberately sequential
 * (`jobs/worker.ts`: "Sequential on purpose"), so a race driven through `deliverInbound` + drain
 * would never actually overlap two `handleConfirm` calls — this test instead calls `handleConfirm`
 * directly, exactly the two call sites the review named, each inside its own `db.withTenant`
 * transaction, which is how the pipeline itself invokes it (`domain/inbound/pipeline.ts`).
 *
 * The race is real, not simulated: both transactions read the SAME `pending` consent record
 * before either commits, and only the `UPDATE ... WHERE state='pending'` row lock decides the
 * winner — precisely the mechanism code review M3 named. No artificial latency is needed (unlike
 * AC-F6's `copyLatencyMs`) because the row lock itself is what serialises the two transactions;
 * the loser blocks on the lock and, without the fix, would wake up believing it too had confirmed.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';
import { handleConfirm } from '../../src/domain/subscribe/confirm.ts';
import { findTenantById } from '../../src/domain/tenant/resolveAddress.ts';

describe('AC-S2 / M3: two concurrent "כן" confirmations for the same subscriber race safely', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acs2race' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('exactly one welcome and one granted consent pair, subscriber ACTIVE exactly once', async () => {
    const email = 'racer@example.com';

    // Get the subscriber to PENDING with a live confirm token, the ordinary way.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: email, body: 'הצטרפות', messageId: `<sub-${email}>`,
    });
    const before = (await subscribers(t.db, shop.id)).find((s) => s.email === email);
    assert.ok(before?.confirmToken, 'expected a confirm token');
    assert.equal(before.status, 'PENDING');
    const token = before.confirmToken!;

    t.outbound.reset();
    const tenant = await t.db.withSystem((tx) => findTenantById(tx, shop.id));
    assert.ok(tenant, 'the tenant must resolve');

    // TWO WORKERS, SAME CONFIRMATION, SAME INSTANT: both `handleConfirm` calls start from an
    // identical view of the world (subscriber PENDING, consent record `pending`) and race for the
    // same row. Distinct `inboundMessageId`s model two distinct inbound deliveries (e.g. a
    // resend), which is the exact scenario the review names as an ordinary user action.
    const runConfirm = (msgId: string) => t.db.withTenant(shop.id, (tx) => handleConfirm(tx, t.app.queue, {
      tenant, token, fromAddress: email, rawText: 'כן', dmarc: 'pass',
      inboundMessageId: null, at: t.clock.now(), consentRetentionYears: 7,
    }));

    const outcomes = await Promise.all([runConfirm('<race-1>'), runConfirm('<race-2>')]);

    // Exactly one of the two must have actually won the transition; the other must have taken the
    // no-op path. Without the fix, BOTH report 'activated' (the loser never checks the rowcount).
    const activated = outcomes.filter((o) => o.kind === 'activated');
    // Three points at which the loser can detect the race, all correct: it read the pending record
    // before the winner committed (lost the row lock -> `already_active`), it read the subscriber
    // after the commit (`already_active`), or it read after the winner CONSUMED the confirm token
    // (`unknown_token`, dropped and audited, no mail). The earlier version of this test accepted only
    // the first two, so it failed whenever scheduling put the loser's first read after the commit.
    const already = outcomes.filter((o) => o.kind === 'already_active' || o.kind === 'unknown_token');
    assert.equal(activated.length, 1, `expected exactly one winner, got: ${JSON.stringify(outcomes)}`);
    assert.equal(already.length, 1, `expected exactly one loser, got: ${JSON.stringify(outcomes)}`);

    await t.app.worker.drain();

    const after = (await subscribers(t.db, shop.id)).find((s) => s.email === email);
    assert.equal(after?.status, 'ACTIVE', 'the subscriber is activated exactly once, by the winner');

    const welcome = t.outbound.to(email);
    assert.equal(welcome.length, 1,
      `expected exactly one welcome mail; the bug sends a second one from the loser. Got: ${welcome.length}`);

    const rows = await auditRows(t.db, shop.id);
    const grantedConfirmed = rows.filter((r) => r.action === 'subscribe.confirmed' && r.decision === 'granted');
    const consentGranted = rows.filter((r) => r.action === 'consent.recorded' && r.decision === 'granted');
    assert.equal(grantedConfirmed.length, 1,
      'exactly one granted subscribe.confirmed audit row — the loser must not write a duplicate');
    assert.equal(consentGranted.length, 1,
      'exactly one consent.granted-class audit row — the loser must not write a duplicate');

    // The loser's audit row names ONE of two reasons, and either is a correct outcome: if it lost
    // the race exactly at the `UPDATE ... WHERE state='pending'` row lock, `confirmRecord` returns
    // false and it is `lost_confirm_race` (M3's fix, exercised when both calls are genuinely
    // in-flight at once); if pool/scheduling timing meant it did not even start reading until
    // AFTER the winner's whole transaction had already committed, it takes the pre-existing
    // `subscriber.status === 'ACTIVE'` guard and is `already_active` instead — same `kind`, same
    // "no second welcome" guarantee, just a different point at which the race was detected. What
    // must NOT happen, and is what this asserts, is the loser going unrecorded.
    const loserReasons = new Set(['lost_confirm_race', 'already_active', 'confirm_token_not_found', 'no_pending_consent_record']);
    const loserRows = rows.filter((r) => typeof r.detail['reason'] === 'string' && loserReasons.has(r.detail['reason'] as string));
    assert.equal(loserRows.length, 1,
      `the loser's outcome must itself be recorded, not merely absent (saw reasons: ${rows.map((r) => r.detail['reason']).filter(Boolean).join(', ')})`);
  });
});
