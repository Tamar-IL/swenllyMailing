/**
 * What the new starts do on days that are not ordinary ones (docs/design/26 section 4.7): Shabbat, 29 February, the change of the
 * clock, a list of thousands brought in at once, and a circle that only came to be after everything was switched on. And that
 * "quiet for N days" and a smart group's "no sign of life" are one meaning.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { uploadCsv, type BatchView } from '../helpers/imports.ts';
import { D, DAY, HOUR, MIN, add, got, inWorld, join, make, message, newField, newGroup, ok, pass, person, setField, sql, start, tick, unjoin, until, type World } from '../helpers/automations.ts';

const began = async (w: World, id: string): Promise<string[]> =>
  (await sql<{ at: Date }>(w, `SELECT started_at AS at FROM automation_runs WHERE automation_id = $1 ORDER BY started_at`, [id])).rows.map((x) => x.at.toISOString());

describe('Shabbat', () => {
  it('whatever starts on it waits and goes out once after it; a date corrected meanwhile takes its message along', async () => {
    await inWorld('probeshabbat', async (w) => {
      const f = await newField(w, 'עיר', 'text'), d = await newField(w, 'חידוש', 'date'), g = await newGroup(w, 'לקוחות');
      const dana = await person(w, 'dana'), avi = await person(w, 'avi'); await join(w, g, dana);
      for (const [name, t] of [['ערך', { kind: 'field_set', fieldId: f }], ['תאריך', { kind: 'date_offset', fieldId: d, days: 1 }], ['יציאה', { kind: 'left_group', groupId: g }], ['שקט', { kind: 'quiet', days: 7 }]] as const) {
        const a = await make(w, t, name); await add(w, a, message(name, 0)); await start(w, a.id);
      }
      await setField(w, d, 'date', dana, '2026-11-13'); await setField(w, d, 'date', avi, '2026-11-13');
      await until(w, '2026-11-13T18:00:00.000Z'); assert.deepEqual([got(w, 'dana'), got(w, 'avi')], [[], []]);
      await setField(w, f, 'text', dana, 'צפת'); await unjoin(w, g, dana); await tick(w);
      await until(w, '2026-11-14T10:00:00.000Z');                                        // everybody quiet since nine; the date is today
      await setField(w, d, 'date', avi, '2026-11-14'); await tick(w); await tick(w);
      assert.deepEqual([got(w, 'dana'), got(w, 'avi')], [[], []], 'nothing leaves on Shabbat');
      await until(w, '2026-11-15T08:00:00.000Z'); await tick(w);
      assert.deepEqual([got(w, 'dana').sort(), got(w, 'avi').sort()], [['ערך', 'יציאה', 'שקט', 'תאריך'].sort(), ['שקט', 'תאריך']]);
      await until(w, '2026-11-17T08:00:00.000Z'); assert.deepEqual([got(w, 'dana').length, got(w, 'avi').length], [4, 2]);
    }, '2026-11-07T09:00:00.000Z', { BROADCAST_REST_PAUSE: 'true' });
  });
});

describe('the calendar', () => {
  it('29 February, on the day before, the day after and the day itself', async () => {
    await inWorld('probeleap', async (w) => {
      const d = await newField(w, 'חידוש', 'date'), b = await newField(w, 'לידה', 'date'); const [dana, avi] = [await person(w, 'dana'), await person(w, 'avi')];
      const after = await make(w, { kind: 'date_offset', fieldId: d, days: 1 }, 'אחרי'), before = await make(w, { kind: 'date_offset', fieldId: d, days: -1 }, 'לפני'), yearly = await make(w, { kind: 'yearly_date', fieldId: b }, 'שנתי');
      for (const [i, a] of [after, before, yearly].entries()) { await add(w, a, message(`${i}`, 0)); await start(w, a.id); }
      await setField(w, d, 'date', dana, '2028-02-29'); await setField(w, d, 'date', avi, '2028-03-01'); await setField(w, b, 'date', dana, '1996-02-29');
      for (const at of ['2028-02-28', '2028-02-29', '2028-03-01', '2028-03-02']) await until(w, `${at}T07:01:00.000Z`);
      assert.deepEqual(await began(w, before.id), ['2028-02-28T07:00:00.000Z', '2028-02-29T07:00:00.000Z']);
      assert.deepEqual(await began(w, after.id), ['2028-03-01T07:00:00.000Z', '2028-03-02T07:00:00.000Z']);
      assert.deepEqual(await began(w, yearly.id), ['2028-02-29T07:00:00.000Z']);
      assert.deepEqual(got(w, 'dana').sort(), ['0', '1', '2']);
    }, '2028-02-27T09:00:00.000Z');
  });

  it('the clock moves: a date stays at nine in the morning, and quiet days stay whole days', async () => {
    await inWorld('probeclock', async (w) => {                                           // to summer time in the night to Friday, 26 March 2027
      const d = await newField(w, 'חידוש', 'date'); const dana = await person(w, 'dana'), joined = w.clock.now().getTime();
      const a = await make(w, { kind: 'date_offset', fieldId: d, days: 1 }, 'תאריך'); await add(w, a, message('תאריך', 0)); await start(w, a.id);
      const q = await make(w, { kind: 'quiet', days: 7 }, 'שקט'); await add(w, q, message('שקט', 0)); await start(w, q.id);
      await setField(w, d, 'date', dana, '2027-03-27');
      await until(w, '2027-03-28T05:59:00.000Z'); assert.deepEqual(await began(w, a.id), []);
      await until(w, '2027-03-28T06:01:00.000Z'); assert.deepEqual(await began(w, a.id), ['2027-03-28T06:00:00.000Z']);
      await until(w, '2027-03-30T10:00:00.000Z');
      const activated = (await sql<{ at: Date }>(w, `SELECT activated_at AS at FROM subscribers WHERE id = $1`, [dana])).rows[0]!.at; assert.ok(Math.abs(activated.getTime() - joined) <= MIN);
      assert.deepEqual(await began(w, q.id), [new Date(activated.getTime() + 7 * DAY).toISOString()]);
    }, '2027-03-23T09:00:00.000Z');
  });
});

describe('a list brought in', () => {
  it('sets a field for thousands of people who are on the list: each of them once, and the same file again brings nothing', async () => {
    await inWorld('probeimport', async (w) => {
      const N = 3_000, f = await newField(w, 'עיר', 'text');
      await sql(w, `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
        SELECT $1, 'p' || g || '@big.example', 'double_opt_in', translate(substr(md5(g::text) || md5('x' || g), 1, 26), '0189', 'wxyz'), $3::timestamptz + interval '7 days' FROM generate_series(1, $2::int) g`, [w.shop.id, N, w.clock.now()]);
      await sql(w, `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at, request_from_address, request_dmarc, request_raw_text, confirmed_at, confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
        SELECT tenant_id, id, email, 'confirmed', 'double_opt_in', $2, email, 'pass', 'כן', $2, email, 'pass', 'כן', $2::timestamptz + interval '7 years' FROM subscribers WHERE tenant_id = $1`, [w.shop.id, w.clock.now()]);
      await sql(w, `UPDATE subscribers SET status = 'ACTIVE', activated_at = $2 WHERE tenant_id = $1`, [w.shop.id, w.clock.now()]);
      const into = await newGroup(w, 'צפת'); const a = await make(w, { kind: 'field_set', fieldId: f, value: 'צפת' }); await add(w, a, { kind: 'add_to_group', delayMinutes: 0, groupId: into }); await start(w, a.id);
      const file = Buffer.from(`email,עיר\n${Array.from({ length: N }, (_, i) => `p${i + 1}@big.example,${i % 3 === 0 ? 'חיפה' : 'צפת'}`).join('\n')}\n`);
      const count = async (what: string): Promise<number> => Number((await sql<{ n: string }>(w, `SELECT count(*)::text AS n FROM ${what} = $1`, [what.startsWith('group') ? into : a.id])).rows[0]!.n);
      for (const time of [1, 2]) {
        const up = await uploadCsv(w.t, w.s, file, `list${time}.csv`); assert.equal(up.status, 200, JSON.stringify(up.body)); await w.t.app.worker.drain();
        const m = await ok<BatchView>(w, 'POST', `/api/imports/${up.body.id}/mapping`, { email: 0, name: null, group: null, fields: [{ column: 1, fieldId: f }] });
        assert.equal((await ok<{ people: number }>(w, 'POST', `/api/imports/${up.body.id}/update-existing`, { reviewDigest: m.reviewDigest })).people, N);
        for (let i = 0; i < 4; i++) { await w.clock.advance(MIN); await tick(w); }
        assert.deepEqual([await count('group_members WHERE group_id'), await count('automation_runs WHERE automation_id')], [2_000, 2_000], `time ${time}`);
        await pass(w, DAY);
      }
    });
  });
});

describe('a circle that came to be after everything was on', () => {
  it('a rule changed underneath ends after a few rounds, and nobody gets a message twice', async () => {
    await inWorld('probecircle', async (w) => {
      const f = await newField(w, 'שלב', 'text'), inner = await newGroup(w, 'פנימית'), outer = await newGroup(w, 'חיצונית');
      const rule = (id: string, condition: object) => ok(w, 'POST', `/api/groups/${id}/rule`, { rule: { match: 'all', conditions: [condition] } });
      await rule(inner, { kind: 'address', op: 'domain', value: 'nowhere.example' });
      // A smart group that leans on another one: "resend to whoever missed it" makes those.
      await sql(w, `UPDATE groups SET rule = $2 WHERE id = $1`, [outer, JSON.stringify({ match: 'all', conditions: [{ kind: 'group', op: 'in', groupId: inner }] })]);
      const enter = await make(w, { kind: 'joined_group', groupId: outer }, 'נכנס'); await add(w, enter, message('שלום', 0)); await add(w, enter, { kind: 'set_field', delayMinutes: 0, fieldId: f, value: 'היה' }); await start(w, enter.id);
      const leave = await make(w, { kind: 'left_group', groupId: outer }, 'יצא'); await add(w, leave, message('להתראות', 0)); await add(w, leave, { kind: 'clear_field', delayMinutes: 0, fieldId: f }); await start(w, leave.id);
      await person(w, 'dana');
      await rule(inner, { kind: 'field', op: 'empty', fieldId: f });                    // now each of the two undoes what the other waits for
      let last = -1, runs = 0, still = 0;
      for (let i = 0; i < 60 && still < 8; i++) { await w.clock.advance(MIN); await tick(w); runs = Number((await sql<{ n: string }>(w, `SELECT count(*)::text AS n FROM automation_runs`)).rows[0]!.n); still = runs === last ? still + 1 : 0; last = runs; }
      assert.ok(still >= 8, `it goes on for ever: ${runs}`); assert.ok(runs <= 10, String(runs));
      assert.deepEqual(got(w, 'dana').sort(), ['להתראות', 'שלום'].slice(0, got(w, 'dana').length).sort()); assert.ok(got(w, 'dana').includes('שלום'));
    });
  });
});

describe('quiet', () => {
  it('says the same as "no sign of life" in a smart group, about the same people, day after day', async () => {
    await inWorld('probequiet', async (w) => {
      const a = await make(w, { kind: 'quiet', days: 7 }); await add(w, a, { kind: 'notify_owner', note: 'x', delayMinutes: 60 * D }); await start(w, a.id);
      const names = ['nothing', 'letter', 'machine', 'forged', 'asked', 'waiting', 'twice']; for (const n of names) await person(w, n);
      const file = (await sql<{ id: string }>(w, `WITH f AS (INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key) VALUES ($1,'א.pdf',1024,repeat('b',64),'blob/q') RETURNING id) INSERT INTO file_request_tokens (tenant_id, file_id, token) SELECT $1, id, repeat('a', 26) FROM f RETURNING file_id AS id`, [w.shop.id])).rows[0]!.id;
      const write = (n: string, more: Partial<Parameters<typeof deliverInbound>[1]> = {}) => deliverInbound(w.t, { to: w.shop.address('+subscribe'), from: `${n}@reader.example`, body: 'שלום', messageId: `<${n}-${w.clock.now().getTime()}@x>`, ...more });
      const ask = (n: string, state: 'granted' | 'pending_confirmation') => sql(w, `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result, trust_basis, state, lane_id, resolved_at, confirm_token, created_at)
        SELECT $1, $2, id, $3::citext, 'pass', 'subscriber', $5::file_request_state, CASE WHEN $5 = 'granted' THEN (SELECT (enum_range(NULL::delivery_lane))[1]) END, CASE WHEN $5 = 'granted' THEN $4::timestamptz END, CASE WHEN $5 = 'granted' THEN NULL ELSE repeat('c', 26) END, $4 FROM file_request_tokens WHERE file_id = $2`, [w.shop.id, file, `${n}@reader.example`, w.clock.now(), state]);
      const seen: string[] = [];
      for (let day = 1; day <= 20; day++) {
        await pass(w, DAY);
        if (day === 3) { await write('letter'); await write('machine', { headers: [['Auto-Submitted', 'auto-replied']] }); await write('forged', { scenario: scenarios.dmarcFail() }); await ask('asked', 'granted'); await ask('waiting', 'pending_confirmation'); }
        if (day === 5 || day === 14) await write('twice');
        await w.clock.advance(MIN); await tick(w);
        const inside = (await sql<{ e: string }>(w, `SELECT split_part(s.email::text, '@', 1) AS e FROM automation_runs r JOIN subscribers s ON s.id = r.subscriber_id WHERE r.status = 'active' ORDER BY 1`)).rows.map((x) => x.e);
        const silent = (await ok<{ sample: { email: string }[] }>(w, 'POST', '/api/group-rules/preview', { rule: { match: 'all', conditions: [{ kind: 'activity', op: 'silent', days: 7 }] }, sample: true })).sample.map((x) => x.email.split('@')[0]!).sort();
        // The sample shows five at most; the count is of everybody.
        const matching = (await ok<{ matching: number }>(w, 'POST', '/api/group-rules/preview', { rule: { match: 'all', conditions: [{ kind: 'activity', op: 'silent', days: 7 }] } })).matching;
        assert.equal(inside.length, matching, `day ${day}: ${inside.join()}`); assert.deepEqual(silent.filter((x) => !inside.includes(x)), [], `day ${day}`);
        seen.push(inside.join());
      }
      assert.deepEqual([seen[5], seen[7], seen[10], seen[12], seen[14], seen[19]], ['', 'forged,machine,nothing', 'asked,forged,letter,machine,nothing,waiting', 'asked,forged,letter,machine,nothing,twice,waiting', 'asked,forged,letter,machine,nothing,waiting', 'asked,forged,letter,machine,nothing,waiting']);
    }, '2026-10-12T08:00:00.000Z');
  });
});
