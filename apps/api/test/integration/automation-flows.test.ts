/**
 * Automations as flows (docs/design/26 section 4): conditions, exits, group changes, owner notices, triggers and the trial,
 * through the owner's routes and the worker's own sweep and send jobs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { connectSuperuser } from '../helpers/db.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { activate, insertPlan } from '../helpers/billing.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { sweepAutomations, type AutomationStep, type AutomationView } from '../../src/domain/automations/service.ts';
import { sweepTenant } from '../../src/domain/automations/sweep.ts';
import { STEP_ORDER_SQL, STEP_PARENTS_SQL } from '../../src/domain/automations/flow.ts';
import type { Trial } from '../../src/domain/automations/trial.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR, D = 1440;
type World = { t: TestApp; clock: ManualClock; shop: TestTenant; s: Session };
type On = { ok: boolean; reason?: string; problems?: { stepId: string | null; code: string; through?: string[]; max?: number }[]; automation: AutomationView };

/** A Tuesday morning, far from Shabbat unless a test goes there. */
async function inWorld(label: string, fn: (w: World) => Promise<void>, env: Record<string, string> = {}, start = '2026-11-10T09:00:00.000Z'): Promise<void> {
  const clock = manualClock(start);
  const t = await createTestApp({ label, clock, env });
  try {
    const shop = await createTenant(t.db, 'shop'); await configureSender(t.db, shop.id);
    await fn({ t, clock, shop, s: await signIn(t, shop) });
  } finally { await t.drop(); }
}
const sql = <T extends object>(w: World, q: string, p: unknown[] = []) => w.t.db.withTenant(w.shop.id, (tx) => tx.query<T>(q, p));
const sweep = (w: World, billingEnabled = false) => sweepAutomations(w.t.db, w.t.app.queue, w.clock.now(), { billingEnabled, restPause: true, onError: (_id, e) => { throw e; } });
const tick = async (w: World): Promise<void> => { await sweep(w); await w.t.app.worker.drain(); };
const pass = async (w: World, ms: number): Promise<void> => { await w.clock.advance(ms); w.s = await signIn(w.t, w.shop, { email: `o${w.clock.now().getTime()}@shop.example` }); };
const post = async <T,>(w: World, url: string, body?: unknown) => { const r = await api<T>(w.t, w.s, 'POST', url, body); assert.ok(r.status < 500, `${url}: ${JSON.stringify(r.body)}`); return r; };
const patch = async <T,>(w: World, url: string, body: unknown) => { const r = await api<T>(w.t, w.s, 'PATCH', url, body); assert.ok(r.status < 500, `${url}: ${JSON.stringify(r.body)}`); return r; };
const one = async <T,>(r: Promise<{ status: number; body: T }>): Promise<T> => { const x = await r; assert.equal(x.status, 200, JSON.stringify(x.body)); return x.body; };
const errorOf = (r: { body: unknown }): string => (r.body as { error: string }).error;

const make = async (w: World, trigger: object = { kind: 'subscribed' }, name = 'סדרה'): Promise<AutomationView> => (await one(post<{ automation: AutomationView }>(w, '/api/automations', { name, trigger }))).automation;
const read = async (w: World, id: string): Promise<AutomationView> => (await one(api<{ automation: AutomationView }>(w.t, w.s, 'GET', `/api/automations/${id}`))).automation;
/** Adds a step and gives back its id. */
async function add(w: World, a: { id: string }, body: Record<string, unknown>): Promise<string> {
  const before = new Set((await read(w, a.id)).steps.map((s) => s.id));
  const v = (await one(post<{ automation: AutomationView }>(w, `/api/automations/${a.id}/steps`, body))).automation;
  return v.steps.find((s) => !before.has(s.id))!.id;
}
const message = (subject: string, delayMinutes: number, place: object = {}) => ({ kind: 'message', subject, delayMinutes, bodyText: `שלום, ${subject}`, ...place });
const turnOn = async (w: World, id: string): Promise<On> => { const a = await read(w, id); return one(post<On>(w, `/api/automations/${id}/activate`, { reviewDigest: a.reviewDigest, acknowledgeWarnings: true })); };
const start = async (w: World, id: string): Promise<void> => { const r = await turnOn(w, id); assert.equal(r.ok, true, JSON.stringify(r)); await w.clock.advance(60_000); };
const newGroup = async (w: World, name: string): Promise<string> => (await one(post<{ group: { id: string } }>(w, '/api/groups', { name }))).group.id;
const join = (w: World, group: string, id: string) => sql(w, `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'manual',$4) ON CONFLICT DO NOTHING`, [w.shop.id, group, id, w.clock.now()]);
const unjoin = (w: World, group: string, id: string) => sql(w, `DELETE FROM group_members WHERE group_id = $1 AND subscriber_id = $2`, [group, id]);
const inGroup = async (w: World, group: string): Promise<string[]> => (await sql<{ email: string }>(w, `SELECT s.email::text AS email FROM group_members m JOIN subscribers s ON s.id = m.subscriber_id WHERE m.group_id = $1 ORDER BY 1`, [group])).rows.map((x) => x.email);
const subjects = (w: World, address: string): string[] => w.t.outbound.to(address).filter((m) => String(m.tag ?? '').startsWith('dashboard') === false && /סדרה-/.test(m.subject)).map((m) => /סדרה-\S+/.exec(m.subject)![0].slice(5));
const stepOf = (a: AutomationView, id: string): AutomationStep => a.steps.find((s) => s.id === id)!;

const newDateField = async (w: World, name: string): Promise<string> => (await sql<{ id: string }>(w, `INSERT INTO subscriber_fields (tenant_id, name, kind, position, created_at) VALUES ($1,$2,'date',0,$3) RETURNING id`, [w.shop.id, name, w.clock.now()])).rows[0]!.id;
const setDate = (w: World, field: string, id: string, value: string) => sql(w, `INSERT INTO subscriber_field_values (tenant_id, subscriber_id, field_id, value_date, updated_at) VALUES ($1,$2,$3,$4,$5)`, [w.shop.id, id, field, value, w.clock.now()]);
const person = async (w: World, email: string): Promise<string> => { await subscribeAndConfirm(w.t, w.shop, email); return (await sql<{ id: string }>(w, `SELECT id FROM subscribers WHERE email = $1`, [email])).rows[0]!.id; };
/** To that moment. The worker was awake on the way: after a long jump it also looks a day before, as it does every minute. */
const until = async (w: World, iso: string): Promise<void> => {
  const left = (): number => Date.parse(iso) - w.clock.now().getTime(); assert.ok(left() > 0, iso);
  if (left() > 6 * DAY) { await pass(w, left() - DAY); await tick(w); }
  await pass(w, left()); await tick(w);
};

let n = 0;
async function newFile(w: World, name = 'מחירון.pdf'): Promise<string> {
  const r = await sql<{ id: string }>(w, `WITH f AS (INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key) VALUES ($1,$2,1024,repeat('b',64),$3) RETURNING id)
    INSERT INTO file_request_tokens (tenant_id, file_id, token) SELECT $1, id, $4 FROM f RETURNING file_id AS id`, [w.shop.id, name, `blob/${++n}`, 'a'.repeat(25) + 'abcdefghij'[n % 10]!]);
  return r.rows[0]!.id;
}
const askFor = (w: World, file: string, email: string) => sql(w,
  `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result, trust_basis, state, lane_id, resolved_at)
   SELECT $1, $2, id, $3::citext, 'pass', 'subscriber', 'granted', (SELECT (enum_range(NULL::delivery_lane))[1]), $4 FROM file_request_tokens WHERE file_id = $2`, [w.shop.id, file, email, w.clock.now()]);

describe('flows: conditions', () => {
  it('yes and no paths, then together again; the answer is given once and a later change does not move anyone', async () => {
    await inWorld('flowpaths', async (w) => {
      const file = await newFile(w); const a = await make(w);
      await add(w, a, message('סדרה-פתיחה', 0));
      const check = await add(w, a, { kind: 'check', delayMinutes: 2 * D, condition: { kind: 'file', fileId: file } });
      const yes = await add(w, a, message('סדרה-ביקש', 3 * D, { parentId: check, path: 'yes' }));
      await add(w, a, message('סדרה-לא-ביקש', 3 * D, { parentId: check, path: 'no' }));
      await add(w, a, message('סדרה-לכולם', 4 * D));
      await start(w, a.id);
      await subscribeAndConfirm(w.t, w.shop, 'asked@reader.example'); await subscribeAndConfirm(w.t, w.shop, 'quiet@reader.example');
      await tick(w); await w.clock.advance(HOUR); await askFor(w, file, 'asked@reader.example');
      await w.clock.advance(2 * DAY); await tick(w);
      let v = await read(w, a.id);
      assert.deepEqual(stepOf(v, check).answers, { yes: 1, no: 1 }); assert.equal(stepOf(v, yes).upcoming, 1);
      // The condition flips after it was answered: the person stays on the path they were put on, and gets one message, not two.
      await askFor(w, file, 'quiet@reader.example');
      await w.clock.advance(DAY); await tick(w); await tick(w);
      await w.clock.advance(DAY); await tick(w); await tick(w);
      assert.deepEqual(subjects(w, 'asked@reader.example'), ['פתיחה', 'ביקש', 'לכולם']);
      assert.deepEqual(subjects(w, 'quiet@reader.example'), ['פתיחה', 'לא-ביקש', 'לכולם']);
      v = await read(w, a.id); assert.deepEqual(v.people, { active: 0, finished: 2, left: 0 });
    });
  });

  it('"got message Z" and "is in group Y", with a smart group brought up to date first', async () => {
    await inWorld('flowkinds', async (w) => {
      const g = await newGroup(w, 'במייל');
      assert.equal((await post(w, `/api/groups/${g}/rule`, { rule: { match: 'all', conditions: [{ kind: 'source', op: 'is', value: 'inbound_email' }] } })).status, 200);
      const a = await make(w);
      const first = await add(w, a, message('סדרה-א', 0));
      const got = await add(w, a, { kind: 'check', delayMinutes: D, condition: { kind: 'message', messageId: first } });
      const member = await add(w, a, { kind: 'check', delayMinutes: D, condition: { kind: 'group', groupId: g } });
      await add(w, a, message('סדרה-קיבל', D, { parentId: got, path: 'yes' }));
      await add(w, a, message('סדרה-חבר', D, { parentId: member, path: 'yes' }));
      await start(w, a.id);
      await subscribeAndConfirm(w.t, w.shop, 'p@reader.example'); await tick(w); await w.clock.advance(DAY); await tick(w);
      assert.deepEqual(subjects(w, 'p@reader.example').sort(), ['א', 'חבר', 'קיבל'].sort());
      // A message another step asks about cannot be taken away under it.
      await post(w, `/api/automations/${a.id}/pause`);
      const b = await make(w, { kind: 'subscribed' }, 'שנייה'); const m = await add(w, b, message('סדרה-ב', 0));
      await add(w, b, { kind: 'check', delayMinutes: 5, condition: { kind: 'message', messageId: m } });
      assert.equal(errorOf(await api(w.t, w.s, 'DELETE', `/api/automations/${b.id}/steps/${m}`)), 'automation_step_in_condition');
    });
  });

  it('a path holds one more condition and no deeper, never starts before its condition, and a condition with steps is not removed', async () => {
    await inWorld('flowplace', async (w) => {
      const a = await make(w); const file = await newFile(w);
      const check = await add(w, a, { kind: 'check', delayMinutes: 100, condition: { kind: 'file', fileId: null } });
      const url = `/api/automations/${a.id}/steps`;
      const second = await add(w, a, { kind: 'check', delayMinutes: 200, parentId: check, path: 'yes', condition: { kind: 'file', fileId: file } });
      assert.equal(errorOf(await post(w, url, { kind: 'check', delayMinutes: 200, parentId: second, path: 'yes', condition: { kind: 'file', fileId: file } })), 'automation_check_in_path');
      assert.equal((await api(w.t, w.s, 'DELETE', `${url}/${second}`)).status, 200);
      assert.equal(errorOf(await post(w, url, message('x', 50, { parentId: check, path: 'yes' }))), 'automation_delay_order');
      assert.equal(errorOf(await post(w, url, message('x', 150, { parentId: check, path: 'maybe' }))), 'automation_place_invalid');
      const inside = await add(w, a, message('סדרה-בפנים', 150, { parentId: check, path: 'yes' }));
      assert.equal(errorOf(await patch(w, `${url}/${check}`, { delayMinutes: 151 })), 'automation_delay_order');
      assert.equal(errorOf(await api(w.t, w.s, 'DELETE', `${url}/${check}`)), 'automation_check_has_steps');
      const moved = (await one(patch<{ automation: AutomationView }>(w, `${url}/${inside}`, { parentId: check, path: 'no' }))).automation;
      assert.equal(stepOf(moved, inside).path, 'no');
      const out = (await one(patch<{ automation: AutomationView }>(w, `${url}/${inside}`, { parentId: null }))).automation;
      assert.equal(stepOf(out, inside).parentId, null);
      assert.equal((await api(w.t, w.s, 'DELETE', `${url}/${check}`)).status, 200);
    });
  });
});

describe('flows: one order', () => {
  it('the order the screen shows is the order the sweep moves people in', async () => {
    await inWorld('floworder', async (w) => {
      const a = await make(w); const checks: string[] = [];
      for (const [kind, delay, parent] of [['m', 60, -1], ['c', 30, -1], ['c', 60, -1], ['m', 60, 0], ['m', 60, 1], ['m', 30, 0], ['m', 60, -1], ['m', 90, 1], ['m', 90, 0], ['m', 90, -1], ['c', 60, 1], ['m', 60, 2], ['m', 60, 1], ['m', 95, 2]] as const) {
        const id = await add(w, a, kind === 'c' ? { kind: 'check', delayMinutes: delay, condition: { kind: 'file', fileId: null }, ...(parent >= 0 ? { parentId: checks[parent], path: 'no' } : {}) } : { kind: 'notify_owner', delayMinutes: delay, note: '', ...(parent >= 0 ? { parentId: checks[parent], path: 'yes' } : {}) });
        if (kind === 'c') checks.push(id);
      }
      const inSql = (await sql<{ id: string }>(w, `SELECT x.id FROM automation_steps x ${STEP_PARENTS_SQL} ORDER BY ${STEP_ORDER_SQL}`)).rows.map((x) => x.id);
      assert.deepEqual((await read(w, a.id)).steps.map((s) => s.id), inSql); assert.equal(inSql.length, 14);
    });
  });
});

describe('flows: leaving', () => {
  it('stops for the file, for a group and for leaving the list; the numbers say where and why', async () => {
    await inWorld('flowexits', async (w) => {
      const file = await newFile(w); const g = await newGroup(w, 'לקוחות'); const a = await make(w);
      await add(w, a, message('סדרה-1', 0)); const second = await add(w, a, message('סדרה-2', 2 * D));
      await one(patch(w, `/api/automations/${a.id}`, { exits: [{ kind: 'file', fileId: file }, { kind: 'group', groupId: g }] }));
      await start(w, a.id);
      const id: Record<string, string> = {};
      for (const who of ['asked', 'joined', 'removed', 'stays', 'before']) id[who] = await subscribeAndConfirm(w.t, w.shop, `${who}@reader.example`);
      await tick(w); await w.clock.advance(HOUR);
      await askFor(w, file, 'asked@reader.example'); await join(w, g, id['joined']!);
      assert.equal((await post(w, `/api/subscribers/${id['removed']}/unsubscribe`)).status, 200);
      await w.clock.advance(3 * DAY); await tick(w);
      for (const who of ['asked', 'joined', 'removed']) assert.deepEqual(subjects(w, `${who}@reader.example`), ['1'], who);
      assert.deepEqual(subjects(w, 'stays@reader.example'), ['1', '2']);
      w.s = await signIn(w.t, w.shop, { email: 'later@shop.example' });
      const v = await read(w, a.id);
      assert.deepEqual(stepOf(v, second).left, { file: 1, group: 1, removed: 1 });
      assert.equal(v.people.left, 3);
      // Asking again after a series that ended does not start it again.
      await w.clock.advance(HOUR); await tick(w); assert.deepEqual(subjects(w, 'asked@reader.example'), ['1']);
    });
  });

  it('a message held over Shabbat is not sent to someone who meanwhile asked for the file', async () => {
    // Friday 13 November 2026, 12:00 in Israel; candle lighting is hours away.
    await inWorld('flowshabbat', async (w) => {
      const file = await newFile(w); const a = await make(w); await add(w, a, message('סדרה-תזכורת', 5 * 60));
      await one(patch(w, `/api/automations/${a.id}`, { exits: [{ kind: 'file', fileId: null }] }));
      await start(w, a.id);
      await subscribeAndConfirm(w.t, w.shop, 'asks@reader.example'); await subscribeAndConfirm(w.t, w.shop, 'waits@reader.example'); await tick(w);
      await w.clock.advance(5 * HOUR); await tick(w);
      assert.equal(subjects(w, 'waits@reader.example').length, 0, 'held');
      assert.equal((await sql<{ n: string }>(w, `SELECT count(*)::text AS n FROM broadcast_recipients WHERE status = 'queued'`)).rows[0]!.n, '2');
      await askFor(w, file, 'asks@reader.example');
      // No sweep in between: the send job itself checks before the batch.
      await w.clock.advance(30 * HOUR); await w.t.app.worker.drain();
      assert.equal(subjects(w, 'waits@reader.example').length, 1); assert.equal(subjects(w, 'asks@reader.example').length, 0);
    }, { BROADCAST_REST_PAUSE: 'true' }, '2026-11-13T10:00:00.000Z');
  });

  it('leaving the trigger group stops the series; coming back goes on without repeating a message', async () => {
    await inWorld('flowback', async (w) => {
      const g = await newGroup(w, 'קורס'); const a = await make(w, { kind: 'joined_group', groupId: g });
      await add(w, a, message('סדרה-1', 0)); await add(w, a, message('סדרה-2', 2 * D)); await start(w, a.id);
      const id = await subscribeAndConfirm(w.t, w.shop, 'p@reader.example'); await join(w, g, id); await tick(w);
      await unjoin(w, g, id); await w.clock.advance(3 * DAY); await tick(w);
      assert.deepEqual(subjects(w, 'p@reader.example'), ['1']);
      await join(w, g, id); await tick(w); await w.clock.advance(2 * DAY); await tick(w); await tick(w);
      assert.deepEqual(subjects(w, 'p@reader.example'), ['1', '2']);
      assert.deepEqual((await sql(w, `SELECT round, status, left_reason FROM automation_runs ORDER BY round`)).rows, [{ round: 1, status: 'left', left_reason: 'left_group' }, { round: 2, status: 'finished', left_reason: null }]);
      // However often they go in and out, it ends.
      for (let i = 0; i < 8; i++) { await sql(w, `UPDATE automation_runs SET status = 'left', left_reason = 'left_group' WHERE status = 'finished'`); await w.clock.advance(60_000); await unjoin(w, g, id); await tick(w); await join(w, g, id); await tick(w); }
      assert.equal((await sql<{ n: number }>(w, `SELECT max(round) AS n FROM automation_runs`)).rows[0]!.n, 5);
    });
  });
});

describe('flows: actions', () => {
  it('adds, removes and tells the owner, each once; another automation picks the person up from the group', async () => {
    await inWorld('flowacts', async (w) => {
      const from = await newGroup(w, 'מתעניינים'), to = await newGroup(w, 'לקוחות');
      const a = await make(w, { kind: 'joined_group', groupId: from }, 'ראשונה');
      await add(w, a, message('סדרה-שלום', 0));
      await add(w, a, { kind: 'add_to_group', delayMinutes: D, groupId: to });
      await add(w, a, { kind: 'remove_from_group', delayMinutes: D, groupId: from });
      const tell = await add(w, a, { kind: 'notify_owner', delayMinutes: D, note: 'כדאי להתקשר אליהם https://x.example/a' });
      await add(w, a, message('סדרה-אחרי', 2 * D));
      const b = await make(w, { kind: 'joined_group', groupId: to }, 'שנייה'); await add(w, b, message('סדרה-לקוח', 0));
      await start(w, a.id); await start(w, b.id);
      const id = await subscribeAndConfirm(w.t, w.shop, 'p@reader.example'); await join(w, from, id); await tick(w);
      await w.clock.advance(DAY); await tick(w); await tick(w);
      assert.deepEqual(await inGroup(w, to), ['p@reader.example']); assert.deepEqual(await inGroup(w, from), []);
      const notices = () => w.t.outbound.sent.filter((m) => m.tag === 'dashboard:automation_notice');
      assert.equal(notices().length, 1); assert.match(notices()[0]!.textBody, /p@reader\.example/); assert.match(notices()[0]!.textBody, /כדאי להתקשר/); assert.doesNotMatch(notices()[0]!.textBody, /https/);
      await w.clock.advance(DAY); await tick(w); await tick(w);
      // The flow took them out of its own trigger group, so that is not "left the group".
      assert.deepEqual(subjects(w, 'p@reader.example'), ['שלום', 'לקוח', 'אחרי']);
      assert.equal(notices().length, 1); assert.equal(stepOf(await read(w, a.id).catch(async () => { w.s = await signIn(w.t, w.shop, { email: 'z@shop.example' }); return read(w, a.id); }), tell).sent, 1);
    });
  });

  it('owner notices are gathered: one mail an hour however many arrive', async () => {
    await inWorld('flowtell', async (w) => {
      const a = await make(w); await add(w, a, { kind: 'notify_owner', delayMinutes: 0, note: '' }); await start(w, a.id);
      for (let i = 0; i < 3; i++) { await subscribeAndConfirm(w.t, w.shop, `n${i}@reader.example`); await tick(w); await w.clock.advance(60_000); }
      const notices = () => w.t.outbound.sent.filter((m) => m.tag === 'dashboard:automation_notice');
      assert.equal(notices().length, 1); await w.clock.advance(HOUR); await tick(w);
      assert.equal(notices().length, 2); assert.match(notices()[1]!.textBody, /n1@reader\.example\nn2@reader\.example/);
    });
  });

  it('a group a scheduled mailing holds still is changed only after the mailing goes, and the mailing is not disturbed', async () => {
    await inWorld('flowheld', async (w) => {
      const g = await newGroup(w, 'קהל'); const old = await subscribeAndConfirm(w.t, w.shop, 'old@reader.example'); await join(w, g, old);
      const a = await make(w); const act = await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: g }); await add(w, a, message('סדרה-המשך', 10)); await start(w, a.id);
      const b = (await one(post<{ id: string }>(w, '/api/broadcasts', { subject: 'מתוזמן', bodyText: 'שלום', audienceKind: 'group', audienceGroupId: g })));
      const rev = await one(api<{ contentDigest: string }>(w.t, w.s, 'GET', `/api/broadcasts/${b.id}/review`));
      assert.equal((await one(post<{ ok: boolean }>(w, `/api/broadcasts/${b.id}/schedule`, { contentDigest: rev.contentDigest, at: new Date(w.clock.now().getTime() + HOUR).toISOString() }))).ok, true);
      await subscribeAndConfirm(w.t, w.shop, 'new@reader.example'); await tick(w);
      assert.deepEqual(await inGroup(w, g), ['old@reader.example']); assert.equal(stepOf(await read(w, a.id), act).waiting, 1);
      await w.clock.advance(20 * 60_000); await tick(w); assert.deepEqual(subjects(w, 'new@reader.example'), ['המשך'], 'the series itself does not wait');
      await w.clock.advance(HOUR); await w.t.app.worker.drain();
      assert.deepEqual(w.t.outbound.sent.filter((m) => m.subject.includes('מתוזמן')).map((m) => m.to), ['old@reader.example'], 'not paused, and only who was reviewed');
      await tick(w); assert.deepEqual(await inGroup(w, g), ['new@reader.example', 'old@reader.example']);
    });
  });

  it('two flows that would send people round in a circle: the second is refused, by name', async () => {
    await inWorld('flowloop', async (w) => {
      const x = await newGroup(w, 'איקס'), y = await newGroup(w, 'ווי');
      const a = await make(w, { kind: 'joined_group', groupId: x }, 'הלוך'); await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: y });
      const b = await make(w, { kind: 'joined_group', groupId: y }, 'חזור'); await add(w, b, { kind: 'add_to_group', delayMinutes: 0, groupId: x });
      await start(w, a.id);
      const r = await turnOn(w, b.id); assert.equal(r.reason, 'flow_refused'); assert.equal(r.problems![0]!.code, 'loop'); assert.deepEqual(r.problems![0]!.through, ['הלוך']);
      // Turning one off opens the way.
      await post(w, `/api/automations/${a.id}/pause`); assert.equal((await turnOn(w, b.id)).ok, true);
      const again = await turnOn(w, a.id); assert.equal(again.problems![0]!.code, 'loop');
    });
  });

  it('a group a flow changes cannot become smart, be deleted, or be used by a flow once archived', async () => {
    await inWorld('flowgroup', async (w) => {
      const g = await newGroup(w, 'יעד'); const a = await make(w); await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: g });
      assert.equal(errorOf(await post(w, `/api/groups/${g}/rule`, { rule: { match: 'all', conditions: [{ kind: 'joined', op: 'within', days: 3 }] } })), 'group_changed_by_automation');
      assert.equal((await api(w.t, w.s, 'DELETE', `/api/groups/${g}`)).status, 409);
      await sql(w, `UPDATE groups SET archived_at = $1 WHERE id = $2`, [w.clock.now(), g]);
      const r = await turnOn(w, a.id); assert.deepEqual([r.reason, r.problems![0]!.code], ['flow_refused', 'group_unusable']);
      const smart = await newGroup(w, 'חכמה'); await post(w, `/api/groups/${smart}/rule`, { rule: { match: 'all', conditions: [{ kind: 'joined', op: 'within', days: 3 }] } });
      assert.equal(errorOf(await post(w, `/api/automations/${a.id}/steps`, { kind: 'add_to_group', delayMinutes: 0, groupId: smart })), 'automation_action_group_invalid');
    });
  });
});

describe('flows: triggers', () => {
  it('a fixed date reaches who is on the list at that moment, once, and must still be ahead', async () => {
    await inWorld('flowdate', async (w) => {
      await subscribeAndConfirm(w.t, w.shop, 'here@reader.example');
      assert.equal(errorOf(await post(w, '/api/automations', { name: 'עבר', trigger: { kind: 'fixed_date', at: new Date(w.clock.now().getTime() - 1).toISOString() } })), 'automation_date_past');
      const at = new Date(w.clock.now().getTime() + 2 * HOUR);
      const a = await make(w, { kind: 'fixed_date', at: at.toISOString() }); await add(w, a, message('סדרה-יום', 0));
      assert.equal((await read(w, a.id)).trigger.people, 1, 'the review says how many');
      await start(w, a.id); await tick(w); assert.equal(subjects(w, 'here@reader.example').length, 0);
      await w.clock.advance(HOUR); await subscribeAndConfirm(w.t, w.shop, 'intime@reader.example');
      await w.clock.advance(HOUR); await tick(w); await subscribeAndConfirm(w.t, w.shop, 'after@reader.example'); await tick(w); await tick(w);
      assert.deepEqual(['here', 'intime', 'after'].map((x) => subjects(w, `${x}@reader.example`).length), [1, 1, 0]);
      const late = await make(w, { kind: 'fixed_date', at: new Date(w.clock.now().getTime() + HOUR).toISOString() }, 'מאוחרת'); await add(w, late, message('סדרה-מאוחר', 0));
      await w.clock.advance(2 * HOUR); assert.equal((await turnOn(w, late.id)).reason, 'date_past');
    });
  });

  it('asked for any file: once, whichever file', async () => {
    await inWorld('flowany', async (w) => {
      const f1 = await newFile(w, 'א.pdf'), f2 = await newFile(w, 'ב.pdf');
      const a = await make(w, { kind: 'any_file_requested' }); await add(w, a, message('סדרה-קובץ', 0));
      await subscribeAndConfirm(w.t, w.shop, 'early@reader.example'); await askFor(w, f1, 'early@reader.example'); await w.clock.advance(60_000);
      await start(w, a.id); await subscribeAndConfirm(w.t, w.shop, 'p@reader.example');
      await askFor(w, f2, 'p@reader.example'); await askFor(w, f2, 'stranger@reader.example'); await tick(w); await w.clock.advance(HOUR); await askFor(w, f1, 'p@reader.example'); await tick(w);
      assert.deepEqual(['p', 'early', 'stranger'].map((x) => subjects(w, `${x}@reader.example`).length), [1, 0, 0]);
    });
  });

  it('a yearly date stays hidden until a field exists, then writes to each person every year', async () => {
    await inWorld('flowyear', async (w) => {
      assert.deepEqual((await one(api<{ dateFields: unknown[] }>(w.t, w.s, 'GET', '/api/automations'))).dateFields, []);
      assert.equal(errorOf(await post(w, '/api/automations', { name: 'ש', trigger: { kind: 'yearly_date', fieldId: 'birthday' } })), 'automation_field_not_found');
      const p = await subscribeAndConfirm(w.t, w.shop, 'p@reader.example'), q = await subscribeAndConfirm(w.t, w.shop, 'leap@reader.example');
      const birthday = await newDateField(w, 'יום הולדת'); await setDate(w, birthday, p, '1990-11-12'); await setDate(w, birthday, q, '1992-02-29');
        const a = await make(w, { kind: 'yearly_date', fieldId: birthday }); await add(w, a, message('סדרה-מזלטוב', 0)); await start(w, a.id);
        await tick(w); assert.equal(subjects(w, 'p@reader.example').length, 0);
        await until(w, '2026-11-12T06:59:00.000Z'); assert.equal(subjects(w, 'p@reader.example').length, 0, '08:59 in Israel');
        await until(w, '2026-11-12T07:01:00.000Z'); await tick(w); assert.equal(subjects(w, 'p@reader.example').length, 1);
        await until(w, '2027-02-28T08:00:00.000Z'); assert.equal(subjects(w, 'leap@reader.example').length, 1, 'the 28th in a plain year');
        await until(w, '2027-11-12T08:00:00.000Z'); await until(w, '2027-11-14T08:00:00.000Z'); assert.equal(subjects(w, 'p@reader.example').length, 2, 'and again a year later');
        // Without the field nobody would ever get in again, so it cannot be deleted from under the automation.
        const use = await one(api<{ blocking: { kind: string; id: string }[] }>(w.t, w.s, 'GET', `/api/subscriber-fields/${birthday}/use`));
        assert.deepEqual(use.blocking.map((x) => [x.kind, x.id]), [['automation', a.id]]);
    });
  });

  it('a message of the flow itself is asked about this year, not about last year', async () => {
    await inWorld('flowyearask', async (w) => {
      const p = await person(w, 'p@reader.example'); const f = await newDateField(w, 'יום הולדת'); await setDate(w, f, p, '1990-11-12');
      const a = await make(w, { kind: 'yearly_date', fieldId: f });
      const gate = await add(w, a, { kind: 'check', delayMinutes: 0, condition: { kind: 'file', fileId: null } });
      const m = await add(w, a, message('סדרה-מתנה', 0, { parentId: gate, path: 'yes' }));
      const ask = await add(w, a, { kind: 'check', delayMinutes: 60, condition: { kind: 'message', messageId: m } });
      await add(w, a, message('סדרה-קיבלת', 60, { parentId: ask, path: 'yes' })); await add(w, a, message('סדרה-לאקיבלת', 60, { parentId: ask, path: 'no' }));
      await start(w, a.id); const file = await newFile(w); await askFor(w, file, 'p@reader.example');
      await until(w, '2026-11-12T08:30:00.000Z'); await until(w, '2026-11-12T10:00:00.000Z');
      assert.deepEqual(subjects(w, 'p@reader.example'), ['מתנה', 'קיבלת']);
      { const su = await connectSuperuser(w.t.database); await su.query(`DELETE FROM file_requests WHERE tenant_id = $1`, [w.shop.id]); await su.end(); }
      await until(w, '2027-11-12T10:00:00.000Z'); await tick(w);
      assert.deepEqual(subjects(w, 'p@reader.example'), ['מתנה', 'קיבלת', 'לאקיבלת']);
    });
  });
});

describe('flows: again, when the owner chose it', () => {
  const again = (w: World, id: string, repeatMonths: unknown) => patch<{ automation: AutomationView }>(w, `/api/automations/${id}`, { repeatMonths });

  it('"birthday this week": once for ever by default, every year when chosen, and an hour or a day in the calendar does not lose a year', async () => {
    await inWorld('flowbirthday', async (w) => {
      const [p, leap] = [await person(w, 'p@reader.example'), await person(w, 'leap@reader.example')] as [string, string];
      const f = await newDateField(w, 'יום הולדת'); await setDate(w, f, p, '1990-11-20'); await setDate(w, f, leap, '1992-02-29');
      const week = await newGroup(w, 'השבוע'); await one(post(w, `/api/groups/${week}/rule`, { rule: { match: 'all', conditions: [{ kind: 'field', op: 'day_within', fieldId: f, value: 7 }] } }));
      const once = await make(w, { kind: 'joined_group', groupId: week }, 'פעם'); await add(w, once, message('סדרה-פעם', 0));
      const yearly = await make(w, { kind: 'joined_group', groupId: week }, 'כל שנה'); await add(w, yearly, message('סדרה-שוב', 0));
      assert.equal((await read(w, once.id)).trigger.byDate, true); assert.equal(once.repeatMonths, null);
      assert.equal((await one(again(w, yearly.id, 6))).automation.repeatMonths, 6);
      await start(w, once.id); await start(w, yearly.id);
      for (const year of [2026, 2027, 2028]) for (const day of ['11-13T22:05', '11-14T18:00', '11-16T08:00', '11-22T08:00', '12-20T08:00']) { await until(w, `${year}-${day}:00.000Z`); }
      assert.deepEqual(subjects(w, 'p@reader.example').sort(), ['פעם', 'שוב', 'שוב', 'שוב']);
      for (const day of ['2029-02-20', '2029-02-22', '2029-02-25', '2029-03-04']) await until(w, `${day}T08:00:00.000Z`);
      assert.equal(subjects(w, 'leap@reader.example').filter((x) => x === 'שוב').length, 1);
    });
  });

  it('not before the months passed, not without coming back, and never twice for one return, also with two workers and a pause between', async () => {
    await inWorld('flowagain', async (w) => {
      const p = await person(w, 'p@reader.example'); const g = await newGroup(w, 'חברים');
      const a = await make(w, { kind: 'joined_group', groupId: g }); await add(w, a, message('סדרה-א', 0)); const second = await add(w, a, message('סדרה-ב', D));
      await one(again(w, a.id, 3)); await start(w, a.id);
      await join(w, g, p); await tick(w); await pass(w, 2 * DAY); await tick(w); await tick(w);
      assert.deepEqual(subjects(w, 'p@reader.example'), ['א', 'ב']);
      // Still a member after four months: nothing happened, so nothing is sent.
      await pass(w, 120 * DAY); await tick(w); assert.equal(subjects(w, 'p@reader.example').length, 2);
      await unjoin(w, g, p); await join(w, g, p); await Promise.all([sweep(w), sweep(w), sweep(w)]); await tick(w);
      assert.deepEqual(subjects(w, 'p@reader.example'), ['א', 'ב', 'א']);
      await one(post(w, `/api/automations/${a.id}/pause`)); await start(w, a.id); await tick(w);
      await pass(w, 2 * DAY); await tick(w); await tick(w);
      assert.deepEqual(subjects(w, 'p@reader.example'), ['א', 'ב', 'א', 'ב']);
      assert.equal(stepOf(await read(w, a.id), second).sent, 2);
      // Back after a month: too soon, and it is not sent later either.
      await pass(w, 30 * DAY); await unjoin(w, g, p); await join(w, g, p); await tick(w); await pass(w, 70 * DAY); await tick(w);
      assert.equal(subjects(w, 'p@reader.example').length, 4);
    });
  });

  it('asking for a file again counts; suppression still stops it; switching it on does not reach back', async () => {
    await inWorld('flowfileagain', async (w) => {
      await person(w, 'p@reader.example'); await person(w, 'gone@reader.example'); const file = await newFile(w);
      const a = await make(w, { kind: 'file_requested', fileId: file }); await add(w, a, message('סדרה-א', 0)); await start(w, a.id);
      const both = async () => { await askFor(w, file, 'p@reader.example'); await askFor(w, file, 'gone@reader.example'); await tick(w); await tick(w); };
      await both(); await pass(w, 40 * DAY); await both(); assert.equal(subjects(w, 'p@reader.example').length, 1, 'once is the default');
      await one(post(w, `/api/automations/${a.id}/pause`)); const stale = (await read(w, a.id)).reviewDigest; await one(again(w, a.id, 1));
      assert.equal((await post(w, `/api/automations/${a.id}/activate`, { reviewDigest: stale, acknowledgeWarnings: true })).status, 409, 'the choice is part of what is approved');
      await start(w, a.id); await tick(w); assert.equal(subjects(w, 'p@reader.example').length, 1, 'the request from before the choice does not count');
      await sql(w, `INSERT INTO suppressions (tenant_id, email, reason, permanent, created_at) VALUES ($1,'gone@reader.example','hard_bounce',true,$2)`, [w.shop.id, w.clock.now()]);
      await pass(w, HOUR); await both();
      assert.equal(subjects(w, 'p@reader.example').length, 2); assert.equal(subjects(w, 'gone@reader.example').length, 1);
    });
  });

  it('twelve months are counted in days: the same date next year is a year, even an hour earlier', async () => {
    await inWorld('flowsameday', async (w) => {
      const p = await person(w, 'p@reader.example'); const g = await newGroup(w, 'חברים');
      const a = await make(w, { kind: 'joined_group', groupId: g }); await add(w, a, message('סדרה-א', 0)); await one(again(w, a.id, 12)); await start(w, a.id);
      await join(w, g, p); await tick(w); await tick(w);
      await until(w, '2027-11-09T08:00:00.000Z'); await unjoin(w, g, p); await join(w, g, p); await tick(w); assert.equal(subjects(w, 'p@reader.example').length, 1);
      await until(w, '2027-11-10T07:00:00.000Z'); await unjoin(w, g, p); await join(w, g, p); await tick(w); await tick(w); assert.equal(subjects(w, 'p@reader.example').length, 2);
    });
  });

  it('refuses a number that is not one, and a choice on a date that has its own rhythm', async () => {
    await inWorld('flowrepeatbad', async (w) => {
      const a = await make(w); for (const bad of [0, 25, 1.5, '3', true]) assert.equal(errorOf(await again(w, a.id, bad)), 'automation_repeat_invalid', String(bad));
      const d = await make(w, { kind: 'fixed_date', at: '2026-12-01T07:00:00.000Z' }, 'חג'); assert.equal(errorOf(await again(w, d.id, 3)), 'automation_repeat_invalid');
      await one(again(w, a.id, 3)); assert.equal((await one(patch<{ automation: AutomationView }>(w, `/api/automations/${a.id}`, { trigger: { kind: 'fixed_date', at: '2026-12-01T07:00:00.000Z' } }))).automation.repeatMonths, null);
    });
  });
});

describe('flows: what the owner approved', () => {
  it('the digest covers conditions, places, actions, exits and the rule of a smart group', async () => {
    await inWorld('flowdigest', async (w) => {
      const file = await newFile(w), g = await newGroup(w, 'א'), h = await newGroup(w, 'ב');
      const RULE = (days: number) => ({ rule: { match: 'all', conditions: [{ kind: 'joined', op: 'within', days }] } });
      const smart = await newGroup(w, 'חכמה'); await post(w, `/api/groups/${smart}/rule`, RULE(5));
      const a = await make(w); const m = await add(w, a, message('סדרה-1', 100));
      const check = await add(w, a, { kind: 'check', delayMinutes: 0, condition: { kind: 'file', fileId: file } });
      const act = await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: g });
      const tell = await add(w, a, { kind: 'notify_owner', delayMinutes: 0, note: 'א' });
      const url = `/api/automations/${a.id}`;
      const changes: (() => Promise<unknown>)[] = [
        () => patch(w, `${url}/steps/${check}`, { condition: { kind: 'file', fileId: null } }), () => patch(w, `${url}/steps/${check}`, { condition: { kind: 'group', groupId: smart } }),
        () => post(w, `/api/groups/${smart}/rule`, RULE(6)), () => patch(w, `${url}/steps/${m}`, { parentId: check, path: 'yes' }), () => patch(w, `${url}/steps/${m}`, { parentId: check, path: 'no' }),
        () => patch(w, `${url}/steps/${act}`, { groupId: h }), () => patch(w, `${url}/steps/${tell}`, { note: 'ב' }), () => patch(w, url, { exits: [{ kind: 'group', groupId: h }] }), () => patch(w, url, { exits: [] }), () => patch(w, url, { repeatMonths: 3 }),
        () => patch(w, `/api/broadcasts/${m}`, { subject: 'סדרה-אחר' }), () => patch(w, url, { trigger: { kind: 'any_file_requested' } }),
      ];
      for (const [i, change] of changes.entries()) {
        const old = (await read(w, a.id)).reviewDigest; await change();
        const r = await post(w, `${url}/activate`, { reviewDigest: old, acknowledgeWarnings: true });
        assert.equal(r.status, 409, `change ${i} did not make the old approval stale`);
      }
      assert.equal((await turnOn(w, a.id)).ok, true);
      for (const r of [await patch(w, `${url}/steps/${tell}`, { note: 'ג' }), await patch(w, url, { exits: [] }), await api(w.t, w.s, 'DELETE', `${url}/steps/${act}`)]) assert.equal(errorOf(r), 'automation_active');
    });
  });
});

describe('flows: pause, edits and people halfway', () => {
  it('a pause in the middle: edits apply to who is halfway, nothing repeats, and an exit that came while off counts', async () => {
    await inWorld('flowpause', async (w) => {
      const file = await newFile(w); const a = await make(w);
      await add(w, a, message('סדרה-1', 0)); const second = await add(w, a, message('סדרה-2', 5 * D)); await add(w, a, message('סדרה-3', 6 * D));
      await one(patch(w, `/api/automations/${a.id}`, { exits: [{ kind: 'file', fileId: file }] }));
      await start(w, a.id);
      await subscribeAndConfirm(w.t, w.shop, 'half@reader.example'); await subscribeAndConfirm(w.t, w.shop, 'asks@reader.example'); await tick(w);
      await pass(w, 2 * DAY); await post(w, `/api/automations/${a.id}/pause`); await askFor(w, file, 'asks@reader.example');
      await one(patch(w, `/api/automations/${a.id}/steps/${second}`, { delayMinutes: 3 * D }));
      const added = await add(w, a, message('סדרה-חדש', 3 * D + 1));
      await start(w, a.id); await tick(w);
      await w.clock.advance(DAY + HOUR); await tick(w); await tick(w); await w.clock.advance(3 * DAY); await tick(w); await tick(w);
      assert.deepEqual(subjects(w, 'half@reader.example'), ['1', '2', '3'], 'the new message is for people who come after it');
      assert.deepEqual(subjects(w, 'asks@reader.example'), ['1']);
      assert.equal((await sql<{ outcome: string }>(w, `SELECT outcome FROM automation_run_steps WHERE step_id = $1`, [added])).rows[0]!.outcome, 'added_later');
    });
  });

  it('a message on its way to somebody, or stuck there, is not removed with its step or its automation', async () => {
    await inWorld('flowinflight', async (w) => {
      const a = await make(w); const m = await add(w, a, message('סדרה-1', 0)); await start(w, a.id);
      await subscribeAndConfirm(w.t, w.shop, 'p@reader.example'); await sweep(w); await post(w, `/api/automations/${a.id}/pause`);
      const claim = (status: string) => sql(w, `UPDATE broadcast_recipients SET status = $1::recipient_status WHERE broadcast_id = $2`, [status, m]);
      await claim('sending');
      for (const url of [`/api/automations/${a.id}/steps/${m}`, `/api/automations/${a.id}`]) { const r = await api(w.t, w.s, 'DELETE', url); assert.equal(r.status, 409, url); assert.equal(errorOf(r), 'automation_still_sending'); }
      assert.equal((await read(w, a.id)).steps.length, 1);
      await claim('queued'); assert.equal((await api(w.t, w.s, 'DELETE', `/api/automations/${a.id}/steps/${m}`)).status, 200, 'nobody was reached');
    });
  });

  it('people halfway when the change was installed go on from where they were, and get nothing twice', async () => {
    await inWorld('flowhalf', async (w) => {
      const a = await make(w); await add(w, a, message('סדרה-1', 0)); await add(w, a, message('סדרה-2', 2 * D)); await start(w, a.id);
      await subscribeAndConfirm(w.t, w.shop, 'p@reader.example'); await tick(w); await w.clock.advance(DAY);
      // The state migration 0386 leaves behind: messages sent and queued, and no run.
      const su = await connectSuperuser(w.t.database); await su.query(`DELETE FROM automation_runs`); await su.end();
      await tick(w); await tick(w); assert.deepEqual(subjects(w, 'p@reader.example'), ['1']);
      await w.clock.advance(DAY + 60_000); await tick(w); await tick(w); assert.deepEqual(subjects(w, 'p@reader.example'), ['1', '2']);
    });
  });

  it('two workers at once: nobody is let in, answered, moved or mailed twice', async () => {
    await inWorld('flowtwo', async (w) => {
      const g = await newGroup(w, 'יעד'); const flows: string[] = [];
      for (const name of ['אחת', 'שתיים', 'שלוש']) {
        const a = await make(w, { kind: 'subscribed' }, name); flows.push(a.id); await add(w, a, message(`סדרה-${name}`, 0));
        const c = await add(w, a, { kind: 'check', delayMinutes: 0, condition: { kind: 'file', fileId: null } });
        await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: g, parentId: c, path: 'no' }); await add(w, a, { kind: 'notify_owner', delayMinutes: 0, note: name });
        await start(w, a.id);
      }
      const people = ['a', 'b', 'c', 'd']; for (const p of people) await subscribeAndConfirm(w.t, w.shop, `${p}@reader.example`);
      const at = w.clock.now();
      const turn = () => w.t.db.withTenant(w.shop.id, (tx) => sweepTenant(tx, w.t.app.queue, w.shop.id, at, { billingEnabled: false, batch: 3 }));
      for (let i = 0; i < 4; i++) await Promise.all([turn(), turn(), turn()]);
      await w.t.app.worker.drain();
      for (const p of people) assert.equal(subjects(w, `${p}@reader.example`).length, 3, p);
      assert.equal((await inGroup(w, g)).length, 4);
      assert.equal((await sql<{ n: string }>(w, `SELECT count(*)::text AS n FROM automation_runs`)).rows[0]!.n, '12');
      const told = w.t.outbound.sent.filter((m) => m.tag === 'dashboard:automation_notice').flatMap((m) => m.textBody.split('\n').filter((l) => l.includes('@reader')));
      assert.ok(told.length <= 12, 'nobody is reported twice'); assert.equal(flows.length, 3);
    });
  });
});

describe('flows: the trial', () => {
  it('walks the whole path for a person or a made-up one, moves mail past Shabbat, and writes nothing', async () => {
    // Thursday; two days later is Shabbat.
    await inWorld('flowtrial', async (w) => {
      const file = await newFile(w), g = await newGroup(w, 'לקוחות'); const a = await make(w);
      await add(w, a, message('סדרה-1', 0));
      const check = await add(w, a, { kind: 'check', delayMinutes: D, condition: { kind: 'file', fileId: file } });
      const yes = await add(w, a, message('סדרה-כן', 2 * D, { parentId: check, path: 'yes' })); const no = await add(w, a, message('סדרה-לא', 2 * D, { parentId: check, path: 'no' }));
      await add(w, a, { kind: 'add_to_group', delayMinutes: 2 * D, groupId: g });
      const member = await add(w, a, { kind: 'check', delayMinutes: 2 * D, condition: { kind: 'group', groupId: g } });
      const p = await subscribeAndConfirm(w.t, w.shop, 'p@reader.example'); await askFor(w, file, 'p@reader.example');
      const tables = ['automation_runs', 'automation_run_steps', 'broadcast_recipients', 'group_members', 'jobs', 'audit_log'];
      const count = async () => { const out: string[] = []; for (const t of tables) out.push((await sql<{ n: string }>(w, `SELECT count(*)::text AS n FROM ${t}`)).rows[0]!.n); return out; };
      const before = await count();
      const trial = async (q: string) => (await one(api<{ trial: Trial }>(w.t, w.s, 'GET', `/api/automations/${a.id}/trial${q}`))).trial;
      const real = await trial(`?subscriberId=${p}`);
      assert.equal(real.person!.email, 'p@reader.example');
      assert.deepEqual(real.entries.map((e) => e.result), ['happens', 'yes', 'happens', 'happens', 'yes']);
      const sat = real.entries.find((e) => e.stepId === yes)!;
      assert.equal(sat.at, '2026-11-14T09:00:00.000Z'); assert.ok(sat.goesAt > '2026-11-14T16:00:00.000Z' && sat.goesAt < '2026-11-14T20:00:00.000Z', sat.goesAt);
      assert.equal(real.entries.at(-1)!.stepId, member);
      const made = await trial(''); assert.equal(made.person, null); assert.ok(made.entries.some((e) => e.stepId === no) && !made.entries.some((e) => e.stepId === yes));
      const picked = await trial(`?yes=${check}`); assert.ok(picked.entries.some((e) => e.stepId === yes)); assert.equal(picked.entries.find((e) => e.stepId === check)!.chosen, true);
      assert.deepEqual(await count(), before);
      assert.equal((await api(w.t, w.s, 'GET', `/api/automations/${a.id}/trial?subscriberId=${a.id}`)).status, 404);
      assert.equal(w.t.outbound.sent.filter((m) => m.subject.includes('סדרה-')).length, 0);
    }, { BROADCAST_REST_PAUSE: 'true' }, '2026-11-12T09:00:00.000Z');
  });
});

describe('flows: one business never touches another', () => {
  it('every new table is closed to another tenant, for reading and for writing, and rows cannot point across', async () => {
    await inWorld('flowrls', async (w) => {
      const other = await createTenant(w.t.db, 'other'); const g = await newGroup(w, 'שלנו');
      const a = await make(w); const act = await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: g });
      await one(patch(w, `/api/automations/${a.id}`, { exits: [{ kind: 'file', fileId: null }] })); await start(w, a.id);
      await subscribeAndConfirm(w.t, w.shop, 'p@reader.example'); await tick(w);
      for (const t of ['automation_steps', 'automation_exits', 'automation_runs', 'automation_run_steps']) {
        const mine = await sql<{ n: string }>(w, `SELECT count(*)::text AS n FROM ${t}`); assert.equal(mine.rows[0]!.n, '1', t);
        const theirs = await w.t.db.withTenant(other.id, (tx) => tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${t}`)); assert.equal(theirs.rows[0]!.n, '0', t);
        await assert.rejects(w.t.db.withTenant(other.id, (tx) => tx.query(`INSERT INTO ${t} SELECT * FROM jsonb_populate_record(NULL::${t}, $1)`, [JSON.stringify({ tenant_id: w.shop.id })])), /row-level security|null value/, t);
      }
      // Even inside one's own tenant id, a foreign group or automation is not a thing that can be pointed at.
      await assert.rejects(w.t.db.withTenant(other.id, (tx) => tx.query(`INSERT INTO automation_steps (tenant_id, automation_id, kind, position, delay_minutes, since, group_id) VALUES ($1,$2,'add_to_group',9,0,$3,$4)`, [other.id, a.id, w.clock.now(), g])), /foreign key/);
      const so = await signIn(w.t, other);
      for (const [m, u] of [['GET', ''], ['GET', '/trial'], ['PATCH', `/steps/${act}`], ['DELETE', `/steps/${act}`]] as const) assert.equal((await api(w.t, so, m, `/api/automations/${a.id}${u}`, m === 'GET' ? undefined : {})).status, 404, `${m} ${u}`);
    });
  });

  it('with a plan: nobody past the limit is mailed, the screen is told, they wait at the message, and room lets them on', async () => {
    await inWorld('flowplan', async (w) => {
      const a = await make(w); const m = await add(w, a, message('סדרה-1', 0)); await add(w, a, { kind: 'notify_owner', delayMinutes: 0, note: '' }); await start(w, a.id);
      const from = new Date(w.clock.now().getTime() - DAY), to = new Date(w.clock.now().getTime() + 30 * DAY);
      await activate(w.t, w.shop.id, (await insertPlan(w.t, { periodBroadcastSends: 2, maxActiveSubscribers: 1000 })).id, from, to);
      for (const p of ['a', 'b', 'c']) { await subscribeAndConfirm(w.t, w.shop, `${p}@reader.example`); await w.clock.advance(1000); }
      const go = async () => { await sweep(w, true); await w.t.app.worker.drain(); };
      await go(); await go();
      assert.deepEqual(['a', 'b', 'c'].map((p) => subjects(w, `${p}@reader.example`).length), [1, 1, 0]);
      let v = await read(w, a.id); assert.ok(v.planLimitedAt); assert.equal(stepOf(v, m).upcoming, 1); assert.equal(v.people.finished, 2);
      await activate(w.t, w.shop.id, (await insertPlan(w.t, { periodBroadcastSends: 10, maxActiveSubscribers: 1000 })).id, from, to); await go(); await go();
      assert.equal(subjects(w, 'c@reader.example').length, 1); v = await read(w, a.id); assert.equal(v.planLimitedAt, null); assert.equal(v.people.finished, 3);
    });
  });
});

describe('flows: more people than one round takes, and people who come back', () => {
  /** One person per step and per sweep, so whatever is only marked in batches shows. */
  const tiny = (w: World) => w.t.db.withTenant(w.shop.id, (tx) => sweepTenant(tx, w.t.app.queue, w.shop.id, w.clock.now(), { billingEnabled: false, restPause: true, batch: 1 }));
  const rounds = async (w: World, times = 6): Promise<void> => { for (let i = 0; i < times; i++) { await tiny(w); await w.t.app.worker.drain(); await w.clock.advance(60_000); } };
  const notices = (w: World): number => w.t.outbound.sent.filter((m) => String(m.tag ?? '').includes('automation_notice')).length;
  const outcomes = async (w: World, step: string): Promise<string[]> => (await sql<{ outcome: string }>(w, `SELECT outcome::text AS outcome FROM automation_run_steps WHERE step_id = $1 ORDER BY 1`, [step])).rows.map((x) => x.outcome);

  it('weeks late: nobody is mailed, moved or reported, also the people beyond the first batch', async () => {
    await inWorld('flowlatebatch', async (w) => {
      const g = await newGroup(w, 'יעד'); const a = await make(w);
      const m = await add(w, a, message('סדרה-מאוחר', D)), act = await add(w, a, { kind: 'add_to_group', delayMinutes: D, groupId: g }), tell = await add(w, a, { kind: 'notify_owner', delayMinutes: D });
      await start(w, a.id);
      for (const x of ['a', 'b', 'c']) await person(w, `${x}@reader.example`);
      await sweep(w); await one(post(w, `/api/automations/${a.id}/pause`)); await pass(w, 30 * DAY); assert.equal((await turnOn(w, a.id)).ok, true);
      await rounds(w, 1);
      assert.deepEqual([...subjects(w, 'a@reader.example'), ...subjects(w, 'b@reader.example'), ...subjects(w, 'c@reader.example')], []);
      await rounds(w, 9);
      assert.deepEqual([...subjects(w, 'a@reader.example'), ...subjects(w, 'b@reader.example'), ...subjects(w, 'c@reader.example')], []);
      assert.deepEqual(await inGroup(w, g), []); assert.equal(notices(w), 0);
      for (const s of [m, act, tell]) assert.deepEqual(await outcomes(w, s), ['late', 'late', 'late']);
    });
  });

  it('a step added later is not for whoever was already on the way, also beyond the first batch', async () => {
    await inWorld('flowaddedbatch', async (w) => {
      const g = await newGroup(w, 'יעד'); const a = await make(w); await add(w, a, message('סדרה-סוף', 10 * D)); await start(w, a.id);
      for (const x of ['a', 'b', 'c']) await person(w, `${x}@reader.example`);
      await sweep(w); await w.clock.advance(2 * DAY); await one(post(w, `/api/automations/${a.id}/pause`));
      const steps = [await add(w, a, message('סדרה-חדש', D)), await add(w, a, { kind: 'add_to_group', delayMinutes: D, groupId: g }), await add(w, a, { kind: 'notify_owner', delayMinutes: D }),
        await add(w, a, { kind: 'check', delayMinutes: D, condition: { kind: 'group', groupId: g } })];
      await pass(w, HOUR); assert.equal((await turnOn(w, a.id)).ok, true);
      await rounds(w, 14);
      for (const s of steps) assert.deepEqual(await outcomes(w, s), ['added_later', 'added_later', 'added_later']);
      assert.deepEqual(subjects(w, 'a@reader.example').concat(subjects(w, 'b@reader.example'), subjects(w, 'c@reader.example')), []); assert.deepEqual(await inGroup(w, g), []); assert.equal(notices(w), 0);
    });
  });

  it('dropped from the queue on leaving, and back in the same go: the message is sent, once, and the trial says so', async () => {
    await inWorld('flowrequeue', async (w) => {
      const g = await newGroup(w, 'חברים'); const a = await make(w, { kind: 'joined_group', groupId: g }); const m = await add(w, a, message('סדרה-אחד', 0)); await start(w, a.id);
      const p = await person(w, 'a@reader.example'); await join(w, g, p);
      await sweep(w); await unjoin(w, g, p); await sweep(w); await w.t.app.worker.drain(); assert.deepEqual(subjects(w, 'a@reader.example'), []);
      const says = async () => (await one(api<{ trial: Trial }>(w.t, w.s, 'GET', `/api/automations/${a.id}/trial?subscriberId=${p}`))).trial.entries[0]!.result;
      assert.equal(await says(), 'happens');
      await w.clock.advance(HOUR); await join(w, g, p); await tick(w); await tick(w); assert.deepEqual(subjects(w, 'a@reader.example'), ['אחד']);
      assert.equal(await says(), 'already'); assert.equal(stepOf(await read(w, a.id), m).sent, 1);
      // Having received it, they leave and come back again: not a second time.
      await w.clock.advance(HOUR); await unjoin(w, g, p); await tick(w); await w.clock.advance(HOUR); await join(w, g, p); await tick(w); await tick(w);
      assert.deepEqual(subjects(w, 'a@reader.example'), ['אחד']);
      const row = (await sql<{ status: string; skip_reason: string | null }>(w, `SELECT status::text AS status, skip_reason FROM broadcast_recipients WHERE broadcast_id = $1`, [m])).rows;
      assert.deepEqual(row, [{ status: 'sent', skip_reason: null }]);
    });
  });

  it('coming back with a blocked address does not put the message back in the queue', async () => {
    await inWorld('flowrequeueblocked', async (w) => {
      const g = await newGroup(w, 'חברים'); const a = await make(w, { kind: 'joined_group', groupId: g }); await add(w, a, message('סדרה-אחד', 0)); await start(w, a.id);
      const p = await person(w, 'a@reader.example'); await join(w, g, p); await sweep(w); await unjoin(w, g, p); await sweep(w);
      await sql(w, `INSERT INTO suppressions (tenant_id, email, reason, permanent, created_at) VALUES ($1,'a@reader.example','hard_bounce',true,$2)`, [w.shop.id, w.clock.now()]);
      await w.clock.advance(HOUR); await join(w, g, p); await tick(w); await tick(w); assert.deepEqual(subjects(w, 'a@reader.example'), []);
    });
  });

  it('a message left half sent by a crash is picked up again although nobody new arrived', async () => {
    await inWorld('flowstale', async (w) => {
      const a = await make(w); await add(w, a, message('סדרה-אחד', 0)); await start(w, a.id);
      await person(w, 'a@reader.example'); await sweep(w);
      await sql(w, `UPDATE broadcast_recipients SET status = 'sending', sending_at = $1, send_attempts = 1`, [w.clock.now()]);
      { const su = await connectSuperuser(w.t.database); await su.query(`DELETE FROM jobs WHERE kind = 'send_broadcast'`); await su.end(); }
      await w.clock.advance(30 * 60_000); await tick(w); assert.deepEqual(subjects(w, 'a@reader.example'), [], 'it may still be running');
      await w.clock.advance(HOUR); await tick(w); assert.deepEqual(subjects(w, 'a@reader.example'), ['אחד']);
    });
  });

  it('a group change that waited for a mailing is not made for whoever left meanwhile', async () => {
    await inWorld('flowheldleft', async (w) => {
      const from = await newGroup(w, 'מקור'), to = await newGroup(w, 'יעד'); const a = await make(w, { kind: 'joined_group', groupId: from });
      const act = await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: to }); await add(w, a, message('סדרה-אחר-כך', 20 * D)); await start(w, a.id);
      const [p, q] = [await person(w, 'left@reader.example'), await person(w, 'stays@reader.example')] as [string, string];
      await join(w, to, await person(w, 'old@reader.example'));
      const b = await one(post<{ id: string }>(w, '/api/broadcasts', { subject: 'מתוזמן', bodyText: 'שלום', audienceKind: 'group', audienceGroupId: to }));
      const { contentDigest } = await one(api<{ contentDigest: string }>(w.t, w.s, 'GET', `/api/broadcasts/${b.id}/review`));
      assert.equal((await one(post<{ ok: boolean }>(w, `/api/broadcasts/${b.id}/schedule`, { contentDigest, at: new Date(w.clock.now().getTime() + DAY).toISOString() }))).ok, true);
      await join(w, from, p); await join(w, from, q); await sweep(w); assert.deepEqual(await outcomes(w, act), ['held', 'held']);
      await unjoin(w, from, p); await sweep(w); await one(post(w, `/api/broadcasts/${b.id}/cancel`));
      await w.clock.advance(60_000); await sweep(w);
      assert.deepEqual(await inGroup(w, to), ['old@reader.example', 'stays@reader.example']); assert.deepEqual(await outcomes(w, act), ['done', 'unusable']);
    });
  });

  it('whoever asks for the file while a batch is going out is not mailed by the rest of that batch', async () => {
    await inWorld('flowexitclaim', async (w) => {
      const file = await newFile(w); const a = await make(w); const m = await add(w, a, message('סדרה-אחד', 0));
      await one(patch(w, `/api/automations/${a.id}`, { exits: [{ kind: 'file', fileId: file }] })); await start(w, a.id);
      for (const x of ['a', 'b', 'c']) await person(w, `${x}@reader.example`);
      await w.clock.advance(60_000);
      const real = w.t.outbound.send.bind(w.t.outbound); let first = true;
      w.t.outbound.send = async (x) => { const r = await real(x); if (first && /סדרה-/.test(x.subject)) { first = false; for (const y of ['a', 'b', 'c']) await askFor(w, file, `${y}@reader.example`); } return r; };
      await tick(w);
      const all = ['a', 'b', 'c'].flatMap((x) => subjects(w, `${x}@reader.example`)); assert.equal(all.length, 1);
      const row = (await sql<{ s: string; n: string }>(w, `SELECT status::text || ':' || coalesce(skip_reason, '') AS s, count(*)::text AS n FROM broadcast_recipients WHERE broadcast_id = $1 GROUP BY 1 ORDER BY 1`, [m])).rows;
      assert.deepEqual(row, [{ s: 'sent:', n: '1' }, { s: 'skipped:automation_left', n: '2' }]);
      assert.equal((await read(w, a.id)).people.left, 2);
    });
  });
});

describe('flows: every year in a group by date', () => {
  const dateGroup = async (w: World, name: string, conditions: object[]): Promise<string> => { const g = await newGroup(w, name); await one(post(w, `/api/groups/${g}/rule`, { rule: { match: 'all', conditions } })); return g; };
  const set = (w: World, id: string, body: object) => patch<{ automation: AutomationView }>(w, `/api/automations/${id}`, body);

  it('more than 11 months is refused when chosen and when turned on, and fewer when the days in the rule are many', async () => {
    await inWorld('flowdatemax', async (w) => {
      const f = await newDateField(w, 'יום הולדת');
      const week = await dateGroup(w, 'השבוע', [{ kind: 'field', op: 'day_within', fieldId: f, value: 7 }]), month = await dateGroup(w, 'החודש', [{ kind: 'field', op: 'month', fieldId: f, value: 3 }]),
        wide = await dateGroup(w, 'רחב', [{ kind: 'field', op: 'day_within', fieldId: f, value: 90 }]), plain = await newGroup(w, 'רגילה');
      for (const [g, max] of [[week, 11], [month, 11], [wide, 8], [plain, 24]] as const) {
        const a = await make(w, { kind: 'joined_group', groupId: g }, `סדרה ${max} ${g.slice(0, 4)}`); assert.equal((await read(w, a.id)).trigger.maxRepeatMonths, max);
        const no = await set(w, a.id, { repeatMonths: max + 1 }); assert.equal(no.status, 400); assert.equal(errorOf(no), 'automation_repeat_invalid'); assert.equal((await one(set(w, a.id, { repeatMonths: max }))).automation.repeatMonths, max);
      }
      // The start moves to a date group under a choice of twelve months: refused, unless the choice comes with it.
      const moved = await make(w, { kind: 'joined_group', groupId: plain }, 'עוברת'); await one(set(w, moved.id, { repeatMonths: 12 }));
      assert.equal(errorOf(await set(w, moved.id, { trigger: { kind: 'joined_group', groupId: week } })), 'automation_repeat_invalid');
      await one(set(w, moved.id, { trigger: { kind: 'joined_group', groupId: week }, repeatMonths: 11 }));
      // The group's rule becomes a date one after the choice: the review refuses, and says what to choose.
      const later = await dateGroup(w, 'אחר כך', [{ kind: 'joined', op: 'within', days: 3 }]); const b = await make(w, { kind: 'joined_group', groupId: later }, 'שונה'); await add(w, b, message('סדרה-א', 0)); await one(set(w, b.id, { repeatMonths: 12 }));
      await one(post(w, `/api/groups/${later}/rule`, { rule: { match: 'all', conditions: [{ kind: 'field', op: 'month', fieldId: f, value: 3 }] } }));
      const r = await turnOn(w, b.id); assert.equal(r.ok, false); assert.deepEqual(r.problems, [{ stepId: null, code: 'repeat_too_long', max: 11 }]);
      await one(set(w, b.id, { repeatMonths: 11 })); assert.equal((await turnOn(w, b.id)).ok, true);
    });
  });

  it('whoever began on the last day of the days does not lose the next year, at the longest choice', async () => {
    for (const [days, max, field, first, next] of [[7, 11, '1990-12-20', '2026-12-20T08:00:00.000Z', '2027-12-14T08:00:00.000Z'], [90, 8, '1990-12-20', '2026-12-20T08:00:00.000Z', '2027-09-22T08:00:00.000Z']] as const) {
      await inWorld(`flowmidwindow${days}`, async (w) => {
        const f = await newDateField(w, 'יום הולדת'); const g = await dateGroup(w, 'בקרוב', [{ kind: 'field', op: 'day_within', fieldId: f, value: days }]);
        const a = await make(w, { kind: 'joined_group', groupId: g }); await add(w, a, message('סדרה-ברכה', 0)); await one(set(w, a.id, { repeatMonths: max })); await start(w, a.id);
        await pass(w, Date.parse(first) - w.clock.now().getTime());
        const p = await person(w, 'p@reader.example'); await setDate(w, f, p, field); await tick(w); await tick(w); assert.equal(subjects(w, 'p@reader.example').length, 1);
        await until(w, '2027-01-05T08:00:00.000Z'); await until(w, next); await tick(w); assert.equal(subjects(w, 'p@reader.example').length, 2);
        await until(w, '2027-12-19T09:00:00.000Z'); await tick(w); assert.equal(subjects(w, 'p@reader.example').length, 2, 'once a year');
      });
    }
  });

  it('the rule of a group that only a block of a message is shown to is part of what is approved', async () => {
    await inWorld('flowshowto', async (w) => {
      const g = await newGroup(w, 'חכמה'); const rule = (days: number) => post(w, `/api/groups/${g}/rule`, { rule: { match: 'all', conditions: [{ kind: 'joined', op: 'within', days }] } }); await one(rule(5));
      const a = await make(w);
      await one(post(w, `/api/automations/${a.id}/steps`, { kind: 'message', subject: 'סדרה-1', delayMinutes: 0, bodyText: '', design: { blocks: [{ type: 'text', text: 'לכולם' }, { type: 'text', text: 'רק-להם', showTo: { groupId: g, mode: 'in' } }] } }));
      const seen = (await read(w, a.id)).reviewDigest; await one(rule(6)); assert.notEqual((await read(w, a.id)).reviewDigest, seen);
      assert.equal((await post(w, `/api/automations/${a.id}/activate`, { reviewDigest: seen, acknowledgeWarnings: true })).status, 409);
    });
  });
});
