/**
 * apps/web/test/ft2-assistant.pure.test.ts — the pure parts of the assistant UX: the log merge order,
 * the terminal-code map (every code the API can write has a row), the outcome line, draft safety,
 * the code-point count, and the drift guards against the API's fixed strings.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ASSISTANT_ERROR_CODES } from '../../api/src/domain/assistant/errors.ts';
import { CONVERSATION_RESTARTED_REPLY } from '../../api/src/domain/assistant/prompt/fixedReplies.ts';
import {
  mergeLog, terminalState, outcomeLine, looksPersonal, retryAfterText, unansweredText, cardKey, type LogItem,
} from '../src/lib/assistantLog.ts';
import { codePoints, messageMax, ASSISTANT_MESSAGE_MAX } from '../src/lib/assistantApi.ts';
import { a } from '../src/i18n/heAssistant.ts';

describe('the terminal-code map', () => {
  it('every code the API can write has a defined state (none falls through to nothing)', () => {
    for (const code of ASSISTANT_ERROR_CODES) {
      const t = terminalState('failed', code);
      assert.ok(t.kind, code);
    }
  });
  it('maps the codes with their own behaviour', () => {
    assert.equal(terminalState('failed', 'egress_blocked').kind, 'restart');
    assert.equal(terminalState('failed', 'refused').kind, 'refused');
    assert.equal(terminalState('failed', 'context_too_long').kind, 'long');
    assert.equal(terminalState('failed', 'disabled').kind, 'killed');
    assert.equal(terminalState('failed', 'owner_off').kind, 'killed');
    assert.equal(terminalState('failed', 'provider_unavailable').kind, 'providerDown');
    assert.deepEqual(terminalState('failed', 'cost_cap_platform'), { kind: 'cap', cap: 'platform' });
    assert.equal(terminalState('cancelled', null).kind, 'stopped');
    assert.equal(terminalState('completed', null).kind, 'ok');
    assert.equal(terminalState('failed', 'a_code_from_the_future').kind, 'error');
  });
});

describe('the stored log order', () => {
  it('renders in seq order with no client reordering, whatever order the rows arrive in', () => {
    const items = mergeLog([], [
      { seq: 3, role: 'assistant', text: 'reply' }, { seq: 1, role: 'owner', text: '', diverted: true, removedLines: 2 }, { seq: 2, role: 'card', kind: 'import_review', id: 'b' },
    ] as never, []);
    assert.deepEqual(items.map((i) => i.type), ['withheld', 'card', 'assistant']);
  });
  it('a local row sits after the stored rows it was added after, and before later ones', () => {
    const local = { item: { id: 'l1', type: 'row', row: { tone: 'plain', text: 'x' } } as LogItem, anchor: 2, order: 1 };
    const items = mergeLog([], [{ seq: 1, role: 'owner', text: 'a' }, { seq: 2, role: 'assistant', text: 'b' }, { seq: 3, role: 'owner', text: 'c' }] as never, [local]);
    assert.deepEqual(items.map((i) => i.type), ['owner', 'assistant', 'row', 'owner']);
  });
  it('a withheld row never carries text', () => {
    const [w] = mergeLog([], [{ seq: 1, role: 'owner', text: 'moshe@example.com', diverted: true, removedLines: 1 }] as never, []);
    assert.equal(JSON.stringify(w).includes('moshe'), false);
  });
  it('app-added lines do not hide an unanswered owner message', () => {
    const items: LogItem[] = [
      { id: 's1', type: 'owner', text: 'q' }, { id: 'l1', type: 'assistant', text: 'welcome', app: true }, { id: 'l2', type: 'card', kind: 'step_link', refId: null, step: 'template' },
    ];
    assert.equal(unansweredText(items), 'q');
    assert.equal(unansweredText([...items, { id: 's9', type: 'assistant', text: 'a' }]), null);
  });
  it('a card key is kind plus ref', () => {
    assert.equal(cardKey('import_review', 'b1'), 'import_review:b1');
    assert.equal(cardKey('handoff_settings', null), 'handoff_settings:');
  });
});

describe('the outcome line', () => {
  it('says nothing was prepared when there are no effects', () => assert.equal(outcomeLine([]), a.outcome.nothing));
  it('names what was prepared, never "nothing was done" when something was', () => {
    const s = outcomeLine([{ effect: 'group_created' }, { effect: 'template_created' }]);
    assert.match(s, /קבוצה/); assert.match(s, /תבנית/);
    assert.ok(!s.includes(a.outcome.nothing));
  });
});

describe('draft safety and counting', () => {
  it('looksPersonal catches addresses and long numbers, not ordinary prose', () => {
    assert.ok(looksPersonal('a@b.co')); assert.ok(looksPersonal('050-123-4567')); assert.ok(looksPersonal('0501234567'));
    assert.ok(!looksPersonal('שלום, אני רוצה להוסיף נרשמים')); assert.ok(!looksPersonal('3 קבוצות'));
  });
  it('counts code points, not UTF-16 units', () => {
    assert.equal(codePoints('😀😀'), 2); assert.equal('😀😀'.length, 4); assert.equal(codePoints('אבג'), 3);
  });
  it('the limit comes from /config, else 2000', () => {
    assert.equal(messageMax(null), ASSISTANT_MESSAGE_MAX);
    assert.equal(messageMax({ messageMaxChars: 500 }), 500);
    assert.equal(messageMax({ messageMaxChars: null }), ASSISTANT_MESSAGE_MAX);
  });
  it('retry-after text: under a minute, then whole minutes rounded up', () => {
    assert.equal(retryAfterText(30), a.err.underMinute);
    assert.equal(retryAfterText(61), 'שתי דקות');
  });
});

describe('drift guards against the API', () => {
  it('the restarted-conversation line is the API constant, byte for byte', () => assert.equal(a.restarted.line, CONVERSATION_RESTARTED_REPLY));
});
