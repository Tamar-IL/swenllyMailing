/**
 * apps/web/test/ft2-phase6-qa.pure.test.ts — FT-2 Phase 6 (QA 88) regression tests found by the real-stack browser run
 * (apps/web/test/e2e/ft2-phase6-realstack.e2e.mjs). Each one states a rule the Phase 5 DOM tests did not.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { freezeLog, mergeLog, type LogItem } from '../src/lib/assistantLog.ts';
import type { ConversationMessage } from '../src/lib/assistantApi.ts';
import { checkReplyText } from '../../api/src/domain/assistant/prompt/evalHooks.ts';
import { a } from '../src/i18n/heAssistant.ts';

const msgs = (...t: string[]): ConversationMessage[] => t.flatMap((text, i) => [
  { seq: 2 * i + 1, role: 'owner', text }, { seq: 2 * i + 2, role: 'assistant', text: `re: ${text}` },
] as ConversationMessage[]);

describe('QA 88 D-2: the log keeps one React key per row, also after an egress restart', () => {
  // After `egress_blocked` the app freezes the old log on screen (rows keyed `s<seq>`) and the NEW conversation's rows restart at seq 1.
  it('a stored row of the new conversation never has the key of a frozen row of the old one', () => {
    const frozen: LogItem[] = freezeLog(mergeLog([], msgs('שלום', 'ועכשיו?'), []), 1);
    const merged = mergeLog(frozen, msgs('נתחיל מחדש'), []);
    const ids = merged.map((i) => i.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(',')}`);
  });

  it('a second restart keeps the two frozen generations apart too', () => {
    const g1 = freezeLog(mergeLog([], msgs('א', 'ב'), []), 1);
    const g2 = freezeLog(mergeLog(g1, msgs('ג', 'ד'), []), 2);
    const ids = mergeLog(g2, msgs('ה'), []).map((i) => i.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(',')}`);
  });

  it('the control: with no frozen log the ids are unique (the rule is about the restart only)', () => {
    const ids = mergeLog([], msgs('א', 'ב', 'ג'), []).map((i) => i.id);
    assert.equal(new Set(ids).size, ids.length);
  });
});

describe('QA 88 AI-0 (UI half): no string the APP shows in the assistant\'s voice asks the owner to type a recipient\'s personal data', () => {
  const strings = (v: unknown, out: string[] = []): string[] => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
    else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
    return out;
  };
  const RULES = ['asks_for_recipient_data', 'contains_email_address', 'contains_phone_or_id_digits'];
  it('every string of heAssistant.ts passes the three recipient-data tripwires the model\'s replies are held to', () => {
    const all = strings(a);
    assert.ok(all.length > 150, `only ${all.length} strings walked`);
    const bad = all.flatMap((t) => checkReplyText(t).filter((v) => RULES.includes(v)).map((v) => `${v}: ${t}`));
    assert.deepEqual(bad, []);
  });
  it('negative control: the same check does flag a request for addresses, a typed address and a phone number', () => {
    assert.ok(checkReplyText('תנו לי את הכתובות של הלקוחות').includes('asks_for_recipient_data'));
    assert.ok(checkReplyText('כתבו dudu@example.com').includes('contains_email_address'));
    assert.ok(checkReplyText('התקשרו 052-1234567').includes('contains_phone_or_id_digits'));
  });
});
