/**
 * AC-S2 / D6 / nice-to-have 4b (`docs/review/26-code-review-2.md`) — two concurrent UNREADABLE
 * replies for the same PENDING subscriber must produce exactly one
 * `subscribe.clarification_sent` audit row and one clarification mail, never two.
 *
 * Same shape as `AC-S2.confirm-concurrency.test.ts` (code review M3), same reason a race through
 * `deliverInbound` + `drain()` cannot reproduce this (the worker's own claim loop is sequential,
 * `jobs/worker.ts`: "Sequential on purpose") — two genuinely concurrent `handleConfirm` calls,
 * each inside its own `db.withTenant` transaction, exactly how `domain/inbound/pipeline.ts`
 * itself invokes it. Before migration 0150's fix, `sendClarificationOnce` decided "already sent"
 * by COUNTING `audit_log` rows first and writing second — a genuine TOCTOU: both transactions can
 * read `countAudit(...) === 0` before either's `audit()` write commits, so BOTH write a
 * `subscribe.clarification_sent` row. The fix replaces that with an
 * `INSERT ... ON CONFLICT DO NOTHING` into `subscribe_clarification_sent`, whose ROWCOUNT is the
 * one true "did I win" signal — exactly the `WHERE state='pending'` rowcount-guard shape
 * `confirmRecord`/`unsubscribe.ts` already use, applied here too.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';
import { handleConfirm } from '../../src/domain/subscribe/confirm.ts';
import { findTenantById } from '../../src/domain/tenant/resolveAddress.ts';

describe('AC-S2 / D6 / nice-to-have 4b: two concurrent unreadable replies race safely', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acs2clarrace' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('exactly one clarification_sent audit row and one clarification mail, however the race resolves', async () => {
    const email = 'clarrace@example.com';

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

    // TWO WORKERS, SAME UNREADABLE REPLY, SAME INSTANT: both `handleConfirm` calls start from an
    // identical view of the world (subscriber PENDING, no clarification sent yet) and race for
    // the SAME `subscribe_clarification_sent` row. Distinct `inboundMessageId`s model two
    // distinct inbound deliveries (a genuine resend, or two ambiguous replies arriving close
    // together), the exact scenario the review names.
    const runConfirm = () => t.db.withTenant(shop.id, (tx) => handleConfirm(tx, t.app.queue, {
      tenant, token, fromAddress: email, rawText: 'מה זה?', dmarc: 'pass',
      inboundMessageId: null, at: t.clock.now(), consentRetentionYears: 7,
    }));

    const outcomes = await Promise.all([runConfirm(), runConfirm()]);

    // Exactly one of the two must have actually won the insert; the other took the suppressed
    // no-op path. Without the fix, BOTH report 'clarification_queued'.
    const queued = outcomes.filter((o) => o.kind === 'clarification_queued');
    const suppressed = outcomes.filter((o) => o.kind === 'clarification_suppressed');
    assert.equal(queued.length, 1, `expected exactly one winner, got: ${JSON.stringify(outcomes)}`);
    assert.equal(suppressed.length, 1, `expected exactly one loser, got: ${JSON.stringify(outcomes)}`);

    await t.app.worker.drain();

    const after = (await subscribers(t.db, shop.id)).find((s) => s.email === email);
    assert.equal(after?.status, 'PENDING', 'ambiguity never activates anyone, race or not');

    const mail = t.outbound.to(email);
    assert.equal(mail.length, 1,
      `expected exactly one clarification mail; the bug sends a second one from the loser. Got: ${mail.length}`);

    const rows = await auditRows(t.db, shop.id);
    const sent = rows.filter((r) => r.action === 'subscribe.clarification_sent');
    const suppressedRows = rows.filter((r) => r.action === 'subscribe.clarification_suppressed');
    assert.equal(sent.length, 1,
      'exactly one subscribe.clarification_sent audit row — the loser must not write a duplicate (the pre-0150 bug)');
    assert.equal(suppressedRows.length, 1, 'the loser\'s outcome must itself be recorded, not merely absent');

    // Migration 0150's own marker table: exactly one row, ever, for this subscriber — the
    // PRIMARY KEY (tenant_id, subscriber_id) is what actually decided the race above.
    const markerCount = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM subscribe_clarification_sent`)).rows[0]!.n);
    assert.equal(markerCount, '1', 'exactly one subscribe_clarification_sent row, never two');
  });
});
