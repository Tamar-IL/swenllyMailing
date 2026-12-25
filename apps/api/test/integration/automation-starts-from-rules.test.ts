/**
 * Every kind of condition a smart group can have, as the start of a series of two messages; and every way a series can be held up, for
 * less and for more than the seven days after which a message is too late (docs/design/26 section 4.7). Made from two tables, so a
 * new kind of condition fails here until somebody says what happens to a series that starts from it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { insertPlan, setAccount } from '../helpers/billing.ts';
import { connectSuperuser } from '../helpers/db.ts';
import { DAY, D, HOUR, MIN, add, got, inGroup, inWorld, join, make, message, newField, newGroup, ok, pass, person, read, reasons, setField, sql, start, turnOn, unjoin, type World } from '../helpers/automations.ts';
import { sweepAutomations } from '../../src/domain/automations/service.ts';

const look = async (w: World): Promise<void> => {
  await sweepAutomations(w.t.db, w.t.app.queue, w.clock.now(), { billingEnabled: w.t.config.billing.enabled, restPause: w.t.config.broadcast.restPause, onError: (_id, e) => { throw e; } });
  await w.t.app.worker.drain();
};
const minutes = async (w: World, n = 3): Promise<void> => { for (let i = 0; i < n; i++) { await w.clock.advance(MIN); await look(w); } };
/** A business lives on: the worker looks a few times a day. */
const days = async (w: World, n: number): Promise<void> => { for (let i = 0; i < n * 4; i++) { await w.clock.advance(6 * HOUR); await look(w); } await pass(w, MIN); };
/** Rows other parts of the product write, with the keys and checks that tie them to the rest set aside. */
async function put(w: World, table: string, row: Record<string, unknown>): Promise<void> {
  const su = await connectSuperuser(w.t.database);
  try {
    await su.query(`SET session_replication_role = replica`);
    await su.query(`DO $$ DECLARE r record; BEGIN FOR r IN SELECT conname FROM pg_constraint WHERE contype = 'c' AND conrelid = '${table}'::regclass LOOP EXECUTE format('ALTER TABLE ${table} DROP CONSTRAINT %I', r.conname); END LOOP; END $$`);
    const all = { tenant_id: w.shop.id, ...row }, keys = Object.keys(all);
    await su.query(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_k, i) => `$${i + 1}`).join(', ')})`, Object.values(all));
  } finally { await su.end(); }
}
const mailing = async (w: World, body: object, inDays: number): Promise<string> => {
  const b = await ok<{ id: string }>(w, 'POST', '/api/broadcasts', { subject: 'דיוור', bodyText: 'שלום', ...body });
  const { contentDigest } = await ok<{ contentDigest: string }>(w, 'GET', `/api/broadcasts/${b.id}/review`);
  await ok(w, 'POST', `/api/broadcasts/${b.id}/schedule`, { contentDigest, acknowledgeWarnings: true, at: new Date(w.clock.now().getTime() + inDays * DAY).toISOString() });
  return b.id;
};

// ---- every kind of condition --------------------------------------------------------------------

type Case = {
  op: string; condition: object;
  /** What makes them fit, after the automation is on. */
  enter: (id: string) => Promise<unknown>;
  /** Something the person or the owner does that takes them out. Our mail and the calendar are not in here: they must not stop a series. */
  leave?: (id: string) => Promise<unknown>;
};

const city = async (w: World) => { const f = await newField(w, 'עיר', 'text'); return { f, to: (id: string, v: string | null) => setField(w, f, 'text', id, v) }; };
const answer = (w: World, id: string, over: Record<string, unknown> = {}) => put(w, 'preference_changes', { subscriber_id: id, at: w.clock.now(), offered: [], picked: [], general: true, paused_until: null, from_address: 'dana@reader.example', dmarc: 'pass', their_words: 'x', ...over });
const request = (w: World) => () => put(w, 'file_requests', { requester_email: 'dana@reader.example', token_id: randomUUID(), dmarc_result: 'pass', trust_basis: 'subscriber', file_id: randomUUID(), state: 'granted', created_at: w.clock.now(), resolved_at: w.clock.now() });
const wrote = (w: World) => () => put(w, 'inbound_messages', { from_address: 'dana@reader.example', recipient: 'x', purge_after: w.clock.now(), provider_message_id: randomUUID(), dmarc: 'pass', automated: false, received_at: w.clock.now() });
const bounced = (w: World) => () => put(w, 'delivery_events', { provider_event_id: randomUUID(), event_type: 'soft_bounce', email: 'dana@reader.example', occurred_at: w.clock.now() });
const nothing = async (): Promise<void> => undefined;
const time = (w: World, n: number) => () => days(w, n);

/** `dana` is on the list before the automation is on, unless `fresh`: then she joins after, and that is how she fits. */
const KINDS: Record<string, { fresh?: true; cases: (w: World) => Promise<Case[]> }> = {
  joined: { cases: async (w) => [{ op: 'before', condition: { days: 3 }, enter: time(w, 4) }, { op: 'ago', condition: { days: 2 }, enter: time(w, 3) }] },
  'joined ': { fresh: true, cases: async () => [{ op: 'within', condition: { days: 1 }, enter: nothing }, { op: 'between', condition: { from: '2026-11-10', to: null }, enter: nothing }] },
  group: { cases: async (w) => { const g = await newGroup(w, 'רגילה'); return [{ op: 'in', condition: { groupId: g }, enter: (id) => join(w, g, id), leave: (id) => unjoin(w, g, id) }]; } },
  groups: { cases: async (w) => { const g = await newGroup(w, 'א'), h = await newGroup(w, 'ב'); return [{ op: 'any', condition: { groupIds: [g, h] }, enter: (id) => join(w, h, id), leave: (id) => unjoin(w, h, id) }]; } },
  broadcast: { fresh: true, cases: async (w) => { await person(w, 'old'); const id = await mailing(w, { audienceKind: 'all' }, 0.02); await w.clock.advance(HOUR); await look(w); await pass(w, MIN); return [{ op: 'not_received', condition: { broadcastId: id }, enter: nothing }]; } },
  mailed: { fresh: true, cases: async () => [{ op: 'not_within', condition: { days: 30 }, enter: nothing }] },
  mail_count: { fresh: true, cases: async () => [{ op: 'exactly', condition: { count: 0, days: null }, enter: nothing }, { op: 'at_most', condition: { count: 0, days: 10 }, enter: nothing }] },
  source: { fresh: true, cases: async () => [{ op: 'is', condition: { value: 'inbound_email' }, enter: nothing }] },
  import: { fresh: true, cases: async (w) => { const id = randomUUID(); await put(w, 'import_batches', { id, source: 'file_csv', status: 'committed', committed_at: w.clock.now(), staged_expires_at: w.clock.now() }); return [{ op: 'not_from', condition: { batchId: id }, enter: nothing }]; } },
  file: { cases: async (w) => [{ op: 'requested', condition: { fileId: null }, enter: request(w) }, { op: 'requested', condition: { fileId: null, days: 1 }, enter: request(w) }] },
  file_count: { cases: async (w) => [{ op: 'at_least', condition: { count: 1, days: 1 }, enter: request(w) }] },
  form: { cases: async (w) => [{ op: 'joined', condition: { formId: null }, enter: (id) => put(w, 'signup_form_submissions', { subscriber_id: id, form_id: randomUUID(), form_version: 1, state: 'confirmed', submitted_at: w.clock.now(), expires_at: w.clock.now() }) }] },
  automation: { fresh: true, cases: async (w) => {
    const g = await newGroup(w, 'התחלה'), b = await make(w, { kind: 'joined_group', groupId: g }, 'אחרת'); await add(w, b, { kind: 'message', subject: 'אחר', bodyText: 'אחר', delayMinutes: 60 }); await start(w, b.id);
    const go = (id: string) => join(w, g, id); return [{ op: 'inside', condition: { automationId: b.id }, enter: go }, { op: 'finished', condition: { automationId: b.id }, enter: go }, { op: 'started', condition: { automationId: b.id }, enter: go }];
  } },
  field: { cases: async (w) => {
    const c = await city(w), born = await newField(w, 'הולדת', 'date'), date = (id: string) => setField(w, born, 'date', id, w.clock.now().toISOString().slice(0, 10)), clear = (id: string) => setField(w, born, 'date', id, null);
    return [{ op: 'is', condition: { fieldId: c.f, value: 'צפת' }, enter: (id) => c.to(id, 'צפת'), leave: (id) => c.to(id, 'חיפה') }, { op: 'not_empty', condition: { fieldId: born }, enter: date, leave: clear },
      ...[['last_days', 1], ['next_days', 1], ['day_within', 1], ['day_on', '11-10']].map(([op, value]) => ({ op: String(op), condition: { fieldId: born, value }, enter: date }))];
  } },
  address: { fresh: true, cases: async () => [{ op: 'domain', condition: { value: 'reader.example' }, enter: nothing }] },
  name: { cases: async (w) => { const as = (v: string | null) => (id: string) => sql(w, `UPDATE subscribers SET display_name = $2 WHERE id = $1`, [id, v]); return [{ op: 'is', condition: { value: 'דנה' }, enter: as('דנה'), leave: as('רות') }]; } },
  wrote: { cases: async (w) => [{ op: 'within', condition: { days: 1 }, enter: wrote(w) }] },
  activity: { cases: async (w) => [{ op: 'silent', condition: { days: 10 }, enter: time(w, 11), leave: wrote(w) }] },
  topic: { cases: async (w) => { const g = await newGroup(w, 'נושא'); return [{ op: 'chosen', condition: { groupId: g }, enter: (id) => answer(w, id, { offered: [g], picked: [g] }), leave: (id) => answer(w, id, { offered: [g] }) }]; } },
  choice: { cases: async (w) => [{ op: 'not_paused', condition: {}, enter: async (id) => { await answer(w, id, { paused_until: new Date(w.clock.now().getTime() + DAY) }); await minutes(w); await days(w, 2); } }] },
  bounce_count: { cases: async (w) => [{ op: 'at_least', condition: { count: 1, days: 1 }, enter: bounced(w) }] },
};

describe('a series of two from every kind of smart group', () => {
  it('no kind is left out', () => {
    const source = readFileSync(new URL('../../src/domain/groups/conditions.ts', import.meta.url), 'utf8');
    const listed = [...source.slice(source.indexOf('export type Condition ='), source.indexOf('const TEXT_OPS')).matchAll(/kind: '(\w+)'/g)].map((m) => m[1]!);
    assert.deepEqual([...new Set(listed)].filter((k) => !(k in KINDS)), []); assert.ok(new Set(listed).size >= 20);
  });
  for (const [name, { fresh, cases }] of Object.entries(KINDS)) it(`${name.trim()}${fresh ? ', somebody who just joined' : ''}`, async () => {
    const kind = name.trim(), tried = async (n: number, leaves: boolean): Promise<number> => {
      let count = 0;
      await inWorld(`kind${kind.replace('_', '')}`, async (w) => {
        const early = fresh ? null : await person(w, 'dana'); await w.clock.advance(HOUR);
        const all = await cases(w); count = all.length; const c = all[n]!; if (leaves && !c.leave) return;
        const about = `${kind}:${c.op}${leaves ? ', and out again' : ''}`;
        const g = await newGroup(w, 'חכמה'); await ok(w, 'POST', `/api/groups/${g}/rule`, { rule: { match: 'all', conditions: [{ kind, op: c.op, ...c.condition }] } });
        if (kind === 'choice') await answer(w, early!, { paused_until: new Date(w.clock.now().getTime() + HOUR) });
        const a = await make(w, { kind: 'joined_group', groupId: g }); await add(w, a, message('1', 0)); await add(w, a, message('2', 2 * D)); await start(w, a.id); await minutes(w);
        assert.deepEqual(got(w, 'dana'), [], `${about}: nobody yet`);
        const id = early ?? await person(w, 'dana'); await c.enter(id); await minutes(w, 5);
        // What only a day passing decides is looked at until it comes.
        for (let i = 0; i < 6 && got(w, 'dana').length === 0; i++) await days(w, 1);
        assert.deepEqual(got(w, 'dana'), ['1'], `${about}: the first`);
        if (leaves) await c.leave!(id);
        await minutes(w); await days(w, 5);
        assert.deepEqual(got(w, 'dana'), leaves ? ['1'] : ['1', '2'], `${about}: the second`);
        assert.deepEqual(await reasons(w, a.id), leaves ? ['left_group'] : [], about);
      });
      return count;
    };
    const n = await tried(0, false); for (let i = 1; i < n; i++) await tried(i, false);
    for (let i = 0; i < n; i++) await tried(i, true);
  });
});

// ---- every hold ---------------------------------------------------------------------------------

type Hold = { env?: Record<string, string>; from?: string; long: number | null; begin: (w: World, group: string, automation: string, forDays: number) => Promise<unknown>; end?: (w: World, automation: string) => Promise<unknown> };
const BILLED = { BILLING_ENABLED: 'true' };
const plan = async (w: World, sends: number) => setAccount(w.t, w.shop.id, { state: 'active', planId: (await insertPlan(w.t, { maxActiveSubscribers: 100, periodBroadcastSends: sends })).id, currentPeriodStart: new Date(w.clock.now().getTime() - DAY), currentPeriodEnd: new Date(w.clock.now().getTime() + 28 * DAY) });
const HOLDS: Record<string, Hold> = {
  approval: { env: BILLED, long: 10, begin: (w) => setAccount(w.t, w.shop.id, { state: 'trialing', sendsApprovedAt: null }), end: (w) => setAccount(w.t, w.shop.id, { sendsApprovedAt: w.clock.now() }) },
  quota: { env: BILLED, long: 10, begin: async (w) => { await plan(w, 1); const g = await newGroup(w, 'מכסה'), b = await make(w, { kind: 'joined_group', groupId: g }, 'מכסה'); await add(w, b, { kind: 'message', subject: 'אחר', bodyText: 'אחר', delayMinutes: 0 }); await start(w, b.id); await join(w, g, await person(w, 'eats')); await minutes(w); }, end: (w) => plan(w, 1000) },
  pause: { long: 10, begin: (w, _g, a) => ok(w, 'POST', `/api/automations/${a}/pause`), end: async (w, a) => { const r = await turnOn(w, a); assert.equal(r.ok, true, JSON.stringify(r)); } },
  'scheduled mailing': { long: 10, begin: (w, g, _a, n) => mailing(w, { audienceKind: 'group', audienceGroupId: g }, n) },
  // Never more than three days in a row, so there is no long one. Friday noon; and the first of two days of Rosh Hashanah that touch Shabbat.
  Shabbat: { env: { BROADCAST_REST_PAUSE: 'true' }, from: '2026-11-13T13:00:00.000Z', long: null, begin: nothing },
  'three days of festival': { env: { BROADCAST_REST_PAUSE: 'true' }, from: '2027-10-01T10:00:00.000Z', long: null, begin: nothing },
};
/** Who fits, and what they do. One group people move in and out of, and one our own mail empties. */
const GROUPS: Record<string, (w: World) => Promise<{ rule: object; enter: (name: string) => Promise<string> }>> = {
  'a detail': async (w) => { const c = await city(w); return { rule: { kind: 'field', op: 'is', fieldId: c.f, value: 'צפת' }, enter: async (name) => { const id = await person(w, name); await c.to(id, 'צפת'); return id; } }; },
  'never mailed': async (w) => ({ rule: { kind: 'mail_count', op: 'exactly', count: 0, days: null }, enter: (name) => person(w, name) }),
};
describe('a series of two while something holds it', () => {
  for (const [what, hold] of Object.entries(HOLDS)) for (const [which, group] of Object.entries(GROUPS)) for (const length of [2, ...(hold.long === null ? [] : [hold.long])]) {
    it(`${what}, ${which}, ${length} days`, async () => {
      await inWorld('holds', async (w) => {
        const { rule, enter } = await group(w); if (what !== 'quota') await enter('old'); await w.clock.advance(HOUR);
        const g = await newGroup(w, 'חכמה'); await ok(w, 'POST', `/api/groups/${g}/rule`, { rule: { match: 'all', conditions: [rule] } });
        const a = await make(w, { kind: 'joined_group', groupId: g }); await add(w, a, message('1', 0)); await add(w, a, message('2', D)); await start(w, a.id); await minutes(w);
        await hold.begin(w, g, a.id, length); await enter('early'); await minutes(w); if (hold.from === undefined) assert.deepEqual(got(w, 'early'), []);
        await days(w, length - 1); await enter('late'); await minutes(w); await days(w, 1); await hold.end?.(w, a.id); await minutes(w); await days(w, 5);
        // Whoever came in more than seven days ago hears nothing; everybody else hears both, one after the other.
        assert.deepEqual(got(w, 'early'), length > 7 ? [] : ['1', '2']); assert.deepEqual(got(w, 'late'), ['1', '2']); assert.deepEqual(got(w, 'old'), []);
        assert.deepEqual(await reasons(w, a.id), []); assert.deepEqual((await inGroup(w, g)).includes('late'), which === 'a detail');
        const left = (await sql<{ who: string; at: Date }>(w, `SELECT split_part(s.email::text, '@', 1) AS who, br.sent_at AS at FROM broadcast_recipients br JOIN broadcasts b ON b.id = br.broadcast_id JOIN subscribers s ON s.id = br.subscriber_id WHERE b.automation_id = $1 AND br.sent_at IS NOT NULL ORDER BY br.sent_at`, [a.id])).rows;
        for (const who of ['early', 'late']) { const at = left.filter((x) => x.who === who).map((x) => x.at.getTime()); if (at.length === 2) assert.ok(at[1]! - at[0]! >= 12 * HOUR, `${who}: ${(at[1]! - at[0]!) / HOUR} hours between them`); }
        assert.equal((await read(w, a.id)).people.active, 0);
      }, hold.from, hold.env ?? {});
    });
  }
});
