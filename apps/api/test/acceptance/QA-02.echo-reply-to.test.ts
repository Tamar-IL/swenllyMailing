/**
 * QA-02 — `GET /api/activity/messages/:id` (UX §2.1D's L3 "verbatim echo" disclosure) hardcodes
 * `replyTo: { kind: 'bare' }` when it re-renders a sent message
 * (`apps/api/src/http/routes/dashboard.ts`, the `/api/activity/messages/:id` handler), regardless
 * of what Reply-To the message ACTUALLY carried when it was sent.
 *
 * The module's own doc-comment promises the opposite: "What the owner sees is therefore what we
 * sent, produced the same way, and it cannot drift into a paraphrase." The `replyTo` field is
 * exactly the kind of drift that promise is meant to rule out, and it is the single most
 * consequential field on a `subscribe_confirmation` message: decision A2 exists BECAUSE that
 * message's Reply-To must be the machine `+confirm-<token>@` address (a bare reply cannot
 * activate anyone — see `docs/design/13-orchestrator-decisions.md` A2). Showing the owner the
 * WRONG Reply-To on the one screen designed to prove "the automation happened" (PRD §10 risk 3)
 * is a direct, verifiable misstatement of what the system did.
 *
 * `AC-D1.dashboard-legibility.test.ts`'s existing "L3" test types `replyTo` on the response but
 * never asserts its value — exactly the happy-path gap this file closes.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';

const READER = 'reader@example.com';

describe('QA-02: the L3 verbatim echo must show the REAL Reply-To, not a hardcoded one', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'qa02' });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);

    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: READER, body: 'הצטרפות', messageId: '<qa02-1>',
    });
  });
  after(async () => { await t?.drop(); });

  it('the confirmation mail the fake ESP actually sent used the machine +confirm- address', () => {
    const sent = t.outbound.to(READER).find((m) => m.tag?.startsWith('subscribe_confirmation'));
    assert.ok(sent, 'the confirmation must have been sent');
    assert.match(sent!.replyTo, /^cust-shop\+confirm-[a-z2-7]{26}@mg\.swenlly\.test$/,
      'decision A2: the confirmation Reply-To must be the machine confirm address');
  });

  it('the dashboard\'s verbatim echo of that SAME message must show the SAME Reply-To', async () => {
    const feed = await api<{ events: {
      type: string; actorEmail: string | null; sentMessages: { auditId: string }[];
    }[] }>(t, session, 'GET', '/api/activity');
    const requested = feed.body.events.find(
      (e) => e.type === 'subscribe.requested' && e.actorEmail?.toLowerCase() === READER);
    assert.ok(requested?.sentMessages.length, 'the confirmation must be offered as an L3 disclosure');

    const echo = await api<{ available: boolean; replyTo: string }>(
      t, session, 'GET', `/api/activity/messages/${requested!.sentMessages[0]!.auditId}`);
    assert.equal(echo.body.available, true);

    const realReplyTo = t.outbound.to(READER).find((m) => m.tag?.startsWith('subscribe_confirmation'))!.replyTo;

    assert.equal(echo.body.replyTo, realReplyTo,
      `BUG: the L3 echo hardcodes replyTo:{kind:'bare'} (dashboard.ts's ` +
      `/api/activity/messages/:id handler), so it reports "${echo.body.replyTo}" while the ` +
      `message actually sent to the recipient carried Reply-To "${realReplyTo}". A subscriber ` +
      `who follows the dashboard's own advice and re-sends "confirm" would never reach ` +
      `themselves through the address the dashboard just showed the owner.`);
  });
});
