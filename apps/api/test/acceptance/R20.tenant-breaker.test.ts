/**
 * R20-6 — the per-tenant outbound breaker. One tenant's stale list must not be able to put the
 * whole AWS account on the 10% / 0.5% pause line, so a tenant is paused at 3% hard bounces or
 * 0.08% complaints over a rolling 24 h with at least 200 sends in the window.
 *
 * History is SEEDED (200+ real sends through the pipeline would prove nothing extra about the
 * rate arithmetic and take minutes); the broadcast that has to be stopped or allowed is REAL and
 * runs through the production handler. Every seeded timestamp is on the injected clock, which is
 * the same clock the code under test cuts its window with.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { baseScenario } from '../../src/adapters/fakes/scenarios.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import { broadcastRecipients, composeBroadcast, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { BREAKER, evaluateBreaker, resumeTenantOutbound } from '../../src/domain/broadcast/outboundGate.ts';
import { readDigestInput } from '../../src/domain/digest/read.ts';
import { composeDigest } from '../../src/domain/digest/compose.ts';

const START = '2026-11-29T09:00:00.000Z';
const HOUR = 3_600_000;

describe('R20-6: the outbound breaker', () => {
  let t: TestApp;
  let clock: ManualClock;
  let seq = 0;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock(START);
    // The F6 pacer counts the seeded history against the daily cap, so the caps are lifted: this file
    // is about the breaker, and a paced broadcast would look exactly like a held one.
    const scenario = baseScenario('breaker');
    scenario.outbound = { ...scenario.outbound, dailyBudget: 1_000_000 };
    t = await createTestApp({ label: 'r20brk', clock, scenario, outbound: 'ses' });
  });
  after(async () => { await t?.drop(); });

  /** A tenant with one active subscriber, and `sends` history rows, `hard` hard-bounce and `complaints` events. */
  async function tenantWithHistory(
    slug: string, h: { sends: number; hard?: number; complaints?: number; sentAgoMs?: number; eventAgoMs?: number },
  ): Promise<TestTenant> {
    const tenant = await createTenant(t.db, slug);
    await configureSender(t.db, tenant.id);
    await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET daily_send_budget = 1000000 WHERE id = $1`, [tenant.id]));
    await subscribeAndConfirm(t, tenant, `reader@${slug}.example`, `${slug}-1`);
    const sentAt = new Date(clock.epochMs() - (h.sentAgoMs ?? HOUR));
    const eventAt = new Date(clock.epochMs() - (h.eventAgoMs ?? HOUR));
    await t.db.withSystem((tx) => tx.query(
      `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class, email, sent_at)
       SELECT $1, 'ses', $2 || g, 'broadcast', ('hist' || g || '@' || $2 || '.example')::citext, $3
         FROM generate_series(1, $4) g`, [tenant.id, `${slug}-hist-`, sentAt, h.sends]));
    const events: [string, number][] = [['hard_bounce', h.hard ?? 0], ['complaint', h.complaints ?? 0]];
    for (const [type, n] of events) {
      if (n === 0) continue;
      await t.db.withTenant(tenant.id, (tx) => tx.query(
        `INSERT INTO delivery_events (tenant_id, provider, provider_event_id, event_type, email, occurred_at, received_at)
         SELECT $1, 'ses', $2 || g, $3::delivery_event_type, ('bad' || g || '@' || $2 || '.example')::citext, $4, $4
           FROM generate_series(1, $5) g`, [tenant.id, `${slug}-${type}-${++seq}-`, type, eventAt, n]));
    }
    return tenant;
  }

  const tenantRowOf = (id: string) => t.db.withSystem(async (tx) => (await tx.query<{
    paused: Date | null; reason: string | null; resumed: Date | null }>(
    `SELECT outbound_paused_at AS paused, outbound_paused_reason AS reason, outbound_resumed_at AS resumed FROM tenants WHERE id=$1`, [id])).rows[0]!);
  const breakerAlerts = (id: string) => t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM jobs WHERE kind='send_operator_alert' AND payload->>'class'='outbound.tenant_breaker' AND tenant_id=$1`, [id])).rows[0]!.n).then(Number);
  const sendTo = async (tenant: TestTenant, subject: string) => {
    const { broadcast } = await composeBroadcast(t, tenant.id, { subject });
    await t.app.worker.drain();
    return broadcastRecipients(t.db, tenant.id, broadcast.id);
  };

  describe('the pure rule', () => {
    const m = (sends: number, hardBounces = 0, complaints = 0) => ({ sends, hardBounces, complaints, since: new Date(0) });
    it('thresholds are strictly greater-than, over a minimum sample', () => {
      assert.equal(evaluateBreaker(m(BREAKER.minSample - 1, 100)).tripped, false, 'below the sample: no verdict');
      assert.equal(evaluateBreaker(m(200, 6)).tripped, false, '3.0% is not over 3%');
      assert.equal(evaluateBreaker(m(200, 7)).tripped, true);
      assert.equal(evaluateBreaker(m(1250, 0, 1)).tripped, false, '0.08% is not over 0.08%');
      assert.equal(evaluateBreaker(m(1249, 0, 1)).tripped, true);
      assert.equal(evaluateBreaker(m(1000, 0, 1)).tripped, true);
      const v = evaluateBreaker(m(200, 7));
      assert.ok(v.tripped && v.metric === 'hard_bounce_rate' && /3\.50%/.test(v.reason), JSON.stringify(v));
    });
  });

  it('BELOW the minimum sample the breaker does not trip, whatever the rate', async () => {
    const small = await tenantWithHistory('small', { sends: 199, hard: 60 });
    const rows = await sendTo(small, 'דיוור קטן');
    assert.deepEqual(rows.map((r) => r.status), ['sent']);
    assert.equal((await tenantRowOf(small.id)).paused, null);
  });

  it('exactly 3.0% hard bounces over 200 sends is allowed', async () => {
    const edge = await tenantWithHistory('edge', { sends: 200, hard: 6 });
    assert.deepEqual((await sendTo(edge, 'דיוור קצה')).map((r) => r.status), ['sent']);
  });

  it('MADE TO FAIL: 3.5% hard bounces pauses THAT tenant, audits once, pages once, and sends NOTHING', async () => {
    const bad = await tenantWithHistory('stale', { sends: 200, hard: 7 });
    const sentBefore = t.ses!.client.sends.length;
    const rows = await sendTo(bad, 'דיוור לרשימה ישנה');
    await t.app.worker.drain();
    assert.equal(t.ses!.client.sends.length, sentBefore + 1, 'not one message left; the one mail is the notice to the owner that sending stopped');
    assert.ok(rows.every((r) => r.status !== 'sent'));

    const row = await tenantRowOf(bad.id);
    assert.equal(row.paused?.toISOString(), START, 'stamped on the injected clock');
    assert.match(row.reason!, /hard-bounce rate 3\.50% \(7\/200\)/);
    const audits = (await auditRows(t.db, bad.id)).filter((r) => r.action === 'outbound.tenant_breaker_tripped');
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.detail['metric'], 'hard_bounce_rate');

    assert.equal(await breakerAlerts(bad.id), 1);
    await t.app.worker.drain(); await t.app.worker.drain();
    assert.equal(await breakerAlerts(bad.id), 1, 'once, not once per re-check');
    assert.equal((await auditRows(t.db, bad.id)).filter((r) => r.action === 'outbound.tenant_breaker_tripped').length, 1);
  });

  it('MADE TO FAIL: the complaint line (0.1% over 1,000 sends) pauses; 0.08% exactly does not', async () => {
    const over = await tenantWithHistory('angrylist', { sends: 1000, complaints: 1 });
    assert.ok(!(await sendTo(over, 'דיוור תלונות')).some((r) => r.status === 'sent'));
    assert.match((await tenantRowOf(over.id)).reason!, /complaint rate 0\.100% \(1\/1000\)/);
    const edge = await tenantWithHistory('calmlist', { sends: 1250, complaints: 1 });
    assert.deepEqual((await sendTo(edge, 'דיוור רגוע')).map((r) => r.status), ['sent']);
  });

  it('isolation: while one tenant is paused another tenant with a clean history sends normally', async () => {
    const clean = await tenantWithHistory('cleanshop', { sends: 400, hard: 2 });
    assert.deepEqual((await sendTo(clean, 'דיוור נקי')).map((r) => r.status), ['sent']);
    assert.equal((await tenantRowOf(clean.id)).paused, null);
  });

  it('ONE CLOCK: history older than 24 h on the injected clock is not counted (sends or events)', async () => {
    const old = await tenantWithHistory('oldnews', { sends: 200, hard: 50, eventAgoMs: 25 * HOUR });
    assert.deepEqual((await sendTo(old, 'דיוור היסטוריה')).map((r) => r.status), ['sent'],
      'the bounces were observed 25 h ago; they are outside the window even though the rows exist');
    const stale = await tenantWithHistory('oldsends', { sends: 500, hard: 50, sentAgoMs: 25 * HOUR });
    assert.deepEqual((await sendTo(stale, 'דיוור ישן')).map((r) => r.status), ['sent'],
      'sends older than the window are not the denominator either (50 bounces / 1 new send is below the sample)');
  });

  it('the tenant\'s own role cannot clear its pause (the trigger, not the UI, is the guard)', async () => {
    const [paused] = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM tenants WHERE slug = 'stale'`)).rows);
    await assert.rejects(
      t.db.withTenant(paused!.id, (tx) => tx.query(
        `UPDATE tenants SET outbound_paused_at = NULL, outbound_paused_reason = NULL WHERE id = $1`, [paused!.id])),
      (e: { code?: string }) => e.code === '42501');
    await assert.rejects(
      t.db.withTenant(paused!.id, (tx) => tx.query(`UPDATE tenants SET outbound_resumed_at = $2 WHERE id = $1`, [paused!.id, new Date()])),
      (e: { code?: string }) => e.code === '42501');
    assert.ok((await tenantRowOf(paused!.id)).paused, 'still paused');
  });

  it('the OWNER DIGEST says so, in Hebrew, and the quiet-day line is not used', async () => {
    const [paused] = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM tenants WHERE slug = 'stale'`)).rows);
    const input = await t.db.withTenant(paused!.id, (tx) => readDigestInput(
      tx, { start: new Date(clock.epochMs() - 24 * HOUR), end: clock.now() }, 'app.swenlly.test/home'));
    assert.equal(input.outboundPaused, true);
    const lines = composeDigest(input).lines.join('\n');
    assert.match(lines, /הדיוורים שלכם הושהו זמנית/);
    assert.doesNotMatch(lines, /לא היו הרשמות חדשות/);
    const calm = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM tenants WHERE slug = 'cleanshop'`)).rows[0]!);
    const calmInput = await t.db.withTenant(calm.id, (tx) => readDigestInput(
      tx, { start: new Date(clock.epochMs() - 24 * HOUR), end: clock.now() }, 'app.swenlly.test/home'));
    assert.equal(calmInput.outboundPaused, false);
    assert.doesNotMatch(composeDigest(calmInput).lines.join('\n'), /הושהו זמנית/);
  });

  it('after an operator resume the broadcast goes out, and the SAME history does not re-trip it', async () => {
    const [paused] = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM tenants WHERE slug = 'stale'`)).rows);
    await clock.advance(5 * 60_000);
    assert.equal(await t.db.withSystem((tx) => resumeTenantOutbound(tx, paused!.id, clock.now())), true);
    assert.equal(await t.db.withSystem((tx) => resumeTenantOutbound(tx, paused!.id, clock.now())), false, 'already resumed');
    const row = await tenantRowOf(paused!.id);
    assert.equal(row.paused, null);
    assert.equal(row.reason, null);
    assert.equal(row.resumed?.toISOString(), clock.now().toISOString());

    await clock.advance(61 * 60_000);          // the held broadcast's next re-check
    await t.app.worker.drain();
    const rows = await broadcastRecipients(t.db, paused!.id);
    assert.deepEqual(rows.map((r) => r.status), ['sent'], 'the held broadcast completed');
    assert.equal((await tenantRowOf(paused!.id)).paused, null, 'the pre-resume 24 h is not measured again');
  });
});
