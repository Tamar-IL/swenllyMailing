/**
 * RT2-08 (AI Red Team, pass 2) — **RT-07's sender binding closed the mail door and left the HTTP
 * door open, with the same token.**
 *
 * The RT-07 fix binds `+unsub-<token>@` to the address the token belongs to, and exempts
 * `source: 'one_click'` because "that is an unauthenticated HTTP POST with no `From` to check at
 * all, a DIFFERENT, already-reasoned risk acceptance (decision E3, blast radius 'one person stops
 * receiving mail')".
 *
 * The exemption is defensible on its own terms. What it does not survive is being placed next to
 * the fix: the SAME token, held by the SAME stranger, in the SAME forwarded broadcast, produces
 * the SAME outcome — it is just typed into `POST /u/<slug>/<token>` instead of into a `To:` line.
 * Nothing about the one-click route is limited to a mail provider: it takes no session, no CSRF
 * token, no signature, no `List-Unsubscribe-Post` header check and no origin check, by design
 * (RFC 8058 §3.1). So the control RT-07 asked for is a speed bump, not a boundary, and the audit
 * trail now records `unsubscribe.token_sender_mismatch` for the attacker who tries the polite door
 * and `unsubscribe.applied` for the same attacker using the other one.
 *
 * Worse, E3's stated blast radius is incomplete in exactly the way RT-07's second half named. The
 * outcome is not only "one person stops receiving mail": the platform also SENDS that person a
 * message — `unsubscribe_ack`, "הוסרתם מרשימת התפוצה של shop publishing" — which is mail the
 * attacker caused us to put in a third party's inbox. That is the same amplification the auth gate
 * and the rate gate both refuse to perform, reached through a route neither of them guards.
 *
 * Two ways to close it without touching RFC 8058 compliance, neither of which is in the tree:
 *   - make the one-click path SILENT (no acknowledgement mail), since the recipient's provider
 *     already told them what it did, and the ack's only purpose — the "הצטרפות" re-join
 *     instruction — belongs to the path a HUMAN used; or
 *   - record the one-click unsubscribe and reconcile it, rather than treating an unauthenticated
 *     POST as equal in force to a DMARC-verified reply.
 *
 * The assertion below is deliberately narrow: the state change is E3's accepted risk, so it is not
 * asserted against. The MAIL is not, and it is.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';

const VICTIM = 'ruth@reader.co.il';

describe('RT2-08: the one-click route ignores the sender binding RT-07 added', () => {
  let t: TestApp; let shop: TestTenant; let unsubToken: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt2-08' });
    shop = await createTenant(t.db, 'shop');

    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: VICTIM, body: 'הצטרפות', messageId: '<rt2-08-a@x>',
    });
    const pending = (await subscribers(t.db, shop.id)).find((s) => s.email === VICTIM)!;
    await deliverInbound(t, {
      to: shop.address(`+confirm-${pending.confirmToken}`), from: VICTIM, body: 'כן',
      messageId: '<rt2-08-b@x>',
    });
    // The token as it sits in the victim's own mailbox, in every broadcast footer (decision F1).
    unsubToken = (await subscribers(t.db, shop.id)).find((s) => s.email === VICTIM)!.unsubscribeToken;
    t.outbound.reset();
  });
  after(async () => { await t?.drop(); });

  it('the mail path refuses the stranger — the RT-07 fix, working', async () => {
    await deliverInbound(t, {
      to: shop.address(`+unsub-${unsubToken}`), from: 'stranger@evil.example', body: '',
      messageId: '<rt2-08-mail@evil.example>',
    });
    const actions = (await auditRows(t.db, shop.id)).map((r) => r.action);
    assert.ok(actions.includes('unsubscribe.token_sender_mismatch'));
    assert.equal((await subscribers(t.db, shop.id)).find((s) => s.email === VICTIM)!.status, 'ACTIVE');
    assert.deepEqual(t.outbound.sent, [], 'and no mail to the victim');
  });

  it('the same token on the HTTP route must not make us mail a third party', async () => {
    t.outbound.reset();
    const res = await t.app.http.inject({ method: 'POST', url: `/u/${shop.slug}/${unsubToken}` });
    assert.equal(res.statusCode, 200, 'RFC 8058 compliance is not the thing under test');
    await t.app.worker.drain();

    assert.deepEqual(t.outbound.sent.map((m) => m.to), [],
      'an unauthenticated POST holding a forwarded token must not put a message in the token '
      + 'owner\'s inbox — that is the amplification every other gate in this system refuses');
  });
});
