/**
 * Automations, smart groups, the rest-time hold, reports and the export, through the owner's routes and the worker.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { broadcastById, broadcastRecipients, composeBroadcast, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { BILLING_ON, insertPlan, setAccount, activate } from '../helpers/billing.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { sweepAutomations } from '../../src/domain/automations/service.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR;
type Step = { broadcastId: string; delayMinutes: number; sent: number; waiting: number };
type Auto = { id: string; status: string; reviewDigest: string; steps: Step[] };
type World = { t: TestApp; clock: ManualClock; shop: TestTenant; s: Session };

async function world(label: string, start: string, env: Record<string, string> = {}): Promise<World> {
  const clock = manualClock(start);
  const t = await createTestApp({ label, clock, env });
  const shop = await createTenant(t.db, 'shop'); await configureSender(t.db, shop.id);
  return { t, clock, shop, s: await signIn(t, shop) };
}
/** One minute-tick of the worker: the sweep, then the jobs it made. */
const tick = async (w: World, billingEnabled = false): Promise<void> => {
  await sweepAutomations(w.t.db, w.t.app.queue, w.clock.now(), { billingEnabled, onError: (_id, e) => { throw e; } });
  await w.t.app.worker.drain();
};
const post = async <T,>(w: World, url: string, body?: unknown) => { const r = await api<T>(w.t, w.s, 'POST', url, body); assert.ok(r.status < 500, `${url}: ${JSON.stringify(r.body)}`); return r; };
const step = (subject: string, delayMinutes: number) => ({ subject, delayMinutes, bodyText: '', design: { blocks: [{ type: 'text', text: `שלום {שם|לכם}, ${subject}` }] } });
async function makeAutomation(w: World, steps: [string, number][], trigger: object = { kind: 'subscribed' }, name = 'ברוכים הבאים'): Promise<Auto> {
  let a = (await post<{ automation: Auto }>(w, '/api/automations', { name, trigger })).body.automation;
  for (const [subject, delay] of steps) { const r = await post<{ automation: Auto }>(w, `/api/automations/${a.id}/steps`, step(subject, delay)); assert.equal(r.status, 200, JSON.stringify(r.body)); a = r.body.automation; }
  return a;
}
const turnOn = async (w: World, a: Auto) => { const r = await post<{ ok: boolean; reason?: string; automation: Auto }>(w, `/api/automations/${a.id}/activate`, { reviewDigest: a.reviewDigest }); return r; };
const got = (w: World, address: string, needle: string) => w.t.outbound.to(address).filter((m) => m.subject.includes(needle)).length;

describe('automations', () => {
  let w: World; let a: Auto;
  before(async () => { assert.ok(clusterIsUp()); w = await world('auto', '2026-11-10T09:00:00.000Z'); });
  after(async () => { await w?.t.drop(); });

  it('turning on needs the reviewed content, a message, and passes the send gate\'s own checks', async () => {
    const empty = await makeAutomation(w, [], undefined, 'ריק');
    assert.equal((await turnOn(w, empty)).body.reason, 'no_steps');
    await subscribeAndConfirm(w.t, w.shop, 'before@reader.example');
    a = await makeAutomation(w, [['ראשון', 0], ['שני', 3 * 24 * 60]]);
    const stale = { ...a };
    a = (await api<{ automation: Auto }>(w.t, w.s, 'PATCH', `/api/automations/${a.id}/steps/${a.steps[1]!.broadcastId}`, { delayMinutes: 2 * 24 * 60 })).body.automation;
    assert.equal((await turnOn(w, stale)).status, 409, 'a delay changed since the review');
    const on = await turnOn(w, a);
    assert.equal(on.body.ok, true, JSON.stringify(on.body)); a = on.body.automation;
  });
  it('people already on the list get nothing; a new one gets message 1 now and message 2 two days later, once each', async () => {
    await clock1h(w); await tick(w);
    assert.equal(got(w, 'before@reader.example', 'ראשון'), 0);
    await subscribeAndConfirm(w.t, w.shop, 'new@reader.example');
    for (let i = 0; i < 3; i++) await tick(w);
    assert.equal(got(w, 'new@reader.example', 'ראשון'), 1); assert.equal(got(w, 'new@reader.example', 'שני'), 0);
    await w.clock.advance(2 * DAY + 60_000);
    for (let i = 0; i < 3; i++) await tick(w);
    assert.equal(got(w, 'new@reader.example', 'שני'), 1); assert.equal(got(w, 'new@reader.example', 'ראשון'), 1);
  });
  it('a step cannot be sent, edited or cancelled around its automation while it is on', async () => {
    const id = a.steps[0]!.broadcastId;
    const b = (await broadcastById(w.t.db, w.shop.id, id))!;
    assert.equal((await post(w, `/api/broadcasts/${id}/schedule`, { contentDigest: b.contentDigest, immediate: true })).status, 409);
    assert.equal((await api(w.t, w.s, 'PATCH', `/api/broadcasts/${id}`, { subject: 'אחר' })).status, 409);
    assert.equal((await post(w, `/api/broadcasts/${id}/cancel`)).status, 409);
    assert.equal((await post(w, `/api/automations/${a.id}/steps`, step('x', 0))).status, 409);
    const list = (await api<{ rows: { id: string }[] }>(w.t, w.s, 'GET', '/api/broadcasts')).body;
    assert.ok(!list.rows.some((r) => r.id === id), 'steps are listed under their automation, not among mailings');
  });
  it('off means off at once; on again still greets the recent, not people from weeks ago', async () => {
    assert.equal((await post(w, `/api/automations/${a.id}/pause`)).status, 200);
    await subscribeAndConfirm(w.t, w.shop, 'old@reader.example');
    await w.clock.advance(10 * DAY);
    await subscribeAndConfirm(w.t, w.shop, 'recent@reader.example');
    await w.clock.advance(HOUR); await tick(w);
    assert.equal(got(w, 'recent@reader.example', 'ראשון'), 0);
    a = (await api<{ automation: Auto }>(w.t, w.s, 'GET', `/api/automations/${a.id}`)).body.automation;
    assert.equal((await turnOn(w, a)).body.ok, true);
    await tick(w);
    assert.equal(got(w, 'recent@reader.example', 'ראשון'), 1); assert.equal(got(w, 'old@reader.example', 'ראשון'), 0);
  });
  it('someone who left between two messages gets no second one', async () => {
    await subscribeAndConfirm(w.t, w.shop, 'leaver@reader.example'); await tick(w);
    assert.equal(got(w, 'leaver@reader.example', 'ראשון'), 1);
    await w.t.db.withTenant(w.shop.id, (tx) => tx.query(`UPDATE subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = $1 WHERE email = 'leaver@reader.example'`, [w.clock.now()]));
    await w.clock.advance(3 * DAY); await tick(w);
    assert.equal(got(w, 'leaver@reader.example', 'שני'), 0);
  });
  it('one that sent mail keeps its history: it cannot be deleted, and the group it hangs on is protected', async () => {
    await post(w, `/api/automations/${a.id}/pause`);
    assert.equal((await api(w.t, w.s, 'DELETE', `/api/automations/${a.id}`)).status, 409);
    const g = (await post<{ group: { id: string } }>(w, '/api/groups', { name: 'עסקים' })).body.group.id;
    const j = await makeAutomation(w, [['לעסקים', 0]], { kind: 'joined_group', groupId: g }, 'הצטרפו לעסקים');
    assert.equal((await turnOn(w, j)).body.ok, true);
    assert.equal((await api(w.t, w.s, 'DELETE', `/api/groups/${g}`)).status, 409);
    await w.clock.advance(60_000);
    await w.t.db.withTenant(w.shop.id, (tx) => tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) SELECT tenant_id, $1, id, 'manual', $2 FROM subscribers WHERE email = 'new@reader.example'`, [g, w.clock.now()]));
    await tick(w);
    assert.equal(got(w, 'new@reader.example', 'לעסקים'), 1); assert.equal(got(w, 'recent@reader.example', 'לעסקים'), 0);
    const rep = (await api<{ automations: { automation: string; sent: number }[]; growth: { buckets: unknown[] } }>(w.t, w.s, 'GET', '/api/reports')).body;
    assert.ok(rep.automations.some((x) => x.automation === 'הצטרפו לעסקים' && x.sent === 1), JSON.stringify(rep.automations));
    assert.equal(rep.growth.buckets.length, 30);
  });
});
describe('automations on a smart group, and people who come back', () => {
  it('whoever already matched is not "new"; whoever matches later is; a returning reader counts from the return', async () => {
    const w = await world('autosmart', '2026-11-10T09:00:00.000Z');
    try {
      await subscribeAndConfirm(w.t, w.shop, 'was@reader.example');
      const g = (await post<{ group: { id: string } }>(w, '/api/groups', { name: 'הצטרפו במייל' })).body.group.id;
      assert.equal((await post(w, `/api/groups/${g}/rule`, { rule: { match: 'all', conditions: [{ kind: 'source', op: 'is', value: 'inbound_email' }] } })).status, 200);
      await w.clock.advance(HOUR); await subscribeAndConfirm(w.t, w.shop, 'between@reader.example');   // matches, but the group was not refreshed since
      await w.clock.advance(HOUR);
      const a = await makeAutomation(w, [['לחברים', 0]], { kind: 'joined_group', groupId: g });
      assert.equal((await turnOn(w, a)).body.ok, true);
      await w.clock.advance(60_000); await tick(w);
      assert.equal(w.t.outbound.sent.filter((m) => m.subject.includes('לחברים')).length, 0, 'the existing list is never mailed by turning it on');
      await subscribeAndConfirm(w.t, w.shop, 'next@reader.example'); await tick(w);
      assert.deepEqual(w.t.outbound.sent.filter((m) => m.subject.includes('לחברים')).map((m) => m.to), ['next@reader.example']);

      const when = async () => (await w.t.db.withTenant(w.shop.id, (tx) => tx.query<{ activated_at: Date; unsubscribed_at: Date | null }>(`SELECT activated_at, unsubscribed_at FROM subscribers WHERE email = 'was@reader.example'`))).rows[0]!;
      const id = (await w.t.db.withTenant(w.shop.id, (tx) => tx.query<{ id: string }>(`SELECT id FROM subscribers WHERE email = 'was@reader.example'`))).rows[0]!.id;
      assert.equal((await post(w, `/api/subscribers/${id}/unsubscribe`)).status, 200);
      assert.equal((await when()).unsubscribed_at!.getTime(), w.clock.now().getTime());
      await w.clock.advance(DAY); await subscribeAndConfirm(w.t, w.shop, 'was@reader.example', 'was-again');
      assert.equal((await when()).activated_at.getTime(), w.clock.now().getTime(), 'the date of THIS joining, on the injected clock');
    } finally { await w.t.drop(); }
  });
});
const clock1h = (w: World): Promise<void> => w.clock.advance(HOUR) as Promise<void>;

describe('automations and the plan', () => {
  it('enrols nobody beyond the period\'s sends, and nobody before the trial is approved', async () => {
    const w = await world('autobill', '2026-11-10T09:00:00.000Z', BILLING_ON);
    try {
      const plan = await insertPlan(w.t, { code: 'tiny', periodBroadcastSends: 1 } as never);
      const a = await makeAutomation(w, [['ראשון', 0]]);
      assert.equal((await turnOn(w, a)).body.ok, true);
      await w.clock.advance(60_000);
      await subscribeAndConfirm(w.t, w.shop, 'one@reader.example'); await subscribeAndConfirm(w.t, w.shop, 'two@reader.example');
      await tick(w, true);
      assert.equal(w.t.outbound.sent.filter((m) => m.subject.includes('ראשון')).length, 0, 'trial not approved');
      await activate(w.t, w.shop.id, plan.id, new Date(w.clock.now().getTime() - DAY), new Date(w.clock.now().getTime() + 29 * DAY));
      await tick(w, true); await tick(w, true);
      assert.equal(w.t.outbound.sent.filter((m) => m.subject.includes('ראשון')).length, 1, 'one send in the plan, one sent');
      void setAccount;
    } finally { await w.t.drop(); }
  });
});

describe('smart groups', () => {
  let w: World; let gid: string;
  const members = async () => (await w.t.db.withTenant(w.shop.id, (tx) => tx.query<{ email: string }>(`SELECT s.email::text AS email FROM group_members g JOIN subscribers s ON s.id = g.subscriber_id WHERE g.group_id = $1 ORDER BY 1`, [gid]))).rows.map((r) => r.email);
  const RECENT = { match: 'all', conditions: [{ kind: 'joined', op: 'within', days: 7 }] };
  before(async () => {
    w = await world('smart', '2026-11-10T09:00:00.000Z');
    await subscribeAndConfirm(w.t, w.shop, 'old@reader.example'); await w.clock.advance(20 * DAY);
    w.s = await signIn(w.t, w.shop, { email: 'second@shop.example' });       // the first session has expired by now
    await subscribeAndConfirm(w.t, w.shop, 'new@reader.example');
    gid = (await post<{ group: { id: string } }>(w, '/api/groups', { name: 'חדשים' })).body.group.id;
  });
  after(async () => { await w?.t.drop(); });

  it('counts before it is set, and refuses what it cannot run', async () => {
    assert.deepEqual((await post(w, '/api/group-rules/preview', { rule: RECENT })).body, { matching: 1 });
    for (const rule of [{ match: 'all', conditions: [] }, { match: 'x', conditions: RECENT.conditions }, { match: 'all', conditions: Array(6).fill(RECENT.conditions[0]) },
      { match: 'all', conditions: [{ kind: 'joined', op: 'within', days: "1'; DROP TABLE x" }] }, { match: 'all', conditions: [{ kind: 'group', op: 'in', groupId: w.shop.id }] }]) {
      assert.equal((await post(w, '/api/group-rules/preview', { rule })).status, 400, JSON.stringify(rule));
    }
  });
  it('follows its rule until a send is scheduled to it, then holds still', async () => {
    assert.equal((await post(w, `/api/groups/${gid}/rule`, { rule: RECENT })).status, 200);
    assert.deepEqual(await members(), ['new@reader.example']);
    const b = (await post<{ id: string }>(w, '/api/broadcasts', { subject: 'לחדשים', bodyText: 'שלום', audienceKind: 'group', audienceGroupId: gid })).body;
    await subscribeAndConfirm(w.t, w.shop, 'newer@reader.example');
    const rev = (await api<{ contentDigest: string; audience: { sendable: number } }>(w.t, w.s, 'GET', `/api/broadcasts/${b.id}/review`)).body;
    assert.equal(rev.audience.sendable, 2, 'the review shows today\'s list');
    const at = new Date(w.clock.now().getTime() + 2 * DAY).toISOString();
    assert.equal((await post<{ ok: boolean }>(w, `/api/broadcasts/${b.id}/schedule`, { contentDigest: rev.contentDigest, at })).body.ok, true);
    await subscribeAndConfirm(w.t, w.shop, 'late@reader.example');
    await post(w, `/api/groups/${gid}/refresh`);
    assert.deepEqual(await members(), ['new@reader.example', 'newer@reader.example'], 'the reviewed list does not move');
    await w.clock.advance(2 * DAY + 120_000); await w.t.app.worker.drain();
    assert.deepEqual((await broadcastRecipients(w.t.db, w.shop.id, b.id)).map((r) => r.email).sort(), ['new@reader.example', 'newer@reader.example']);
    await post(w, `/api/groups/${gid}/refresh`);
    assert.deepEqual(await members(), ['late@reader.example', 'new@reader.example', 'newer@reader.example'], 'free again after the send');
  });
  it('cannot be edited by hand, and a hand-picked group is never silently replaced by a rule', async () => {
    const hand = (await post<{ group: { id: string } }>(w, '/api/groups', { name: 'ידני' })).body.group.id;
    const ids = (await w.t.db.withTenant(w.shop.id, (tx) => tx.query<{ id: string }>(`SELECT id FROM subscribers WHERE email = 'old@reader.example'`))).rows.map((r) => r.id);
    await w.t.db.withTenant(w.shop.id, (tx) => tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'manual',$4)`, [w.shop.id, hand, ids[0], w.clock.now()]));
    assert.equal((await post(w, `/api/groups/${hand}/rule`, { rule: RECENT })).status, 409);
    const byHand = await post(w, `/api/groups/${gid}/members/preview`, { add: ids, remove: [] });
    assert.equal(byHand.status, 409, JSON.stringify(byHand.body));
  });
});

describe('the rest-time hold', () => {
  it('a send that meets Friday sunset stops, says until when, and finishes by itself afterwards', async () => {
    const w = await world('rest', '2026-12-25T09:00:00.000Z', { BROADCAST_REST_PAUSE: 'true' });
    try {
      await subscribeAndConfirm(w.t, w.shop, 'r1@reader.example');
      await w.clock.advance(6 * HOUR);                                       // Friday 17:00 in Jerusalem
      const { broadcast } = await composeBroadcast(w.t, w.shop.id, { subject: 'שבועי' });
      await w.t.app.worker.drain();
      assert.equal(got(w, 'r1@reader.example', 'שבועי'), 0);
      const held = (await broadcastById(w.t.db, w.shop.id, broadcast.id))!;
      assert.ok(held.heldUntil && held.heldUntil > new Date('2026-12-26T15:30:00Z'));
      await w.clock.advance(HOUR); await w.t.app.worker.drain();
      assert.equal(got(w, 'r1@reader.example', 'שבועי'), 0);
      // A reply to a person's own mail is not a broadcast and is not held.
      const before = w.t.outbound.sent.length; await subscribeAndConfirm(w.t, w.shop, 'r2@reader.example');
      assert.ok(w.t.outbound.sent.length > before);
      await w.clock.advance(held.heldUntil.getTime() - w.clock.now().getTime()); await w.t.app.worker.drain();
      assert.equal(got(w, 'r1@reader.example', 'שבועי'), 1, 'exactly at the end, on the first try');
      const done = (await broadcastById(w.t.db, w.shop.id, broadcast.id))!;
      assert.equal(done.status, 'sent'); assert.equal(done.heldUntil, null);
    } finally { await w.t.drop(); }
  });
});

describe('the list export', () => {
  it('is the owner\'s own list, safe to open in a spreadsheet, and logged', async () => {
    const w = await world('export', '2026-11-10T09:00:00.000Z');
    try {
      await subscribeAndConfirm(w.t, w.shop, 'x@reader.example');
      const other = await createTenant(w.t.db, 'other'); await subscribeAndConfirm(w.t, other, 'theirs@reader.example');
      await w.t.db.withTenant(w.shop.id, (tx) => tx.query(`UPDATE subscribers SET display_name = '=HYPERLINK("http://evil.example")'`));
      const r = await w.t.app.http.inject({ method: 'GET', url: '/api/subscribers/export.csv', headers: { cookie: w.s.cookie } });
      assert.equal(r.statusCode, 200); assert.match(String(r.headers['content-disposition']), /attachment/);
      assert.match(r.body, /x@reader\.example/); assert.doesNotMatch(r.body, /theirs@/); assert.doesNotMatch(r.body, /(^|,)"?=/m);
      const log = await w.t.db.withTenant(w.shop.id, (tx) => tx.query(`SELECT 1 FROM audit_log WHERE action = 'subscribers.exported'`));
      assert.equal(log.rowCount, 1);
      assert.equal((await w.t.app.http.inject({ method: 'GET', url: '/api/subscribers/export.csv' })).statusCode, 401);
    } finally { await w.t.drop(); }
  });
});

/** The review round: each of these mailed, blocked or lost something before it was fixed. */
describe('review round: automations and groups', () => {
  const RULE = (value: string) => ({ match: 'all', conditions: [{ kind: 'source', op: 'is', value }] });
  const newGroup = async (w: World, name: string) => (await post<{ group: { id: string } }>(w, '/api/groups', { name })).body.group.id;
  const sql = <T extends object>(w: World, q: string, p: unknown[] = []) => w.t.db.withTenant(w.shop.id, (tx) => tx.query<T>(q, p));
  const reload = async (w: World, id: string) => (await api<{ automation: Auto }>(w.t, w.s, 'GET', `/api/automations/${id}`)).body.automation;
  const code = (r: { body: unknown }) => JSON.stringify(r.body);

  it('the rule of a group that greets people cannot change under it, on or paused', async () => {
    const w = await world('rvrule', '2026-11-10T09:00:00.000Z');
    try {
      await subscribeAndConfirm(w.t, w.shop, 'old@reader.example'); await w.clock.advance(HOUR);
      const g = await newGroup(w, 'ייבוא');
      assert.equal((await post(w, `/api/groups/${g}/rule`, { rule: RULE('import') })).status, 200);
      const a = await makeAutomation(w, [['ברכה', 0]], { kind: 'joined_group', groupId: g });
      assert.equal((await post(w, `/api/groups/${g}/rule`, { rule: RULE('import') })).status, 200, 'free until the first activation');
      assert.equal((await turnOn(w, a)).body.ok, true);
      await w.clock.advance(HOUR);
      for (let i = 0; i < 2; i++) {
        const r = await post(w, `/api/groups/${g.toUpperCase()}/rule`, { rule: RULE('inbound_email') });
        assert.equal(r.status, 409); assert.match(code(r), /group_triggers_automation/);
        await post(w, `/api/automations/${a.id}/pause`);
      }
      await tick(w); assert.equal(got(w, 'old@reader.example', 'ברכה'), 0);
    } finally { await w.t.drop(); }
  });

  it('a pause in the middle of a batch stops before the next person, and what waited too long is not sent on return', async () => {
    const w = await world('rvpause', '2026-11-10T09:00:00.000Z');
    try {
      let a = await makeAutomation(w, [['ראשון', 0]]);
      assert.equal((await turnOn(w, a)).body.ok, true); await w.clock.advance(60_000);
      for (const n of ['a', 'b', 'c']) await subscribeAndConfirm(w.t, w.shop, `${n}@reader.example`);
      const count = () => w.t.outbound.sent.filter((m) => m.subject.includes('ראשון')).length;
      const out = w.t.outbound, send = out.send.bind(out); let paused = false;
      out.send = async (m) => { const r = await send(m); if (!paused && m.subject.includes('ראשון')) { paused = true; await post(w, `/api/automations/${a.id}/pause`); } return r; };
      await tick(w); out.send = send;
      assert.equal(count(), 1, 'the one already leaving, and nobody after it');
      await w.clock.advance(8 * DAY); a = await reload(w, a.id);
      assert.equal((await turnOn(w, a)).body.ok, true); await tick(w);
      assert.equal(count(), 1, 'a welcome eight days late is not a welcome');
      const left = await sql<{ status: string; skip_reason: string }>(w, `SELECT status::text AS status, skip_reason FROM broadcast_recipients WHERE skip_reason IS NOT NULL`);
      assert.deepEqual(left.rows, [{ status: 'skipped', skip_reason: 'automation_too_late' }, { status: 'skipped', skip_reason: 'automation_too_late' }]);
    } finally { await w.t.drop(); }
  });

  it('a message can be removed and another added when all ten places were taken', async () => {
    const w = await world('rvsteps', '2026-11-10T09:00:00.000Z');
    try {
      const a = await makeAutomation(w, Array.from({ length: 10 }, (_, i): [string, number] => [`מס ${i}`, i]));
      const gone = a.steps[3]!.broadcastId;
      assert.equal((await api(w.t, w.s, 'DELETE', `/api/automations/${a.id}/steps/${gone}`)).status, 200);
      const r = await post<{ automation: Auto }>(w, `/api/automations/${a.id}/steps`, step('חדש', 99));
      assert.equal(r.status, 200, code(r));
      const kept = a.steps.map((s) => s.broadcastId).filter((id) => id !== gone);
      assert.deepEqual(r.body.automation.steps.map((s) => s.broadcastId).slice(0, 9), kept, 'the order is kept');
    } finally { await w.t.drop(); }
  });

  it('turning on waits while a scheduled send holds its smart group still', async () => {
    const w = await world('rvbusy', '2026-11-10T09:00:00.000Z');
    try {
      await subscribeAndConfirm(w.t, w.shop, 'one@reader.example');
      const g = await newGroup(w, 'חכמה');
      await post(w, `/api/groups/${g}/rule`, { rule: RULE('inbound_email') });
      const b = (await post<{ id: string }>(w, '/api/broadcasts', { subject: 'מתוזמן', bodyText: 'שלום', audienceKind: 'group', audienceGroupId: g })).body;
      const rev = (await api<{ contentDigest: string }>(w.t, w.s, 'GET', `/api/broadcasts/${b.id}/review`)).body;
      assert.equal((await post<{ ok: boolean }>(w, `/api/broadcasts/${b.id}/schedule`, { contentDigest: rev.contentDigest, at: new Date(w.clock.now().getTime() + DAY).toISOString() })).body.ok, true);
      await subscribeAndConfirm(w.t, w.shop, 'two@reader.example');
      const a = await makeAutomation(w, [['ברכה', 0]], { kind: 'joined_group', groupId: g });
      const r = await turnOn(w, a); assert.equal(r.body.ok, false); assert.equal(r.body.reason, 'trigger_busy');
      await w.clock.advance(DAY + 120_000); await w.t.app.worker.drain();
      w.s = await signIn(w.t, w.shop, { email: 'again@shop.example' });
      assert.equal((await turnOn(w, a)).body.ok, true);
      await w.clock.advance(60_000); await tick(w);
      assert.equal(w.t.outbound.sent.filter((m) => m.subject.includes('ברכה')).length, 0, 'both were there before');
    } finally { await w.t.drop(); }
  });

  it('a part for a smart group follows the rule on the day each person is reached', async () => {
    const w = await world('rvshow', '2026-11-10T09:00:00.000Z');
    try {
      const g = await newGroup(w, 'במייל'); await post(w, `/api/groups/${g}/rule`, { rule: RULE('inbound_email') });
      let a = await makeAutomation(w, []);
      a = (await post<{ automation: Auto }>(w, `/api/automations/${a.id}/steps`, { subject: 'קבלה', delayMinutes: 0, bodyText: '', design: { blocks: [{ type: 'text', text: 'לכולם' },
        { type: 'text', text: 'רק-לקבוצה', showTo: { groupId: g, mode: 'in' } }, { type: 'text', text: 'רק-לאחרים', showTo: { groupId: g, mode: 'not_in' } }] } })).body.automation;
      assert.equal((await turnOn(w, a)).body.ok, true); await w.clock.advance(60_000);
      await subscribeAndConfirm(w.t, w.shop, 'new@reader.example'); await tick(w);
      const m = w.t.outbound.to('new@reader.example').find((x) => x.subject.includes('קבלה'))!;
      assert.match(m.textBody, /רק-לקבוצה/); assert.doesNotMatch(m.textBody, /רק-לאחרים/);
    } finally { await w.t.drop(); }
  });

  it('a message added after the first run greets only people who come after it', async () => {
    const w = await world('rvadded', '2026-11-10T09:00:00.000Z');
    try {
      let a = await makeAutomation(w, [['ראשון', 0]]); assert.equal((await turnOn(w, a)).body.ok, true);
      await w.clock.advance(60_000); await subscribeAndConfirm(w.t, w.shop, 'early@reader.example'); await tick(w);
      await w.clock.advance(3 * DAY); w.s = await signIn(w.t, w.shop, { email: 'third@shop.example' });
      await post(w, `/api/automations/${a.id}/pause`);
      a = (await post<{ automation: Auto }>(w, `/api/automations/${a.id}/steps`, step('נוסף', 0))).body.automation;
      assert.equal((await turnOn(w, a)).body.ok, true); await w.clock.advance(60_000); await tick(w);
      assert.equal(got(w, 'early@reader.example', 'נוסף'), 0);
      await subscribeAndConfirm(w.t, w.shop, 'late@reader.example'); await tick(w);
      assert.equal(got(w, 'late@reader.example', 'נוסף'), 1);
    } finally { await w.t.drop(); }
  });

  it('"send to whoever missed it" works for a smart group, and counts a bounce as sent', async () => {
    const w = await world('rvmissed', '2026-11-10T09:00:00.000Z');
    try {
      await subscribeAndConfirm(w.t, w.shop, 'got@reader.example'); await subscribeAndConfirm(w.t, w.shop, 'bounced@reader.example');
      const g = await newGroup(w, 'נרשמו במייל');
      await post(w, `/api/groups/${g}/rule`, { rule: RULE('inbound_email') });
      const broadcast = (await post<{ id: string }>(w, '/api/broadcasts', { subject: 'מקור', bodyText: 'שלום', audienceKind: 'group', audienceGroupId: g })).body;
      const rev = (await api<{ contentDigest: string }>(w.t, w.s, 'GET', `/api/broadcasts/${broadcast.id}/review`)).body;
      assert.equal((await post<{ ok: boolean }>(w, `/api/broadcasts/${broadcast.id}/schedule`, { contentDigest: rev.contentDigest, immediate: true })).body.ok, true);
      await w.t.app.worker.drain();
      await sql(w, `UPDATE broadcast_recipients SET status = 'bounced' WHERE broadcast_id = $1 AND subscriber_id = (SELECT id FROM subscribers WHERE email = 'bounced@reader.example')`, [broadcast.id]);
      await w.clock.advance(HOUR); await subscribeAndConfirm(w.t, w.shop, 'late@reader.example');
      const r = await post<{ id: string; broadcast?: { id: string } }>(w, `/api/broadcasts/${broadcast.id}/resend-missed`);
      assert.equal(r.status, 200, code(r));
      const who = await sql<{ email: string }>(w, `SELECT s.email::text AS email FROM group_members m JOIN subscribers s ON s.id = m.subscriber_id JOIN groups gr ON gr.id = m.group_id
        WHERE gr.rule IS NOT NULL AND gr.id <> $1`, [g]);
      assert.deepEqual(who.rows.map((x) => x.email), ['late@reader.example']);
      const own = await newGroup(w, 'מקוננת');
      assert.equal((await post(w, `/api/groups/${own}/rule`, { rule: { match: 'all', conditions: [{ kind: 'group', op: 'in', groupId: g }] } })).status, 400, 'the owner still cannot nest rules by hand');
    } finally { await w.t.drop(); }
  });
});

const code2 = (r: { body: unknown }): string => JSON.stringify(r.body);
describe('review round: the hour the owner chose', () => {
  it('is kept to the minute; only "now" waits out the cancel window', async () => {
    const w = await world('rvhour', '2026-11-10T09:00:00.000Z');
    try {
      await subscribeAndConfirm(w.t, w.shop, 'one@reader.example');
      for (const [at, want] of [['2026-11-11T18:15:00.000Z', '2026-11-11T18:15:00.000Z'], [undefined, null]] as const) {
        const b = (await post<{ id: string }>(w, '/api/broadcasts', { subject: 'שעה', bodyText: 'שלום', audienceKind: 'all' })).body;
        const rev = (await api<{ contentDigest: string }>(w.t, w.s, 'GET', `/api/broadcasts/${b.id}/review`)).body;
        assert.equal((await post<{ ok: boolean }>(w, `/api/broadcasts/${b.id}/schedule`, { contentDigest: rev.contentDigest, ...(at ? { at } : {}) })).body.ok, true);
        const saved = (await broadcastById(w.t.db, w.shop.id, b.id))!.scheduledAt!;
        if (want) assert.equal(saved.toISOString(), want); else assert.ok(saved > w.clock.now());
      }
    } finally { await w.t.drop(); }
  });
});

describe('review round: a message scheduled into another plan period', () => {
  it('is counted again when it leaves, and waits with a reason instead of going over', async () => {
    const w = await world('rvquota', '2026-11-10T09:00:00.000Z', BILLING_ON);
    try {
      const plan = await insertPlan(w.t, { code: 'one', periodBroadcastSends: 1 } as never);
      await activate(w.t, w.shop.id, plan.id, new Date(w.clock.now().getTime() - DAY), new Date(w.clock.now().getTime() + 29 * DAY));
      await subscribeAndConfirm(w.t, w.shop, 'one@reader.example');
      const plan1 = async (subject: string, when: object) => {
        const b = (await post<{ id: string }>(w, '/api/broadcasts', { subject, bodyText: 'שלום', audienceKind: 'all' })).body;
        const rev = (await api<{ contentDigest: string }>(w.t, w.s, 'GET', `/api/broadcasts/${b.id}/review`)).body;
        const r = await post<{ ok: boolean }>(w, `/api/broadcasts/${b.id}/schedule`, { contentDigest: rev.contentDigest, ...when });
        assert.equal(r.body.ok, true, code2(r)); return b;
      };
      const b = await plan1('רחוק', { at: new Date(w.clock.now().getTime() + 2 * DAY).toISOString() });
      await w.clock.advance(HOUR);                                          // the period turns over, and its one send is used
      await activate(w.t, w.shop.id, plan.id, w.clock.now(), new Date(w.clock.now().getTime() + 30 * DAY));
      await plan1('עכשיו', { immediate: true }); await w.t.app.worker.drain();
      assert.equal(got(w, 'one@reader.example', 'עכשיו'), 1);
      await w.clock.advance(2 * DAY); await w.t.app.worker.drain();
      const row = (await broadcastById(w.t.db, w.shop.id, b.id))!;
      assert.equal(row.status, 'paused'); assert.equal(row.pausedReason, 'plan_limit');
      assert.equal(got(w, 'one@reader.example', 'רחוק'), 0);
    } finally { await w.t.drop(); }
  });
});
