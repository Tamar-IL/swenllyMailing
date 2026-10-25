/**
 * apps/api/test/integration/b4-already-active-ack.test.ts — decision B4
 * (`docs/design/13-orchestrator-decisions.md`, Round 3).
 *
 * "A subscribe request from an already-ACTIVE address currently sends nothing." B4's fix: send a
 * short acknowledgement, as a direct reply to that DMARC-verified request — the same class as the
 * confirmation mail, not marketing — bounded by the same rate gate every other reply goes through
 * (the gate runs upstream of classification, so anything reaching `handleSubscribe` has already
 * passed it; there is no second gate to add here).
 *
 * What this file proves, one case per assertion the decision record makes:
 *   - exactly one acknowledgement is sent, not zero (the bug) and not a repeat "welcome";
 *   - the subscriber stays ACTIVE — this is not a re-confirmation flow;
 *   - the consent record is untouched — no new consent event, because none occurred;
 *   - a repeat request sends no second ack — sent ONCE, ever, the same `countAudit`-over-the-
 *     append-only-log rule D6's `sendClarificationOnce` uses (`domain/subscribe/confirm.ts`),
 *     because a queue idempotency key alone only dedupes a still-queued/running job and cannot
 *     stop a second, fully-processed-later request from re-sending.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { makeSubscriber } from '../helpers/files.ts';
import { auditActions, consentRecords, subscribers } from '../helpers/assertAudit.ts';

describe('B4: an already-ACTIVE address gets a short acknowledgement, not silence', () => {
  let t: TestApp; let shop: TestTenant;
  const EMAIL = 'regular@example.com';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'b4ack' });
    shop = await createTenant(t.db, 'shop');
    await makeSubscriber(t.db, shop.id, EMAIL);
  });
  after(async () => { await t?.drop(); });

  it('an ACTIVE subscriber emailing to join again gets exactly one acknowledgement', async () => {
    const before = await consentRecords(t.db, shop.id);
    assert.equal(before.length, 1, 'the fixture seeded one confirmed consent record');

    await deliverInbound(t, { to: shop.address('+subscribe'), from: EMAIL, body: 'הצטרפות' });

    const mail = t.outbound.to(EMAIL);
    assert.equal(mail.length, 1, 'exactly one message — not the silence B4 replaces, not a second welcome');
    assert.equal(mail[0]?.subject, `כבר רשומים לרשימת התפוצה של ${shop.displayName}`);
    assert.doesNotMatch(mail[0]?.textBody ?? '', /https?:\/\//, 'decision A9: no link, ever');
  });

  it('the acknowledgement replies to a bare tenant address, not the owner\'s mailbox', async () => {
    const mail = t.outbound.to(EMAIL)[0];
    assert.equal(mail?.replyTo, `cust-shop@${t.config.platformMailDomain}`);
  });

  it('the subscriber stays ACTIVE — this is not a re-confirmation', async () => {
    const rows = await subscribers(t.db, shop.id);
    const row = rows.find((s) => s.email === EMAIL);
    assert.equal(row?.status, 'ACTIVE');
  });

  it('no consent record is altered — no new consent event occurred', async () => {
    const after = await consentRecords(t.db, shop.id);
    assert.equal(after.length, 1, 'still exactly one consent record: no new one was written');
    assert.equal(after[0]?.state, 'confirmed');
    assert.equal(after[0]?.requestRawText, 'הצטרפות', 'the ORIGINAL request text, untouched');
    assert.equal(after[0]?.confirmationRawText, 'כן', 'the ORIGINAL confirmation text, untouched');
  });

  it('both the decision and the reply are on the record', async () => {
    const actions = await auditActions(t.db, shop.id);
    assert.ok(actions.includes('subscribe.already_active'));
    assert.ok(actions.includes('subscribe.already_active_ack_sent'));
    assert.ok(actions.includes('mail.sent'));
  });

  it('a repeat request sends no second acknowledgement — sent ONCE, the same rule D6 uses', async () => {
    const countBefore = t.outbound.to(EMAIL).length;
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: EMAIL, body: 'הצטרפות',
      messageId: '<second-already-active-request@example.com>',
    });
    assert.equal(t.outbound.to(EMAIL).length, countBefore,
      'counted from the append-only audit log, exactly like `sendClarificationOnce` — a second, ' +
      'fully separate request must not re-send even after the first job has already completed');
  });
});
