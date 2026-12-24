/**
 * Smart groups through the owner's routes: sets of conditions, what a rule may name and what then happens to that thing,
 * circles, the few people shown beside the count, and the names a rule is said with. What each condition selects is
 * rules-oracle.test.ts.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, signInEditor, type Session } from '../helpers/dashboard.ts';
import { maxRepeatMonths, type AutomationView } from '../../src/domain/automations/service.ts';
import type { RuleOptions } from '../../src/domain/groups/options.ts';
import { refreshSmartGroup, setRule, type GroupRule } from '../../src/domain/groups/rules.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

const DAY = 86_400_000;
type Refusal = { error: string; field?: string; groups?: string[]; max?: number };

describe('smart groups: rules', () => {
  let t: TestApp, clock: ManualClock, shop: TestTenant, s: Session;
  before(async () => {
    clock = manualClock('2026-11-10T09:00:00.000Z');
    t = await createTestApp({ label: 'grouprules', clock });
    shop = await createTenant(t.db, 'shop'); await configureSender(t.db, shop.id); s = await signIn(t, shop);
    await subscribeAndConfirm(t, shop, 'old@reader.example'); await clock.advance(20 * DAY); s = await signIn(t, shop, { email: 'second@shop.example' });
    await subscribeAndConfirm(t, shop, 'new@reader.example'); await subscribeAndConfirm(t, shop, 'moshe@other.example');
  });
  after(async () => { await t?.drop(); });

  const call = <T,>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => api<T>(t, s, method, url, body);
  const ok = async <T,>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<T> => { const r = await call<T>(method, url, body); assert.ok(r.status < 300, `${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const own = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> => (await t.db.withTenant(shop.id, (tx) => tx.query(sql, args))).rows as unknown as T[];
  const newGroup = async (name: string) => (await ok<{ group: { id: string } }>('POST', '/api/groups', { name })).group.id;
  const set = (match: string, ...conditions: object[]) => ({ kind: 'set', match, conditions });
  const all = (...conditions: object[]) => ({ match: 'all', conditions });
  const save = (id: string, rule: unknown) => call<Refusal>('POST', `/api/groups/${id}/rule`, { rule });
  const count = (rule: unknown) => call<Refusal & { matching: number }>('POST', '/api/group-rules/preview', { rule });
  const members = async (id: string) => (await own<{ email: string }>(`SELECT s.email::text AS email FROM group_members m JOIN subscribers s ON s.id = m.subscriber_id WHERE m.group_id = $1 ORDER BY 1`, [id])).map((r) => r.email);
  const RECENT = { kind: 'joined', op: 'within', days: 7 }, OLD = { kind: 'joined', op: 'before', days: 7 };
  const at = (value: string, op = 'domain') => ({ kind: 'address', op, value });

  it('(A and B) or (C and D): saved, read back, and followed', async () => {
    const g = await newGroup('שילוב');
    const rule = { match: 'any', conditions: [set('all', RECENT, at('other.example')), set('all', OLD, at('reader.example'))] };
    assert.equal((await save(g, rule)).status, 200);
    assert.deepEqual(await members(g), ['moshe@other.example', 'old@reader.example']);
    assert.deepEqual((await own<{ rule: object }>(`SELECT rule FROM groups WHERE id = $1`, [g]))[0]!.rule, rule);
    assert.equal((await count({ ...rule, match: 'all' })).body.matching, 0);
    // One set is the plain rule groups always had, so what compares rules sees one shape.
    assert.equal((await save(g, { match: 'any', conditions: [set('all', RECENT)] })).status, 200);
    assert.deepEqual((await own<{ rule: object }>(`SELECT rule FROM groups WHERE id = $1`, [g]))[0]!.rule, all(RECENT));
  });

  it('a refusal says at which condition', async () => {
    const bad: [unknown, string, string | undefined][] = [
      [all(RECENT, { ...RECENT, days: 0 }), 'rule_invalid', 'conditions.1'],
      [{ match: 'any', conditions: [set('all', RECENT), set('all', RECENT, at('no domain'))] }, 'rule_invalid', 'conditions.1.conditions.1'],
      [{ match: 'any', conditions: [set('all', RECENT), set('some', RECENT)] }, 'rule_invalid', 'conditions.1.match'],
      [{ match: 'any', conditions: [set('all', RECENT), RECENT] }, 'rule_invalid', 'conditions.1'],
      [{ match: 'any', conditions: [set('all', set('all', RECENT))] }, 'rule_invalid', 'conditions.0.conditions.0'],
      [{ match: 'any', conditions: [set('all', RECENT), set('all', { kind: 'import', op: 'from', batchId: randomUUID() })] }, 'rule_import_not_found', 'conditions.1.conditions.0'],
      [all({ kind: 'automation', op: 'inside', automationId: randomUUID() }), 'rule_automation_not_found', 'conditions.0'],
      [all({ kind: 'groups', op: 'any', groupIds: [randomUUID(), randomUUID()] }), 'rule_group_not_found', 'conditions.0'],
      [all({ kind: 'topic', op: 'chosen', groupId: randomUUID() }), 'rule_group_not_found', 'conditions.0'],
      [all({ kind: 'mail_count', op: 'at_least', count: 0, days: null }), 'rule_invalid', 'conditions.0'],
      [all({ kind: 'opened', op: 'within', days: 3 }), 'rule_invalid', 'conditions.0'],
      [all(...Array(9).fill(RECENT)), 'rule_too_long', undefined],
      [{ match: 'any', conditions: Array(6).fill(set('all', RECENT)) }, 'rule_too_many_sets', undefined],
    ];
    for (const [rule, error, field] of bad) { const r = await count(rule); assert.deepEqual([r.status, r.body.error, r.body.field], [400, error, field], JSON.stringify(rule)); }
    assert.equal((await count({ match: 'any', conditions: Array(5).fill(set('any', ...Array(8).fill(RECENT))) })).status, 200, 'the largest there may be');
  });

  it('a few of the people beside the count, newest first, and only of this account', async () => {
    const other = await createTenant(t.db, 'other'); await subscribeAndConfirm(t, other, 'theirs@reader.example');
    const seen = await ok<{ matching: number; sample: { id: string; email: string; name: string | null }[] }>('POST', '/api/group-rules/preview', { rule: all(at('reader.example')), sample: true });
    assert.equal(seen.matching, 2); assert.deepEqual(seen.sample.map((x) => x.email), ['new@reader.example', 'old@reader.example']);
  });

  it('a rule that already leans on a smart group is still counted while its other conditions are edited', async () => {
    const [under, over] = [await newGroup('בסיס'), await newGroup('נשען')];
    assert.equal((await save(under, all(RECENT))).status, 200);
    const rule = all({ kind: 'group', op: 'not_in', groupId: under });
    await own(`UPDATE groups SET rule = $2 WHERE id = $1`, [over, JSON.stringify(rule)]);   // as "resend to whoever missed it" makes one
    assert.equal((await count(rule)).body.error, 'rule_group_is_smart');
    assert.equal((await call<{ matching: number }>('POST', '/api/group-rules/preview', { rule, groupId: over })).body.matching, 1);
  });

  it('a yearly date inside a set limits how late an automation may repeat', () => {
    const on = (value: string | number, op: string) => ({ match: 'any', conditions: [set('all', RECENT), set('all', { kind: 'field', op, fieldId: randomUUID(), value })] }) as unknown as GroupRule;
    assert.deepEqual([maxRepeatMonths(on('12-03', 'day_on')), maxRepeatMonths(on(90, 'day_within')), maxRepeatMonths(all(RECENT) as GroupRule)], [11, 8, 24]);
  });

  it('a group a condition names inside a set is a group in use', async () => {
    const [plain, second, smart] = [await newGroup('רגילה א'), await newGroup('רגילה ב'), await newGroup('חכמה א')];
    assert.equal((await save(smart, { match: 'any', conditions: [set('all', RECENT), set('all', { kind: 'groups', op: 'none', groupIds: [plain, second] })] })).status, 200);
    for (const g of [plain, second]) {
      const uses = await ok<{ uses: { kind: string; name: string }[] }>('GET', `/api/groups/${g}/uses`);
      assert.ok(JSON.stringify(uses).includes('חכמה א'), JSON.stringify(uses));
      assert.equal((await save(g, all(RECENT))).body.error, 'group_used_in_rule');
    }
    const third = await newGroup('חכמה ב');
    assert.equal((await save(third, { match: 'any', conditions: [set('all', RECENT), set('all', { kind: 'groups', op: 'any', groupIds: [plain, smart] })] })).body.error, 'rule_group_is_smart');
    assert.equal((await save(third, all({ kind: 'groups', op: 'any', groupIds: [plain, third] }))).body.error, 'rule_group_is_smart', 'itself');
  });

  it('two groups pointed at each other at the same moment: one of them is refused, never both saved', async () => {
    const user = (await own<{ id: string }>(`SELECT user_id AS id FROM tenant_members LIMIT 1`))[0]!.id;
    for (let i = 0; i < 8; i++) {
      const [a, b] = [await newGroup(`מעגל א ${i}`), await newGroup(`מעגל ב ${i}`)];
      const point = (groupId: string, to: string) => t.db.withTenant(shop.id, (tx) => setRule(tx, { tenantId: shop.id, userId: user, groupId, rule: all({ kind: 'group', op: 'in', groupId: to }), at: clock.now() }));
      const done = await Promise.allSettled([point(a, b), point(b, a)]);
      assert.equal(done.filter((x) => x.status === 'fulfilled').length, 1, JSON.stringify(done));
      const lost = done.find((x) => x.status === 'rejected') as PromiseRejectedResult; assert.match(String((lost.reason as { code?: string }).code), /^(rule_group_is_smart|group_used_in_rule)$/);
    }
  });

  it('a circle that got into the tables all the same does not keep a refresh going for ever', async () => {
    const [a, b] = [await newGroup('סיבוב א'), await newGroup('סיבוב ב')];
    for (const [g, to] of [[a, b], [b, a]]) await own(`UPDATE groups SET rule = $2 WHERE id = $1`, [g, JSON.stringify({ match: 'any', conditions: [RECENT, { kind: 'group', op: 'in', groupId: to }] })]);
    assert.equal(await t.db.withTenant(shop.id, (tx) => refreshSmartGroup(tx, shop.id, a, clock.now())), 'refreshed');
    assert.deepEqual(await members(a), ['moshe@other.example', 'new@reader.example']);
  });

  it('an automation a rule asks about cannot be deleted, and cannot start on the group that asks about it', async () => {
    const make = async (name: string, trigger: object) => (await ok<{ automation: AutomationView }>('POST', '/api/automations', { name, trigger })).automation;
    const a = await make('ברוכים', { kind: 'subscribed' });
    const g = await newGroup('מי שסיים');
    assert.equal((await save(g, { match: 'any', conditions: [set('all', RECENT), set('all', { kind: 'automation', op: 'finished', automationId: a.id })] })).status, 200);
    const no = await call<Refusal>('DELETE', `/api/automations/${a.id}`); assert.deepEqual([no.status, no.body.error, no.body.groups], [409, 'automation_in_rule', ['מי שסיים']]);
    const step = { subject: 'שלום', delayMinutes: 0, bodyText: '', design: { blocks: [{ type: 'text', text: 'שלום' }] } };
    const turnOn = async (id: string) => {
      const { reviewDigest } = (await ok<{ automation: AutomationView }>('POST', `/api/automations/${id}/steps`, step)).automation;
      return (await call<{ ok: boolean; reason?: string; problems?: { code: string; through?: string[] }[] }>('POST', `/api/automations/${id}/activate`, { reviewDigest })).body;
    };
    const next = await make('המשך', { kind: 'joined_group', groupId: g }); assert.equal((await turnOn(next.id)).ok, true, 'one after another is not a circle');
    await ok('PATCH', `/api/automations/${a.id}`, { trigger: { kind: 'joined_group', groupId: g } });
    const back = await turnOn(a.id); assert.equal(back.reason, 'flow_refused', JSON.stringify(back)); assert.deepEqual(back.problems!.map((p) => [p.code, p.through]), [['loop', []]]);
    await ok('PATCH', `/api/automations/${a.id}`, { trigger: { kind: 'subscribed' } });
    assert.equal((await save(g, all(RECENT))).body.error, 'group_triggers_automation', 'fixed once an automation greets the group');
  });

  it('a field a condition asks about inside a set cannot be deleted', async () => {
    const f = (await ok<{ id: string }>('POST', '/api/subscriber-fields', { name: 'עיר', kind: 'text' })).id;
    const g = await newGroup('עיר');
    assert.equal((await save(g, { match: 'all', conditions: [set('all', RECENT), set('any', { kind: 'field', op: 'any_of', fieldId: f, value: ['צפת', 'חיפה'] })] })).status, 200);
    assert.equal((await call('DELETE', `/api/subscriber-fields/${f}`)).status, 409);
    assert.equal((await save(g, all({ kind: 'field', op: 'range', fieldId: f, value: ['1', '2'] }))).body.field, 'conditions.0', 'not a question for this kind of field');
  });

  it('the names a rule is said with: what is gone keeps its name and is marked, and another account\'s is not there', async () => {
    const plain = await newGroup('בארכיון'), smart = await newGroup('עוקבת');
    assert.equal((await save(smart, all({ kind: 'group', op: 'in', groupId: plain }))).status, 200);
    const uses = await ok<{ digest: string }>('GET', `/api/groups/${plain}/uses`);
    await ok('POST', `/api/groups/${plain}/archive`, { usesDigest: uses.digest });
    const unused = await newGroup('סתם'); await ok('POST', `/api/groups/${unused}/archive`, { usesDigest: (await ok<{ digest: string }>('GET', `/api/groups/${unused}/uses`)).digest });
    const o = await ok<RuleOptions>('GET', '/api/group-rules/options');
    assert.deepEqual(o.groups.find((x) => x.id === plain), { id: plain, name: 'בארכיון', gone: true, smart: false });
    assert.equal(o.groups.some((x) => x.id === unused), false); assert.equal(o.groups.find((x) => x.id === smart)!.smart, true);
    const editor = await signInEditor(t, shop);
    assert.equal((await api(t, editor, 'GET', '/api/group-rules/options')).status, 200);
    assert.equal((await api(t, editor, 'POST', '/api/group-rules/preview', { rule: all(RECENT), sample: true })).status, 403);
  });

  it('a list filter takes the same conditions, flat', async () => {
    const list = async (conditions: object[]) => call<{ rows: { email: string }[] } & Refusal>('GET', `/api/subscribers?conditions=${encodeURIComponent(JSON.stringify(conditions))}`);
    const r = await list([at('other.example')]);
    assert.equal(r.status, 200); assert.deepEqual(r.body.rows.map((x) => x.email), ['moshe@other.example']);
    assert.equal((await list([set('all', RECENT)])).status, 400);
  });
});
