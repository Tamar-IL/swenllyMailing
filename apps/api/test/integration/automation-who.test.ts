/**
 * Who an automation must NOT write to (docs/design/26 section 4.7): the other branch after an edit, whoever moved in or out of a
 * smart group while it was off, whoever left while off the list, a value from before it was on, a date that was only
 * corrected. And what one automation in trouble may not do to the others.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { subscribeAndConfirm } from '../helpers/broadcast.ts';
import { connectSuperuser } from '../helpers/db.ts';
import { sweepAutomations } from '../../src/domain/automations/service.ts';
import { purgeAllTenants } from '../../src/domain/subscribe/purge.ts';
import { previewBulk, commitBulk } from '../../src/domain/people/bulk.ts';
import { until as waitUntil } from '../helpers/until.ts';
import { D, DAY, HOUR, MIN, add, call, got, inGroup, inWorld, join, make, message, newField, newGroup, ok, pass, person, reasons, setField, sql, start, tick, turnOn, unjoin, until, type World } from '../helpers/automations.ts';

const pause = (w: World, id: string) => ok(w, 'POST', `/api/automations/${id}/pause`);
const resume = async (w: World, id: string): Promise<void> => { const r = await turnOn(w, id); assert.equal(r.ok, true, JSON.stringify(r)); await w.clock.advance(MIN); await tick(w); await tick(w); };
const rule = (w: World, group: string, ...conditions: object[]) => ok(w, 'POST', `/api/groups/${group}/rule`, { rule: { match: 'all', conditions } });
const asSuperuser = async (w: World, q: string): Promise<void> => { const c = await connectSuperuser(w.t.database); try { await c.query(q); } finally { await c.end(); } };
const leaveList = (w: World, id: string) => ok(w, 'POST', `/api/subscribers/${id}/unsubscribe`);
/** The whole way back: asks again, and answers. */
const comeBack = (w: World, name: string) => subscribeAndConfirm(w.t, w.shop, `${name}@reader.example`, `${name}-${w.clock.now().getTime()}`);

describe('an edit while it is off', () => {
  it('a condition moved into another one: whoever went the other way there gets nothing from it', async () => {
    await inWorld('whobranch', async (w) => {
      const g = await newGroup(w, 'ירושלים'), h = await newGroup(w, 'ותיקים'); const a = await make(w, { kind: 'subscribed' });
      const outer = await add(w, a, { kind: 'check', delayMinutes: D, condition: { kind: 'group', groupId: g } });
      const inner = await add(w, a, { kind: 'check', delayMinutes: D, condition: { kind: 'group', groupId: h } });
      await add(w, a, message('פנימי', 3 * D, { parentId: inner, path: 'yes' })); await add(w, a, message('כולם', 3 * D));
      await start(w, a.id);
      const yes = await person(w, 'yes'), no = await person(w, 'no'); await join(w, g, yes); for (const id of [yes, no]) await join(w, h, id);
      await pass(w, D * MIN + HOUR); await tick(w);
      await pause(w, a.id); await ok(w, 'PATCH', `/api/automations/${a.id}/steps/${inner}`, { parentId: outer, path: 'no' }); await resume(w, a.id);
      await pass(w, 2 * DAY); await tick(w); await tick(w);
      assert.deepEqual([got(w, 'yes'), got(w, 'no').sort()], [['כולם'], ['כולם', 'פנימי']]);
    });
  });
});

describe('back on after a long time off', () => {
  const FOUR_MONTHS = 120 * DAY;
  it('a smart group whoever left while it was off, whether or not the owner looked at the group: nobody hears about it now', async () => {
    await inWorld('whosmartout', async (w) => {
      const seen = await newGroup(w, 'נראתה'), unseen = await newGroup(w, 'לא נראתה');
      const ids: string[] = [];
      for (const g of [seen, unseen]) {
        await rule(w, g, { kind: 'joined', op: 'within', days: 7 });
        const a = await make(w, { kind: 'left_group', groupId: g }, `יצאו ${g}`); await add(w, a, message('להתראות', 0)); await add(w, a, message('חודש', 30 * D)); await start(w, a.id); ids.push(a.id);
      }
      await person(w, 'old'); await tick(w); for (const id of ids) await pause(w, id);
      await pass(w, FOUR_MONTHS); await call(w, 'GET', `/api/groups/${seen}`);
      await pass(w, HOUR); for (const id of ids) await resume(w, id);
      assert.deepEqual(got(w, 'old'), []);
      await pass(w, 31 * DAY); await tick(w); assert.deepEqual(got(w, 'old'), [], 'nor the later message, counted from a day we do not know');
      // And from here on it works as always.
      await person(w, 'new'); await tick(w); await pass(w, 5 * DAY); await tick(w); await pass(w, 2 * DAY + HOUR); await tick(w); await tick(w); assert.deepEqual(got(w, 'new'), ['להתראות', 'להתראות']);
    });
  });
  it('off for a day or two is no long time: whoever left then is still told', async () => {
    await inWorld('whoshort', async (w) => {
      const g = await newGroup(w, 'חדשים'); await rule(w, g, { kind: 'joined', op: 'within', days: 1 });
      const a = await make(w, { kind: 'left_group', groupId: g }); await add(w, a, message('להתראות', 0)); await start(w, a.id);
      await person(w, 'dana'); await tick(w); await pause(w, a.id); await pass(w, 2 * DAY); await resume(w, a.id);
      assert.deepEqual(got(w, 'dana'), ['להתראות']);
    });
  });
  it('a smart group whoever entered while it was off: the same, also when the owner looked at it', async () => {
    await inWorld('whosmartin', async (w) => {
      const g = await newGroup(w, 'ותיקים'); await rule(w, g, { kind: 'joined', op: 'before', days: 10 });
      const a = await make(w, { kind: 'joined_group', groupId: g }); await add(w, a, message('ותק', 0)); await add(w, a, message('חודש', 30 * D)); await start(w, a.id);
      await person(w, 'old'); await tick(w); await pause(w, a.id);
      await pass(w, FOUR_MONTHS); await call(w, 'GET', `/api/groups/${g}`); await pass(w, HOUR); await resume(w, a.id);
      assert.deepEqual(got(w, 'old'), []); await pass(w, 31 * DAY); await tick(w); assert.deepEqual(got(w, 'old'), []);
    });
  });
  it('a value, a date and an ordinary group that changed long ago', async () => {
    await inWorld('wholate', async (w) => {
      const f = await newField(w, 'עיר', 'text'), d = await newField(w, 'חידוש', 'date'), g = await newGroup(w, 'לקוחות'); const dana = await person(w, 'dana'); await join(w, g, dana);
      const ids: string[] = [];
      for (const [i, t] of [{ kind: 'field_set', fieldId: f }, { kind: 'date_offset', fieldId: d, days: 1 }, { kind: 'left_group', groupId: g }, { kind: 'quiet', days: 7 }].entries()) {
        const a = await make(w, t, `ס${i}`); await add(w, a, message(String(i), 0)); await start(w, a.id); ids.push(a.id);
      }
      for (const id of ids) await pause(w, id);
      await setField(w, f, 'text', dana, 'צפת'); await setField(w, d, 'date', dana, '2026-11-12'); await unjoin(w, g, dana);
      await pass(w, 30 * DAY); for (const id of ids) await resume(w, id);
      assert.deepEqual(got(w, 'dana'), []);
    });
  });
});

describe('off the list and back', () => {
  it('leaving a group while off the list is not leaving it as a reader', async () => {
    await inWorld('whooff', async (w) => {
      const g = await newGroup(w, 'לקוחות'); const dana = await person(w, 'dana'), avi = await person(w, 'avi'); for (const id of [dana, avi]) await join(w, g, id);
      const a = await make(w, { kind: 'left_group', groupId: g }); await add(w, a, message('להתראות', 0)); await start(w, a.id);
      await leaveList(w, dana); await unjoin(w, g, dana); await unjoin(w, g, avi); await w.clock.advance(MIN); await tick(w);
      await pass(w, 2 * DAY); await comeBack(w, 'dana'); await w.clock.advance(MIN); await tick(w); await tick(w);
      assert.deepEqual([got(w, 'dana'), got(w, 'avi')], [[], ['להתראות']]);
    });
  });
  it('coming back is not a new value, and not a new member, when both are from before it was on', async () => {
    await inWorld('whoback', async (w) => {
      const f = await newField(w, 'עיר', 'text'), g = await newGroup(w, 'לקוחות'); const dana = await person(w, 'dana'); await setField(w, f, 'text', dana, 'צפת'); await join(w, g, dana);
      await pass(w, 30 * DAY);
      const a = await make(w, { kind: 'field_set', fieldId: f, value: 'צפת' }, 'ערך'); await add(w, a, message('ערך', 0)); await start(w, a.id);
      const b = await make(w, { kind: 'joined_group', groupId: g }, 'קבוצה'); await add(w, b, message('קבוצה', 0)); await start(w, b.id);
      await leaveList(w, dana); await pass(w, DAY); await comeBack(w, 'dana'); await w.clock.advance(MIN); await tick(w); await tick(w);
      assert.deepEqual(got(w, 'dana'), []);
      // A real change afterwards still counts.
      await setField(w, f, 'text', dana, 'עכו'); await w.clock.advance(MIN); await setField(w, f, 'text', dana, 'צפת'); await w.clock.advance(MIN); await tick(w); await tick(w);
      assert.deepEqual(got(w, 'dana'), ['ערך']);
    });
  });
  it('whoever was put in the group before it was on and confirms after is greeted', async () => {
    await inWorld('whofirst', async (w) => {
      const g = await newGroup(w, 'לקוחות');
      const id = await person(w, 'fresh'); await join(w, g, id); await pass(w, DAY);
      const b = await make(w, { kind: 'joined_group', groupId: g }); await add(w, b, message('ברוך הבא', 0)); await start(w, b.id);
      // As if this were their first answer: one stay only, and it begins now.
      await sql(w, `UPDATE subscribers SET activated_at = $2 WHERE id = $1`, [id, w.clock.now()]);
      await asSuperuser(w, `UPDATE subscriber_moves SET at = '${w.clock.now().toISOString()}' WHERE subscriber_id = '${id}'`);
      await w.clock.advance(MIN); await tick(w); await tick(w); assert.deepEqual(got(w, 'fresh'), ['ברוך']);
    });
  });
});

describe('a date that was corrected', () => {
  it('by a few days brings nothing again; from N days on, a week at least, it is another event', async () => {
    await inWorld('whodate', async (w) => {
      const f = await newField(w, 'אירוע', 'date'); const dana = await person(w, 'dana'), avi = await person(w, 'avi');
      const a = await make(w, { kind: 'date_offset', fieldId: f, days: -10 }); await add(w, a, message('שבוע', 0)); await start(w, a.id);
      await setField(w, f, 'date', dana, '2026-11-22'); await setField(w, f, 'date', avi, '2026-12-20'); await until(w, '2026-11-12T12:00:00.000Z'); await tick(w);
      assert.deepEqual(got(w, 'dana'), ['שבוע']);
      // Avi has had nothing yet, so his correction is simply his date.
      await setField(w, f, 'date', dana, '2026-11-23'); await setField(w, f, 'date', avi, '2026-12-22'); await until(w, '2026-11-13T12:00:00.000Z'); await tick(w); assert.deepEqual(got(w, 'dana'), ['שבוע']);
      await setField(w, f, 'date', dana, '2026-12-01'); await until(w, '2026-11-21T12:00:00.000Z'); await tick(w); assert.deepEqual(got(w, 'dana'), ['שבוע'], 'nine days on: fewer than N');
      await setField(w, f, 'date', dana, '2026-12-02'); await until(w, '2026-11-22T12:00:00.000Z'); await tick(w); assert.deepEqual(got(w, 'dana'), ['שבוע', 'שבוע']);
      await until(w, '2026-12-13T12:00:00.000Z'); await tick(w); assert.deepEqual(got(w, 'avi'), ['שבוע']);
    });
  });
  it('a date that comes round is not a correction: every week, every month with N = 30, every year with N = 365', async () => {
    for (const [i, [days, first, next, at]] of ([[-1, '2026-11-20', '2026-11-27', '2026-11-26'], [-30, '2026-12-20', '2027-01-19', '2026-12-20'], [-365, '2027-11-25', '2028-11-24', '2027-11-25']] as const).entries()) {
      await inWorld(`whoround${i}`, async (w) => {
        const f = await newField(w, 'חידוש', 'date'), rina = await person(w, 'rina');
        const a = await make(w, { kind: 'date_offset', fieldId: f, days }); await add(w, a, message('חידוש', 0)); await start(w, a.id);
        const day = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00.000Z`) + n * 86_400_000).toISOString();
        await setField(w, f, 'date', rina, first); await until(w, day(first, days)); await tick(w); assert.deepEqual(got(w, 'rina'), ['חידוש'], `${days}: the first`);
        await setField(w, f, 'date', rina, next); assert.equal(day(next, days).slice(0, 10), at); await until(w, day(next, days)); await tick(w);
        assert.deepEqual(got(w, 'rina'), ['חידוש', 'חידוש'], `${days}: the next round`);
      });
    }
  });
});

describe('a flow that empties the field it starts from', () => {
  it('its own change does not end it, a real one does, and there is one live run', async () => {
    await inWorld('whowrote', async (w) => {
      const f = await newField(w, 'חידוש', 'date'), c = await newField(w, 'מצב', 'text'); const dana = await person(w, 'dana');
      const a = await make(w, { kind: 'date_offset', fieldId: f, days: 0 }, 'תאריך'); await add(w, a, { kind: 'clear_field', delayMinutes: 0, fieldId: f }); await add(w, a, message('אחרי', 5 * D)); await start(w, a.id);
      const b = await make(w, { kind: 'field_set', fieldId: c, value: 'חדש' }, 'מצב'); await add(w, b, { kind: 'set_field', delayMinutes: 0, fieldId: c, value: 'נקלט' }); await add(w, b, message('נקלט', 2 * D)); await add(w, b, message('ועוד', 5 * D)); await start(w, b.id);
      await setField(w, f, 'date', dana, '2026-11-11'); await setField(w, c, 'text', dana, 'חדש'); await until(w, '2026-11-11T07:30:00.000Z'); await tick(w);
      assert.deepEqual([await reasons(w, a.id), await reasons(w, b.id)], [[], []]);
      await until(w, '2026-11-13T07:30:00.000Z'); assert.deepEqual(got(w, 'dana'), ['נקלט']);
      await setField(w, f, 'date', dana, '2026-11-15'); await setField(w, c, 'text', dana, 'בוטל'); await until(w, '2026-11-15T07:30:00.000Z'); await tick(w);
      assert.deepEqual([await reasons(w, a.id), await reasons(w, b.id)], [['date_changed'], ['field_changed']]);
      const live = (await sql<{ n: number }>(w, `SELECT count(*)::int AS n FROM automation_runs WHERE status = 'active' GROUP BY automation_id, subscriber_id ORDER BY 1 DESC`)).rows.map((x) => x.n);
      assert.deepEqual(live, [1]);
      await until(w, '2026-11-20T08:00:00.000Z'); await tick(w); assert.deepEqual(got(w, 'dana'), ['נקלט', 'אחרי'], 'one goodbye, for the new date');
    });
  });
});

describe('one automation in trouble', () => {
  it('stops nobody else, is tried less and less, and the operator hears of it once', async () => {
    await inWorld('whobroken', async (w) => {
      const bad = await make(w, { kind: 'subscribed' }, 'שבורה'), good = await make(w, { kind: 'subscribed' }, 'טובה'), good2 = await make(w, { kind: 'subscribed' }, 'גם טובה');
      for (const [a, n] of [[bad, 'רע'], [good, 'טוב'], [good2, 'גם']] as const) { await add(w, a, message(n, 0)); await start(w, a.id); }
      await asSuperuser(w, `CREATE FUNCTION break_it() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.automation_id = '${bad.id}' THEN RAISE EXCEPTION 'broken on purpose p@reader.example'; END IF; RETURN NEW; END $$; GRANT EXECUTE ON FUNCTION break_it() TO swenlly_app; CREATE TRIGGER break_it BEFORE INSERT ON automation_runs FOR EACH ROW EXECUTE FUNCTION break_it()`);
      await person(w, 'dana'); await w.clock.advance(MIN);
      const errors: string[] = [];
      const turn = async () => { await sweepAutomations(w.t.db, w.t.app.queue, w.clock.now(), { billingEnabled: false, restPause: true, alertWindowSeconds: 3600, onError: (_t, e, id) => { errors.push(`${id}`); void e; } }); await w.t.app.worker.drain(); };
      await turn(); assert.deepEqual([got(w, 'dana').sort(), errors], [['גם', 'טוב'], [bad.id]]);
      for (let i = 0; i < 60; i++) { await w.clock.advance(MIN); await turn(); }
      assert.ok(errors.length >= 3 && errors.length <= 8, `tried less often: ${errors.length} times in an hour`);
      const alerts = (await w.t.db.withSystem((tx) => tx.query<{ d: string }>(`SELECT payload::text AS d FROM jobs WHERE kind = 'send_operator_alert' AND payload ->> 'class' = 'automation.failing'`))).rows;
      assert.ok(alerts.length >= 1 && alerts.length <= 2, `${alerts.length} alerts`); assert.ok(alerts[0]!.d.includes(bad.id) && !alerts[0]!.d.includes('@reader'), 'no address in it');
      await asSuperuser(w, 'DROP TRIGGER break_it ON automation_runs');
      await w.clock.advance(6 * HOUR); await turn(); await turn(); assert.deepEqual(got(w, 'dana').sort(), ['גם', 'טוב', 'רע'], 'and it catches up');
      assert.equal((await sql<{ n: number }>(w, `SELECT max(sweep_failures) AS n FROM automations`)).rows[0]!.n, 0);
    });
  });

  it('a removal of many and a sweep at the same moment: both finish, whoever the database picks to give way', async () => {
    await inWorld('wholock', async (w) => {
      const g = await newGroup(w, 'לקוחות'), out = await newGroup(w, 'יצאו'), h = await newGroup(w, 'עברו'); const ids: string[] = [];
      for (let i = 0; i < 12; i++) { const id = await person(w, `p${i}`); ids.push(id); await join(w, g, id); }
      const a = await make(w, { kind: 'left_group', groupId: g }); await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: out }); await start(w, a.id);
      const b = await make(w, { kind: 'joined_group', groupId: h }, 'ב'); await add(w, b, { kind: 'remove_from_group', delayMinutes: 0, groupId: g }); await start(w, b.id);
      const owner = (await sql<{ id: string; email: string }>(w, `SELECT id, email::text AS email FROM users LIMIT 1`)).rows[0]!;
      const remove = async (who: string[]) => {
        const body = { action: 'remove_from_group', groupId: g, selection: { ids: who } };
        // The sweep may take them out between the look and the press: then the owner looks again.
        for (let done = false; !done;) {
          const p = await w.t.db.withTenant(w.shop.id, (tx) => previewBulk(tx, w.shop.id, body, w.clock.now()));
          done = (await commitBulk((fn) => w.t.db.withTenant(w.shop.id, fn), { tenantId: w.shop.id, userId: owner.id, userEmail: owner.email, body, reviewDigest: p.reviewDigest, at: w.clock.now() })).ok;
        }
      };
      const sweep = () => sweepAutomations(w.t.db, w.t.app.queue, w.clock.now(), { billingEnabled: false, onError: (_i, e) => { throw e; } });
      for (let i = 0; i < 12; i += 3) { for (const id of ids.slice(i, i + 3)) await join(w, h, id); await w.clock.advance(MIN); await Promise.all([sweep(), remove(ids.slice(i, i + 3)), sweep(), sweep()]); }
      // The worst case, forced: somebody holds a membership the sweep is about to delete, and then wants the group it holds.
      const last = await person(w, 'last'); await join(w, g, last); await join(w, h, last); await w.clock.advance(MIN);
      const hand = await connectSuperuser(w.t.database);
      try {
        await hand.query('BEGIN'); await hand.query(`SELECT 1 FROM group_members WHERE group_id = $1 AND subscriber_id = $2 FOR UPDATE`, [g, last]);
        const swept = sweep();
        await waitUntil(async () => ((await hand.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rowCount ?? 0) > 0, 'the sweep to wait');
        await hand.query(`SELECT 1 FROM groups WHERE id = $1 FOR UPDATE`, [g]); await hand.query('COMMIT'); await swept;
      } finally { await hand.end(); }
      assert.deepEqual(await inGroup(w, g), [], 'in the same turn, by trying again');
    });
  });
});

describe('what is kept about leaving', () => {
  it('goes when it can no longer start anything, by the clock of the application', async () => {
    await inWorld('whoprune', async (w) => {
      const g = await newGroup(w, 'לקוחות'); const early = await person(w, 'early'), late = await person(w, 'late'); for (const id of [early, late]) await join(w, g, id);
      const a = await make(w, { kind: 'left_group', groupId: g }); await add(w, a, message('1', 0)); await add(w, a, message('2', 10 * D)); await start(w, a.id);
      const kept = async () => (await sql(w, `SELECT 1 FROM group_departures`)).rowCount;
      await unjoin(w, g, early); await pass(w, 10 * DAY); await unjoin(w, g, late); await pass(w, 6 * DAY + HOUR);
      await purgeAllTenants(w.t.db, w.clock.now()); assert.equal(await kept(), 2, 'the second message can still be due');
      await pass(w, DAY); await purgeAllTenants(w.t.db, w.clock.now()); assert.equal(await kept(), 1);
      await pause(w, a.id); await sql(w, `UPDATE automations SET trigger_kind = 'joined_group' WHERE id = $1`, [a.id]);
      await purgeAllTenants(w.t.db, w.clock.now()); assert.equal(await kept(), 0, 'nothing starts from it any more');
    });
  });
});

describe('a circle that is not one', () => {
  it('asking what a reader chose is not asking who is in the group; what it really reads still counts', async () => {
    await inWorld('whotopic', async (w) => {
      const topic = await newGroup(w, 'נושא'), f = await newField(w, 'מצב', 'text');
      const smart = await newGroup(w, 'בחרו'); await rule(w, smart, { kind: 'topic', op: 'chosen', groupId: topic });
      const a = await make(w, { kind: 'joined_group', groupId: smart }); await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: topic });
      assert.equal((await turnOn(w, a.id)).ok, true);
      for (const [name, condition, act] of [
        ['קבוצה', { kind: 'group', op: 'in', groupId: topic }, { kind: 'add_to_group', groupId: topic }],
        ['שדה', { kind: 'field', op: 'is', fieldId: f, value: 'x' }, { kind: 'set_field', fieldId: f, value: 'x' }],
      ] as const) {
        const s = await newGroup(w, name); await rule(w, s, condition);
        const b = await make(w, { kind: 'joined_group', groupId: s }, name); await add(w, b, { ...act, delayMinutes: 0 });
        assert.equal((await turnOn(w, b.id)).problems?.[0]?.code, 'loop', name);
      }
      // A kind this code has never met: every id in it counts.
      const odd = await newGroup(w, 'אחר'); await rule(w, odd, { kind: 'topic', op: 'chosen', groupId: topic });
      await sql(w, `UPDATE groups SET rule = jsonb_set(rule, '{conditions,0,kind}', '"later"') WHERE id = $1`, [odd]);
      const c = await make(w, { kind: 'joined_group', groupId: odd }, 'ג'); await add(w, c, { kind: 'add_to_group', delayMinutes: 0, groupId: topic });
      assert.equal((await turnOn(w, c.id)).problems?.[0]?.code, 'loop');
    });
  });
});
