/**
 * The starts and steps of docs/design/26 section 4.6: leaving a group, a field that was set, a sign-up form, N days from a date,
 * quiet for N days; moving between groups and writing a field; a condition inside a condition; and moving steps about.
 * Through the owner's routes and the worker's own sweep, as the application role.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { sweepAutomations, type AutomationStep, type AutomationView } from '../../src/domain/automations/service.ts';
import type { Trial } from '../../src/domain/automations/trial.ts';
import type { FormView } from '../../src/domain/forms/service.ts';
import { writeValues } from '../../src/domain/people/fields.ts';
import type { FieldKind } from '../../src/domain/people/values.ts';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, D = 1440;
type World = { t: TestApp; clock: ManualClock; shop: TestTenant; s: Session };
type On = { ok: boolean; reason?: string; problems?: { stepId: string | null; code: string; through?: string[] }[]; automation: AutomationView };

/** A Tuesday morning, far from Shabbat unless a test goes there. */
async function inWorld(label: string, fn: (w: World) => Promise<void>, start = '2026-11-10T09:00:00.000Z'): Promise<void> {
  const clock = manualClock(start), t = await createTestApp({ label, clock, env: {} });
  try {
    const shop = await createTenant(t.db, 'shop'); await configureSender(t.db, shop.id);
    await fn({ t, clock, shop, s: await signIn(t, shop) });
  } finally { await t.drop(); }
}
const sql = <T extends object>(w: World, q: string, p: unknown[] = []) => w.t.db.withTenant(w.shop.id, (tx) => tx.query<T>(q, p));
const tick = async (w: World): Promise<void> => {
  await sweepAutomations(w.t.db, w.t.app.queue, w.clock.now(), { billingEnabled: false, restPause: true, onError: (_id, e) => { throw e; } });
  await w.t.app.worker.drain();
};
const pass = async (w: World, ms: number): Promise<void> => { await w.clock.advance(ms); w.s = await signIn(w.t, w.shop, { email: `o${w.clock.now().getTime()}@shop.example` }); };
const until = async (w: World, iso: string): Promise<void> => { const ms = Date.parse(iso) - w.clock.now().getTime(); assert.ok(ms > 0, iso); await pass(w, ms); await tick(w); };
const call = async (w: World, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => { const r = await api<Record<string, unknown>>(w.t, w.s, method, url, body); assert.ok(r.status < 500, `${url}: ${JSON.stringify(r.body)}`); return r; };
const ok = async <T,>(w: World, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<T> => { const r = await call(w, method, url, body); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body as T; };
const error = async (w: World, method: 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<string> => { const r = await call(w, method, url, body); assert.ok(r.status >= 400, JSON.stringify(r.body)); return r.body['error'] as string; };

const make = async (w: World, trigger: object, name = 'סדרה'): Promise<AutomationView> => (await ok<{ automation: AutomationView }>(w, 'POST', '/api/automations', { name, trigger })).automation;
const read = async (w: World, id: string): Promise<AutomationView> => (await ok<{ automation: AutomationView }>(w, 'GET', `/api/automations/${id}`)).automation;
async function add(w: World, a: { id: string }, body: Record<string, unknown>): Promise<string> {
  const before = new Set((await read(w, a.id)).steps.map((s) => s.id));
  return (await ok<{ automation: AutomationView }>(w, 'POST', `/api/automations/${a.id}/steps`, body)).automation.steps.find((s) => !before.has(s.id))!.id;
}
const message = (subject: string, delayMinutes: number, place: object = {}) => ({ kind: 'message', subject: `סדרה-${subject}`, delayMinutes, bodyText: `שלום, ${subject}`, ...place });
const turnOn = async (w: World, id: string): Promise<On> => ok<On>(w, 'POST', `/api/automations/${id}/activate`, { reviewDigest: (await read(w, id)).reviewDigest, acknowledgeWarnings: true });
const start = async (w: World, id: string): Promise<void> => { const r = await turnOn(w, id); assert.equal(r.ok, true, JSON.stringify(r)); await w.clock.advance(MIN); };
const newGroup = async (w: World, name: string): Promise<string> => (await ok<{ group: { id: string } }>(w, 'POST', '/api/groups', { name })).group.id;
const newField = async (w: World, name: string, kind: FieldKind): Promise<string> => (await ok<{ id: string }>(w, 'POST', '/api/subscriber-fields', { name, kind })).id;
const setField = (w: World, fieldId: string, kind: FieldKind, subscriberId: string, value: string | null) =>
  w.t.db.withTenant(w.shop.id, (tx) => writeValues(tx, w.shop.id, [{ subscriberId, fieldId, kind, value }], w.clock.now()));
const valueOf = async (w: World, field: string, id: string): Promise<string | null> => (await sql<{ v: string }>(w, `SELECT coalesce(value_text, value_num::text, value_date::text) AS v FROM subscriber_field_values WHERE field_id = $1 AND subscriber_id = $2`, [field, id])).rows[0]?.v ?? null;
const join = (w: World, group: string, id: string) => sql(w, `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'manual',$4) ON CONFLICT DO NOTHING`, [w.shop.id, group, id, w.clock.now()]);
const unjoin = (w: World, group: string, id: string) => sql(w, `DELETE FROM group_members WHERE group_id = $1 AND subscriber_id = $2`, [group, id]);
const inGroup = async (w: World, group: string): Promise<string[]> => (await sql<{ e: string }>(w, `SELECT split_part(s.email::text, '@', 1) AS e FROM group_members m JOIN subscribers s ON s.id = m.subscriber_id WHERE m.group_id = $1 ORDER BY 1`, [group])).rows.map((x) => x.e);
const person = (w: World, name: string): Promise<string> => subscribeAndConfirm(w.t, w.shop, `${name}@reader.example`);
const got = (w: World, name: string): string[] => w.t.outbound.to(`${name}@reader.example`).filter((m) => /סדרה-/.test(m.subject) && !String(m.tag ?? '').startsWith('dashboard')).map((m) => /סדרה-\S+/.exec(m.subject)![0].slice(5));
const step = (a: AutomationView, id: string): AutomationStep => a.steps.find((s) => s.id === id)!;
const reasons = async (w: World, id: string): Promise<string[]> => (await sql<{ r: string }>(w, `SELECT left_reason AS r FROM automation_runs WHERE automation_id = $1 AND status = 'left' ORDER BY started_at`, [id])).rows.map((x) => x.r);

describe('start: leaving a group', () => {
  it('once for each person who leaves after it is on; whoever comes back stops, and leaving again goes on without repeating', async () => {
    await inWorld('startleft', async (w) => {
      const g = await newGroup(w, 'לקוחות'); const early = await person(w, 'early'), dana = await person(w, 'dana'), stays = await person(w, 'stays');
      for (const id of [early, dana, stays]) await join(w, g, id);
      const a = await make(w, { kind: 'left_group', groupId: g });
      await add(w, a, message('1', 0)); await add(w, a, message('2', 2 * D)); await add(w, a, message('3', 4 * D));
      await unjoin(w, g, early); await w.clock.advance(MIN);
      await start(w, a.id); await tick(w);
      assert.deepEqual(got(w, 'early'), [], 'left before it was on');
      await unjoin(w, g, dana); await w.clock.advance(MIN); await tick(w); await tick(w);
      assert.deepEqual([got(w, 'dana'), got(w, 'stays'), got(w, 'early')], [['1'], [], []]);
      // Back in the group, then out of it once more.
      await w.clock.advance(DAY); await join(w, g, dana); await w.clock.advance(2 * DAY); await tick(w);
      assert.deepEqual([got(w, 'dana'), await reasons(w, a.id)], [['1'], ['came_back']]);
      await unjoin(w, g, dana); await w.clock.advance(2 * DAY + HOUR); await tick(w); await tick(w);
      assert.deepEqual(got(w, 'dana'), ['1', '2'], 'the first is not sent again');
    });
  });

  it('every way out counts, with the time of the application: a rule, a step of another automation, and nothing for a deleted person', async () => {
    await inWorld('startways', async (w) => {
      const plain = await newGroup(w, 'רגילה'), smart = await newGroup(w, 'חדשים'), other = await newGroup(w, 'יעד');
      await ok(w, 'POST', `/api/groups/${smart}/rule`, { rule: { match: 'all', conditions: [{ kind: 'joined', op: 'within', days: 3 }] } });
      const byRule = await make(w, { kind: 'left_group', groupId: smart }, 'חוק'); await add(w, byRule, message('חוק', 0)); await start(w, byRule.id);
      const byStep = await make(w, { kind: 'left_group', groupId: plain }, 'שלב'); await add(w, byStep, message('שלב', 0)); await start(w, byStep.id);
      const mover = await make(w, { kind: 'joined_group', groupId: plain }, 'מעבירה'); await add(w, mover, { kind: 'move_to_group', delayMinutes: 60, groupId: other, fromGroupId: plain }); await start(w, mover.id);
      const dana = await person(w, 'dana'), gone = await person(w, 'gone'); await tick(w); await join(w, plain, dana); await join(w, plain, gone);
      await w.clock.advance(MIN); await tick(w); assert.deepEqual(got(w, 'dana'), []);
      await sql(w, `DELETE FROM subscribers WHERE id = $1`, [gone]).catch(() => undefined);
      await w.clock.advance(HOUR); await tick(w); await w.clock.advance(MIN); await tick(w);
      assert.deepEqual([await inGroup(w, plain), (await inGroup(w, other)).includes('dana'), got(w, 'dana')], [[], true, ['שלב']]);
      const at = (await sql<{ at: Date }>(w, `SELECT left_at AS at FROM group_departures WHERE subscriber_id = $1`, [dana])).rows[0]!.at;
      assert.ok(Math.abs(at.getTime() - w.clock.now().getTime()) <= 2 * MIN, `the application's clock, not the database's: ${at.toISOString()}`);
      await w.clock.advance(3 * DAY); await tick(w); await tick(w);
      assert.deepEqual(got(w, 'dana'), ['שלב', 'חוק']);
    });
  });

  it('keeps nothing about groups no automation starts from, and one business cannot see the other', async () => {
    await inWorld('startkeeps', async (w) => {
      const g = await newGroup(w, 'סתם'), watched = await newGroup(w, 'נצפית'); const dana = await person(w, 'dana');
      const a = await make(w, { kind: 'left_group', groupId: watched }); await add(w, a, message('1', 0)); await start(w, a.id);
      for (const x of [g, watched]) { await join(w, x, dana); await unjoin(w, x, dana); }
      const rows = `SELECT group_id FROM group_departures`;
      assert.deepEqual((await sql<{ group_id: string }>(w, rows)).rows.map((x) => x.group_id), [watched]);
      const other = await createTenant(w.t.db, 'other');
      assert.equal((await w.t.db.withTenant(other.id, (tx) => tx.query(rows))).rowCount, 0);
      await assert.rejects(w.t.db.withTenant(other.id, (tx) => tx.query(`INSERT INTO group_departures (tenant_id, group_id, subscriber_id, left_at) VALUES ($1,$2,$3,$4)`, [w.shop.id, g, dana, w.clock.now()])), /row-level security/);
      await assert.rejects(w.t.db.withSystem((tx) => tx.query(rows)), /permission denied/);
    });
  });
});

describe('start: a field that was set', () => {
  it('to a value, once; the same value again is no change; another value ends it; and to any value', async () => {
    await inWorld('startfield', async (w) => {
      const city = await newField(w, 'עיר', 'text'); const before = await person(w, 'before'), dana = await person(w, 'dana'), avi = await person(w, 'avi');
      await setField(w, city, 'text', before, 'Haifa'); await w.clock.advance(MIN);
      const a = await make(w, { kind: 'field_set', fieldId: city, value: ' haifa ' }); assert.deepEqual([a.trigger.value, a.trigger.fieldName, a.trigger.fieldKind], ['haifa', 'עיר', 'text']);
      await add(w, a, message('1', 0)); await add(w, a, message('2', 2 * D));
      const any = await make(w, { kind: 'field_set', fieldId: city }, 'כל ערך'); await add(w, any, message('כל', 0));
      await start(w, a.id); await start(w, any.id);
      await setField(w, city, 'text', before, 'Haifa'); await setField(w, city, 'text', dana, 'Haifa'); await setField(w, city, 'text', avi, 'צפת');
      await w.clock.advance(MIN); await tick(w); await tick(w);
      assert.deepEqual([got(w, 'before'), got(w, 'dana').sort(), got(w, 'avi')], [[], ['1', 'כל'], ['כל']]);
      await setField(w, city, 'text', dana, 'צפת'); await w.clock.advance(3 * DAY); await tick(w);
      assert.deepEqual([got(w, 'dana').length, await reasons(w, a.id)], [2, ['field_changed']]);
      assert.equal((await read(w, a.id)).steps[1]!.left.field_changed, 1);
      await setField(w, city, 'text', avi, null); await w.clock.advance(MIN); await tick(w); assert.deepEqual(got(w, 'avi'), ['כל'], 'emptied is not set');
      assert.equal(await error(w, 'POST', '/api/automations', { name: 'ש', trigger: { kind: 'field_set', fieldId: (await newField(w, 'גיל', 'number')), value: 'הרבה' } }), 'automation_value_invalid');
      assert.equal(await error(w, 'POST', '/api/automations', { name: 'ש', trigger: { kind: 'field_set', fieldId: 'x' } }), 'automation_field_not_found');
    });
  });
});

describe('start: a sign-up form', () => {
  it('whoever says yes to that form and no other; a form an automation starts from is not deleted', async () => {
    await inWorld('startform', async (w) => {
      const form = async (name: string): Promise<FormView> => {
        const f = (await ok<{ form: FormView }>(w, 'POST', '/api/forms', { name, design: 'simple' })).form;
        return (await ok<{ form: FormView }>(w, 'POST', `/api/forms/${f.id}/publish`, { rev: 1 })).form;
      };
      let ip = 0;
      const signUp = async (f: FormView, name: string): Promise<void> => {
        const page = await w.t.app.http.inject({ method: 'GET', url: `/f/${f.token}` }); await w.clock.advance(5_000);
        await w.t.app.http.inject({ method: 'POST', url: `/f/${f.token}`, remoteAddress: `10.0.0.${++ip}`, headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: new URLSearchParams({ email: `${name}@reader.example`, s: /name="s" value="([^"]*)"/.exec(page.body)![1]! }).toString() });
        await w.t.app.worker.drain();
        const token = /\+confirm-([a-z2-7]{26})@/.exec(JSON.stringify(w.t.outbound.to(`${name}@reader.example`).at(-1)))![1]!;
        await deliverInbound(w.t, { to: w.shop.address(`+confirm-${token}`), from: `${name}@reader.example`, body: 'כן', messageId: `<f-${name}-${f.id}@x>` });
      };
      const one = await form('ראשון'), two = await form('שני');
      await signUp(one, 'early'); await w.clock.advance(MIN);
      const a = await make(w, { kind: 'form_confirmed', formId: one.id }); assert.equal(a.trigger.formName, 'ראשון');
      await add(w, a, message('1', 0)); await start(w, a.id);
      await signUp(one, 'dana'); await signUp(two, 'avi'); await person(w, 'mail'); await w.clock.advance(MIN); await tick(w); await tick(w);
      assert.deepEqual(['early', 'dana', 'avi', 'mail'].map((x) => got(w, x)), [[], ['1'], [], []]);
      const refused = await call(w, 'DELETE', `/api/forms/${one.id}`);
      assert.deepEqual([refused.status, refused.body['error']], [409, 'form_in_use']); assert.match(JSON.stringify(refused.body), /סדרה/);
      await ok(w, 'DELETE', `/api/forms/${two.id}`);
      assert.equal(await error(w, 'POST', '/api/automations', { name: 'ש', trigger: { kind: 'form_confirmed', formId: two.id } }), 'automation_form_not_found');
    });
  });
});

describe('start: N days from a date', () => {
  it('before and after, for whoever is on the list already too; a date that moves is another event, and the old one stops', async () => {
    await inWorld('startdate', async (w) => {
      const f = await newField(w, 'חידוש', 'date'); const dana = await person(w, 'dana'), avi = await person(w, 'avi'), late = await person(w, 'late');
      await setField(w, f, 'date', dana, '2026-11-19'); await setField(w, f, 'date', avi, '2026-11-11');
      const a = await make(w, { kind: 'date_offset', fieldId: f, days: -3 }); assert.equal(a.trigger.days, -3);
      await add(w, a, message('לפני', 0)); await add(w, a, message('שוב', D));
      const b = await make(w, { kind: 'date_offset', fieldId: f, days: 2 }, 'אחרי'); await add(w, b, message('אחרי', 0));
      await start(w, a.id); await start(w, b.id); await tick(w);
      assert.deepEqual([got(w, 'dana'), got(w, 'avi')], [[], []], 'three days before the 11th was before it was on');
      // Monday 16 November, 09:00 in Israel.
      await until(w, '2026-11-16T06:59:00Z'); assert.deepEqual([got(w, 'dana'), got(w, 'avi')], [[], ['אחרי']]);
      await until(w, '2026-11-16T07:00:00Z'); await tick(w); assert.deepEqual(got(w, 'dana'), ['לפני']);
      await setField(w, f, 'date', dana, '2026-11-26'); await until(w, '2026-11-17T08:00:00Z');
      assert.deepEqual([got(w, 'dana'), await reasons(w, a.id)], [['לפני'], ['date_changed']]);
      // Set when the day is behind us already: "three days before" is not said after it.
      await setField(w, f, 'date', late, '2026-11-16'); await tick(w); assert.deepEqual(got(w, 'late'), []);
      await until(w, '2026-11-23T07:00:00Z'); await until(w, '2026-11-24T07:00:00Z');
      assert.deepEqual([got(w, 'dana'), got(w, 'late')], [['לפני', 'לפני', 'שוב'], ['אחרי']], 'the new date brings its own two messages');
      assert.equal(await error(w, 'PATCH', `/api/automations/${b.id}`, { repeatMonths: 3 }), 'automation_active');
      const c = await make(w, { kind: 'date_offset', fieldId: f, days: 0 }, 'ג');
      assert.equal(await error(w, 'PATCH', `/api/automations/${c.id}`, { repeatMonths: 3 }), 'automation_repeat_invalid');
      assert.equal(await error(w, 'POST', '/api/automations', { name: 'ש', trigger: { kind: 'date_offset', fieldId: f, days: 366 } }), 'automation_days_invalid');
      assert.equal(await error(w, 'POST', '/api/automations', { name: 'ש', trigger: { kind: 'date_offset', fieldId: await newField(w, 'עיר', 'text'), days: 1 } }), 'automation_field_not_found');
      const trial = (await ok<{ trial: Trial }>(w, 'GET', `/api/automations/${b.id}/trial?subscriberId=${dana}`)).trial;
      assert.equal(trial.startsAt, '2026-11-28T07:00:00.000Z', 'two days after her own date');
    });
  });
  it('a date changed by mistake and put back goes on, without a message twice', async () => {
    await inWorld('startback', async (w) => {
      const f = await newField(w, 'חידוש', 'date'); const dana = await person(w, 'dana'); await setField(w, f, 'date', dana, '2026-11-11');
      const a = await make(w, { kind: 'date_offset', fieldId: f, days: 0 }); await add(w, a, message('1', 0)); await add(w, a, message('2', 2 * D)); await start(w, a.id);
      await until(w, '2026-11-11T07:00:00Z'); await setField(w, f, 'date', dana, '2027-11-11'); await w.clock.advance(HOUR); await tick(w);
      await setField(w, f, 'date', dana, '2026-11-11'); await w.clock.advance(HOUR); await tick(w); await until(w, '2026-11-13T07:30:00Z');
      assert.deepEqual([got(w, 'dana'), await reasons(w, a.id)], [['1', '2'], ['date_changed']]);
    });
  });
});

describe('start: quiet for N days', () => {
  it('counts from the last sign of life, not for whoever was quiet before it was on, and stops at a new sign', async () => {
    await inWorld('startquiet', async (w) => {
      const old = await person(w, 'old'); void old; await pass(w, 12 * DAY);
      await person(w, 'dana'); await person(w, 'avi'); await w.clock.advance(MIN);
      const a = await make(w, { kind: 'quiet', days: 10 }); await add(w, a, message('1', 0)); await add(w, a, message('2', 3 * D)); await start(w, a.id);
      const write = (name: string, dmarc: 'pass' | 'fail') => deliverInbound(w.t, { to: w.shop.address('+subscribe'), from: `${name}@reader.example`, body: 'שלום', messageId: `<w-${name}-${w.clock.now().getTime()}@x>`, ...(dmarc === 'fail' ? { scenario: scenarios.dmarcFail() } : {}) });
      await pass(w, 5 * DAY); await write('avi', 'pass'); await write('dana', 'fail'); await tick(w);
      await pass(w, 4 * DAY); await tick(w); assert.deepEqual(['old', 'dana', 'avi'].map((x) => got(w, x)), [[], [], []]);
      await pass(w, DAY); await tick(w); await tick(w);
      assert.deepEqual(['old', 'dana', 'avi'].map((x) => got(w, x)), [[], ['1'], []], 'a forged letter is no sign; whoever was quiet long ago is left alone');
      await pass(w, DAY); await write('dana', 'pass'); await pass(w, 2 * DAY + HOUR); await tick(w);
      assert.deepEqual([got(w, 'dana'), await reasons(w, a.id)], [['1'], ['active_again']]);
      await pass(w, 2 * DAY); await tick(w); assert.deepEqual(got(w, 'avi'), ['1']);
      assert.equal(await error(w, 'POST', '/api/automations', { name: 'ש', trigger: { kind: 'quiet', days: 6 } }), 'automation_days_invalid');
    }, '2026-10-12T08:00:00.000Z');
  });
});

describe('steps: groups and fields', () => {
  it('moves, sets and clears, each once; its own change does not end it; the log holds no value', async () => {
    await inWorld('stepmove', async (w) => {
      const from = await newGroup(w, 'מתעניינים'), to = await newGroup(w, 'לקוחות'); const f = await newField(w, 'מצב', 'text'), n = await newField(w, 'מונה', 'number');
      const a = await make(w, { kind: 'joined_group', groupId: from });
      const move = await add(w, a, { kind: 'move_to_group', delayMinutes: 0, groupId: to, fromGroupId: from });
      await add(w, a, { kind: 'set_field', delayMinutes: 0, fieldId: f, value: ' סודי ' }); const num = await add(w, a, { kind: 'set_field', delayMinutes: 0, fieldId: n, value: '1,200' });
      await add(w, a, message('אחרי', D)); await add(w, a, { kind: 'clear_field', delayMinutes: D, fieldId: f });
      const v = await read(w, a.id);
      assert.deepEqual([step(v, move).groupName, step(v, move).fromGroupName, step(v, num).fieldName, step(v, num).fieldValue], ['לקוחות', 'מתעניינים', 'מונה', '1200']);
      const url = `/api/automations/${a.id}/steps`;
      assert.equal(await error(w, 'POST', url, { kind: 'move_to_group', delayMinutes: 0, groupId: to, fromGroupId: to }), 'automation_move_same_group');
      assert.equal(await error(w, 'POST', url, { kind: 'set_field', delayMinutes: 0, fieldId: n, value: 'אלף' }), 'automation_value_invalid');
      assert.equal(await error(w, 'POST', url, { kind: 'set_field', delayMinutes: 0, fieldId: n, value: '' }), 'automation_value_invalid');
      await start(w, a.id); const dana = await person(w, 'dana'); await join(w, from, dana); await w.clock.advance(MIN); await tick(w); await tick(w);
      assert.deepEqual([await inGroup(w, from), await inGroup(w, to), await valueOf(w, f, dana), await valueOf(w, n, dana)], [[], ['dana'], 'סודי', '1200.0000']);
      await w.clock.advance(DAY); await tick(w); await w.clock.advance(MIN); await tick(w);
      assert.deepEqual([got(w, 'dana'), await valueOf(w, f, dana), (await read(w, a.id)).people], [['אחרי'], null, { active: 0, finished: 1, left: 0 }]);
      const log = (await sql<{ d: string }>(w, `SELECT detail::text AS d FROM audit_log WHERE action LIKE 'automation.%'`)).rows.map((x) => x.d).join();
      assert.ok(log.includes(f) && !log.includes('סודי'));
    });
  });

  it('what a step needs is not deleted from under it, and a group people are moved through does not become smart', async () => {
    await inWorld('stepuses', async (w) => {
      const from = await newGroup(w, 'מ'), to = await newGroup(w, 'אל'), out = await newGroup(w, 'יוצאים'); const f = await newField(w, 'מצב', 'text'), g = await newField(w, 'עיר', 'text');
      const a = await make(w, { kind: 'left_group', groupId: out }); await add(w, a, { kind: 'move_to_group', delayMinutes: 0, groupId: to, fromGroupId: from }); await add(w, a, { kind: 'set_field', delayMinutes: 0, fieldId: f, value: 'x' });
      const b = await make(w, { kind: 'field_set', fieldId: g }, 'עיר'); await add(w, b, message('1', 0));
      const how = async (id: string) => (await ok<{ uses: { how: string }[] }>(w, 'GET', `/api/groups/${id}/uses`)).uses.map((x) => x.how);
      assert.deepEqual([await how(from), await how(to), await how(out)], [['automation_changes'], ['automation_changes'], ['automation_starts']]);
      for (const id of [from, to]) assert.equal(await error(w, 'POST', `/api/groups/${id}/rule`, { rule: { match: 'all', conditions: [{ kind: 'joined', op: 'within', days: 3 }] } }), 'group_changed_by_automation');
      for (const id of [f, g]) assert.equal(await error(w, 'DELETE', `/api/subscriber-fields/${id}`, { people: 0 }), 'field_in_use');
      await sql(w, `UPDATE groups SET archived_at = $2 WHERE id = $1`, [from, w.clock.now()]);
      const r = await turnOn(w, a.id); assert.deepEqual([r.reason, r.problems![0]!.code], ['flow_refused', 'group_unusable']);
    });
  });

  it('circles through a field and through leaving a group are refused, by name', async () => {
    await inWorld('steploop', async (w) => {
      const x = await newGroup(w, 'א'), y = await newGroup(w, 'ב'); const f = await newField(w, 'מצב', 'text');
      const self = await make(w, { kind: 'field_set', fieldId: f }, 'עצמי'); await add(w, self, { kind: 'set_field', delayMinutes: 0, fieldId: f, value: 'x' });
      let r = await turnOn(w, self.id); assert.deepEqual([r.problems![0]!.code, r.problems![0]!.through], ['loop', []]);
      const a = await make(w, { kind: 'left_group', groupId: x }, 'הלוך'); await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: y }); await start(w, a.id);
      const b = await make(w, { kind: 'joined_group', groupId: y }, 'חזור'); await add(w, b, { kind: 'move_to_group', delayMinutes: 0, groupId: y, fromGroupId: x });
      r = await turnOn(w, b.id); assert.equal(r.problems![0]!.code, 'loop');
      const smart = await newGroup(w, 'חכמה'); await ok(w, 'POST', `/api/groups/${smart}/rule`, { rule: { match: 'all', conditions: [{ kind: 'field', op: 'is', fieldId: f, value: 'x' }] } });
      const c = await make(w, { kind: 'joined_group', groupId: smart }, 'חכם'); await add(w, c, { kind: 'set_field', delayMinutes: 0, fieldId: f, value: 'y' });
      r = await turnOn(w, c.id); assert.equal(r.problems![0]!.code, 'loop');
    });
  });
});

describe('a condition inside a condition', () => {
  it('each person walks one way down, meets the main line again, and the numbers say who went where', async () => {
    await inWorld('nested', async (w) => {
      const g = await newGroup(w, 'ירושלים'), h = await newGroup(w, 'ותיקים'); const a = await make(w, { kind: 'subscribed' });
      const outer = await add(w, a, { kind: 'check', delayMinutes: 60, condition: { kind: 'group', groupId: g } });
      const inner = await add(w, a, { kind: 'check', delayMinutes: 60, parentId: outer, path: 'yes', condition: { kind: 'group', groupId: h } });
      await add(w, a, message('כן-כן', 60, { parentId: inner, path: 'yes' })); await add(w, a, message('כן-לא', 120, { parentId: inner, path: 'no' }));
      await add(w, a, message('לא', 60, { parentId: outer, path: 'no' })); await add(w, a, message('כולם', D));
      await start(w, a.id);
      const both = await person(w, 'both'), first = await person(w, 'first'); await person(w, 'none'); await join(w, g, both); await join(w, h, both); await join(w, g, first);
      await tick(w); await w.clock.advance(HOUR); await tick(w); await w.clock.advance(HOUR); await tick(w); await w.clock.advance(DAY); await tick(w);
      assert.deepEqual(['both', 'first', 'none'].map((x) => got(w, x)), [['כן-כן', 'כולם'], ['כן-לא', 'כולם'], ['לא', 'כולם']]);
      const v = await read(w, a.id); assert.deepEqual([step(v, outer).answers, step(v, inner).answers], [{ yes: 2, no: 1 }, { yes: 1, no: 1 }]);
      const trial = (await ok<{ trial: Trial }>(w, 'GET', `/api/automations/${a.id}/trial?yes=${outer}&no=${inner}`)).trial;
      assert.deepEqual(trial.entries.map((e) => e.result), ['yes', 'no', 'happens', 'happens']);
    });
  });
});

describe('moving steps about', () => {
  it('stands after the step that was named, takes others along in time, and a condition goes with what is inside it', async () => {
    await inWorld('stepplace', async (w) => {
      const a = await make(w, { kind: 'subscribed' }); const url = `/api/automations/${a.id}/steps`;
      const notify = (note: string, delayMinutes: number, more: object = {}) => add(w, a, { kind: 'notify_owner', note, delayMinutes, ...more });
      const one = await notify('1', 0), two = await notify('2', 0), four = await notify('4', D);
      const three = await notify('3', 0, { afterId: two }), zero = await notify('0', 0, { afterId: null }), mid = await notify('1.5', 0, { afterId: one });
      const names = async () => (await read(w, a.id)).steps.map((s) => s.note ?? '?');
      assert.deepEqual(await names(), ['0', '1', '1.5', '2', '3', '4']);
      await ok(w, 'PATCH', `${url}/${zero}`, { afterId: three }); assert.deepEqual(await names(), ['1', '1.5', '2', '3', '0', '4']);
      assert.equal(await error(w, 'PATCH', `${url}/${zero}`, { afterId: '00000000-0000-4000-8000-000000000000' }), 'automation_place_invalid');
      // "Wait two hours here": the step and everything after it.
      await ok(w, 'PATCH', `${url}/${two}`, { delayMinutes: 120, shift: 'following' });
      assert.deepEqual((await read(w, a.id)).steps.map((s) => s.delayMinutes), [0, 0, 120, 120, 120, D + 120]);
      await ok(w, 'PATCH', `${url}/${two}`, { delayMinutes: 0, shift: 'following' }); assert.deepEqual((await read(w, a.id)).steps.map((s) => s.delayMinutes), [0, 0, 0, 0, 0, D]);
      assert.equal(await error(w, 'PATCH', `${url}/${two}`, { delayMinutes: 525_600, shift: 'following' }), 'automation_delay_invalid');

      const outer = await add(w, a, { kind: 'check', delayMinutes: D, condition: { kind: 'file', fileId: null } }), inner = await add(w, a, { kind: 'check', delayMinutes: 2 * D, parentId: outer, path: 'no', condition: { kind: 'file', fileId: null } });
      const deep = await notify('עמוק', 3 * D, { parentId: inner, path: 'yes' }); const plain = await add(w, a, { kind: 'check', delayMinutes: 0, condition: { kind: 'file', fileId: null } });
      await ok(w, 'PATCH', `${url}/${outer}`, { delayMinutes: 3 * D, shift: 'inside' });
      let v = await read(w, a.id); assert.deepEqual([outer, inner, deep, four].map((id) => step(v, id).delayMinutes), [3 * D, 4 * D, 5 * D, D]);
      assert.equal(await error(w, 'PATCH', `${url}/${outer}`, { parentId: plain, path: 'yes' }), 'automation_check_in_path', 'with one inside it, it would be three deep');
      assert.equal(await error(w, 'PATCH', `${url}/${outer}`, { parentId: inner, path: 'yes' }), 'automation_place_invalid');
      await ok(w, 'PATCH', `${url}/${inner}`, { parentId: plain, path: 'yes' }); v = await read(w, a.id); assert.deepEqual([step(v, inner).parentId, step(v, deep).parentId], [plain, inner]);
      void mid;
    });
  });

  it('a new step comes before the one it was put before; when it is later, that one and all after it wait for it', async () => {
    await inWorld('stepbefore', async (w) => {
      const a = await make(w, { kind: 'subscribed' }); const url = `/api/automations/${a.id}/steps`;
      const notify = (note: string, delayMinutes: number, more: object = {}) => add(w, a, { kind: 'notify_owner', note, delayMinutes, ...more });
      const shown = async () => (await read(w, a.id)).steps.map((s) => `${s.note ?? '?'}:${s.delayMinutes / D}`);
      // The later one was made first, so its number is the lower one.
      const late = await notify('late', 3 * D), check = await add(w, a, { kind: 'check', delayMinutes: 4 * D, condition: { kind: 'file', fileId: null } });
      const deep = await notify('in', 5 * D, { parentId: check, path: 'yes' }); await notify('first', 0);
      await notify('same time', 3 * D, { beforeId: late });
      assert.deepEqual(await shown(), ['first:0', 'same time:3', 'late:3', '?:4', 'in:5']);
      await notify('between', D, { beforeId: late }); await notify('longer', 6 * D, { beforeId: late });
      assert.deepEqual(await shown(), ['first:0', 'between:1', 'same time:3', 'longer:6', 'late:6', '?:7', 'in:8']);
      assert.equal(await error(w, 'POST', url, { kind: 'notify_owner', delayMinutes: 0, beforeId: deep }), 'automation_place_invalid', 'another line');
    });
  });

  it('a condition is deleted with everything inside it only when asked to, and never with a message that went out', async () => {
    await inWorld('stepdelete', async (w) => {
      const a = await make(w, { kind: 'subscribed' }); const url = `/api/automations/${a.id}/steps`;
      const outer = await add(w, a, { kind: 'check', delayMinutes: 0, condition: { kind: 'file', fileId: null } });
      const m = await add(w, a, message('בפנים', 0, { parentId: outer, path: 'no' }));
      const inner = await add(w, a, { kind: 'check', delayMinutes: 60, parentId: outer, path: 'no', condition: { kind: 'message', messageId: m } }); await add(w, a, message('עמוק', 60, { parentId: inner, path: 'yes' }));
      const asks = await add(w, a, { kind: 'check', delayMinutes: 90, condition: { kind: 'message', messageId: m } });
      assert.equal(await error(w, 'DELETE', `${url}/${outer}`), 'automation_check_has_steps');
      assert.equal(await error(w, 'DELETE', `${url}/${outer}?inside=1`), 'automation_step_in_condition');
      await ok(w, 'DELETE', `${url}/${asks}`); await start(w, a.id); await person(w, 'dana'); await tick(w); assert.deepEqual(got(w, 'dana'), ['בפנים']);
      await ok(w, 'POST', `/api/automations/${a.id}/pause`);
      assert.equal(await error(w, 'DELETE', `${url}/${outer}?inside=1`), 'automation_step_has_history');
      assert.equal((await read(w, a.id)).steps.length, 4);
      const b = await make(w, { kind: 'subscribed' }, 'ב'); const c = await add(w, b, { kind: 'check', delayMinutes: 0, condition: { kind: 'file', fileId: null } });
      const own = await add(w, b, message('x', 0, { parentId: c, path: 'yes' })); await add(w, b, { kind: 'check', delayMinutes: 0, parentId: c, path: 'yes', condition: { kind: 'message', messageId: own } });
      const left = await ok<{ automation: AutomationView }>(w, 'DELETE', `/api/automations/${b.id}/steps/${c}?inside=1`); assert.deepEqual(left.automation.steps, []);
      assert.equal((await sql(w, `SELECT 1 FROM broadcasts WHERE id = $1`, [own])).rowCount, 0);
    });
  });
});
