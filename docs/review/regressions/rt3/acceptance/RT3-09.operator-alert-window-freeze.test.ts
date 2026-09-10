/**
 * RT3-09 (AI Red Team, pass 3) — the operator-alerting surface: one real weakness, two blocked
 * attacks, one contract gap.
 *
 * (a) **THE ALERT'S CONTENT IS FROZEN AT ITS LEAST ALARMING VALUE, BY THE ATTACKER.**
 *     `domain/alerts/alerts.ts` dedupes on `window-alert:<class>:<tenant|platform>:<floor(at/
 *     windowSeconds)>`, a `window-` key that migration 0100 claims FOREVER. That correctly gives
 *     "one alert per class per window, never a storm". What it also gives is: the FIRST crossing
 *     in the window wins, and its `detail` — `hourlyCount`, the number the operator will triage
 *     on — is a snapshot of that first crossing. An attacker who trips the threshold at the top
 *     of the hour with exactly `ALERT_QUARANTINE_RATE_THRESHOLD` messages spends the window's
 *     one alert on a benign-looking number, then floods for the remaining 59 minutes with no
 *     further signal and no correction to the number already sent. The operator's page says
 *     "21 this hour" for an hour in which 20,000 arrived.
 *     This is not "one alert per window" working as designed — the design intends the operator
 *     to be told a condition exists; what it actually tells them is *how bad it was at the
 *     cheapest moment the attacker could choose*.
 *
 * (b) BLOCKED — log/mail injection. `renderOperatorAlert`'s mail SUBJECT is
 *     `[Swenlly alert] <class>` over a closed union, so no attacker string reaches a header at
 *     all; every `detail` value goes through `JSON.stringify` (newlines become `\n` literals)
 *     and then `wrap72`, which hard-splits an unbreakable token rather than emitting an
 *     over-72-column line that `assertTemplateRules` would refuse. Case (b) pins both.
 *
 * (c) CONTRACT GAP — `signWebhookBody` is `HMAC(secret, body)` and the POST carries no signed
 *     timestamp or nonce header. The platform's OWN inbound webhook contract (§6.1) binds
 *     timestamp + token + body and claims each nonce once; the outbound alert webhook binds
 *     none of that. A captured request replays forever and verifies. `occurredAt` inside the
 *     signed body is the only freshness signal, and nothing tells a receiver to check it.
 *     LOW severity (the receiver is the operator's own endpoint and the content is not secret),
 *     but it is a weaker contract than this codebase already knows how to write.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { renderOperatorAlert } from '../../src/jobs/handlers/sendOperatorAlert.ts';
import { signWebhookBody } from '../../src/jobs/handlers/postOperatorWebhook.ts';

const THRESHOLD = 2;
const OPERATOR = 'ops@swenlly.example';

describe('RT3-09: operator alerting', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({
      label: 'rt3-09-alerts',
      env: {
        ALERT_QUARANTINE_RATE_THRESHOLD: String(THRESHOLD),
        ALERT_WINDOW_SECONDS: '3600',
        OPERATOR_ALERT_EMAIL: OPERATOR,
      },
    });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('(a) VULNERABLE: the attacker chooses the number the operator is paged with', async () => {
    const spoof = (i: number) => deliverInbound(t, {
      to: shop.address('+subscribe'), from: `burner-${i}@throwaway.example`, body: 'הצטרפות',
      messageId: `<rt3-09-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
    });

    // Step 1: trip the threshold with the cheapest possible crossing.
    for (let i = 0; i < THRESHOLD; i++) await spoof(i);
    const firstAlerts = t.outbound.sent.filter((m) => m.to === OPERATOR);
    assert.equal(firstAlerts.length, 1, 'the operator is alerted once, correctly');
    const paged = firstAlerts[0]!.textBody;
    assert.match(paged, /hourlyCount: 2/, 'and the page reports 2 quarantines this hour');

    // Step 2: the rest of the hour.
    for (let i = 10; i < 40; i++) await spoof(i);

    const allAlerts = t.outbound.sent.filter((m) => m.to === OPERATOR);
    assert.equal(allAlerts.length, 1,
      'VULNERABLE: 30 more quarantines in the same window produce no further signal at all');
    assert.match(allAlerts[0]!.textBody, /hourlyCount: 2/,
      'FIX CONTRACT: and the one page the operator got still says 2 — the number is never '
      + 'corrected, escalated, or re-sent. The window\'s alert was spent on the attacker\'s terms.');

    // The DATA is there; only the signal is not. An escalating alert (or a `detail` recomputed
    // at send time) is the fix, not a smaller window.
    const rows = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM inbound_quarantine WHERE tenant_id = $1`, [shop.id])).rows[0]!);
    assert.ok(Number(rows.n) >= 32, 'every quarantine IS recorded (RT2-07) — only the page is stale');
  });

  it('(b) BLOCKED: no attacker-controlled string can reach a mail header or break the body', () => {
    const nasty = 'x\r\nBcc: victim@elsewhere.example\r\nSubject: hijacked\r\n\r\n';
    const rendered = renderOperatorAlert({
      class: 'provider.permanent_error',
      tenantId: null,
      subject: 'zoho returned a permanent error on job kind deliver_file_request',
      detail: { message: nasty, blob: 'A'.repeat(500) },
    });

    assert.equal(rendered.subject, '[Swenlly alert] provider.permanent_error',
      'the mail SUBJECT is built from a closed union — no free text reaches a header');
    assert.ok(!rendered.textBody.includes('\r'),
      'a CR in an error message never survives into the body (JSON.stringify escapes it)');
    assert.ok(!/^Bcc:/m.test(rendered.textBody), 'and cannot forge a header-looking line');
    assert.ok(rendered.textBody.split('\n').every((l) => l.length <= 72),
      'an unbounded token is hard-split by wrap72, so the job cannot wedge on the 72-column rule (C5)');
  });

  it('(c) CONTRACT GAP: the webhook signature binds the body and nothing else', () => {
    const body = JSON.stringify({
      class: 'inbound.rate_ceiling_reached', tenantId: null, subject: 's', detail: {},
      occurredAt: '2026-09-10T08:00:00.000Z',
    });
    const first = signWebhookBody(body, 'secret');
    const replayedAnHourLater = signWebhookBody(body, 'secret');
    assert.equal(first, replayedAnHourLater,
      'FIX CONTRACT: the signature has no timestamp and no nonce, so a captured POST verifies '
      + 'forever — unlike this codebase\'s own inbound webhook contract (§6.1), which binds '
      + 'timestamp + token + body and claims the nonce once');
  });
});
