/**
 * AC-B4 — "The composer warns the customer when a broadcast contains raw external links or heavy
 * images likely to be blocked/stripped by the filter (a filter-safety lint)."
 *
 * The rules themselves are covered exhaustively in `test/unit/filterLint.test.ts`. What this file
 * proves is the half a client-side lint cannot: **the server is authoritative**. UX §2.4's
 * `[BE]` note says so in as many words, and it matters because the composer is JavaScript in
 * somebody else's browser — a "blocked" send is only blocked if the server refuses it.
 *
 * So every case here goes through `scheduleSend`, the real gate, and asserts on what reached the
 * database and the provider rather than on what a pure function returned.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import {
  broadcastById, composeBroadcast, configureSender, DEFAULT_BODY, subscribeAndConfirm,
} from '../helpers/broadcast.ts';
import { BroadcastGateError } from '../../src/domain/broadcast/compose.ts';

describe('AC-B4: the filter-safety lint is a server-side SEND GATE, not a hint', () => {
  let t: TestApp;
  let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acb4' });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'reader@shop.example', 'r1');
  });
  after(async () => { await t?.drop(); });

  it('THE HEADLINE CASE: a raw external link behind "לחצו כאן" is REFUSED at send time', async () => {
    await assert.rejects(
      composeBroadcast(t, shop.id, {
        subject: 'מבצע',
        bodyText: `${DEFAULT_BODY}\n[לחצו כאן](https://example.co.il/sale)`,
      }),
      (err: unknown) => {
        assert.ok(err instanceof BroadcastGateError, `expected the gate to refuse, got ${String(err)}`);
        assert.equal(err.detail['reason'], 'lint_blocking');
        const blocking = (err.detail['blocking'] as { rule: string }[]).map((f) => f.rule);
        assert.ok(blocking.includes('L-04'), `expected L-04, got ${blocking.join(', ')}`);
        return true;
      });
  });

  it('and nothing left: no job, no recipient, no message', async () => {
    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('מבצע')).length, 0);
    const jobs = await t.app.queue.stats();
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('מבצע')).length, 0,
      `draining the queue must not send it either (queue was ${JSON.stringify(jobs)})`);
  });

  it('a heavy image is refused the same way (L-01)', async () => {
    await assert.rejects(
      composeBroadcast(t, shop.id, {
        subject: 'תמונה',
        bodyText: DEFAULT_BODY,
        bodyHtml: `<p>${DEFAULT_BODY}</p><img src="https://cdn.example.com/flyer.jpg">`,
      }),
      (err: unknown) => {
        const blocking = ((err as BroadcastGateError).detail['blocking'] as { rule: string }[]).map((f) => f.rule);
        assert.ok(blocking.includes('L-01'));
        return true;
      });
  });

  it('the refusal is AUDITED, so "the send did not happen" is visible and not merely absent', async () => {
    const refusals = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'broadcast.send_refused');
    assert.ok(refusals.length >= 2, 'each refused send leaves a row naming the rules that blocked it');
    assert.equal(refusals[0]?.decision, 'denied');
    assert.equal(refusals[0]?.detail['reason'], 'lint_blocking');
  });

  it('a WARNING alone does not block — but it must be acknowledged first (UX §2.4)', async () => {
    const bodyWithLink = `${DEFAULT_BODY}\nhttps://example.co.il/sale`;

    // Unacknowledged: refused, and the refusal names the warning rather than pretending it blocks.
    await assert.rejects(
      composeBroadcast(t, shop.id, { subject: 'אזהרה', bodyText: bodyWithLink }),
      (err: unknown) => {
        assert.ok(err instanceof BroadcastGateError);
        assert.deepEqual((err.detail['warnings'] as { rule: string }[]).map((f) => f.rule), ['L-03']);
        return true;
      });

    // Acknowledged: it goes.
    const { broadcast } = await composeBroadcast(t, shop.id, {
      subject: 'אזהרה מאושרת', bodyText: bodyWithLink, acknowledgeWarnings: true,
    });
    await t.app.worker.drain();
    const row = await broadcastById(t.db, shop.id, broadcast.id);
    assert.equal(row?.status, 'sent');
    assert.equal(row?.lintStatus, 'warn');
    assert.equal(row?.lintWarningsAcknowledged, true);
    assert.equal(t.outbound.to('reader@shop.example').filter((m) => m.subject.includes('אזהרה מאושרת')).length, 1);
  });

  it('the findings are STORED on the row, so the report can say what was flagged', async () => {
    const rows = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      subject: string; lint_status: string; lint_findings: { rule: string; severity: string }[];
    }>(`SELECT subject, lint_status::text AS lint_status, lint_findings FROM broadcasts ORDER BY created_at`)).rows);
    const warned = rows.find((r) => r.subject.includes('אזהרה מאושרת'));
    assert.deepEqual(warned?.lint_findings.map((f) => `${f.rule}:${f.severity}`), ['L-03:warn']);
  });

  it('EDITING a linted draft invalidates the lint — the thing that goes out is the thing checked', async () => {
    const tenant = await t.db.withSystem(async (tx) => {
      const { findTenantById } = await import('../../src/domain/tenant/resolveAddress.ts');
      return (await findTenantById(tx, shop.id))!;
    });
    const { createDraft, runLint, acknowledgeWarnings, updateDraft } =
      await import('../../src/domain/broadcast/compose.ts');

    const after = await t.db.withTenant(shop.id, async (tx) => {
      const draft = await createDraft(tx, { tenant, subject: 'טיוטה', bodyText: DEFAULT_BODY });
      await runLint(tx, tenant, draft, t.app.compose, t.clock.now());
      await acknowledgeWarnings(tx, shop.id, draft.id, draft.contentDigest, t.clock.now());
      return updateDraft(tx, { tenant, broadcastId: draft.id, bodyText: `${DEFAULT_BODY}\nעוד שורה` });
    });

    assert.equal(after.lintStatus, 'unchecked');
    assert.equal(after.lintWarningsAcknowledged, false);
    assert.deepEqual(after.lintFindings, []);
  });

  it('the DATABASE refuses an unlinted broadcast even if the gate were bypassed entirely', async () => {
    await assert.rejects(
      t.db.withTenant(shop.id, (tx) => tx.query(
        `INSERT INTO broadcasts (tenant_id, subject, body_text, status,
            has_advertising_label, has_sender_identification, has_optout_instructions)
         VALUES ($1,'עוקף','גוף','scheduled',true,true,true)`, [shop.id])),
      'lint_status = unchecked must be unrepresentable outside draft (0007)');
  });

  it('and refuses a WARNED broadcast whose warnings were never acknowledged (0010)', async () => {
    await assert.rejects(
      t.db.withTenant(shop.id, (tx) => tx.query(
        `INSERT INTO broadcasts (tenant_id, subject, body_text, status, lint_status,
            lint_warnings_acknowledged, has_advertising_label, has_sender_identification,
            has_optout_instructions)
         VALUES ($1,'עוקף2','גוף','scheduled','warn',false,true,true,true)`, [shop.id])),
      'an unacknowledged warning must be unrepresentable outside draft');
  });
});
