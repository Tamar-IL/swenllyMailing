/**
 * Smart groups, checked by a second opinion. People with random histories are written into the tables, random rules of every
 * kind and op are asked of the database as the application's role, and each answer is compared with `holds` below: the same
 * questions answered in memory, in words of their own. A negation is compared like the rest, over people who have no value.
 *
 * A failure prints its seed: `RULES_SEED=<seed>` runs the same world and the same rules again.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { FIELD_OPS, type Condition } from '../../src/domain/groups/conditions.ts';
import { compileRule, conditionsOf, parseRule, previewMatching, refreshSmartGroup, setsOf, type GroupRule } from '../../src/domain/groups/rules.ts';
import type { Db, Tx } from '../../src/db/pool.ts';

const SEED = Number(process.env['RULES_SEED'] ?? Date.now() % 1_000_000);
const PEOPLE = 160, RULES = 700;
const NOW = new Date('2026-11-10T21:30:00.000Z');   // 23:30 in Jerusalem: a day there is not the day in UTC
const DAY = 86_400_000, HOUR = 3_600_000;

// mulberry32
let state = SEED;
const rnd = (): number => { state = (state + 0x6D2B79F5) | 0; let x = Math.imul(state ^ (state >>> 15), 1 | state); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296; };
const int = (min: number, max: number): number => min + Math.floor(rnd() * (max - min + 1));
const chance = (p: number): boolean => rnd() < p;
const of = <T,>(list: readonly T[]): T => list[int(0, list.length - 1)]!;
const some = <T,>(list: readonly T[], p: number): T[] => list.filter(() => chance(p));
const many = <T,>(max: number, make: () => T): T[] => Array.from({ length: int(0, max) }, make);
/** Some of them exactly on a cutoff a rule can ask about. */
const past = (days: number): Date => (chance(0.2) ? new Date(NOW.getTime() - int(0, days) * DAY) : new Date(NOW.getTime() - Math.floor(rnd() * days * DAY)));

const ids = (n: number): string[] => Array.from({ length: n }, () => randomUUID());
const [groups, files, forms, automations, broadcasts] = [ids(4), ids(3), ids(2), ids(3), ids(4)];
const batches = [{ id: randomUUID(), source: 'file_csv', api: false }, { id: randomUUID(), source: 'paste_card', api: false }, { id: randomUUID(), source: 'manual_one', api: false }, { id: randomUUID(), source: 'manual_one', api: true }];
const FIELD = { city: randomUUID(), kids: randomUUID(), born: randomUUID() };
const CITIES = ['צפת', 'חיפה', 'חי', 'Haifa', 'haifa', '50% off', 'a_b', 'בני ברק'];
const NAMES = ['דוד לוי', 'David', 'david cohen', 'לוי', "O'Neil", '%'];
const DATES = ['1985-11-10', '1990-11-11', '1992-02-29', '2026-11-09', '2026-11-10', '2026-11-11', '2026-10-31', '2026-11-20', '1970-05-03', '2027-01-01'];
const NUMBERS = ['0', '3', '3.5', '-2', '1200'];

type Person = {
  id: string; email: string; name: string | null; status: string; test: boolean; joined: Date; source: string; batch: string | null; lastSent: Date | null;
  groups: string[]; city: string | null; kids: string | null; born: string | null;
  mails: { broadcast: string; status: string; at: Date }[]; requests: { file: string; state: string; at: Date; resolved: Date }[]; forms: { form: string; state: string }[];
  runs: { automation: string; status: string }[]; wrote: { at: Date; dmarc: string; automated: boolean }[]; bounces: { type: string; at: Date; mail: string | null }[];
  answers: { at: Date; offered: string[]; picked: string[]; general: boolean; pausedUntil: Date | null }[];
};
const person = (i: number): Person => {
  const joined = past(800), added = of([null, null, null, ...batches]);
  return {
    id: randomUUID(), email: `P${i}@${of(['gmail.com', 'notgmail.com', 'mail.co.il', 'Shop.CO.IL', 'reader.example'])}`, name: of([null, null, '', ...NAMES]),
    status: chance(0.88) ? 'ACTIVE' : of(['PENDING', 'UNSUBSCRIBED', 'BOUNCED']), test: chance(0.04), joined, source: added ? 'import' : of(['inbound_email', 'web_form', 'import']), batch: added?.id ?? null,
    lastSent: chance(0.4) ? null : past(400), groups: some(groups, 0.35), city: chance(0.35) ? null : of(CITIES), kids: chance(0.35) ? null : of(NUMBERS), born: chance(0.35) ? null : of(DATES),
    mails: many(4, () => ({ broadcast: of(broadcasts), status: of(['sent', 'delivered', 'bounced', 'complained', 'queued', 'skipped', 'failed']), at: past(200) })),
    requests: many(4, () => { const at = past(200); return { file: of(files), state: of(['granted', 'granted', 'denied', 'pending_confirmation']), at, resolved: chance(0.5) ? at : new Date(Math.min(NOW.getTime(), at.getTime() + int(1, 60) * DAY)) }; }),
    forms: many(2, () => ({ form: of(forms), state: of(['confirmed', 'received', 'declined']) })),
    runs: automations.flatMap((a) => (chance(0.4) ? [{ automation: a, status: of(['active', 'finished', 'left']) }] : [])),
    wrote: many(3, () => ({ at: chance(0.3) ? joined : past(300), dmarc: of(['pass', 'pass', 'fail']), automated: chance(0.25) })),
    // Two events of one message, and events whose message is no longer known.
    bounces: (() => { const mails = ids(2); return many(5, () => ({ type: of(['soft_bounce', 'soft_bounce', 'delivered', 'deferred']), at: past(120), mail: of([...mails, null]) })); })(),
    answers: many(3, () => { const offered = some(groups, 0.7); return { at: past(700), offered, picked: some(offered, 0.5), general: chance(0.7), pausedUntil: chance(0.6) ? null : new Date(NOW.getTime() + int(-20, 20) * DAY + HOUR) }; }),
  };
};
const people = Array.from({ length: PEOPLE }, (_x, i) => person(i));

// ---- the second opinion ----------------------------------------------------------------------------

const civil = (d: Date): string => new Date(d.getTime() + (d >= new Date('2026-03-27T00:00:00Z') && d < new Date('2026-10-24T23:00:00Z') || d >= new Date('2025-03-28T00:00:00Z') && d < new Date('2025-10-25T23:00:00Z') || d >= new Date('2024-03-29T00:00:00Z') && d < new Date('2024-10-26T23:00:00Z') ? 3 : 2) * HOUR).toISOString().slice(0, 10);
const plus = (day: string, n: number): string => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
const TODAY = '2026-11-10';
const low = (x: string): string => x.replace(/[A-Z]/g, (c) => c.toLowerCase());
const within = (d: Date, days: number | null | undefined): boolean => days === null || days === undefined || d.getTime() >= NOW.getTime() - days * DAY;
const compare = (op: string, n: number, k: number): boolean => (op === 'at_least' ? n >= k : op === 'at_most' ? n <= k : n === k);
const words = (op: string, has: string | null, v: string): boolean => {
  const x = low(has ?? ''), y = low(v);
  switch (op) {
    case 'is': return has !== null && x === y; case 'is_not': return !(has !== null && x === y);
    case 'contains': return x.includes(y); case 'not_contains': return !x.includes(y);
    case 'starts': return x.startsWith(y); case 'not_starts': return !x.startsWith(y);
    default: throw new Error(op);
  }
};
const went = (m: Person['mails'][number]): boolean => ['sent', 'delivered', 'bounced', 'complained'].includes(m.status);
/** The last thing they answered since joining. */
const answerOf = (p: Person) => p.answers.filter((a) => a.at >= p.joined).at(-1);

function holds(p: Person, c: Condition): boolean {
  switch (c.kind) {
    case 'joined': {
      if ('days' in c) return c.op === 'ago' ? civil(p.joined) === plus(TODAY, -c.days) : within(p.joined, c.days) === (c.op === 'within');
      return (c.from === null || civil(p.joined) >= c.from) && (c.to === null || civil(p.joined) <= c.to);
    }
    case 'group': return p.groups.includes(c.groupId) === (c.op === 'in');
    case 'groups': { const n = c.groupIds.filter((g) => p.groups.includes(g)).length; return c.op === 'any' ? n > 0 : c.op === 'all' ? n === c.groupIds.length : n === 0; }
    case 'broadcast': return p.mails.some((m) => went(m) && m.broadcast === c.broadcastId) === (c.op === 'received');
    case 'mailed': return (p.lastSent !== null && within(p.lastSent, c.days)) === (c.op === 'within');
    case 'mail_count': return compare(c.op, p.mails.filter((m) => went(m) && within(m.at, c.days)).length, c.count);
    case 'source': {
      const b = batches.find((x) => x.id === p.batch);
      const yes = c.value === 'api' ? b?.api === true : c.value === 'hand' ? b?.api === false && b.source === 'manual_one' : c.value === 'file' ? b?.api === false && b.source !== 'manual_one' : p.source === c.value;
      return yes === (c.op === 'is');
    }
    case 'import': return (p.batch === c.batchId) === (c.op === 'from');
    case 'file': return p.requests.some((r) => r.state === 'granted' && (c.fileId === null || r.file === c.fileId) && within(r.resolved, c.days)) === (c.op === 'requested');
    case 'file_count': return compare(c.op, p.requests.filter((r) => r.state === 'granted' && within(r.resolved, c.days)).length, c.count);
    case 'form': return p.forms.some((f) => f.state === 'confirmed' && (c.formId === null || f.form === c.formId)) === (c.op === 'joined');
    case 'automation': { const r = p.runs.find((x) => x.automation === c.automationId)?.status; return c.op === 'started' ? r !== undefined : c.op === 'not_started' ? r === undefined : r === (c.op === 'inside' ? 'active' : 'finished'); }
    case 'address': {
      const e = p.email.toLowerCase(), at = e.slice(e.indexOf('@') + 1);
      const yes = c.op === 'contains' || c.op === 'not_contains' ? e.includes(c.value) : at === c.value || at.endsWith(`.${c.value}`);
      return yes !== c.op.startsWith('not_');
    }
    case 'name': return c.op === 'empty' ? !p.name : c.op === 'not_empty' ? Boolean(p.name) : words(c.op, p.name, c.value!);
    case 'wrote': return p.wrote.some((w) => w.dmarc === 'pass' && !w.automated && w.at > p.joined && within(w.at, c.days)) === (c.op === 'within');
    case 'activity': return !within(p.joined, c.days) && !p.requests.some((r) => within(r.at, c.days)) && !p.wrote.some((w) => w.dmarc === 'pass' && !w.automated && within(w.at, c.days));
    case 'topic': { const a = answerOf(p), picked = a?.picked.includes(c.groupId) ?? false; return c.op === 'chosen' ? picked : c.op === 'not_chosen' ? !picked : !picked && (a?.offered.includes(c.groupId) ?? false); }
    case 'choice': {
      const a = answerOf(p), paused = a?.pausedUntil != null && a.pausedUntil > NOW;
      return c.op === 'paused' ? paused : c.op === 'not_paused' ? !paused : (a?.general === false) === (c.op === 'general_off');
    }
    case 'bounce_count': {
      const b = p.bounces.filter((x) => x.type === 'soft_bounce' && within(x.at, c.days));
      return compare(c.op, new Set(b.flatMap((x) => x.mail ?? [])).size + b.filter((x) => x.mail === null).length, c.count);
    }
    case 'field': {
      const has = c.fieldId === FIELD.city ? p.city : c.fieldId === FIELD.kids ? p.kids : p.born, v = c.value;
      if (c.op === 'empty' || c.op === 'not_empty') return (has === null) === (c.op === 'empty');
      if (c.fieldId === FIELD.city) return c.op === 'any_of' || c.op === 'none_of' ? (v as string[]).some((x) => has !== null && low(x) === low(has)) === (c.op === 'any_of') : words(c.op, has, String(v));
      if (c.op === 'ne') return has === null || Number(has) !== Number(v);
      if (has === null) return false;
      const n = Number(v), pair = Array.isArray(v) ? v : [];
      switch (c.op) {
        case 'eq': return Number(has) === n; case 'gt': return Number(has) > n; case 'lt': return Number(has) < n; case 'range': return Number(has) >= Number(pair[0]) && Number(has) <= Number(pair[1]);
        case 'on': return has === v; case 'before': return has < String(v); case 'after': return has > String(v); case 'between': return has >= pair[0]! && has <= pair[1]!;
        case 'last_days': return has <= TODAY && has >= plus(TODAY, 1 - n); case 'next_days': return has >= TODAY && has <= plus(TODAY, n - 1); case 'ago': return has === plus(TODAY, -n);
        case 'month': return Number(has.slice(5, 7)) === n; case 'day_on': return has.slice(5) === v;
        case 'day_within': return Array.from({ length: n }, (_x, i) => plus(TODAY, i)).some((d) => d.slice(5) === has.slice(5) || (has.endsWith('02-29') && d.endsWith('02-28')));
        default: throw new Error(c.op);
      }
    }
  }
}
const matches = (p: Person, r: GroupRule): boolean => {
  const by = (match: string, list: boolean[]): boolean => (match === 'all' ? list.every(Boolean) : match === 'any' ? list.some(Boolean) : !list.some(Boolean));
  return p.status === 'ACTIVE' && !p.test && by(setsOf(r).length > 1 ? r.match : 'all', setsOf(r).map((x) => by(x.match, x.conditions.map((c) => holds(p, c)))));
};

// ---- every kind and op, with random values -----------------------------------------------------------

const days = (): number => of([1, 2, 7, 30, 90, 365]);
const upTo = (): number | null => (chance(0.4) ? null : days());
const counts = (op: string) => ({ op, count: op === 'at_least' ? int(1, 3) : int(0, 3), days: upTo() });
const pairOf = (list: readonly string[], by: (a: string, b: string) => number): string[] => [of(list), of(list)].sort(by);
const value = (op: string): object => {
  switch (op) {
    case 'empty': case 'not_empty': return {};
    case 'is': case 'is_not': return { value: of(CITIES) };
    case 'contains': case 'not_contains': return { value: of(['ח', 'HAI', '%', '_', 'ק']) };
    case 'starts': case 'not_starts': return { value: of(['חי', 'hA', '5', 'צ']) };
    case 'any_of': case 'none_of': return { value: some([...CITIES, 'HAIFA'], 0.3).concat('חיפה') };
    case 'eq': case 'ne': case 'gt': case 'lt': return { value: of(NUMBERS) };
    case 'range': return { value: pairOf(NUMBERS, (a, b) => Number(a) - Number(b)) };
    case 'on': case 'before': case 'after': return { value: of(DATES) };
    case 'between': return { value: pairOf(DATES, (a, b) => (a < b ? -1 : 1)) };
    case 'last_days': case 'next_days': case 'ago': return { value: op === 'ago' ? of([1, 10]) : days() };
    case 'day_within': return { value: of([1, 2, 7, 120]) };
    case 'day_on': return { value: of(DATES).slice(5) };
    case 'month': return { value: of([11, 2, 5]) };
    default: throw new Error(op);
  }
};
const fieldOf = (id: string, op: string): (() => object) => () => ({ kind: 'field', op, fieldId: id, ...value(op) });
const MAKE: Record<string, () => object> = {
  'joined:within': () => ({ days: days() }), 'joined:before': () => ({ days: days() }), 'joined:ago': () => ({ days: Math.round((Date.parse(TODAY) - Date.parse(civil(of(people).joined))) / DAY) || 1 }),
  'joined:between': () => { const [a, b] = [civil(of(people).joined), civil(of(people).joined)].sort(); const open = int(0, 3); return { from: open === 1 ? null : a, to: open === 2 ? null : b }; },
  ...Object.fromEntries(['group:in', 'group:not_in', 'topic:chosen', 'topic:not_chosen', 'topic:left_out'].map((k) => [k, () => ({ groupId: of(groups) })])),
  ...Object.fromEntries(['any', 'all', 'none'].map((op) => [`groups:${op}`, () => { const first = int(0, 2); return { groupIds: groups.slice(first, first + 2 + int(0, 1)) }; }])),
  'broadcast:received': () => ({ broadcastId: of(broadcasts) }), 'broadcast:not_received': () => ({ broadcastId: of(broadcasts) }),
  'mailed:within': () => ({ days: days() }), 'mailed:not_within': () => ({ days: days() }), 'wrote:within': () => ({ days: days() }), 'wrote:not_within': () => ({ days: days() }), 'activity:silent': () => ({ days: days() }),
  ...Object.fromEntries(['mail_count', 'file_count', 'bounce_count'].flatMap((k) => ['at_least', 'at_most', 'exactly'].map((op) => [`${k}:${op}`, () => counts(op)]))),
  ...Object.fromEntries(['is', 'is_not'].map((op) => [`source:${op}`, () => ({ value: of(['inbound_email', 'web_form', 'import', 'file', 'hand', 'api']) })])),
  'import:from': () => ({ batchId: of(batches).id }), 'import:not_from': () => ({ batchId: of(batches).id }),
  ...Object.fromEntries(['requested', 'not_requested'].map((op) => [`file:${op}`, () => ({ fileId: of([null, ...files]), days: upTo() })])),
  'form:joined': () => ({ formId: of([null, ...forms]) }), 'form:not_joined': () => ({ formId: of([null, ...forms]) }),
  ...Object.fromEntries(['started', 'not_started', 'inside', 'finished'].map((op) => [`automation:${op}`, () => ({ automationId: of(automations) })])),
  'address:contains': () => ({ value: of(['p1', '@GMAIL', 'il']) }), 'address:not_contains': () => ({ value: of(['p1', '@gmail', 'il']) }),
  'address:domain': () => ({ value: of(['gmail.com', '@Gmail.com', 'co.il', 'shop.co.il']) }), 'address:not_domain': () => ({ value: of(['gmail.com', 'co.il']) }),
  ...Object.fromEntries(['is', 'is_not', 'contains', 'not_contains', 'starts', 'not_starts'].map((op) => [`name:${op}`, () => ({ value: op.startsWith('is') ? of(NAMES) : of(['דוד', 'DAV', 'לוי', "'", '%']) })])),
  'name:empty': () => ({}), 'name:not_empty': () => ({}),
  ...Object.fromEntries(['paused', 'not_paused', 'general_off', 'general_on'].map((op) => [`choice:${op}`, () => ({})])),
  ...Object.fromEntries((['text', 'number', 'date'] as const).flatMap((kind) => FIELD_OPS[kind].map((op) => [`field:${op}:${kind}`, fieldOf(kind === 'text' ? FIELD.city : kind === 'number' ? FIELD.kids : FIELD.born, op)]))),
};
const make = (key: string): object => { const [kind, op] = key.split(':'); return { kind, op, ...MAKE[key]!() }; };
const KEYS = Object.keys(MAKE);
const randomRule = (): object => {
  const set = (): object => ({ match: of(['all', 'any', 'none']), conditions: Array.from({ length: int(1, 4) }, () => make(of(KEYS))) });
  return chance(0.5) ? set() : { match: of(['all', 'any']), conditions: Array.from({ length: int(1, 4) }, () => ({ kind: 'set', ...set() })) };
};

describe(`smart group rules against a plain evaluation (seed ${SEED})`, () => {
  let db: Db, su: pg.Client, drop: () => Promise<void>;
  const [mine, theirs] = ids(2) as [string, string];
  const ask = async (tx: Tx, rule: GroupRule): Promise<string[]> => {
    const c = compileRule(rule, NOW);
    const r = await tx.query<{ email: string }>(`SELECT s.email::text AS email FROM subscribers s WHERE s.tenant_id = $1 AND $2::timestamptz IS NOT NULL AND s.status = 'ACTIVE' AND NOT s.is_test AND (${c.where})`, [mine, NOW, ...c.params]);
    return r.rows.map((x) => x.email).sort();
  };
  const expected = (rule: GroupRule): string[] => people.filter((p) => matches(p, rule)).map((p) => p.email).sort();

  before(async () => {
    const made = await createTestDatabase('rulesoracle');
    db = made.db; drop = made.drop; su = await connectSuperuser(made.database);
    // Only the rows a rule reads are written, so the keys and checks that tie them to the rest step aside in this throw-away database.
    await su.query(`SET session_replication_role = replica`);
    await su.query(`DO $$ DECLARE r record; BEGIN FOR r IN SELECT conrelid::regclass AS t, conname FROM pg_constraint WHERE contype = 'c' AND connamespace = 'public'::regnamespace LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.t, r.conname); END LOOP; END $$`);
    const put = async (table: string, rows: Record<string, unknown>[]): Promise<void> => {
      for (const r of rows) await su.query(`INSERT INTO ${table} (${Object.keys(r).join(', ')}) VALUES (${Object.keys(r).map((_k, i) => `$${i + 1}`).join(', ')})`, Object.values(r));
    };
    for (const [tenant, slug] of [[mine, 'mine'], [theirs, 'theirs']]) await put('tenants', [{ id: tenant, slug, display_name: slug, owner_email: `o@${slug}.example` }]);
    await put('import_batches', batches.map((b) => ({ id: b.id, tenant_id: mine, source: b.source, via_api: b.api, status: 'committed', committed_at: NOW, staged_expires_at: NOW })));
    let n = 0;
    const token = (): string => (++n).toString(2).replace(/0/g, 'a').replace(/1/g, 'b').padStart(26, 'c');
    for (const p of people) {
      const own = { tenant_id: mine, subscriber_id: p.id };
      await put('subscribers', [{ id: p.id, tenant_id: mine, email: p.email, status: p.status, is_test: p.test, consent_mode: 'double_opt_in', source: p.source, display_name: p.name, import_batch_id: p.batch, unsubscribe_token: token(), activated_at: p.joined, last_sent_at: p.lastSent },
        // Somebody else's reader with the same address, whose life must not count here.
        { id: randomUUID(), tenant_id: theirs, email: p.email, status: 'ACTIVE', is_test: false, consent_mode: 'double_opt_in', source: 'inbound_email', display_name: 'x', import_batch_id: null, unsubscribe_token: token(), activated_at: p.joined, last_sent_at: NOW }]);
      await put('group_members', p.groups.map((g) => ({ ...own, group_id: g, source: 'manual', added_at: NOW })));
      await put('subscriber_field_values', [...(p.city === null ? [] : [{ ...own, field_id: FIELD.city, value_text: p.city, updated_at: NOW }]), ...(p.kids === null ? [] : [{ ...own, field_id: FIELD.kids, value_num: p.kids, updated_at: NOW }]), ...(p.born === null ? [] : [{ ...own, field_id: FIELD.born, value_date: p.born, updated_at: NOW }])]);
      await put('broadcast_recipients', p.mails.map((m) => ({ ...own, broadcast_id: m.broadcast, email: p.email, status: m.status, sent_at: went(m) ? m.at : null, occurrence: ++n % 2000 })));
      const request = { requester_email: p.email, token_id: randomUUID(), dmarc_result: 'pass', trust_basis: 'subscriber' };
      await put('file_requests', [...p.requests.map((r) => ({ ...request, tenant_id: mine, file_id: r.file, state: r.state, created_at: r.at, resolved_at: r.resolved })), { ...request, tenant_id: theirs, file_id: files[0], state: 'granted', created_at: NOW, resolved_at: NOW }]);
      await put('signup_form_submissions', p.forms.map((f) => ({ ...own, form_id: f.form, form_version: 1, state: f.state, submitted_at: NOW, expires_at: NOW })));
      await put('automation_runs', p.runs.map((r) => ({ ...own, automation_id: r.automation, status: r.status, started_at: NOW, created_at: NOW })));
      const mail = { from_address: p.email, recipient: 'x', purge_after: NOW };
      await put('inbound_messages', [...p.wrote.map((w) => ({ ...mail, tenant_id: mine, provider_message_id: token(), dmarc: w.dmarc, automated: w.automated, received_at: w.at })), { ...mail, tenant_id: theirs, provider_message_id: token(), dmarc: 'pass', received_at: NOW }]);
      await put('delivery_events', [...p.bounces.map((b) => ({ tenant_id: mine, provider_event_id: token(), event_type: b.type, email: p.email, broadcast_recipient_id: b.mail, occurred_at: b.at })), { tenant_id: theirs, provider_event_id: token(), event_type: 'soft_bounce', email: p.email, occurred_at: NOW }]);
      for (const a of p.answers) await put('preference_changes', [{ ...own, at: a.at, offered: a.offered, picked: a.picked, general: a.general, paused_until: a.pausedUntil, from_address: p.email, dmarc: 'pass', their_words: 'x' }]);
    }
  });
  after(async () => { await su?.end(); await drop?.(); });

  it('knows every kind and op there is', () => {
    // Read from the type itself: an op this test never asks about would pass unseen.
    const source = readFileSync(new URL('../../src/domain/groups/conditions.ts', import.meta.url), 'utf8');
    const type = source.slice(source.indexOf('export type Condition ='), source.indexOf('const TEXT_OPS'));
    const listed = [...type.matchAll(/kind: '(\w+)'; op: ([^;}]+)/g)].flatMap(([, kind, ops]) => ops!.split('|').map((x) => x.trim())
      .flatMap((x) => (x.startsWith("'") ? [x.slice(1, -1)] : x === 'CountOp' ? ['at_least', 'at_most', 'exactly'] : x === 'TextOp' ? ['is', 'is_not', 'contains', 'not_contains', 'starts', 'not_starts'] : [])).map((op) => `${kind}:${op}`));
    assert.ok(listed.length > 50, String(listed.length));
    assert.deepEqual(listed.filter((k) => !KEYS.includes(k)), []);
  });

  it('each kind and op alone: the same people, and an answer that is neither nobody nor everybody', async () => {
    const all = people.filter((p) => p.status === 'ACTIVE' && !p.test).length;
    await db.withTenant(mine, async (tx) => {
      for (const key of KEYS) {
        let told = false;
        for (let i = 0; i < 12; i++) {
          const rule = parseRule({ match: 'all', conditions: [make(key)] });
          const want = expected(rule);
          assert.deepEqual(await ask(tx, rule), want, `seed ${SEED}: ${JSON.stringify(rule)}`);
          told ||= want.length > 0 && want.length < all;
        }
        assert.ok(told, `seed ${SEED}: ${key} never told anybody apart`);
      }
    });
  });

  it(`${RULES} random rules, flat and in sets`, async () => {
    let nested = 0;
    await db.withTenant(mine, async (tx) => {
      for (let i = 0; i < RULES; i++) {
        const rule = parseRule(randomRule());
        nested += setsOf(rule).length > 1 ? 1 : 0;
        const want = expected(rule);
        assert.deepEqual(await ask(tx, rule), want, `seed ${SEED}: ${JSON.stringify(rule)}`);
        assert.deepEqual(parseRule(JSON.parse(JSON.stringify(rule))), rule, 'a saved rule reads back as itself');
        if (i % 50 === 0) {
          const seen = await previewMatching(tx, mine, rule, NOW);
          assert.equal(seen.matching, want.length); assert.equal(seen.sample.length, Math.min(6, want.length)); assert.ok(seen.sample.every((x) => want.includes(x.email)));
        }
      }
    });
    assert.ok(nested > RULES / 5);
  });

  it('a condition and its opposite share the list between them, nobody in both and nobody in neither', async () => {
    const OPPOSITE: Record<string, string> = { 'group:in': 'not_in', 'groups:any': 'none', 'broadcast:received': 'not_received', 'mailed:within': 'not_within', 'source:is': 'is_not', 'import:from': 'not_from', 'file:requested': 'not_requested', 'form:joined': 'not_joined',
      'automation:started': 'not_started', 'address:contains': 'not_contains', 'address:domain': 'not_domain', 'name:is': 'is_not', 'name:contains': 'not_contains', 'name:starts': 'not_starts', 'name:empty': 'not_empty', 'wrote:within': 'not_within', 'topic:chosen': 'not_chosen',
      'choice:paused': 'not_paused', 'choice:general_off': 'general_on', 'field:is:text': 'is_not', 'field:contains:text': 'not_contains', 'field:starts:text': 'not_starts', 'field:any_of:text': 'none_of', 'field:eq:number': 'ne', 'field:empty:date': 'not_empty', 'joined:within': 'before' };
    const everybody = people.filter((p) => p.status === 'ACTIVE' && !p.test).map((p) => p.email).sort();
    // Every op worded as a negation is somebody's opposite here.
    const covered = new Set(Object.entries(OPPOSITE).map(([k, op]) => `${k.split(':')[0]}:${op}`));
    for (const k of KEYS) { const [kind, op] = k.split(':'); if (/^not_|_not$|^none|^ne$/.test(op!) && op !== 'not_empty') assert.ok(covered.has(`${kind}:${op}`), k); }
    await db.withTenant(mine, async (tx) => {
      for (const [key, op] of Object.entries(OPPOSITE)) {
        const c = make(key);
        const yes = await ask(tx, parseRule({ match: 'all', conditions: [c] })), no = await ask(tx, parseRule({ match: 'all', conditions: [{ ...c, op }] }));
        assert.deepEqual([...yes, ...no].sort(), everybody, `seed ${SEED}: ${JSON.stringify(c)}`);
      }
    });
  });

  it('"none of these" is everybody the same set with "any" leaves out, also where a question has no answer', async () => {
    const everybody = people.filter((p) => p.status === 'ACTIVE' && !p.test).map((p) => p.email).sort();
    // An ACTIVE person always has a day they joined; this one was written without, and must still be on one side.
    const lost = people.find((p) => p.status === 'ACTIVE' && !p.test)!;
    await su.query(`UPDATE subscribers SET activated_at = NULL WHERE id = $1`, [lost.id]);
    await db.withTenant(mine, async (tx) => {
      for (const key of KEYS) {
        const conditions = [make(key), { kind: 'address', op: 'contains', value: '@none.example' }];
        const some = await ask(tx, parseRule({ match: 'any', conditions })), none = await ask(tx, parseRule({ match: 'none', conditions }));
        assert.deepEqual([...some, ...none].sort(), everybody, `seed ${SEED}: ${JSON.stringify(conditions[0])}`);
      }
    });
    await su.query(`UPDATE subscribers SET activated_at = $2 WHERE id = $1`, [lost.id, lost.joined]);
  });

  it('what a refresh writes is what the rule says', async () => {
    const group = randomUUID();
    await su.query(`INSERT INTO groups (id, tenant_id, name, name_origin, owner_saved_at) VALUES ($1, $2, 'smart', 'owner_typed', $3)`, [group, mine, NOW]);
    for (let i = 0; i < 25; i++) {
      const rule = parseRule(randomRule());
      if (conditionsOf(rule).some((c) => c.kind === 'group' || c.kind === 'groups')) continue;
      await su.query(`UPDATE groups SET rule = $2 WHERE id = $1`, [group, JSON.stringify(rule)]);
      await db.withTenant(mine, async (tx) => {
        assert.equal(await refreshSmartGroup(tx, mine, group, NOW), 'refreshed');
        const r = await tx.query<{ email: string }>(`SELECT s.email::text AS email FROM group_members m JOIN subscribers s ON s.id = m.subscriber_id WHERE m.group_id = $1`, [group]);
        assert.deepEqual(r.rows.map((x) => x.email).sort(), expected(rule), `seed ${SEED}: ${JSON.stringify(rule)}`);
      });
    }
  });
});
