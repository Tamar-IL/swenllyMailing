/**
 * Where an automation meets what is around it: a smart group that our own mail moves, a mailing that holds the group still, a pause,
 * Shabbat, a corrected birthday, another automation with the same start (docs/design/26 section 4.7). A final critic found these.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DAY, D, HOUR, MIN, add, call, got, inGroup, inWorld, join, make, message, newField, newGroup, ok, pass, person, read, reasons, setField, sql, start, tick, turnOn, until, type World } from '../helpers/automations.ts';
import type { AutomationView } from '../../src/domain/automations/service.ts';
import type { Trial } from '../../src/domain/automations/trial.ts';

type Seen = { automation: AutomationView; heldBy: { id: string; subject: string | null } | null; alsoOn: string[] };
const see = (w: World, id: string) => ok<Seen>(w, 'GET', `/api/automations/${id}`);
const rule = (w: World, group: string, match: string, ...conditions: object[]) => ok(w, 'POST', `/api/groups/${group}/rule`, { rule: { match, conditions } });
/** A smart group by city: people move in and out of it only when somebody writes the field. */
const byCity = async (w: World) => {
  const group = await newGroup(w, 'צפת'), field = await newField(w, 'עיר', 'text'); await rule(w, group, 'all', { kind: 'field', op: 'is', fieldId: field, value: 'צפת' });
  return { group, to: (id: string, city: string | null = 'צפת') => setField(w, field, 'text', id, city) };
};
/** The worker, twice at each look: what was queued is sent before the next look. */
const days = async (w: World, n: number, each?: (day: number) => Promise<void>): Promise<void> => { for (let i = 1; i <= n; i++) { await pass(w, DAY); await each?.(i); await tick(w); await w.clock.advance(MIN); await tick(w); } };
const minutes = async (w: World, n = 3): Promise<void> => { for (let i = 0; i < n; i++) { await w.clock.advance(MIN); await tick(w); } };
export const schedule = async (w: World, body: object, inDays: number, subject = 'מתוזמן'): Promise<string> => {
  const b = await ok<{ id: string }>(w, 'POST', '/api/broadcasts', { subject, bodyText: 'שלום', ...body });
  const digest = (await ok<{ contentDigest: string }>(w, 'GET', `/api/broadcasts/${b.id}/review`)).contentDigest;
  await ok(w, 'POST', `/api/broadcasts/${b.id}/schedule`, { contentDigest: digest, acknowledgeWarnings: true, at: new Date(w.clock.now().getTime() + inDays * DAY).toISOString() });
  return b.id;
};
const series = async (w: World, a: AutomationView, ...at: number[]): Promise<void> => { for (const [i, delay] of at.entries()) await add(w, a, message(String(i + 1), delay)); };
const mailedTo = (w: World, subject: string): string[] => w.t.outbound.sent.filter((m) => m.subject.includes(subject)).map((m) => m.to.split('@')[0]!).sort();

describe('a group our own mail moves', () => {
  it('a series for whoever was never mailed goes to its end, says so, and the trial says the same', async () => {
    await inWorld('joinnever', async (w) => {
      const g = await newGroup(w, 'לא קיבלו'); await rule(w, g, 'all', { kind: 'mail_count', op: 'exactly', count: 0, days: null });
      const a = await make(w, { kind: 'joined_group', groupId: g }); await series(w, a, 0, 2 * D, 4 * D); await start(w, a.id);
      assert.equal((await read(w, a.id)).trigger.movesByItself, true);
      const dana = await person(w, 'dana');
      const { trial } = await ok<{ trial: Trial }>(w, 'GET', `/api/automations/${a.id}/trial?subscriberId=${dana}`);
      assert.deepEqual([trial.entries.map((e) => e.result), trial.stoppedBy], [['happens', 'happens', 'happens'], null]);
      await minutes(w); await days(w, 5);
      assert.deepEqual(got(w, 'dana'), ['1', '2', '3']); assert.deepEqual(await reasons(w, a.id), []); assert.deepEqual(await inGroup(w, g), []);
    });
  });
  it('a condition on that group, after our first message: the trial answers what the sweep will', async () => {
    await inWorld('jointrial', async (w) => {
      const g = await newGroup(w, 'עד הודעה אחת'), quiet = await newGroup(w, 'לא קיבלו בשבוע'), city = await byCity(w);
      await rule(w, g, 'all', { kind: 'mail_count', op: 'at_most', count: 1, days: null }); await rule(w, quiet, 'all', { kind: 'mailed', op: 'not_within', days: 7 });
      const a = await make(w, { kind: 'joined_group', groupId: g });
      const early = await add(w, a, { kind: 'check', condition: { kind: 'group', groupId: g }, delayMinutes: 0 });
      await add(w, a, message('1', 60)); const one = await add(w, a, { kind: 'check', condition: { kind: 'group', groupId: g }, delayMinutes: D });
      await add(w, a, message('2', 2 * D)); const two = await add(w, a, { kind: 'check', condition: { kind: 'group', groupId: g }, delayMinutes: 3 * D });
      const soon = await add(w, a, { kind: 'check', condition: { kind: 'group', groupId: quiet }, delayMinutes: 4 * D }), later = await add(w, a, { kind: 'check', condition: { kind: 'group', groupId: quiet }, delayMinutes: 12 * D });
      const still = await add(w, a, { kind: 'check', condition: { kind: 'group', groupId: city.group }, delayMinutes: 12 * D });
      await start(w, a.id); const dana = await person(w, 'dana'); await city.to(dana); await tick(w);
      const said = new Map((await ok<{ trial: Trial }>(w, 'GET', `/api/automations/${a.id}/trial?subscriberId=${dana}`)).trial.entries.map((e) => [e.stepId, e.result]));
      await minutes(w); await days(w, 13);
      const did = new Map((await sql<{ s: string; o: string }>(w, `SELECT step_id AS s, outcome AS o FROM automation_run_steps`)).rows.map((x) => [x.s, x.o]));
      const checks = [early, one, two, soon, later, still];
      assert.deepEqual(checks.map((c) => did.get(c)), ['yes', 'yes', 'no', 'no', 'yes', 'yes']);
      assert.deepEqual(checks.map((c) => said.get(c)), checks.map((c) => did.get(c)));
    });
  });
  it('leaving a group that only people move still ends the series; so does a rule that is asked the other way', async () => {
    await inWorld('joinleft', async (w) => {
      const city = await byCity(w), a = await make(w, { kind: 'joined_group', groupId: city.group }); await series(w, a, 0, 2 * D); await start(w, a.id);
      const dana = await person(w, 'dana'); await city.to(dana); await minutes(w); await city.to(dana, 'חיפה'); await days(w, 3);
      assert.deepEqual(got(w, 'dana'), ['1']); assert.deepEqual(await reasons(w, a.id), ['left_group']); assert.equal((await read(w, a.id)).trigger.movesByItself, false);
      // Time brings people into "no sign of life", and only they themselves leave it.
      const silent = await newGroup(w, 'שקטים'); await rule(w, silent, 'all', { kind: 'activity', op: 'silent', days: 30 });
      const b = await make(w, { kind: 'joined_group', groupId: silent }, 'שקט'); assert.equal(b.trigger.movesByItself, false);
      const talks = await newGroup(w, 'לא שקטים'); await rule(w, talks, 'none', { kind: 'activity', op: 'silent', days: 30 });
      assert.equal((await make(w, { kind: 'joined_group', groupId: talks }, 'מדבר')).trigger.movesByItself, true);
    });
  });
  it('a start from LEAVING a group that our mail brings people back into goes on too', async () => {
    await inWorld('joinback', async (w) => {
      const g = await newGroup(w, 'קיבלו השבוע'); await rule(w, g, 'all', { kind: 'mailed', op: 'within', days: 7 });
      const a = await make(w, { kind: 'left_group', groupId: g }); await series(w, a, 0, D, 2 * D); await start(w, a.id); assert.equal((await read(w, a.id)).trigger.movesByItself, true);
      const dana = await person(w, 'dana'); await sql(w, `UPDATE subscribers SET last_sent_at = $2 WHERE id = $1`, [dana, w.clock.now()]); await tick(w); assert.deepEqual(await inGroup(w, g), ['dana']);
      await days(w, 11); assert.deepEqual(got(w, 'dana'), ['1', '2', '3']); assert.deepEqual(await reasons(w, a.id), []);
    });
  });
  it('"not mailed for 30 days, again every month": our own mail starts it again, and never more than once a month', async () => {
    await inWorld('joinagain', async (w) => {
      const g = await newGroup(w, 'לא קיבלו חודש'); await rule(w, g, 'all', { kind: 'mailed', op: 'not_within', days: 30 });
      const a = await make(w, { kind: 'joined_group', groupId: g }); await series(w, a, 0, 2 * D); await ok(w, 'PATCH', `/api/automations/${a.id}`, { repeatMonths: 1 });
      await start(w, a.id); await person(w, 'dana'); await minutes(w); await days(w, 200);
      const goes = (await sql<{ at: Date }>(w, `SELECT started_at AS at FROM automation_runs ORDER BY started_at`)).rows.map((x) => x.at.getTime());
      assert.ok(goes.length >= 5 && goes.length <= 7, String(goes.length)); assert.equal(got(w, 'dana').length, 2 * goes.length);
      for (let i = 1; i < goes.length; i++) assert.ok(goes[i]! - goes[i - 1]! >= 28 * DAY, 'a month between two goes');
    });
  });
});

describe('who came in while nobody could be greeted', () => {
  it('a pause of a day: whoever came into the smart group is greeted like in a plain one, and an old pause greets nobody', async () => {
    await inWorld('joinpause', async (w) => {
      const city = await byCity(w), plain = await newGroup(w, 'רגילה'), dana = await person(w, 'dana'), avi = await person(w, 'avi'); await pass(w, HOUR);
      const ids: string[] = [];
      for (const [name, groupId] of [['חכמה', city.group], ['רגילה', plain]] as const) { const a = await make(w, { kind: 'joined_group', groupId }, name); await add(w, a, message(name, 0)); await start(w, a.id); ids.push(a.id); }
      await tick(w); const off = async () => { for (const id of ids) await ok(w, 'POST', `/api/automations/${id}/pause`); }, on = async () => { for (const id of ids) await start(w, id); };
      await off(); await city.to(dana); await join(w, plain, dana); await pass(w, DAY); await on(); await minutes(w);
      assert.deepEqual(got(w, 'dana').sort(), ['חכמה', 'רגילה']);
      await off(); await city.to(avi); await join(w, plain, avi); await pass(w, 20 * DAY); await on(); await minutes(w); assert.deepEqual(got(w, 'avi'), []); assert.deepEqual(await inGroup(w, city.group), ['avi', 'dana']);
    });
  });
  it('the first turning on still greets nobody who is there already', async () => {
    await inWorld('joinfirst', async (w) => {
      const city = await byCity(w), dana = await person(w, 'dana'); await pass(w, HOUR);
      const a = await make(w, { kind: 'joined_group', groupId: city.group }); await series(w, a, 0); await city.to(dana); await start(w, a.id); await minutes(w);
      assert.deepEqual(got(w, 'dana'), []); assert.deepEqual(await inGroup(w, city.group), ['dana']);
    });
  });
  it('turning one on again hides nobody from another that is running', async () => {
    await inWorld('jointwo', async (w) => {
      const city = await byCity(w), dana = await person(w, 'dana'); await pass(w, HOUR);
      const b = await make(w, { kind: 'joined_group', groupId: city.group }, 'ב'); await add(w, b, message('ב', 0)); await start(w, b.id); await tick(w); await ok(w, 'POST', `/api/automations/${b.id}/pause`); await pass(w, DAY);
      const a = await make(w, { kind: 'joined_group', groupId: city.group }, 'א'); await add(w, a, message('א', 0)); await start(w, a.id); await tick(w);
      await city.to(dana); await start(w, b.id); await minutes(w); assert.deepEqual(got(w, 'dana').sort(), ['א', 'ב']);
    });
  });
  for (const hold of [5, 9]) it(`a mailing to the group that waits ${hold} days: its list stands, people are dated by the day they came, and the page says who holds`, async () => {
    await inWorld(`joinheld${hold}`, async (w) => {
      const city = await byCity(w), old = await person(w, 'old'), early = await person(w, 'early'), late = await person(w, 'late'), gone = await person(w, 'gone'), left = await person(w, 'left');
      for (const x of [old, left]) await city.to(x); await pass(w, HOUR);
      const a = await make(w, { kind: 'joined_group', groupId: city.group }); await series(w, a, 0); await start(w, a.id); await tick(w);
      const out = await make(w, { kind: 'left_group', groupId: city.group }, 'יצאו'); await add(w, out, message('יצאת', 0)); await start(w, out.id); await tick(w);
      assert.equal((await see(w, a.id)).heldBy, null);
      const id = await schedule(w, { audienceKind: 'group', audienceGroupId: city.group }, hold); await city.to(early); await city.to(gone); await city.to(left, 'חיפה'); await tick(w);
      assert.deepEqual((await see(w, a.id)).heldBy, { id, subject: '[פרסומת] מתוזמן' });
      await days(w, hold - 1, async (d) => { if (d === 2) await city.to(gone, 'חיפה'); if (d === hold - 1) await city.to(late); });
      assert.deepEqual(await inGroup(w, city.group), ['left', 'old'], 'the reviewed list'); assert.deepEqual(got(w, 'early'), []);
      await days(w, 2); assert.deepEqual(mailedTo(w, 'מתוזמן'), ['left', 'old']);
      assert.deepEqual(await inGroup(w, city.group), ['early', 'late', 'old']); assert.equal((await see(w, a.id)).heldBy, null);
      assert.deepEqual(got(w, 'late'), ['1']); assert.deepEqual(got(w, 'gone'), [], 'in and out again while it was held');
      // Nobody hears about something older than seven days.
      assert.deepEqual(got(w, 'early'), hold < 7 ? ['1'] : []); assert.deepEqual(got(w, 'left'), hold < 7 ? ['יצאת'] : []);
      assert.equal((await sql(w, `SELECT 1 FROM smart_group_waits`)).rowCount, 0);
    });
  });
  it('held for longer than anybody looked: what happened before the first look has no date, and greets nobody', async () => {
    await inWorld('joinunseen', async (w) => {
      const city = await byCity(w), dana = await person(w, 'dana'), avi = await person(w, 'avi'); await pass(w, HOUR);
      const a = await make(w, { kind: 'joined_group', groupId: city.group }); await series(w, a, 0); await start(w, a.id); await tick(w);
      await schedule(w, { audienceKind: 'group', audienceGroupId: city.group }, 12); await city.to(dana); await pass(w, 10 * DAY); await tick(w); await city.to(avi); await tick(w);
      await days(w, 4); assert.deepEqual(got(w, 'dana'), []); assert.deepEqual(got(w, 'avi'), ['1']); assert.deepEqual(await inGroup(w, city.group), ['avi', 'dana']);
    });
  });
});

describe('two mails too close', () => {
  it('a birthday corrected across the new year, or to 29 February: once; a year later: again', async () => {
    await inWorld('joinyearly', async (w) => {
      const f = await newField(w, 'יום הולדת', 'date'), dana = await person(w, 'dana'), avi = await person(w, 'avi'), noa = await person(w, 'noa');
      const a = await make(w, { kind: 'yearly_date', fieldId: f }); await series(w, a, 0); await start(w, a.id);
      const set = (id: string, v: string) => setField(w, f, 'date', id, v);
      await set(dana, '1990-12-30'); await set(noa, '1990-12-31'); await until(w, '2026-12-31T12:00:00.000Z'); assert.deepEqual([got(w, 'dana'), got(w, 'noa')], [['1'], ['1']]);
      await set(dana, '1990-01-03'); await set(avi, '1992-01-02'); await until(w, '2027-01-03T12:00:00.000Z'); assert.deepEqual([got(w, 'dana'), got(w, 'avi')], [['1'], ['1']]);
      await set(avi, '1992-12-30'); await until(w, '2027-01-04T12:00:00.000Z'); assert.deepEqual(got(w, 'avi'), ['1'], 'corrected back over the new year');
      await set(avi, '1992-02-29'); await until(w, '2027-12-31T12:00:00.000Z'); assert.deepEqual([got(w, 'avi'), got(w, 'noa')], [['1'], ['1', '1']]);
      await until(w, '2028-01-03T12:00:00.000Z'); assert.deepEqual(got(w, 'dana'), ['1', '1']);
      await until(w, '2028-02-28T12:00:00.000Z'); assert.deepEqual(got(w, 'avi'), ['1']); await until(w, '2028-02-29T12:00:00.000Z'); assert.deepEqual(got(w, 'avi'), ['1', '1']);
      await until(w, '2029-02-28T12:00:00.000Z'); assert.deepEqual(got(w, 'avi'), ['1', '1', '1'], 'the 28th in an ordinary year');
    });
  });
  it('after Shabbat a series goes on one at a time, counted from when the last one left', async () => {
    await inWorld('joinshabbat', async (w) => {
      const a = await make(w, { kind: 'subscribed' }); await series(w, a, 60, 9 * 60, 25 * 60); await start(w, a.id); await person(w, 'dana');
      for (let i = 0; i < 80; i++) { await w.clock.advance(HOUR); await tick(w); }
      const left = (await sql<{ at: Date }>(w, `SELECT sent_at AS at FROM broadcast_recipients ORDER BY sent_at`)).rows.map((x) => x.at.getTime());
      assert.deepEqual(got(w, 'dana'), ['1', '2', '3']); assert.ok(left[1]! - left[0]! >= 4 * HOUR && left[2]! - left[1]! >= 8 * HOUR, JSON.stringify(left.map((x) => new Date(x))));
    }, '2026-11-13T13:30:00.000Z', { BROADCAST_REST_PAUSE: 'true' });
  });
});

describe('two automations with one start', () => {
  it('turning on the second names the first, only while the first is on and the start is the same', async () => {
    await inWorld('joinsame', async (w) => {
      const g = await newGroup(w, 'קבוצה'), other = await newGroup(w, 'אחרת');
      const a = await make(w, { kind: 'joined_group', groupId: g }, 'ראשונה'); await series(w, a, 0);
      const copy = (await ok<{ automation: AutomationView }>(w, 'POST', `/api/automations/${a.id}/duplicate`)).automation, else_ = await make(w, { kind: 'joined_group', groupId: other }, 'אחרת');
      assert.deepEqual((await see(w, copy.id)).alsoOn, []); await start(w, a.id);
      assert.deepEqual([(await see(w, copy.id)).alsoOn, (await see(w, else_.id)).alsoOn, (await see(w, a.id)).alsoOn], [['ראשונה'], [], []]);
      assert.equal((await turnOn(w, copy.id)).ok, true, 'a warning, not a refusal'); assert.equal((await see(w, a.id)).alsoOn.length, 1);
    });
  });
});
void call;
