/** apps/web/test/rules.pure.test.ts — a rule between the server, the builder and the sentence that says it, for every kind of condition. */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadWords } from '../src/i18n/index.ts';
import { KIND_GROUPS, copySet, draftFromRule, emptyRule, includesUnknown, newCondition, newSet, refusedCondition, sayRule, toCondition, toRule, type Names } from '../src/lib/rules.ts';
import type { GroupRule, RuleCondition } from '../src/lib/api.ts';
import { fieldCondition } from '../src/lib/people.ts';
import { changeOp, isComplete } from '../src/components/people/FieldCondition.tsx';

const all = (...conditions: RuleCondition[]): GroupRule => ({ match: 'all', conditions });
const names: Names = {
  options: {
    groups: [{ id: 'g1', name: 'צפון', gone: false, smart: false }, { id: 'g2', name: 'ישנה', gone: true, smart: false }], broadcasts: [{ id: 'b1', name: 'חורף', gone: false }], files: [{ id: 'f1', name: 'לוח.pdf', gone: false }],
    forms: [{ id: 'm1', name: 'דף הבית', gone: false }], automations: [{ id: 'a1', name: 'ברוכים', gone: false }], imports: [{ id: 'i1', name: 'list.csv', at: '2026-10-01T10:00:00Z', people: 40, gone: false }], topics: [{ id: 'g1', name: 'שיעורים', gone: false }], pause: true,
  },
  fields: [{ id: 'c1', name: 'עיר', kind: 'text', values: 3, createdAt: '' }, { id: 'n1', name: 'ילדים', kind: 'number', values: 3, createdAt: '' }, { id: 'd1', name: 'יום הולדת', kind: 'date', values: 3, createdAt: '' }],
};
/** Every kind and op, as the server keeps them. */
const EVERY: RuleCondition[] = [
  ...(['within', 'before', 'ago'] as const).map((op) => ({ kind: 'joined' as const, op, days: 30 })), { kind: 'joined', op: 'between', from: '2026-01-01', to: '2026-02-28' }, { kind: 'joined', op: 'between', from: null, to: '2026-02-28' }, { kind: 'joined', op: 'between', from: '2026-01-01', to: null },
  { kind: 'group', op: 'in', groupId: 'g1' }, { kind: 'group', op: 'not_in', groupId: 'g2' }, ...(['any', 'all', 'none'] as const).map((op) => ({ kind: 'groups' as const, op, groupIds: ['g1', 'g2'] })),
  { kind: 'broadcast', op: 'received', broadcastId: 'b1' }, { kind: 'broadcast', op: 'not_received', broadcastId: 'b9' },
  ...(['within', 'not_within'] as const).flatMap((op) => [{ kind: 'mailed' as const, op, days: 1 }, { kind: 'wrote' as const, op, days: 2 }]),
  ...(['mail_count', 'file_count', 'bounce_count'] as const).flatMap((kind) => [{ kind, op: 'at_least' as const, count: 1, days: null }, { kind, op: 'at_most' as const, count: 2, days: 30 }, { kind, op: 'exactly' as const, count: 0, days: 7 }]),
  ...(['inbound_email', 'web_form', 'import', 'file', 'hand', 'api'] as const).flatMap((value) => [{ kind: 'source' as const, op: 'is' as const, value }, { kind: 'source' as const, op: 'is_not' as const, value }]),
  { kind: 'import', op: 'from', batchId: 'i1' }, { kind: 'import', op: 'not_from', batchId: 'i9' }, { kind: 'form', op: 'joined', formId: 'm1' }, { kind: 'form', op: 'not_joined', formId: null },
  { kind: 'file', op: 'requested', fileId: 'f1' }, { kind: 'file', op: 'not_requested', fileId: null, days: 30 },
  ...(['started', 'not_started', 'inside', 'finished'] as const).map((op) => ({ kind: 'automation' as const, op, automationId: 'a1' })),
  ...['contains', 'not_contains', 'domain', 'not_domain'].map((op) => ({ kind: 'address' as const, op, value: 'gmail.com' })),
  ...['is', 'is_not', 'contains', 'not_contains', 'starts', 'not_starts'].map((op) => ({ kind: 'name' as const, op, value: 'דוד' })), { kind: 'name', op: 'empty' }, { kind: 'name', op: 'not_empty' },
  ...(['chosen', 'not_chosen', 'left_out'] as const).map((op) => ({ kind: 'topic' as const, op, groupId: 'g1' })), ...(['paused', 'not_paused', 'general_off', 'general_on'] as const).map((op) => ({ kind: 'choice' as const, op })), { kind: 'activity', op: 'silent', days: 180 },
  ...['is', 'is_not', 'contains', 'not_contains', 'starts', 'not_starts'].map((op) => ({ kind: 'field' as const, op, fieldId: 'c1', value: 'צפת' })), { kind: 'field', op: 'any_of', fieldId: 'c1', value: ['צפת', 'בני ברק'] }, { kind: 'field', op: 'none_of', fieldId: 'c1', value: ['צפת'] },
  ...['eq', 'ne', 'gt', 'lt'].map((op) => ({ kind: 'field' as const, op, fieldId: 'n1', value: '3' })), { kind: 'field', op: 'range', fieldId: 'n1', value: ['2', '5'] },
  ...['day_within', 'last_days', 'next_days', 'ago', 'month'].map((op) => ({ kind: 'field' as const, op, fieldId: 'd1', value: 7 })), { kind: 'field', op: 'day_on', fieldId: 'd1', value: '12-03' }, ...['on', 'before', 'after'].map((op) => ({ kind: 'field' as const, op, fieldId: 'd1', value: '1985-12-03' })),
  { kind: 'field', op: 'between', fieldId: 'd1', value: ['1980-01-01', '1985-12-03'] }, { kind: 'field', op: 'empty', fieldId: 'd1' }, { kind: 'field', op: 'not_empty', fieldId: 'd1' },
];
/** Dates come back as they are shown, day first; the server reads both. */
const asKept = (c: RuleCondition | null): RuleCondition => JSON.parse(JSON.stringify(c).replace(/"(\d{1,2})\.(\d{1,2})\.(\d{4})"/g, (_m, d: string, m: string, y: string) => `"${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}"`)) as RuleCondition;

describe('a rule in the builder', () => {
  after(() => loadWords('he'));

  it('every kind of condition survives the way into the form and out of it', () => {
    for (const c of EVERY) assert.deepEqual(asKept(toCondition(draftFromRule(all(c)).sets[0]!.conditions[0]!)), c);
    const covered = new Set(EVERY.map((c) => (c.kind === 'groups' ? 'group' : c.kind)));
    for (const kind of Object.values(KIND_GROUPS).flat()) { assert.ok(covered.has(kind), kind); assert.equal(newCondition(kind).kind, kind); }
  });

  it('one set is written plainly, several each as a set, and both come back', () => {
    const [a, b, c] = [EVERY[0]!, EVERY[6]!, EVERY[20]!];
    const flat: GroupRule = { match: 'any', conditions: [a, b] };
    const nested: GroupRule = { match: 'all', conditions: [{ kind: 'set', match: 'any', conditions: [a, b] }, { kind: 'set', match: 'all', conditions: [c] }] };
    for (const r of [flat, nested]) assert.deepEqual(toRule(draftFromRule(r)), r);
    const draft = draftFromRule(nested);
    assert.deepEqual(toRule({ ...draft, sets: [draft.sets[0]!] }), flat, 'back to one set, back to the plain rule');
    const twin = copySet(draft.sets[0]!); assert.notEqual(twin.conditions[0]!.key, draft.sets[0]!.conditions[0]!.key);
  });

  it('what is missing is not a rule', () => {
    const d = (kind: Parameters<typeof newCondition>[0], over: object) => toCondition({ ...newCondition(kind), ...over });
    assert.equal(d('joined', { op: 'between', from: '', to: '' }), null); assert.equal(d('joined', { op: 'between', from: 'מחר', to: '' }), null);
    assert.equal(d('address', { text: 'gmail' }), null); assert.ok(d('address', { text: '@gmail.com' })); assert.ok(d('address', { text: 'co.il' }));
    assert.equal(d('mail_count', { count: '0' }), null); assert.ok(d('mail_count', { op: 'exactly', count: '0' })); assert.equal(d('mail_count', { days: 'x' }), null);
    assert.equal(d('file', { days: '0' }), null); assert.ok(d('file', {})); assert.equal(d('group', {}), null); assert.equal(d('name', { text: ' ' }), null);
    assert.equal(isComplete({ fieldId: 'd1', op: 'between', value: '1.1.2020\n' }), false); assert.equal(isComplete({ fieldId: 'c1', op: 'any_of', value: '\n ' }), false);
    assert.deepEqual(fieldCondition({ fieldId: 'd1', op: 'day_on', value: '3.12' }), { kind: 'field', op: 'day_on', fieldId: 'd1', value: '12-03' });
    assert.equal(changeOp({ fieldId: 'c1', op: 'is', value: 'צפת' }, 'any_of').value, 'צפת'); assert.equal(changeOp({ fieldId: 'd1', op: 'month', value: '3' }, 'day_on').value, '');
    assert.ok(toRule(emptyRule()));
  });

  it('a refusal is put at the condition it names, in a flat rule and inside a set', () => {
    const draft = { match: 'any' as const, sets: [newSet([newCondition(), newCondition('file')]), newSet([newCondition('choice')])] };
    assert.equal(refusedCondition(draft, 'conditions.1.conditions.0'), draft.sets[1]!.conditions[0]!.key); assert.equal(refusedCondition(draft, 'conditions.1'), draft.sets[0]!.conditions[1]!.key);
    assert.equal(refusedCondition(draft, 'conditions.7'), null); assert.equal(refusedCondition(draft, undefined), null); assert.equal(refusedCondition(draft, 'match'), null);
  });

  it('says that a "no" includes whoever has nothing there', () => {
    assert.equal(includesUnknown({ ...newCondition('name'), op: 'not_contains' }), true); assert.equal(includesUnknown({ ...newCondition('name'), op: 'not_empty' }), false);
    assert.equal(includesUnknown({ ...newCondition('field'), field: { fieldId: 'c1', op: 'none_of', value: 'x' } }), true); assert.equal(includesUnknown(newCondition('group')), false);
  });

  it('the words say what is counted: a file that was sent, campaigns and automations only, messages and not tries', async () => {
    const say = (c: object) => sayRule(all(c as RuleCondition), names).replace(/^[^:]+: /, '');
    const asked = [{ kind: 'file', op: 'not_requested', fileId: null }, { kind: 'mailed', op: 'not_within', days: 30 }, { kind: 'mail_count', op: 'exactly', count: 0, days: null }, { kind: 'bounce_count', op: 'at_most', count: 0, days: null }, { kind: 'activity', op: 'silent', days: 90 }];
    assert.deepEqual(asked.map(say), ['לא קיבלו אף קובץ שביקשו.', 'לא נשלח אליהם דיוור או מייל של אוטומציה ב־30 הימים האחרונים.', 'לא נשלחה אליהם אף הודעה של דיוור או אוטומציה.', 'אף הודעה אליהם לא נדחתה זמנית.', 'הצטרפו לפני יותר מ־90 ימים ולא ביקשו קובץ ולא כתבו לכתובות שלנו ב־90 הימים האחרונים.']);
    await loadWords('en');
    assert.deepEqual(asked.map(say), ['received no file they asked for.', 'weren’t sent any campaign or automation email in the last 30 days.', 'weren’t sent any campaign or automation emails.', 'had no email temporarily refused.', 'joined more than 90 days ago and asked for no file and didn’t write to our addresses in the last 90 days.']);
    await loadWords('he');
  });

  it('an editor, who is not told a file\'s name, reads when the import was and how many it brought', () => {
    const { name: _name, ...unnamed } = names.options!.imports[0]!;
    const said = sayRule(all({ kind: 'import', op: 'from', batchId: 'i1' }), { ...names, options: { ...names.options!, imports: [unnamed] } });
    assert.match(said, /נוספו בייבוא "[\d/]+ · 40 אנשים"/);
    assert.match(sayRule(all({ kind: 'import', op: 'from', batchId: 'i1' }), { ...names, options: { ...names.options!, imports: [{ ...unnamed, name: null }] } }), /"רשימה שהודבקה · /);
  });

  it('a rule is a sentence, in Hebrew and in English, with nothing left out', async () => {
    const nested: GroupRule = { match: 'any', conditions: [{ kind: 'set', match: 'all', conditions: [EVERY[0]!, { kind: 'file', op: 'requested', fileId: 'f1' }] }, { kind: 'set', match: 'any', conditions: [{ kind: 'group', op: 'in', groupId: 'g2' }] }] };
    assert.equal(sayRule(nested, names), 'מי ייכנס לקבוצה: (הצטרפו ב־30 הימים האחרונים, וגם קיבלו את הקובץ "לוח.pdf" לפי בקשתם) או (שייכים לקבוצה "ישנה" (כבר לא בשימוש)).');
    for (const lang of ['he', 'en'] as const) {
      await loadWords(lang);
      const said = EVERY.map((c) => sayRule(all(c), names));
      for (const [i, x] of said.entries()) {
        assert.doesNotMatch(x, /undefined|null|NaN|\[object|…/, JSON.stringify(EVERY[i])); if (lang === 'en') assert.doesNotMatch(x.replace(/[“][^”]*[”]|צפת|בני ברק|עיר|ילדים|יום הולדת/g, ''), /[֐-׿]/, x);
      }
      assert.deepEqual(said.filter((x, i) => said.indexOf(x) !== i), [], 'two different conditions never read the same');
    }
    assert.equal(sayRule(nested, names), 'Who is in the group: (joined in the last 30 days, and received the file “לוח.pdf” at their request) or (are in the group “ישנה” (no longer in use)).');
  });
});
