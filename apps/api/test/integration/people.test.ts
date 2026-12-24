/**
 * The subscribers area through the owner's routes: list, bulk, fields, messages, groups, profile, import, history, clean-up.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { until } from '../helpers/until.ts';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { composeBroadcast, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { commitBulk, previewBulk, type Run } from '../../src/domain/people/bulk.ts';
import { readyBody, uploadCsv, type BatchView } from '../helpers/imports.ts';

const DAY = 86_400_000;
type Row = { id: string; email: string; name: string | null; status: string; groups: { id: string; name: string }[]; fields: Record<string, string> };
type Page = { rows: Row[]; nextCursor: string | null; total: number; counts: Record<string, number> | null };
type Effect = { selected: number; changed: number; active: number };

let t: TestApp; let clock: ManualClock; let shop: TestTenant; let other: TestTenant; let s: Session; let so: Session;
const call = async <T = Record<string, unknown>>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, who = s) => {
  const r = await api<T>(t, who, method, path, body); assert.ok(r.status < 500, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`); return r; };
const list = async (q: Record<string, string> = {}, who = s) => { const r = await call<Page>('GET', `/api/subscribers?${new URLSearchParams(q)}`, undefined, who); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const sql = <T extends pg.QueryResultRow>(text: string, params: unknown[] = [], tenant = shop) => t.db.withTenant(tenant.id, async (tx) => (await tx.query<T>(text, params)).rows);
const id: Record<string, string> = {}; const field: Record<string, string> = {};
const bulk = async (body: Record<string, unknown>) => {
  const p = await call<{ effect: Effect; reviewDigest: string }>('POST', '/api/subscribers/bulk/preview', body); assert.equal(p.status, 200, JSON.stringify(p.body));
  return { preview: p.body, commit: () => call<{ effect: Effect; error?: string }>('POST', '/api/subscribers/bulk', { ...body, reviewDigest: p.body.reviewDigest }) };
};
const newGroup = async (name: string) => (await call<{ group: { id: string } }>('POST', '/api/groups', { name })).body.group.id;

before(async () => {
  assert.ok(clusterIsUp());
  clock = manualClock('2026-11-10T09:00:00.000Z');
  t = await createTestApp({ label: 'people', clock });
  shop = await createTenant(t.db, 'shop'); other = await createTenant(t.db, 'other');
  await configureSender(t.db, shop.id);
  s = await signIn(t, shop); so = await signIn(t, other);
  for (const n of ['dina', 'ron', 'gal', 'tal']) id[n] = await subscribeAndConfirm(t, shop, `${n}@reader.example`);
  id['foreign'] = await subscribeAndConfirm(t, other, 'x@other.example');
  // 120 people of one import: one created_at for all of them, as an import really writes.
  await sql(`INSERT INTO subscribers (tenant_id, email, consent_mode, source, unsubscribe_token, pending_expires_at, created_at, display_name)
     SELECT $1, 'p' || lpad(i::text, 3, '0') || '@many.example', 'double_opt_in', 'import', translate(rpad(md5(i::text), 26, 'a'), '01890', 'abcde'), $2::timestamptz + interval '7 days', $2::timestamptz + interval '123 microseconds',
            CASE WHEN i % 2 = 0 THEN 'משפחת ' || i END FROM generate_series(1, 120) i`, [shop.id, clock.now()]);
});
after(async () => { await t?.drop(); });

describe('the list', () => {
  it('pages through people with one created_at in every order, each person once', async () => {
    for (const sort of ['newest', 'oldest', 'name', 'email', 'last_sent']) {
      const seen: string[] = []; let cursor: string | null = null; let pages = 0;
      do {
        const p: Page = await list({ sort, limit: '50', ...(cursor ? { cursor } : {}) });
        if (!cursor) { assert.equal(p.total, 124); assert.deepEqual(p.counts, { ACTIVE: 4, PENDING: 120, UNSUBSCRIBED: 0, BOUNCED: 0 }); } else assert.equal(p.counts, null);
        seen.push(...p.rows.map((r) => r.id)); cursor = p.nextCursor; pages++;
      } while (cursor && pages < 9);
      assert.equal(seen.length, 124, sort); assert.equal(new Set(seen).size, 124, sort);
    }
  });
  it('shows names, finds by name and by address, and counts every tab under the search', async () => {
    assert.equal((await list({ q: 'משפחת 12' })).total, 2);            // 12 and 120
    const p = await list({ q: 'many.example', status: 'ACTIVE' });
    assert.equal(p.total, 0); assert.equal(p.counts!['PENDING'], 120);
    assert.equal((await list({ q: 'p004@many.example' })).rows[0]!.name, 'משפחת 4');
    assert.equal((await list({ q: '%' })).total, 0, 'a percent sign is a character, not everyone');
  });
  it('a broken cursor, sort or filter is a 400, and a filter on somebody else\'s group is refused', async () => {
    for (const q of [{ cursor: 'zzz' }, { cursor: Buffer.from(JSON.stringify(['nonsense', id['dina']])).toString('base64url') }, { sort: 'x' }, { conditions: '{' }, { conditions: '[{"kind":"x"}]' }]) {
      assert.equal((await call('GET', `/api/subscribers?${new URLSearchParams(q as Record<string, string>)}`)).status, 400, JSON.stringify(q));
    }
    const g = (await call<{ group: { id: string } }>('POST', '/api/groups', { name: 'שלהם' }, so)).body.group.id;
    assert.equal((await call('GET', `/api/subscribers?${new URLSearchParams({ conditions: JSON.stringify([{ kind: 'group', op: 'in', groupId: g }]) })}`)).status, 400);
    assert.equal((await list({}, so)).total, 1);
  });
});

describe('the owner\'s fields', () => {
  it('create, with sane names and limits', async () => {
    for (const [key, name, kind] of [['city', 'עיר', 'text'], ['kids', 'ילדים', 'number'], ['bday', 'יום הולדת', 'date']] as const) {
      const r = await call<{ id: string }>('POST', '/api/subscriber-fields', { name, kind }); assert.equal(r.status, 200, JSON.stringify(r.body)); field[key] = r.body.id;
    }
    const codes = async (name: string, kind = 'text') => (await call<{ error: string }>('POST', '/api/subscriber-fields', { name, kind })).body.error;
    assert.equal(await codes('עיר'), 'field_name_taken'); assert.equal(await codes('שם'), 'field_name_reserved'); assert.equal(await codes('Name'), 'field_name_reserved');
    assert.equal(await codes('a.com'), 'field_name_letters'); assert.equal(await codes(''), 'field_name_required'); assert.equal(await codes('x', 'color'), 'field_kind_required');
  });
  it('values on the profile: checked, audited without the values, and never on another account\'s person', async () => {
    const put = (who: string, body: unknown, as = s) => call<{ error?: string; profile: { fields: Record<string, string>; note: string } }>('PATCH', `/api/subscribers/${id[who]}`, body, as);
    const r = await put('dina', { name: ' דינה  לוי ', fields: { [field['city']!]: 'צפת', [field['kids']!]: '1,200', [field['bday']!]: '12.11.1985' }, note: 'להתקשר\nבערב' });
    assert.equal(r.status, 200); assert.deepEqual(r.body.profile.fields, { [field['city']!]: 'צפת', [field['kids']!]: '1200', [field['bday']!]: '1985-11-12' });
    assert.equal((await put('ron', { fields: { [field['bday']!]: '31.2.2000' } })).body.error, 'field_value_invalid');
    assert.equal((await put('foreign', { name: 'x' })).status, 404);
    assert.equal((await put('foreign', { fields: { [field['city']!]: 'x' } }, so)).body.error, 'field_not_found');
    await put('ron', { fields: { [field['city']!]: 'evil.co.il' } }); await put('gal', { fields: { [field['bday']!]: '1.1.2000' } });
    const log = await sql<{ detail: unknown }>(`SELECT detail FROM audit_log WHERE action = 'subscriber.edited' AND subscriber_id = $1`, [id['dina']]);
    assert.deepEqual(log.map((x) => x.detail), [{ changed: ['name', 'note'], fields: ['עיר', 'ילדים', 'יום הולדת'] }]);
    const feed = JSON.stringify((await call('GET', '/api/activity')).body); assert.ok(!feed.includes('subscriber.edited'), 'an edit is not front-page news');
    assert.ok(JSON.stringify((await call('GET', `/api/subscribers/${id['dina']}`)).body).includes('subscriber.edited'));
  });
  it('a member sees the person but neither edits nor sees the private note', async () => {
    const m = await signIn(t, shop, { email: 'member@shop.example' });
    const admin = new pg.Client({ connectionString: dbUrl('postgres', t.database) }); await admin.connect();
    try { await admin.query(`UPDATE tenant_members SET role='member' WHERE tenant_id=$1 AND user_id=$2`, [shop.id, m.userId]); } finally { await admin.end(); }
    const r = await call<{ profile: { note: string | null; fields: object } }>('GET', `/api/subscribers/${id['dina']}`, undefined, m);
    assert.equal(r.body.profile.note, null); assert.equal(Object.keys(r.body.profile.fields).length, 3);
    for (const [method, path, body] of [['PATCH', `/api/subscribers/${id['dina']}`, { name: 'x' }], ['POST', '/api/subscribers/bulk', {}], ['POST', '/api/subscribers/bulk/preview', {}], ['POST', '/api/subscribers/export', {}],
      ['POST', '/api/subscriber-fields', { name: 'א', kind: 'text' }], ['DELETE', `/api/subscriber-fields/${field['city']}`, {}], ['POST', '/api/group-suggestions', {}]] as const) assert.equal((await call(method, path, body, m)).status, 403, path);
  });
  it('filters the list and drives smart groups: text, number, date, birthday this week, empty', async () => {
    const n = async (c: object) => (await list({ conditions: JSON.stringify([{ kind: 'field', ...c }]), status: 'ACTIVE' })).rows.map((r) => r.email.split('@')[0]).sort().join();
    const [city, kids, bday] = [field['city'], field['kids'], field['bday']];
    assert.equal(await n({ fieldId: city, op: 'is', value: 'צפת' }), 'dina'); assert.equal(await n({ fieldId: city, op: 'contains', value: 'EVIL' }), 'ron');
    assert.equal(await n({ fieldId: city, op: 'empty' }), 'gal,tal'); assert.equal(await n({ fieldId: city, op: 'not_empty' }), 'dina,ron');
    assert.equal(await n({ fieldId: kids, op: 'gt', value: 1000 }), 'dina'); assert.equal(await n({ fieldId: kids, op: 'lt', value: '1000' }), ''); assert.equal(await n({ fieldId: kids, op: 'eq', value: '1200' }), 'dina');
    assert.equal(await n({ fieldId: bday, op: 'day_within', value: 7 }), 'dina'); assert.equal(await n({ fieldId: bday, op: 'day_within', value: 2 }), ''); assert.equal(await n({ fieldId: bday, op: 'day_within', value: 60 }), 'dina,gal');
    assert.equal(await n({ fieldId: bday, op: 'month', value: 11 }), 'dina'); assert.equal(await n({ fieldId: bday, op: 'before', value: '1.1.1990' }), 'dina'); assert.equal(await n({ fieldId: bday, op: 'after', value: '1990-01-01' }), 'gal');
    const bad = async (c: object) => (await call<{ error: string }>('POST', '/api/group-rules/preview', { rule: { match: 'all', conditions: [{ kind: 'field', ...c }] } })).body.error;
    assert.equal(await bad({ fieldId: city, op: 'gt', value: 1 }), 'rule_invalid'); assert.equal(await bad({ fieldId: id['dina'], op: 'empty' }), 'rule_field_not_found'); assert.equal(await bad({ fieldId: bday, op: 'on', value: 'x' }), 'rule_invalid');
  });
});

describe('a field inside a message', () => {
  const sent = (who: string) => { const m = t.outbound.to(`${who}@reader.example`); return m[m.length - 1]!; };
  it('subject and body: the value, the fallback, and a value that is a link reads as no value', async () => {
    await composeBroadcast(t, shop.id, { subject: 'חדשות {עיר|אצלנו}', bodyText: 'שלום {שם|לכם},\n\nב{עיר|אזור שלכם} יש {ילדים|כמה} דברים חדשים השבוע, ואנחנו מזמינים אתכם לבוא לראות.' });
    await t.app.worker.drain();
    assert.match(sent('dina').subject, /חדשות צפת$/); assert.match(sent('dina').textBody, /שלום דינה לוי,\s+בצפת יש 1200 דברים/);
    assert.match(sent('gal').subject, /חדשות אצלנו$/); assert.match(sent('ron').subject, /חדשות אצלנו$/); assert.ok(!sent('ron').textBody.includes('evil'));
  });
  it('a message that was written before a rename keeps working; a designed one escapes the value', async () => {
    await call('PATCH', `/api/subscribers/${id['ron']}`, { fields: { [field['city']!]: '<b>רמת & גן</b>' } });
    const d = await call<{ id: string; contentDigest: string }>('POST', '/api/broadcasts', { subject: 'עדכון ל{עיר|כולם}', audienceKind: 'all', bodyText: '', design: { blocks: [{ type: 'text', text: 'שלום לתושבי {עיר|האזור}, השבוע פתחנו את החנות בשעות חדשות ונשמח לראותכם' }] } });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal((await call('PATCH', `/api/subscriber-fields/${field['city']}`, { name: 'יישוב' })).status, 200);
    assert.equal((await call<{ error: string; field: string }>('POST', '/api/subscriber-fields', { name: 'עיר', kind: 'text' })).body.error, 'field_name_was');
    const l = await call<{ lint: { findings: { rule: string }[] } }>('POST', `/api/broadcasts/${d.body.id}/lint`, {});
    assert.ok(!JSON.stringify(l.body).includes('L-17'), JSON.stringify(l.body).slice(0, 400));
    const p = await api<string>(t, s, 'GET', `/api/broadcasts/${d.body.id}/preview?name=`); assert.ok(p.status === 200);
    const r = await call('POST', `/api/broadcasts/${d.body.id}/schedule`, { contentDigest: d.body.contentDigest, immediate: true });
    assert.ok(r.status < 300, JSON.stringify(r.body)); await clock.advance(2 * 60_000); await t.app.worker.drain();
    assert.match(sent('dina').htmlBody!, /לתושבי צפת/); assert.match(sent('ron').htmlBody!, /רמת &amp; גן/); assert.ok(!/<b>רמת/.test(sent('ron').htmlBody!));
    assert.match(sent('tal').textBody, /לתושבי האזור/);
  });
  it('delete: says who uses it, refuses while a rule or a message on its way needs it, and wants the count it showed', async () => {
    const g = await newGroup('צפת');
    const rule = { match: 'all', conditions: [{ kind: 'field', op: 'is', fieldId: field['city'], value: 'צפת' }] };
    assert.equal((await call('POST', `/api/groups/${g}/rule`, { rule })).status, 200);
    await call('POST', '/api/broadcasts', { subject: 'טיוטה ל{עיר|כולם}', bodyText: 'גוף' });
    type Use = { people: number; blocking: { kind: string; label: string }[]; affected: { kind: string; label: string }[] };
    let use = (await call<Use>('GET', `/api/subscriber-fields/${field['city']}/use`)).body;
    assert.equal(use.people, 2); assert.deepEqual(use.blocking.map((x) => x.kind), ['group']); assert.equal(use.affected.length, 1);
    assert.equal((await call<{ error: string }>('DELETE', `/api/subscriber-fields/${field['city']}`, { people: 2 })).body.error, 'field_in_use');
    await call('DELETE', `/api/groups/${g}`);
    assert.equal((await call<{ error: string }>('DELETE', `/api/subscriber-fields/${field['city']}`, { people: 1 })).body.error, 'review_changed');
    assert.equal((await call('DELETE', `/api/subscriber-fields/${field['city']}`, { people: 2 }, so)).status, 404);
    assert.equal((await call('DELETE', `/api/subscriber-fields/${field['city']}`, { people: 2 })).status, 200);
    assert.equal((await sql(`SELECT 1 FROM subscriber_field_values WHERE field_id = $1`, [field['city']])).length, 0);
    const c = await call<{ id: string }>('POST', '/api/subscriber-fields', { name: 'עיר', kind: 'text' }); field['city'] = c.body.id;
  });
});

describe('bulk actions', () => {
  const filter = { status: 'PENDING', q: 'many.example' };
  it('all that match, counted on the server; someone who joins the filter in between means looking again', async () => {
    const g = await newGroup('רשימה גדולה'); id['big'] = g;
    const b = await bulk({ action: 'add_to_group', groupId: g, selection: { filter } });
    assert.deepEqual(b.preview.effect, { selected: 120, changed: 120, active: 0 });
    await sql(`INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at) VALUES ($1,'late@many.example','double_opt_in',repeat('b',26),$2::timestamptz + interval '7 days')`, [shop.id, clock.now()]);
    const stale = await b.commit(); assert.equal(stale.status, 409); assert.equal(stale.body.error, 'review_changed');
    assert.equal((await sql(`SELECT 1 FROM group_members WHERE group_id = $1`, [g])).length, 0);
    const again = await bulk({ action: 'add_to_group', groupId: g, selection: { filter } }); assert.equal((await again.commit()).body.effect.changed, 121);
    const part = await bulk({ action: 'remove_from_group', groupId: g, selection: { filter: { q: 'p00' } } }); assert.equal((await part.commit()).body.effect.changed, 9);
    assert.equal((await list({ conditions: JSON.stringify([{ kind: 'group', op: 'in', groupId: g }]) })).total, 112);
  });
  it('unsubscribe: status, suppression, consent and a log line each; no mail; those already gone stay as they were', async () => {
    const mails = t.outbound.sent.length;
    const b = await bulk({ action: 'unsubscribe', selection: { ids: [id['tal'], id['gal']] } });
    assert.deepEqual(b.preview.effect, { selected: 2, changed: 2, active: 2 }); assert.equal((await b.commit()).status, 200); await t.app.worker.drain();
    assert.equal(t.outbound.sent.length, mails);
    assert.deepEqual((await sql<{ status: string }>(`SELECT status::text AS status FROM subscribers WHERE id = ANY($1::uuid[])`, [[id['tal'], id['gal']]])).map((x) => x.status), ['UNSUBSCRIBED', 'UNSUBSCRIBED']);
    assert.equal((await sql(`SELECT 1 FROM suppressions WHERE email IN ('tal@reader.example','gal@reader.example') AND NOT permanent`)).length, 2);
    assert.equal((await sql(`SELECT 1 FROM consent_records WHERE subscriber_id = ANY($1::uuid[]) AND state <> 'revoked'`, [[id['tal'], id['gal']]])).length, 0);
    assert.equal((await sql(`SELECT 1 FROM audit_log WHERE action = 'dashboard.subscriber_unsubscribed' AND subscriber_id = ANY($1::uuid[])`, [[id['tal'], id['gal']]])).length, 2);
    // Every bulk action, on people who left: nobody comes back and no consent appears.
    const consents = (await sql(`SELECT 1 FROM consent_records WHERE state <> 'revoked'`)).length;
    const again = await bulk({ action: 'unsubscribe', selection: { filter: { status: 'UNSUBSCRIBED' } } }); assert.equal(again.preview.effect.changed, 0); await again.commit();
    await (await bulk({ action: 'add_to_group', groupId: id['big'], selection: { filter: {} } })).commit(); await (await bulk({ action: 'remove_from_group', groupId: id['big'], selection: { filter: {} } })).commit();
    assert.equal((await list({ status: 'ACTIVE' })).total, 2); assert.equal((await sql(`SELECT 1 FROM consent_records WHERE state <> 'revoked'`)).length, consents);
  });
  it('everyone who matches except a few: they are left out of the count, of the action and of the file, and the review is bound to them', async () => {
    const out = (await list({ q: 'p01' })).rows.map((r) => r.id).slice(0, 3), g = await newGroup('בלי שלושה');
    const body = { action: 'add_to_group', groupId: g, selection: { filter: { q: 'p01' }, except: out } };
    const b = await bulk(body); assert.equal(b.preview.effect.selected, 7);
    const wider = await call<{ error: string }>('POST', '/api/subscribers/bulk', { ...body, selection: { filter: { q: 'p01' } }, reviewDigest: b.preview.reviewDigest }); assert.equal(wider.body.error, 'review_changed');
    assert.equal((await b.commit()).body.effect.changed, 7);
    assert.equal((await sql(`SELECT 1 FROM group_members WHERE group_id = $1 AND subscriber_id = ANY($2::uuid[])`, [g, out])).length, 0);
    assert.equal((await call<string>('POST', '/api/subscribers/export', { selection: body.selection })).body.trim().split('\r\n').length, 8);
    const refused = async (except: unknown) => (await call<{ error: string }>('POST', '/api/subscribers/bulk/preview', { ...body, selection: { filter: {}, except } })).body.error;
    assert.equal(await refused(['x']), 'invalid_ids'); assert.equal(await refused('all'), 'invalid_ids'); assert.equal(await refused(Array(1001).fill(out[0])), 'too_many_exceptions');
  });
  it('refuses another account\'s person, a smart group, an unknown action, and a commit with no digest', async () => {
    const code = async (body: object) => (await call<{ error: string }>('POST', '/api/subscribers/bulk/preview', body)).body.error;
    assert.equal(await code({ action: 'unsubscribe', selection: { ids: [id['foreign']] } }), 'unknown_subscribers');
    for (const action of ['activate', 'subscribe', undefined]) assert.equal(await code({ action, selection: { filter: {} } }), 'bulk_action_invalid');
    assert.equal(await code({ action: 'unsubscribe' }), 'nothing_selected');
    const smart = (await call<{ group: { id: string } }>('POST', '/api/group-suggestions', { key: 'new_month', name: 'חדשים החודש' })).body.group.id;
    assert.equal(await code({ action: 'add_to_group', groupId: smart, selection: { filter: {} } }), 'group_is_smart');
    assert.equal((await call('POST', '/api/subscribers/bulk', { action: 'unsubscribe', selection: { filter: {} } })).status, 400);
  });
  it('exports the selection with the fields, safe for a spreadsheet, and never the note', async () => {
    await call('PATCH', `/api/subscribers/${id['dina']}`, { fields: { [field['city']!]: '=1+1' }, name: 'דינה' });
const text = (await call<string>('POST', '/api/subscribers/export', { selection: { ids: [id['dina']] } })).body;
    const lines = text.replace('\uFEFF', '').trim().split('\r\n');
    assert.equal(lines.length, 2); assert.match(lines[0]!, /קבוצות,ילדים,יום הולדת,עיר$/); assert.match(lines[1]!, /,1200,1985-11-12,'=1\+1$/); assert.ok(!text.includes('להתקשר'));
  });
});

describe('import into fields', () => {
  it('maps columns, counts cells it cannot read, updates people already here only when asked, and invites as before', async () => {
    const csv = 'email,name,town,born,skip\nnew1@lists.example,אבי,חיפה,3.4.1980,secret\nnew2@lists.example,,עכו,not a date,x\nron@reader.example,רון מהקובץ,טבריה,,y\ndina@reader.example,אחרת,,1.2.1970,z\n';
    const b = (await uploadCsv(t, s, Buffer.from(csv))).body; await t.app.worker.drain();
    const map = (fields: unknown) => call<BatchView & { error?: string; fieldIssues: Record<string, number>; fieldsUpdatedAt: string | null }>('POST', `/api/imports/${b.id}/mapping`, { email: 0, name: 1, group: null, fields });
    assert.equal((await map([{ fieldId: field['city'], column: 0 }])).status, 400, 'one column, one use'); assert.equal((await map([{ fieldId: id['dina'], column: 2 }])).body.error, 'field_not_found');
    const m = await map([{ fieldId: field['city'], column: 2 }, { fieldId: field['bday'], column: 3 }]);
    assert.equal(m.status, 200, JSON.stringify(m.body)); assert.deepEqual(m.body.counts, { new: 2, already_on_list: 2 }); assert.deepEqual(m.body.fieldIssues, { [field['bday']!]: 1 });
    assert.equal((await call('POST', `/api/imports/${b.id}/update-existing`, { reviewDigest: 'f'.repeat(64) })).status, 409);
    // Mapping again, or reading the file in another encoding, starts over: what was written came from the earlier mapping.
    const updated = async () => (await call<{ fieldsUpdatedAt: string | null }>('GET', `/api/imports/${b.id}`)).body.fieldsUpdatedAt;
    const first = await map([{ fieldId: field['bday'], column: 3 }]);
    assert.equal((await call('POST', `/api/imports/${b.id}/update-existing`, { reviewDigest: first.body.reviewDigest })).status, 200); assert.ok(await updated());
    m.body = (await map([{ fieldId: field['city'], column: 2 }, { fieldId: field['bday'], column: 3 }])).body;
    assert.equal(m.body.fieldsUpdatedAt, null); assert.equal(await updated(), null);
    const before = await sql(`SELECT status, activated_at, source FROM subscribers WHERE id = $1`, [id['ron']]);
    assert.equal((await call<{ people: number }>('POST', `/api/imports/${b.id}/update-existing`, { reviewDigest: m.body.reviewDigest })).body.people, 2);
    assert.deepEqual(await sql(`SELECT status, activated_at, source FROM subscribers WHERE id = $1`, [id['ron']]), before);
    const by = async (q: string) => (await list({ q })).rows[0]!;
    assert.equal((await by('ron@')).name, 'רון מהקובץ'); assert.equal((await by('ron@')).fields[field['city']!], 'טבריה');
    assert.equal((await by('dina@')).name, 'דינה', 'a name on record is not replaced'); assert.equal((await by('dina@')).fields[field['bday']!], '1970-02-01'); assert.equal((await by('dina@')).fields[field['city']!], '=1+1', 'an empty cell clears nothing');
    const ready = await call<BatchView>('POST', `/api/imports/${b.id}/ready`, readyBody(m.body)); assert.equal(ready.status, 200, JSON.stringify(ready.body));
    const c = await call('POST', `/api/imports/${b.id}/commit`, { reviewDigest: ready.body.reviewDigest }); assert.equal(c.status, 202, JSON.stringify(c.body)); await t.app.worker.drain();
    assert.deepEqual((await by('new1@')).fields, { [field['city']!]: 'חיפה', [field['bday']!]: '1980-04-03' }); assert.deepEqual((await by('new2@')).fields, { [field['city']!]: 'עכו' }); assert.equal((await by('new1@')).status, 'PENDING');
    id['batch'] = b.id;
  });
});

describe('history, suggestions and clean-up', () => {
  it('history lists the import, the export, the bulk actions and the fields, pages without a gap, and shows them only to their account', async () => {
    type Item = { id: string; type: string; who: string | null; counts?: Record<string, number>; detail?: Record<string, unknown> };
    const items: Item[] = []; let cursor: string | null = null;
    for (let i = 0; i < 40; i++) await call('POST', '/api/subscribers/export', { selection: { ids: [id['dina']] } });
    do { const r: { body: { items: Item[]; nextCursor: string | null } } = await call('GET', `/api/subscribers/history${cursor ? `?${new URLSearchParams({ cursor })}` : ''}`); items.push(...r.body.items); cursor = r.body.nextCursor; } while (cursor);
    assert.equal(new Set(items.map((x) => x.id)).size, items.length);
    const total = Number((await sql<{ n: string }>(`SELECT count(*)::text AS n FROM audit_log WHERE decision = 'accepted' AND (action LIKE 'subscriber_field.%' OR action IN ('subscribers.exported','subscribers.bulk_action','import.fields_updated'))`))[0]!.n);
    assert.equal(items.length, total + 1);
    const imp = items.find((x) => x.type === 'import')!; assert.equal(imp.counts!['new'], 2); assert.ok(imp.who);
    assert.ok(items.some((x) => x.type === 'subscribers.bulk_action' && x.detail!['kind'] === 'unsubscribe' && x.detail!['changed'] === 2));
    assert.equal((await call<{ items: Item[] }>('GET', '/api/subscribers/history?kind=imports')).body.items.length, 1);
    assert.equal((await call('GET', '/api/subscribers/history?cursor=x')).status, 400);
    assert.equal((await call<{ items: Item[] }>('GET', '/api/subscribers/history', undefined, so)).body.items.length, 0);
  });
  it('suggestions carry live counts, one click makes the group, a second click opens the same one', async () => {
    type Sug = { key: string; matching: number; group: { id: string } | null; field: { birthday: boolean } | null };
    const sug = (await call<{ suggestions: Sug[] }>('GET', '/api/group-suggestions')).body.suggestions;
    assert.equal(sug[0]!.key, `day_week:${field['bday']}`); assert.equal(sug[0]!.field!.birthday, true);
    const nm = sug.find((x) => x.key === 'new_month')!; assert.ok(nm.group); assert.equal(sug.find((x) => x.key === 'never_asked')!.matching, 2);
    const again = (await call<{ group: { id: string }; created: boolean }>('POST', '/api/group-suggestions', { key: 'new_month', name: 'אחר' })).body; assert.deepEqual([again.group.id, again.created], [nm.group!.id, false]);
    const made = (await call<{ group: { id: string; name: string } }>('POST', '/api/group-suggestions', { key: 'never_asked', name: 'חדשים החודש' })).body; assert.equal(made.group.name, 'חדשים החודש 2');
    assert.equal((await sql(`SELECT 1 FROM group_members WHERE group_id = $1`, [made.group.id])).length, 2);
    assert.equal((await call('POST', '/api/group-suggestions', { key: 'everyone', name: 'x' })).status, 404);
  });
  it('clean-up: quiet means no file request and no verified mail to us; a spoofed sender does not count as life', async () => {
    const clean = async () => (await call<{ silent: number; bounced: number; pending: number }>('GET', '/api/subscribers/cleanup?days=60')).body;
    assert.equal((await clean()).silent, 0);
    await clock.advance(61 * DAY); s = await signIn(t, shop);
    assert.equal((await clean()).silent, 2);
    const mail = (from: string, dmarc: string) => t.db.withSystem((tx) => tx.query(`INSERT INTO inbound_messages (provider_message_id, recipient, tenant_id, from_address, dmarc, auth_source, received_at, purge_after) VALUES ($1,'x',$2,$3::citext,$4::auth_verdict,'header',$5,$5::timestamptz + interval '14 days')`, [`m-${from}-${dmarc}`, shop.id, from, dmarc, clock.now()]));
    await mail('dina@reader.example', 'fail'); assert.equal((await clean()).silent, 2);
    await mail('dina@reader.example', 'pass'); assert.equal((await clean()).silent, 1);
  });
});

describe('many people leaving at once', () => {
  let user = ''; let n = 0;
  const wave = async () => {
    const tag = `wave${++n}`;
    await sql(`INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at) SELECT $1, $3 || '-' || i || '@many.example', 'double_opt_in',
       translate(rpad(md5($3 || i::text), 26, 'a'), '01890', 'abcde'), $2::timestamptz + interval '7 days' FROM generate_series(1, 25) i`, [shop.id, clock.now(), tag]);
    user ||= (await sql<{ id: string }>(`SELECT actor_user_id AS id FROM audit_log WHERE action = 'subscribers.exported' LIMIT 1`))[0]!.id;
    const body = { action: 'unsubscribe', selection: { filter: { q: `${tag}-` } } };
    const p = await t.db.withTenant(shop.id, (tx) => previewBulk(tx, shop.id, body, clock.now()));
    const left = async () => (await sql<{ id: string }>(`SELECT id FROM subscribers WHERE email::text LIKE $1 AND status = 'PENDING' ORDER BY id`, [`${tag}-%`])).map((x) => x.id);
    return { tag, body, left, input: { tenantId: shop.id, userId: user, userEmail: 'o@x.example', body, reviewDigest: p.reviewDigest, at: clock.now() } };
  };
  const run: Run = (fn) => t.db.withTenant(shop.id, fn);

  it('goes in steps: while one person is busy elsewhere, the ones before are done and free', async () => {
    const w = await wave(); const last = (await w.left()).at(-1)!;
    const c = new pg.Client({ connectionString: dbUrl('postgres', t.database) }); await c.connect();
    try {
      await c.query('BEGIN'); await c.query('SELECT 1 FROM subscribers WHERE id = $1 FOR UPDATE', [last]);
      const going = commitBulk(run, w.input, 10);
      await until(async () => (await w.left()).length <= 5, 'two steps saved');
      assert.equal((await w.left()).length, 5, 'two whole steps are already saved');
      await c.query('ROLLBACK');
      const out = await going; assert.ok(out.ok); assert.deepEqual([out.effect.changed, out.remaining], [25, 0]);
    } finally { await c.end(); }
    assert.equal((await w.left()).length, 0);
  });
  it('a step that lost a deadlock is repeated', async () => {
    const w = await wave(); let calls = 0;
    const out = await commitBulk((fn) => (++calls === 3 ? Promise.reject(Object.assign(new Error('deadlock'), { code: '40P01' })) : run(fn)), w.input, 10);
    assert.ok(out.ok); assert.deepEqual([out.effect.changed, out.remaining], [25, 0]);
  });
  it('stopped half way: says how many remain, everyone who left is fully off, the log has the true number, and again takes the rest', async () => {
    const w = await wave(); let calls = 0;
    const out = await commitBulk((fn) => (++calls === 3 ? Promise.reject(new Error('connection lost')) : run(fn)), w.input, 10);
    assert.ok(out.ok); assert.deepEqual([out.effect.changed, out.remaining, (await w.left()).length], [10, 15, 15]);
    assert.equal((await sql(`SELECT 1 FROM subscribers s JOIN suppressions x ON x.tenant_id = s.tenant_id AND x.email = s.email WHERE s.email::text LIKE $1`, [`${w.tag}-%`])).length, 10);
    assert.equal((await sql(`SELECT 1 FROM audit_log WHERE action = 'subscribers.bulk_action' AND detail->>'changed' = '10' AND detail->>'remaining' = '15'`)).length, 1);
    const b = await bulk(w.body); assert.equal(b.preview.effect.changed, 15);
    const done = await call<{ effect: Effect; remaining: number }>('POST', '/api/subscribers/bulk', { ...w.body, reviewDigest: b.preview.reviewDigest });
    assert.deepEqual([done.body.effect.changed, done.body.remaining, (await w.left()).length], [15, 0, 0]);
  });
  it('nothing done at all is an error, not a result', async () => {
    const w = await wave(); let calls = 0;
    await assert.rejects(commitBulk((fn) => (++calls === 2 ? Promise.reject(new Error('connection lost')) : run(fn)), w.input, 10), /connection lost/);
    assert.equal((await w.left()).length, 25);
  });
});

describe('import: another reading of the same file', () => {
  it('forgets that details were updated', async () => {
    const b = (await uploadCsv(t, s, Buffer.from('email,name\nron@reader.example,Ron\n'))).body; await t.app.worker.drain();
    const m = await call<BatchView>('POST', `/api/imports/${b.id}/mapping`, { email: 0, name: 1, group: null, fields: [] });
    assert.equal((await call('POST', `/api/imports/${b.id}/update-existing`, { reviewDigest: m.body.reviewDigest })).status, 200);
    const r = await call<{ fieldsUpdatedAt: string | null }>('POST', `/api/imports/${b.id}/encoding`, { encoding: 'windows-1255' }); assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fieldsUpdatedAt, null);
    assert.equal((await call('DELETE', `/api/imports/${b.id}`)).status, 200);
  });
});
