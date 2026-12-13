/**
 * RT-07 (AI Red Team, Step 4 gate) — **the unsubscribe token has no sender binding, so a stranger
 * can unsubscribe somebody else.**
 *
 * Two sibling controls in this codebase are explicit that a token is not an identity:
 *
 *   - decision B2 / `subscribe/confirm.ts`: "the confirmation must come from the subscriber's own
 *     address … a token can be forwarded or leaked";
 *   - AC-F3 / `files/request.ts`: the file goes to the verified `From`, never to the token holder.
 *
 * `subscribe/unsubscribe.ts` does not apply it. Given a `+unsub-<token>@` address it calls
 * `findSubscriberByUnsubToken` and acts on whoever the token names, with no comparison against
 * `input.fromAddress` at all. The auth gate upstream proves only that the ATTACKER is who they
 * say they are — which is exactly the property the pipeline's own comment says the keyword path
 * depends on, and which the token path then does not use.
 *
 * That token is not a secret in practice: every broadcast footer carries a pre-filled
 * `mailto: cust-<slug>+unsub-<token>@` button (decision F1), so it sits in the recipient's
 * mailbox and travels with any forward of that mail.
 *
 * The result: a DMARC-verified stranger silently takes a person off a list they asked to be on
 * (their consent record is revoked and a suppression row is written), and the platform mails that
 * person an acknowledgement they did not trigger. The failure direction is "less mail", which is
 * why E3 accepted the same shape on the HTTP one-click route — but this is the EMAIL path, it is
 * not the RFC 8058 flow, and no decision record covers it.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';
import { makeSubscriber } from '../helpers/files.ts';

const MEMBER = 'member@example.com';
const OTHER = 'other@example.com';
const STRANGER = 'stranger@evil.example';

describe('RT-07: a harvested unsubscribe token is honoured from any verified address', () => {
  let t: TestApp; let shop: TestTenant; let token: string; let otherToken: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'rt07' });
    shop = await createTenant(t.db, 'shop');
    await makeSubscriber(t.db, shop.id, MEMBER);
    await makeSubscriber(t.db, shop.id, OTHER);
    const rows = await subscribers(t.db, shop.id);
    token = rows.find((s) => s.email === MEMBER)!.unsubscribeToken;
    otherToken = rows.find((s) => s.email === OTHER)!.unsubscribeToken;
  });
  after(async () => { await t?.drop(); });

  it('a stranger holding the token must not unsubscribe the subscriber', async () => {
    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address(`+unsub-${token}`), from: STRANGER, body: '',
      messageId: '<rt07-stranger@evil.example>',
    });

    const member = (await subscribers(t.db, shop.id)).find((s) => s.email === MEMBER);
    const revoked = (await auditRows(t.db, shop.id))
      .filter((r) => r.action === 'unsubscribe.applied' && r.decision === 'granted');

    // Three consequences of one message from an address with no relationship to this subscriber.
    assert.deepEqual(t.outbound.to(MEMBER).map((m) => m.subject), [],
      'a stranger must not be able to put a message into a third party\'s inbox');
    assert.deepEqual(revoked.map((r) => r.actorEmail), [],
      'the consent record is the tenant\'s legal proof; a stranger must not be able to close it');
    assert.equal(member?.status, 'ACTIVE',
      'the same rule B2 applies to a confirmation must apply to its opposite: a token is not an identity');
  });

  it('the subscriber themselves is of course still honoured on the same address', async () => {
    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address(`+unsub-${otherToken}`), from: OTHER, body: '',
      messageId: '<rt07-other@example.com>',
    });
    const other = (await subscribers(t.db, shop.id)).find((s) => s.email === OTHER);
    assert.equal(other?.status, 'UNSUBSCRIBED',
      'the fix must not break the flow: the owner of the mailbox still unsubscribes with one blank mail');
  });

  // Extra negative case, beyond the red team's own suite (trust-safety-engineer, RT-07):
  // `classify.ts` checks the D5 unsubscribe KEYWORD before it checks the address slot, so a
  // stranger writing "הסר" to the harvested `+unsub-<token>@` address (instead of a blank body)
  // produces `source: 'keyword'` while `token` is STILL set — a second path into the same hole
  // a fix scoped only to `source === 'address'` would have missed entirely.
  it('a stranger cannot route around the fix by adding the unsubscribe KEYWORD to the token address', async () => {
    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address(`+unsub-${token}`), from: STRANGER, body: 'הסר',
      messageId: '<rt07-stranger-keyword@evil.example>',
    });
    const member = (await subscribers(t.db, shop.id)).find((s) => s.email === MEMBER);
    assert.equal(member?.status, 'ACTIVE',
      'a keyword body must not reopen the token-sender-binding hole the blank-body case closed');
    assert.deepEqual(t.outbound.to(MEMBER).map((m) => m.subject), []);
  });
});
