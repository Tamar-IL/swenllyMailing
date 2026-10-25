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
 *
 * ---
 * AMENDMENT (fix round 6B, backend-engineer, `docs/review/28-red-team-pass3.md` RT3-09 /
 * `docs/design/13-orchestrator-decisions.md` Round 11): cases (a) and (c) originally asserted the
 * VULNERABLE outcomes verbatim — that was the whole point of a red-team PoC. Case (b) needed no
 * change (it was already BLOCKED) and is preserved byte-for-byte. Cases (a) and (c) below keep
 * their setup, their `THRESHOLD`/scenario shape, and their spoof-loop shortcut unchanged; only the
 * assertions the fixes necessarily invert (and the strings attached to them) were updated to the
 * FIX CONTRACT — the same "amend in place, explain why, keep proving the old claim is exercised"
 * discipline `RT2-03` used (`docs/review/29-critic-final.md` Part 2: "the amended tests are still
 * honest"). See `domain/alerts/alerts.ts`'s own header comment for why the (a) fix is a SECOND
 * alert row at a 10× escalation rather than an UPDATE on the deduped row, and
 * `jobs/handlers/postOperatorWebhook.ts` for the (c) fix (also covered independently by
 * `apps/api/test/unit/operatorAlerts.test.ts` and `apps/api/test/acceptance/
 * S-3.operator-alerts.test.ts`, which this file does not duplicate).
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

  it('(a) FIXED: 30 more quarantines in the same window escalate to a SECOND, corrected alert', async () => {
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

    // Step 2: the rest of the hour. THRESHOLD(2) × 10 == 20 is crossed partway through this loop
    // (count goes 2 → 32), which is where the escalation fires.
    for (let i = 10; i < 40; i++) await spoof(i);

    const allAlerts = t.outbound.sent.filter((m) => m.to === OPERATOR);
    assert.equal(allAlerts.length, 2,
      'FIX CONTRACT: crossing 10× the threshold within the same window raises a SECOND, '
      + 'independently-deduped alert — the operator is not left with only the first, stale page');
    assert.match(allAlerts[0]!.textBody, /hourlyCount: 2/,
      "the FIRST alert's own number is untouched — it is a correction via a second alert, not a "
      + 'rewrite of history');
    assert.match(allAlerts[1]!.textBody, /hourlyCount: 20/,
      'FIX CONTRACT: and the SECOND alert carries the CURRENT count at the moment of the 10× '
      + 'crossing (20), not the stale first-crossing number (2) and not the final loop total (32) '
      + '— it is a running correction, raised as soon as the escalation condition is met');

    // The DATA is there; every quarantine IS recorded (RT2-07), independent of alert delivery.
    const rows = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM inbound_quarantine WHERE tenant_id = $1`, [shop.id])).rows[0]!);
    assert.ok(Number(rows.n) >= 32, 'every quarantine IS recorded (RT2-07) — independent of alerting');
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

  it('(c) FIXED: the webhook signature now binds a timestamp and a nonce, not just the body', () => {
    const body = JSON.stringify({
      class: 'inbound.rate_ceiling_reached', tenantId: null, subject: 's', detail: {},
      occurredAt: '2026-09-10T08:00:00.000Z',
    });
    const first = signWebhookBody(body, 'secret', '1794000000', 'nonce-a');
    const replayedSameEnvelope = signWebhookBody(body, 'secret', '1794000000', 'nonce-a');
    assert.equal(first, replayedSameEnvelope, 'the same envelope signs identically (deterministic)');

    const anHourLaterSameNonce = signWebhookBody(body, 'secret', '1794003600', 'nonce-a');
    assert.notEqual(first, anHourLaterSameNonce,
      'FIX CONTRACT: replaying the exact original body an hour later, keeping the nonce, no '
      + 'longer verifies — the signature now covers the timestamp, so a receiver checking '
      + 'freshness (docs/32-api.md §11a, the same 300s skew §6.1 already documents) rejects it');

    const sameTimestampFreshNonce = signWebhookBody(body, 'secret', '1794000000', 'nonce-b');
    assert.notEqual(first, sameTimestampFreshNonce,
      'FIX CONTRACT: and a byte-for-byte replay within the freshness window still fails once the '
      + 'nonce differs — a receiver that tracks nonces can reject an exact replay outright');
  });

  // Backend-engineer's own negative case (fix round 6B): the 10× escalation reads
  // `detail.hourlyCount`/`detail.threshold` by CONVENTION (`domain/alerts/alerts.ts`'s
  // `readWindowCount`), never by class name. A class that never sets those fields — every raise
  // of `provider.permanent_error` in this codebase, `canary.failed`, `jobs.reaper_reclaimed`,
  // `worker.healthz_db_failure` — must never spuriously escalate no matter how many times it is
  // raised in one window, since "10× a threshold" has no meaning without one. Proven directly
  // against the module (no HTTP round trip needed): many raises, all deduped to exactly one job,
  // same as before this fix existed.
  it("(own case) a class with no hourlyCount/threshold in its detail never escalates, however many times it is raised", async () => {
    const { raiseOperatorAlertStandalone } = await import('../../src/domain/alerts/alerts.ts');
    const at = new Date('2026-03-01T00:00:00.000Z');
    for (let i = 0; i < 50; i++) {
      await raiseOperatorAlertStandalone(
        t.app.queue, { class: 'canary.failed', tenantId: null, subject: 'x', detail: { i } }, at, 3600);
    }
    const jobs = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM jobs WHERE kind = 'send_operator_alert'
         AND payload->>'class' = 'canary.failed' AND payload->>'at' = $1`,
      [at.toISOString()])).rows[0]!);
    assert.equal(Number(jobs.n), 1,
      '50 raises of a class with no hourlyCount/threshold convention fields still produce exactly '
      + 'one job — no spurious escalation row');
  });
});
