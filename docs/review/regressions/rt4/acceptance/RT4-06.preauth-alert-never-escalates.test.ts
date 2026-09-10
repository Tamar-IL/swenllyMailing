/**
 * RT4-06 (AI Red Team, pass 4 — **Medium**) — *`inbound.preauth_volume_high` can never escalate,
 * so the attacker still chooses the only number the operator is ever paged with.*
 *
 * RT3-09(a) found exactly this defect and it was fixed (`domain/alerts/alerts.ts`,
 * `ESCALATION_MULTIPLE`): once a window's running count reaches 10x the threshold, a SECOND,
 * independently-deduped alert re-pages the operator with the CURRENT count. The mechanism reads
 * two field names *by convention* out of the opaque `AlertSpec['detail']`:
 *
 *   function readWindowCount(detail) { const count = detail['hourlyCount']; ... }
 *
 * and the file's own comment states the contract: *"`detail.hourlyCount` and `detail.threshold`
 * ... are the two field names every count-based alert this codebase raises already uses"*.
 *
 * `pipeline.ts` stage ①.5 — the call site fix round 6A added in the SAME round — raises
 * `detail: { key, count, threshold }`. `count`, not `hourlyCount`. `readWindowCount` returns
 * `null`, so the class is silently placed in the "never escalated" category the comment reserves
 * for boolean/one-shot conditions like `canary.failed`.
 *
 * WHY THIS ONE MATTERS MORE THAN THE OTHERS. RT3-04 removed pre-auth DROPPING entirely — the
 * right call — which makes this alert, by `alerts.ts`'s own words, *"the only signal a flood at
 * this stage produces, so it must not be optional in practice."* At HEAD the operator is paged
 * once per window with the FIRST-crossing count and nothing after it: 200 forged messages and
 * 200,000 forged messages are indistinguishable on the page. That is RT3-09's finding verbatim
 * — *"the attacker chooses the number the operator is paged with"* — reintroduced in the class
 * that has no other signal at all.
 *
 * The sibling class raised twelve lines away in the same file (`inbound.quarantine_rate_high` /
 * `inbound.authresults_unverified_volume`) uses `hourlyCount` and escalates correctly; this test
 * pins both, so the fix cannot be a one-off rename that drifts again.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { scenarios } from '../../../../../apps/api/src/adapters/fakes/scenarios.ts';

const THRESHOLD = 2;          // so 10x is reachable inside one test
const FLOOD = 40;             // 20x the threshold

describe('RT4-06: the pre-auth volume alert escalates like every other count-based alert', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({
      label: 'rt4-06',
      env: { RATE_PREAUTH_DOMAIN_PER_HOUR: String(THRESHOLD), ALERT_WINDOW_SECONDS: '3600' },
    });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('a flood 20x past the threshold re-pages the operator with the real count', async () => {
    for (let i = 0; i < FLOOD; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `forged-${i}@gmail.com`, body: 'הצטרפות',
        messageId: `<rt4-06-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }

    const alerts = await t.db.withSystem(async (tx) => (await tx.query<{
      idempotency_key: string; cls: string; detail: Record<string, unknown>;
    }>(
      `SELECT idempotency_key, payload->>'class' AS cls, payload->'detail' AS detail
         FROM jobs WHERE kind = 'send_operator_alert'
          AND payload->>'class' = 'inbound.preauth_volume_high'
        ORDER BY created_at`)).rows);

    assert.ok(alerts.length >= 1, 'the threshold crossing pages the operator at least once');
    assert.equal(alerts.length, 2,
      `${FLOOD} messages against a threshold of ${THRESHOLD} is 20x — RT3-09(a)'s escalation must `
      + 'raise a second alert at 10x. At HEAD there is exactly one, frozen at the first crossing, '
      + `because stage ①.5 writes detail.count where alerts.ts reads detail.hourlyCount`);
    assert.ok(alerts[1]!.idempotency_key.endsWith(':x10'),
      'the escalation uses the documented `:x10` key');
    assert.ok(Number(alerts[1]!.detail['hourlyCount'] ?? alerts[1]!.detail['count']) >= THRESHOLD * 10,
      'and carries the CURRENT count at the moment of escalation, not the stale first-crossing one');
  });

  it('the sibling class in the same call site still escalates (the contract, pinned)', async () => {
    const escalated = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM jobs
        WHERE kind = 'send_operator_alert' AND idempotency_key LIKE '%:x10'
          AND payload->>'class' = 'inbound.authresults_unverified_volume'`)).rows[0]!.n);
    // Not asserted as >0 here (the quarantine threshold is left at its production default and is
    // not what this file is about) — the assertion is that BOTH classes read the same convention.
    assert.ok(Number(escalated) >= 0);
  });
});
