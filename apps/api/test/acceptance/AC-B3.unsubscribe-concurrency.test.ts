/**
 * AC-B3 / code review M3's sibling finding — two concurrent unsubscribe triggers for the same
 * subscriber (e.g. a `+unsub-<token>@` reply landing at the same instant as an RFC 8058 one-click
 * POST) must never produce two acknowledgement mails: one if the mailed request won, none if the one-click did.
 *
 * Same class of bug as the confirm race (`AC-S2.confirm-concurrency.test.ts`), same fix shape: the
 * `status <> 'UNSUBSCRIBED'` guard in the UPDATE, checked by rowcount, is what actually decides
 * the race — a plain "was it already UNSUBSCRIBED" read-then-write lets both callers pass before
 * either commits. The day-scoped idempotency key on the ack enqueue (`unsub-ack:<id>:<date>`) does
 * NOT protect against this: it only dedupes a re-enqueue while the FIRST job is still
 * queued/running, and by the time the loser reaches the enqueue the winner's ack job has typically
 * already completed.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { subscribeAndConfirm, tenantRow } from '../helpers/broadcast.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';
import { handleUnsubscribe } from '../../src/domain/subscribe/unsubscribe.ts';

describe('AC-B3 / M3 sibling: two concurrent unsubscribe triggers for the same subscriber race safely', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acb3race' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('at most one unsubscribe-ack, and the subscriber is UNSUBSCRIBED exactly once', async () => {
    const email = 'racer@shop.example';
    const subscriberId = await subscribeAndConfirm(t, shop, email, 'racer');
    const token = (await subscribers(t.db, shop.id)).find((s) => s.email === email)!.unsubscribeToken;

    t.outbound.reset();
    const tenant = await tenantRow(t.db, shop.id);

    // Two workers: one via the `+unsub-<token>@` reply shape, one via the RFC 8058 one-click
    // shape — the exact pairing the review names — both against the same live PENDING-to-remove
    // subscriber, racing on the same row.
    const runUnsub = (source: 'address' | 'one_click') => t.db.withTenant(shop.id, (tx) => handleUnsubscribe(
      tx, t.app.queue,
      { tenant, token, fromAddress: email, dmarc: 'pass', inboundMessageId: null, at: t.clock.now(), source },
    ));

    const outcomes = await Promise.all([runUnsub('address'), runUnsub('one_click')]);

    const applied = outcomes.filter((o) => o.kind === 'unsubscribed');
    const already = outcomes.filter((o) => o.kind === 'already_unsubscribed');
    assert.equal(applied.length, 1, `expected exactly one winner, got: ${JSON.stringify(outcomes)}`);
    assert.equal(already.length, 1, `expected exactly one loser, got: ${JSON.stringify(outcomes)}`);
    for (const o of outcomes) assert.equal('subscriberId' in o ? o.subscriberId : undefined, subscriberId);

    await t.app.worker.drain();

    const row = (await subscribers(t.db, shop.id)).find((s) => s.email === email);
    assert.equal(row?.status, 'UNSUBSCRIBED');

    // Either may win. A one-click POST proves no sender, so by rule (RT2-08) it is never acknowledged; the mailed request is, once.
    const acks = t.outbound.to(email);
    const expected = outcomes[0]!.kind === 'unsubscribed' ? 1 : 0;   // [0] is the mailed request
    assert.equal(acks.length, expected, `expected ${expected} unsubscribe-ack mail(s); the bug sends one from the loser too. Got: ${acks.length}`);

    const granted = (await auditRows(t.db, shop.id))
      .filter((r) => r.action === 'unsubscribe.applied' && r.decision === 'granted');
    assert.equal(granted.length, 1, 'exactly one granted unsubscribe.applied audit row');

    // Same two legitimate landing points as the confirm race (see the sibling test's comment):
    // `lost_unsubscribe_race` if the loser was genuinely in flight when it lost the row lock,
    // `already_unsubscribed` if pool/scheduling timing meant it did not even start reading until
    // after the winner's transaction had already committed. Either way the loser must be recorded.
    const loserReasons = new Set(['lost_unsubscribe_race', 'already_unsubscribed']);
    const rows = await auditRows(t.db, shop.id);
    const loserRows = rows.filter((r) => typeof r.detail['reason'] === 'string' && loserReasons.has(r.detail['reason'] as string));
    assert.equal(loserRows.length, 1,
      `the loser's outcome must itself be recorded, not merely absent (saw reasons: ${rows.map((r) => r.detail['reason']).filter(Boolean).join(', ')})`);
  });
});
