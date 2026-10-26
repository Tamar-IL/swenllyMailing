/**
 * BILL-Q — the broadcast send gate under subscription billing
 * (`docs/06-prd-subscription-billing.md` §5.2–§5.4; AC-P1, AC-Q1–AC-Q4, AC-Q6, AC-L2, AC-T2).
 *
 * Every tenant here sits on a deliberately TINY plan (`helpers/billing.ts`'s header): five sends a
 * period and a handful of subscribers, so "does not fit" is three messages, not three thousand.
 * The mechanism — a reservation taken under a per-tenant lock in the same transaction that flips
 * the broadcast to `scheduled` — is scale-free.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import {
  broadcastRecipients, composeBroadcast, configureSender, outboundSends, subscribeAndConfirm,
  type ComposeOptions,
} from '../helpers/broadcast.ts';
import { BILLING_ON, accountRow, activate, insertPlan, setAccount } from '../helpers/billing.ts';
import { signIn } from '../helpers/dashboard.ts';
import { BroadcastGateError } from '../../src/domain/broadcast/compose.ts';
import { sendsUsedInPeriod } from '../../src/domain/billing/account.ts';
import { approveTrialSends } from '../../src/domain/billing/renewal.ts';

type Attempt =
  | { ok: true; broadcastId: string }
  | { ok: false; reason: string; billing: Record<string, unknown> | undefined };

async function trySchedule(t: TestApp, tenantId: string, opts: ComposeOptions = {}): Promise<Attempt> {
  try {
    const { broadcast } = await composeBroadcast(t, tenantId, opts);
    return { ok: true, broadcastId: broadcast.id };
  } catch (err) {
    if (err instanceof BroadcastGateError) {
      return { ok: false, reason: String(err.detail['reason']), billing: err.detail['billing'] as Record<string, unknown> | undefined };
    }
    throw err;
  }
}

const usage = (t: TestApp, tenantId: string) => t.db.withTenant(tenantId, async (tx) => {
  const a = await accountRow(t, tenantId);
  return sendsUsedInPeriod(tx, tenantId, a.current_period_start);
});

const PERIOD_START = new Date(Date.now() - 24 * 3_600_000);
const PERIOD_END = new Date(Date.now() + 29 * 24 * 3_600_000);

describe('BILL-Q: the send gate enforces the plan (billing ON)', () => {
  let t: TestApp;
  let plan5: { id: string };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'bill-q', env: { ...BILLING_ON } });
    plan5 = await insertPlan(t, { periodBroadcastSends: 5, maxActiveSubscribers: 10 });
  });
  after(async () => { await t?.drop(); });

  it('AC-P1: every tenant gets exactly one account, TRIALING on the 30-day / 500-subscriber trial, by trigger', async () => {
    const fresh = await createTenant(t.db, 'fresh');
    const rows = await t.db.withSystem(async (tx) => (await tx.query<{
      state: string; code: string; max_active_subscribers: number; period_broadcast_sends: number;
      daily_broadcast_sends: number; trial_days: number; days: number; approved: Date | null;
    }>(`SELECT a.state::text AS state, p.code, p.max_active_subscribers, p.period_broadcast_sends,
               p.daily_broadcast_sends, p.trial_days, a.sends_approved_at AS approved,
               round(extract(epoch FROM a.current_period_end - a.current_period_start) / 86400)::int AS days
          FROM billing_accounts a JOIN billing_plans p ON p.id = a.plan_id
         WHERE a.tenant_id = $1`, [fresh.id])).rows);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      state: 'trialing', code: 'trial', max_active_subscribers: 500, period_broadcast_sends: 2500,
      daily_broadcast_sends: 500, trial_days: 30, approved: null, days: 30,
    });
  });

  it('AC-P2: the plan catalog is append-only — a price cannot be edited in place', async () => {
    const pg = (await import('pg')).default;
    const { url } = await import('../helpers/db.ts');
    const owner = new pg.Client({ connectionString: url('swenlly_owner', t.database) });
    await owner.connect();
    try {
      await assert.rejects(() => owner.query(`UPDATE billing_plans SET price_agorot = 1 WHERE code = 'basic'`));
    } finally { await owner.end(); }
  });

  describe('AC-Q1 / AC-Q3 / AC-Q6: an ACTIVE tenant with five sends a period and three subscribers', () => {
    let shop: TestTenant;

    before(async () => {
      shop = await createTenant(t.db, 'shop');
      await configureSender(t.db, shop.id);
      await activate(t, shop.id, plan5.id, PERIOD_START, PERIOD_END);
      for (const n of [1, 2, 3]) await subscribeAndConfirm(t, shop, `s${n}@shop.example`, `q-${n}`);
      // PENDING: asked, never confirmed.
      await deliverInbound(t, { to: shop.address('+subscribe'), from: 'pending@shop.example', body: 'הצטרפות', messageId: '<q-p>' });
    });

    it('AC-Q3: confirmations and welcome mails were sent, and none of them counts against the quota', async () => {
      const transactional = (await outboundSends(t.db, shop.id)).filter((s) => s.messageClass !== 'broadcast');
      assert.ok(transactional.length >= 6, `expected confirmation + welcome mails to have gone out, saw ${transactional.length}`);
      assert.equal(await usage(t, shop.id), 0);
    });

    it('a broadcast that fits is sent IN FULL and counts exactly its recipients (AC-Q6: not the PENDING one)', async () => {
      const first = await trySchedule(t, shop.id);
      assert.ok(first.ok, `expected the first broadcast to fit: ${JSON.stringify(first)}`);
      await t.app.worker.drain();
      const recipients = await broadcastRecipients(t.db, shop.id, first.broadcastId);
      assert.deepEqual(recipients.map((r) => r.status).sort(), ['sent', 'sent', 'sent']);
      assert.equal(await usage(t, shop.id), 3);
    });

    it('AC-Q1: a broadcast needing 3 with 2 left is refused BEFORE anything is sent, naming both numbers', async () => {
      const before = t.outbound.sent.length;
      const second = await trySchedule(t, shop.id);
      assert.equal(second.ok, false);
      if (second.ok) return;
      assert.equal(second.reason, 'send_quota_exceeded');
      assert.equal(second.billing?.['needed'], 3);
      assert.equal(second.billing?.['remaining'], 2);
      await t.app.worker.drain();
      assert.equal(t.outbound.sent.length, before, 'not one message left — never a partial send');
      const drafts = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ status: string }>(
        `SELECT status::text AS status FROM broadcasts ORDER BY created_at DESC LIMIT 1`)).rows[0]);
      assert.equal(drafts?.status, 'draft', 'the refused broadcast stays a draft the owner can send later');
    });

    it('the refusal leaves its evidence: a billing.send_refused audit row with the numbers', async () => {
      const rows = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ detail: Record<string, unknown> }>(
        `SELECT detail FROM audit_log WHERE action = 'billing.send_refused' ORDER BY occurred_at DESC LIMIT 1`)).rows);
      assert.equal(rows[0]?.detail['reason'], 'send_quota_exceeded');
      assert.equal(rows[0]?.detail['needed'], 3);
    });

    it('a self-test broadcast (the owner\'s own test addresses) is exempt from the quota', async () => {
      const selfTest = await trySchedule(t, shop.id, { isSelfTest: true });
      assert.ok(selfTest.ok, JSON.stringify(selfTest));
    });
  });

  it('AC-Q2: two concurrent broadcasts that each fit alone but not together — exactly one is accepted', async () => {
    const racer = await createTenant(t.db, 'racer');
    await configureSender(t.db, racer.id);
    const plan4 = await insertPlan(t, { periodBroadcastSends: 4, maxActiveSubscribers: 10 });
    await activate(t, racer.id, plan4.id, PERIOD_START, PERIOD_END);
    for (const n of [1, 2, 3]) await subscribeAndConfirm(t, racer, `r${n}@racer.example`, `race-${n}`);

    const results = await Promise.all([trySchedule(t, racer.id), trySchedule(t, racer.id), trySchedule(t, racer.id)]);
    const accepted = results.filter((r) => r.ok);
    const refused = results.filter((r): r is Extract<Attempt, { ok: false }> => !r.ok);
    assert.equal(accepted.length, 1, `exactly one fits a 4-send period: ${JSON.stringify(results)}`);
    assert.ok(refused.every((r) => r.reason === 'send_quota_exceeded'));
  });

  it('AC-Q4: a subscriber who confirms past the cap is still activated; beyond the 10% soft overage, sending stops', async () => {
    const full = await createTenant(t.db, 'full');
    await configureSender(t.db, full.id);
    // Cap 2 → ceiling floor(2 × 1.1) = 2: the third ACTIVE subscriber is past it.
    const plan2 = await insertPlan(t, { periodBroadcastSends: 100, maxActiveSubscribers: 2 });
    await activate(t, full.id, plan2.id, PERIOD_START, PERIOD_END);
    await subscribeAndConfirm(t, full, 'a@full.example', 'full-a');
    await subscribeAndConfirm(t, full, 'b@full.example', 'full-b');
    // subscribeAndConfirm itself asserts ACTIVE — the plan never refuses a consenting person.
    await subscribeAndConfirm(t, full, 'c@full.example', 'full-c');

    const refused = await trySchedule(t, full.id);
    assert.equal(refused.ok, false);
    if (refused.ok) return;
    assert.equal(refused.reason, 'subscriber_limit_exceeded');
    assert.deepEqual(refused.billing, { reason: 'subscriber_limit_exceeded', active: 3, ceiling: 2, planLimit: 2 });
  });

  describe('AC-L2 / AC-T2: what billing states allow', () => {
    it('SUSPENDED: broadcasts refused — but subscribe → "כן" → ACTIVE still works, and so does unsubscribe', async () => {
      const late = await createTenant(t.db, 'late');
      await configureSender(t.db, late.id);
      await activate(t, late.id, plan5.id, PERIOD_START, PERIOD_END);
      await subscribeAndConfirm(t, late, 'keep@late.example', 'late-keep');
      await setAccount(t, late.id, { state: 'suspended', suspendedAt: new Date(), failedAttempts: 5 });

      const refused = await trySchedule(t, late.id);
      assert.ok(!refused.ok && refused.reason === 'billing_inactive', JSON.stringify(refused));

      // A recipient mid-flow is never broken by the customer's billing state (§5.2).
      await subscribeAndConfirm(t, late, 'new@late.example', 'late-new');
      const keep = await t.db.withTenant(late.id, async (tx) => (await tx.query<{ unsubscribe_token: string }>(
        `SELECT unsubscribe_token FROM subscribers WHERE email = 'keep@late.example'::citext`)).rows[0]!);
      await deliverInbound(t, {
        to: late.address(`+unsub-${keep.unsubscribe_token}`), from: 'keep@late.example', body: '', messageId: '<late-u>',
      });
      const status = await t.db.withTenant(late.id, async (tx) => (await tx.query<{ status: string }>(
        `SELECT status::text AS status FROM subscribers WHERE email = 'keep@late.example'::citext`)).rows[0]!.status);
      assert.equal(status, 'UNSUBSCRIBED', 'unsubscribe is a legal duty, honored in every billing state');
    });

    it('TRIAL_EXPIRED and CANCELED refuse broadcasts too', async () => {
      for (const [slug, state, extra] of [
        ['expired', 'trial_expired', { trialExpiredAt: new Date() }],
        ['gone', 'canceled', { canceledAt: new Date() }],
      ] as const) {
        const tenant = await createTenant(t.db, slug);
        await configureSender(t.db, tenant.id);
        await subscribeAndConfirm(t, tenant, `x@${slug}.example`, `${slug}-x`);
        await setAccount(t, tenant.id, { state, ...extra });
        const r = await trySchedule(t, tenant.id);
        assert.ok(!r.ok && r.reason === 'billing_inactive', `${state}: ${JSON.stringify(r)}`);
      }
    });

    it('AC-T2: a trial account\'s first broadcast waits for operator approval; after approval it sends', async () => {
      const trial = await createTenant(t.db, 'trial');
      await configureSender(t.db, trial.id);
      await subscribeAndConfirm(t, trial, 't@trial.example', 'trial-t');

      const held = await trySchedule(t, trial.id);
      assert.ok(!held.ok && held.reason === 'trial_review_pending', JSON.stringify(held));

      await approveTrialSends(t.db, trial.id, 'ops-test', new Date());
      const approved = await trySchedule(t, trial.id);
      assert.ok(approved.ok, JSON.stringify(approved));
    });

    it('§5.2 / AC-Q7: a SUSPENDED tenant gets a 402 on upload, naming the state', async () => {
      const files = await createTenant(t.db, 'files');
      const session = await signIn(t, files);
      await setAccount(t, files.id, { state: 'suspended', suspendedAt: new Date(), failedAttempts: 5 });
      const boundary = 'billbound';
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
        Buffer.from('%PDF-1.4 test'),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      const res = await t.app.http.inject({
        method: 'POST', url: '/api/files',
        headers: { cookie: session.cookie, 'x-swenlly-csrf': session.csrfToken, 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: body,
      });
      assert.equal(res.statusCode, 402, res.body);
      assert.match(res.body, /billing_inactive/);
      assert.match(res.body, /suspended/);
    });
  });
});

describe('BILL-Q: with BILLING_ENABLED=false nothing billing-related gates a send', () => {
  let t: TestApp;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'bill-q-off' }); // the harness default: billing off
  });
  after(async () => { await t?.drop(); });

  it('a SUSPENDED, unapproved account still sends — the switch really is off, not half-on', async () => {
    const shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'one@shop.example', 'off-1');
    await setAccount(t, shop.id, { state: 'suspended', suspendedAt: new Date(), failedAttempts: 5 });
    const r = await trySchedule(t, shop.id);
    assert.ok(r.ok, JSON.stringify(r));
  });
});
