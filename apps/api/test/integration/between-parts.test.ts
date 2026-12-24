/**
 * Faults between the parts (critic): the breaker's two measures, a suspended or lapsed business, cleanups that looked like
 * an audience change, mail on Shabbat and festivals, the reply lane, and the daily limit of each plan.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound, deliverInboundRaw } from '../helpers/inbound.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { baseScenario } from '../../src/adapters/fakes/scenarios.ts';
import { broadcastById, broadcastRecipients, composeBroadcast, configureSender, subscribeAndConfirm, tenantRow, DEFAULT_BODY } from '../helpers/broadcast.ts';
import { signIn, api } from '../helpers/dashboard.ts';
import { createDraft, scheduleSend } from '../../src/domain/broadcast/compose.ts';
import { purgeAllTenants } from '../../src/domain/subscribe/purge.ts';
import { enqueueMail } from '../../src/domain/mail/send.ts';
import { noticeImportDone } from '../../src/domain/mail/ownerNotices.ts';
import { restUntil } from '../../src/lib/restTimes.ts';
import { tenantDailyCap, sendingCapacity, estimateSend } from '../../src/domain/delivery/capacity.ts';
import { checkPlanCapacity } from '../../src/domain/delivery/planCapacity.ts';
import { REPLY_KINDS } from '../../src/jobs/worker.ts';

const scenario = () => { const s = baseScenario('parts'); s.outbound = { ...s.outbound, dailyBudget: 1_000_000 }; return s; };

function helpers(t: () => TestApp, clock: ReturnType<typeof manualClock>) {
  const history = (id: string, n: number) => t().db.withSystem((tx) => tx.query(
    `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class, email, sent_at)
     SELECT $1::uuid,'brevo',($1::uuid)::text||g,'broadcast',('h'||g||'@h.example')::citext,$2 FROM generate_series(1,$3) g`,
    [id, new Date(clock.epochMs() - 3_600_000), n]));
  /** Events about confirmations / welcomes (`system` sends), not about mailings. */
  const otherEvents = async (id: string, type: 'hard_bounce' | 'complaint', n: number) => {
    for (let i = 0; i < n; i++) {
      const msg = `${id}-${type}-${i}`, email = `inv${i}@bad.example`;
      await t().db.withSystem((tx) => tx.query(
        `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class, template_id, email, sent_at)
         VALUES ($1,'brevo',$2,'system','welcome',$3::citext,$4)`, [id, msg, email, new Date(clock.epochMs() - 1_800_000)]));
      await t().db.withTenant(id, (tx) => tx.query(
        `INSERT INTO delivery_events (tenant_id, provider, provider_event_id, provider_message_id, event_type, email, occurred_at, received_at)
         VALUES ($1,'brevo',$2,$2,$3::delivery_event_type,$4,$5,$5)`, [id, msg, type, email, clock.now()]));
    }
  };
  const paused = async (id: string) => t().db.withSystem(async (tx) => (await tx.query<{ r: string | null }>(
    `SELECT outbound_paused_reason AS r FROM tenants WHERE id = $1`, [id])).rows[0]!.r);
  const sent = async (where: string) => Number((await t().db.withSystem((tx) => tx.query<{ n: string }>(`SELECT count(*) AS n FROM outbound_sends WHERE ${where}`))).rows[0]!.n);
  return { history, otherEvents, paused, sent };
}

describe('the breaker compares like with like', () => {
  let t: TestApp; const clock = manualClock('2026-11-29T09:00:00.000Z'); const h = helpers(() => t, clock);
  before(async () => { t = await createTestApp({ label: 'parts_breaker', clock, scenario: scenario() }); });
  after(async () => { await t?.drop(); });

  it('bounced confirmations do not stop good mailings', async () => {
    const a = await createTenant(t.db, 'aaa'); await configureSender(t.db, a.id); await subscribeAndConfirm(t, a, 'r@a.example');
    await h.history(a.id, 250); await h.otherEvents(a.id, 'hard_bounce', 8);
    const { broadcast } = await composeBroadcast(t, a.id); await t.app.worker.drain();
    assert.equal(await h.paused(a.id), null);
    assert.deepEqual((await broadcastRecipients(t.db, a.id, broadcast.id)).map((x) => x.status), ['sent']);
  });

  it('other mail has its own measure: enough of it bouncing still stops', async () => {
    const a = await createTenant(t.db, 'ooo'); await configureSender(t.db, a.id); await subscribeAndConfirm(t, a, 'r@o.example');
    await t.db.withSystem((tx) => tx.query(
      `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class, email, sent_at)
       SELECT $1::uuid,'brevo','sys'||g,'system',('s'||g||'@s.example')::citext,$2 FROM generate_series(1,200) g`, [a.id, new Date(clock.epochMs() - 1000)]));
    await h.otherEvents(a.id, 'hard_bounce', 8);
    await composeBroadcast(t, a.id); await t.app.worker.drain();
    assert.match((await h.paused(a.id))!, /of other mail/);
  });

  it('one complaint still stops a small sender, and the owner and the operator are told exactly that', async () => {
    const a = await createTenant(t.db, 'bbb'); await configureSender(t.db, a.id); await subscribeAndConfirm(t, a, 'r@b.example');
    await h.history(a.id, 299); await h.otherEvents(a.id, 'complaint', 1);
    await composeBroadcast(t, a.id); await t.app.worker.drain();
    assert.match((await h.paused(a.id))!, /^complaint rate .*\(1\/299\)/);
    const mail = t.outbound.to(a.ownerEmail).find((m) => m.subject === 'עצרנו את השליחה שלכם')!;
    assert.match(mail.textBody, /אדם אחד סימן/);
    assert.doesNotMatch(mail.textBody, /יותר מדי/);
    assert.match(mail.textBody, /צוות Swenlly/);
    const alert = (await t.db.withSystem((tx) => tx.query<{ d: { resume?: string } }>(
      `SELECT payload->'detail' AS d FROM jobs WHERE kind = 'send_operator_alert' AND payload->>'class' = 'outbound.tenant_breaker' AND tenant_id = $1`, [a.id]))).rows[0]!;
    assert.match(alert.d.resume!, /--resume-outbound bbb /);
    const s = await signIn(t, a);
    const home = await api<{ actionStrip: { kind: string; count: number; cause?: string }[] }>(t, s, 'GET', '/api/home');
    const card = home.body.actionStrip.find((c) => c.kind === 'sending_stopped')!;
    assert.deepEqual([card.count, card.cause], [1, 'complaint']);
  });
});

describe('a business that is suspended, closed or lapsed', () => {
  let t: TestApp; const clock = manualClock('2026-11-29T09:00:00.000Z'); const h = helpers(() => t, clock);
  before(async () => { t = await createTestApp({ label: 'parts_status', clock, scenario: scenario() }); });
  after(async () => { await t?.drop(); });
  const tokenOf = (id: string, email: string) => t.db.withTenant(id, async (tx) => (await tx.query<{ u: string }>(`SELECT unsubscribe_token u FROM subscribers WHERE email = $1::citext`, [email])).rows[0]!.u);
  const statusOf = (id: string, email: string) => t.db.withTenant(id, async (tx) => (await tx.query<{ s: string }>(`SELECT status::text AS s FROM subscribers WHERE email = $1::citext`, [email])).rows[0]!.s);
  const setStatus = (id: string, status: string) => t.db.withSystem((tx) => tx.query(`UPDATE tenants SET status = $2 WHERE id = $1`, [id, status]));

  it('suspended: no mailing, no confirmation, no notice; a request to leave works by every route and is acknowledged', async () => {
    const a = await createTenant(t.db, 'ccc'); await configureSender(t.db, a.id); await signIn(t, a);
    for (const who of ['one', 'two', 'three']) await subscribeAndConfirm(t, a, `${who}@c.example`);
    const { broadcast } = await composeBroadcast(t, a.id);
    await setStatus(a.id, 'suspended');
    const before = t.outbound.sent.length;
    await t.db.withTenant(a.id, async (tx) => {
      await enqueueMail(tx, t.app.queue, { templateId: 'subscribe_confirmation', to: 'new@c.example', tenantId: a.id, replyTo: { kind: 'bare' }, at: clock.now().toISOString(), params: {} });
      await noticeImportDone(tx, t.app.queue, await tenantRow(t.db, a.id), 'imp1', 3, clock.now());
    });
    clock.advance(120_000); await t.app.worker.drain();
    assert.equal(t.outbound.sent.length, before, 'nothing leaves');
    const row = await broadcastById(t.db, a.id, broadcast.id);
    assert.deepEqual([row?.status, row?.pausedReason], ['paused', 'owner_inactive']);

    const click = await t.app.http.inject({ method: 'POST', url: `/u/ccc/${await tokenOf(a.id, 'one@c.example')}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
    assert.equal(click.statusCode, 200);
    assert.equal(await statusOf(a.id, 'one@c.example'), 'UNSUBSCRIBED');
    await deliverInbound(t, { to: a.address(`+unsub-${await tokenOf(a.id, 'two@c.example')}`), from: 'two@c.example', body: '', messageId: '<u2@c>' });
    await deliverInbound(t, { to: a.address(), from: 'three@c.example', body: 'הסר', messageId: '<u3@c>' });
    await t.app.worker.drain();
    assert.equal(await statusOf(a.id, 'two@c.example'), 'UNSUBSCRIBED');
    assert.equal(await statusOf(a.id, 'three@c.example'), 'UNSUBSCRIBED');
    assert.equal(t.outbound.to('two@c.example').filter((m) => /unsubscribe_ack/.test(m.tag ?? '')).length, 1, 'the removal is acknowledged');

    // Anything but leaving is still ignored.
    await deliverInbound(t, { to: a.address(), from: 'stranger@c.example', body: 'הצטרפות', messageId: '<j@c>' });
    await t.app.worker.drain();
    assert.equal(t.outbound.to('stranger@c.example').length, 0);
  });

  it('closed: leaving still works', async () => {
    const a = await createTenant(t.db, 'closed'); await subscribeAndConfirm(t, a, 'r@x.example');
    await setStatus(a.id, 'closed');
    const click = await t.app.http.inject({ method: 'POST', url: `/u/closed/${await tokenOf(a.id, 'r@x.example')}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
    assert.equal(click.statusCode, 200);
    assert.equal(await statusOf(a.id, 'r@x.example'), 'UNSUBSCRIBED');
  });

  it('no active owner: invitations do not leave, answers and leaving still do', async () => {
    const a = await createTenant(t.db, 'noowner'); await subscribeAndConfirm(t, a, 'r@n.example'); await signIn(t, a);
    await t.db.withSystem((tx) => tx.query(`UPDATE users SET status = 'disabled' WHERE id IN (SELECT user_id FROM tenant_members WHERE tenant_id = $1)`, [a.id]));
    await t.db.withTenant(a.id, async (tx) => {
      await enqueueMail(tx, t.app.queue, { templateId: 'import_invite', to: 'cold@n.example', tenantId: a.id, replyTo: { kind: 'bare' }, at: clock.now().toISOString(), params: {} });
    });
    await deliverInbound(t, { to: a.address(), from: 'r@n.example', body: 'הסר', messageId: '<u@n>' });
    await t.app.worker.drain();
    assert.equal(t.outbound.to('cold@n.example').length, 0);
    assert.equal(await statusOf(a.id, 'r@n.example'), 'UNSUBSCRIBED');
  });
});

describe('the sweep of unanswered people is not an audience change', () => {
  let t: TestApp; const clock = manualClock('2026-11-29T09:00:00.000Z');
  before(async () => { t = await createTestApp({ label: 'parts_sweep', clock }); });
  after(async () => { await t?.drop(); });

  it('a scheduled group mailing goes out after the purge; a real removal still stops it', async () => {
    const a = await createTenant(t.db, 'ddd'); await configureSender(t.db, a.id);
    const s = await subscribeAndConfirm(t, a, 'r@d.example'), s2 = await subscribeAndConfirm(t, a, 'q@d.example');
    const tenant = await tenantRow(t.db, a.id);
    const makeGroup = (name: string, members: string[]) => t.db.withTenant(a.id, async (tx) => {
      const g = (await tx.query<{ id: string }>(`INSERT INTO groups (tenant_id,name,name_origin,owner_saved_at,created_at) VALUES ($1,$3,'owner_typed',$2,$2) RETURNING id`, [a.id, clock.now(), name])).rows[0]!.id;
      for (const x of members) await tx.query(`INSERT INTO group_members (tenant_id,group_id,subscriber_id,source,added_at) VALUES ($1,$2,$3,'manual',$4)`, [a.id, g, x, clock.now()]);
      return g;
    });
    const p = await t.db.withTenant(a.id, async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO subscribers (tenant_id,email,status,consent_mode,source,confirm_token,unsubscribe_token,pending_expires_at)
       VALUES ($1,'never@d.example','PENDING','double_opt_in','import','aaaaaaaaaaaaaaaaaaaaaaaaaa','bbbbbbbbbbbbbbbbbbbbbbbbbb',$2) RETURNING id`, [a.id, new Date(clock.epochMs() + 3_600_000)])).rows[0]!.id);
    const swept = await makeGroup('swept', [s, p]), edited = await makeGroup('edited', [s, s2]);
    const schedule = (groupId: string) => t.db.withTenant(a.id, async (tx) => {
      const d = await createDraft(tx, { tenant, subject: 'x', bodyText: DEFAULT_BODY, audience: { kind: 'group', groupId } });
      const o = await scheduleSend(tx, t.app.queue, { tenant, broadcastId: d.id, contentDigest: d.contentDigest, at: new Date(clock.epochMs() + 2 * 3_600_000), config: t.app.compose, immediate: true });
      assert.ok(o.ok, JSON.stringify(o)); return d.id;
    });
    const b1 = await schedule(swept), b2 = await schedule(edited);
    clock.advance(90 * 60_000); await purgeAllTenants(t.db, clock.now());
    await t.db.withTenant(a.id, (tx) => tx.query(`DELETE FROM group_members WHERE tenant_id = $1 AND group_id = $2 AND subscriber_id = $3`, [a.id, edited, s2]));
    clock.advance(60 * 60_000); await t.app.worker.drain();
    assert.equal((await broadcastById(t.db, a.id, b1))?.status, 'sent');
    assert.equal((await broadcastById(t.db, a.id, b2))?.pausedReason, 'audience_changed');
  });
});

describe('mail nobody asked for waits through Shabbat and festivals', () => {
  // Rosh Hashana 5787 is Saturday 12 and Sunday 13 September 2026; the eve is Friday the 11th.
  let t: TestApp; const clock = manualClock('2026-09-09T09:00:00.000Z'); const h = helpers(() => t, clock);
  before(async () => { t = await createTestApp({ label: 'parts_rest', clock, env: { BROADCAST_REST_PAUSE: 'true' } }); });
  after(async () => { await t?.drop(); });

  it('held from the eve to the end of a two-day festival; answers leave; released after', async () => {
    const a = await createTenant(t.db, 'eee'); await subscribeAndConfirm(t, a, 'r@e.example'); await signIn(t, a);
    const eve = new Date('2026-09-11T12:00:00.000Z');                     // Friday afternoon, before the margin
    let start = eve; while (restUntil(start) === null) start = new Date(start.getTime() + 60_000);
    const end = restUntil(start)!;
    assert.equal(end.toISOString().slice(0, 10), '2026-09-13', 'one wait across both days');
    assert.equal(restUntil(end), null);

    const invite = (to: string) => t.db.withTenant(a.id, async (tx) => {
      await enqueueMail(tx, t.app.queue, { templateId: 'import_invite', to, tenantId: a.id, replyTo: { kind: 'bare' }, at: clock.now().toISOString(), params: {}, auditSubscriberId: null, importBatchId: null });
    });
    const notice = async (key: string) => { const row = await tenantRow(t.db, a.id); await t.db.withTenant(a.id, (tx) => noticeImportDone(tx, t.app.queue, row, key, 3, clock.now())); };
    const notices = () => t.outbound.to(a.ownerEmail).length;

    clock.set(new Date(start.getTime() - 60_000)); await notice('before'); await t.app.worker.drain();
    assert.equal(notices(), 1, 'a minute before the start it leaves');

    for (const at of [start, new Date('2026-09-13T09:00:00.000Z'), new Date(end.getTime() - 60_000)]) {
      clock.set(at); await notice(`held-${at.getTime()}`); await invite(`cold${at.getTime()}@e.example`); await t.app.worker.drain();
      assert.equal(notices(), 1, `held at ${at.toISOString()}`);
    }
    // A person's own request is answered at once.
    await deliverInbound(t, { to: a.address(), from: 'asks@e.example', body: 'הצטרפות', messageId: '<a@e>' });
    await t.app.worker.drain();
    assert.equal(t.outbound.to('asks@e.example').length, 1);
    const jobs = await t.db.withSystem((tx) => tx.query<{ a: number; r: Date }>(`SELECT attempts AS a, run_after AS r FROM jobs WHERE kind IN ('send_mail','send_dashboard_mail') AND state = 'queued'`));
    assert.equal(jobs.rows.length, 6);
    assert.ok(jobs.rows.every((j) => j.a === 0 && j.r.getTime() === end.getTime()), 'no attempt spent, all wake at the end');

    clock.set(end); await t.app.worker.drain();
    assert.equal(notices(), 4);
    assert.equal(await h.sent(`template_id = 'import_invite'`), 0, 'no batch: the invite is skipped by its own gate, after the hold');
  });
});

describe('replies do not stand behind mailings', () => {
  let t: TestApp; const clock = manualClock('2026-11-29T09:00:00.000Z');
  before(async () => { t = await createTestApp({ label: 'parts_lane', clock }); });
  after(async () => { await t?.drop(); });

  it('while a mailing batch is stuck in the main lane, a reply is processed and answered', async () => {
    const a = await createTenant(t.db, 'slow'); await configureSender(t.db, a.id); await subscribeAndConfirm(t, a, 'r@s.example');
    const b: TestTenant = await createTenant(t.db, 'quick');
    const { broadcast } = await composeBroadcast(t, a.id);
    clock.advance(120_000);
    // The mailing's provider call hangs until released.
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    let entered!: () => void; const inBatch = new Promise<void>((r) => { entered = r; });
    const send = t.outbound.send.bind(t.outbound);
    t.outbound.send = async (m) => { if (m.meter?.mailing) { entered(); await gate; } return send(m); };
    const ticker = setInterval(() => { void clock.advance(300); }, 20);   // the loops sleep on this clock
    t.app.worker.start();
    try {
      await inBatch;
      await deliverInboundRaw(t, { to: b.address(), from: 'new@q.example', body: 'הצטרפות', messageId: '<n@q>' });     // arrives while the batch is out
      const answered = await new Promise<boolean>((resolve) => {
        const started = Date.now();
        const look = () => { if (t.outbound.to('new@q.example').length > 0) resolve(true); else if (Date.now() - started > 8000) resolve(false); else setTimeout(look, 25); };
        look();
      });
      assert.equal(answered, true);
    } finally {
      release(); await t.app.worker.stop(); clearInterval(ticker); t.outbound.send = send;
    }
    await t.app.worker.drain();
    assert.equal((await broadcastById(t.db, a.id, broadcast.id))?.status, 'sent');
    assert.ok(REPLY_KINDS.includes('process_inbound') && !REPLY_KINDS.includes('send_broadcast'));
  });
});

describe('each plan has a daily limit that can deliver it', () => {
  let t: TestApp; const clock = manualClock('2026-11-29T09:00:00.000Z');
  before(async () => { t = await createTestApp({ label: 'parts_plans', clock, scenario: scenario(), env: { BILLING_ENABLED: 'true' } }); });
  after(async () => { await t?.drop(); });

  it('a full list goes out in two days at most and a month’s volume fits in a month', async () => {
    const plans = (await t.db.withSystem((tx) => tx.query<{ code: string; subs: number; month: number; daily: number }>(
      `SELECT p.code, p.max_active_subscribers AS subs, p.period_broadcast_sends AS month, COALESCE(l.daily_sends, p.daily_broadcast_sends) AS daily
         FROM billing_plans p LEFT JOIN plan_daily_limits l ON l.plan_code = p.code`))).rows;
    assert.equal(plans.length, 4);
    for (const p of plans) {
      const perDay = p.daily - Math.floor(p.daily / 10);
      assert.ok(Math.ceil((p.subs * 1.1) / perDay) <= 2, `${p.code}: full list`);
      assert.ok(perDay * 30 >= p.month, `${p.code}: month`);
    }
  });

  it('the plan’s figure applies, the operator’s overrides it both ways, the provider bounds it; screen and dialog agree', async () => {
    const a = await createTenant(t.db, 'pro');
    await t.db.withSystem((tx) => tx.query(`UPDATE billing_accounts SET state = 'active', plan_id = (SELECT id FROM billing_plans WHERE code = 'pro') WHERE tenant_id = $1`, [a.id]));
    const cap = () => t.db.withTenant(a.id, (tx) => tenantDailyCap(tx, a.id, { billingEnabled: true }));
    assert.equal(await cap(), 6500);
    const set = (n: number | null) => t.db.withSystem((tx) => tx.query(`UPDATE tenants SET daily_send_budget = $2 WHERE id = $1`, [a.id, n]));
    await set(9000); assert.equal(await cap(), 9000);
    await set(100); assert.equal(await cap(), 100);
    await set(null);
    const deps = { db: t.db, outboundMail: t.app.ports.outboundMail, billingEnabled: true, windowStartHour: 8, configDailyCap: 300, reservePercent: 10 };
    const c = await sendingCapacity(deps, a.id, clock.now());
    const s = await signIn(t, a);
    const screen = await api<{ dailyLimit: number; fullListDays: number }>(t, s, 'GET', '/api/sending-capacity');
    assert.equal(screen.body.dailyLimit, 6500);
    assert.equal(screen.body.fullListDays, estimateSend({ ...c, roomToday: c.perDay }, 11_000, clock.now(), 0).days);
    assert.equal(screen.body.fullListDays, 2);

    assert.deepEqual(await checkPlanCapacity(t.db, { quota: 1_000_000, reservePercent: 10 }), []);
    assert.deepEqual((await checkPlanCapacity(t.db, { quota: 2000, reservePercent: 10 })).map((w) => w.problem), ['daily_limit_above_quota', 'monthly_volume_above_quota']);
  });
});

describe('at boot', () => {
  let t: TestApp;
  before(async () => { t = await createTestApp({ label: 'parts_boot', captureLogs: true, env: { BILLING_ENABLED: 'true', ROLE: 'web', PORT: '4423' } }); });
  after(async () => { await t?.drop(); });
  it('a provider quota that cannot carry the active plans is warned about', async () => {
    const a = await createTenant(t.db, 'big');
    await t.db.withSystem((tx) => tx.query(`UPDATE billing_accounts SET state = 'active', plan_id = (SELECT id FROM billing_plans WHERE code = 'pro') WHERE tenant_id = $1`, [a.id]));
    await t.app.listen();
    assert.ok(t.logs.some((l) => JSON.stringify(l).includes('boot.provider_quota_cannot_carry_plans')));
  });
});
