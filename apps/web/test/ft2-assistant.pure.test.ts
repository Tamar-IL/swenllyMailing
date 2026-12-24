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
    assert.equal(terminalState('failed', 'context_too_long').kind, 'restart', 'the server archived the conversation: the screen restarts like egress, it never refetches');
    assert.equal(terminalState('failed', 'history_rejected').kind, 'restart', 'the server archived the conversation (critic 98 S-4): restart, never a retry loop');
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

// ---- QA 86 regressions ----
import { readFileSync } from 'node:fs';

const luminance = (hex: string): number => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const contrast = (a1: string, b1: string): number => {
  const [hi, lo] = [luminance(a1), luminance(b1)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe('QA 86 A1: the dark accent hover token', () => {
  const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
  it('every dark --c-accent-hover is at least 4.5:1 against white button text', () => {
    const dark = [...css.matchAll(/--c-accent-hover:(#[0-9A-Fa-f]{6})/g)].map((m) => m[1]!).slice(1);
    assert.equal(dark.length, 2);
    for (const hex of dark) assert.ok(contrast('#FFFFFF', hex) >= 4.5, `${hex} = ${contrast('#FFFFFF', hex).toFixed(2)}`);
  });
  it('the light-mode hover token is unchanged', () => assert.match(css, /--c-accent-hover:#0B3A63;/));
});

import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { FileName } from '../src/lib/bidi.tsx';

describe('QA 86 R2: file names', () => {
  it('a Hebrew name with a Latin extension: name and extension are separate isolates', () => {
    const html = renderToStaticMarkup(React.createElement(FileName, { name: 'רשימת לקוחות 2026.xlsx' }));
    assert.match(html, /<bdi dir="auto">רשימת לקוחות 2026<\/bdi><bdi dir="ltr">\.xlsx<\/bdi>/);
  });
  it('a name with no extension is one isolate', () => {
    assert.match(renderToStaticMarkup(React.createElement(FileName, { name: 'רשימה' })), /^<span><bdi dir="auto">רשימה<\/bdi><\/span>$/);
  });
});

describe('QA 86 M1/T1: stylesheet guards (geometry itself is re-verified in the browser harness)', () => {
  const app = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');
  it('the header is one row of a fixed height at every width, and its address leaves before it can crowd', () => {
    const account = readFileSync(new URL('../src/styles/account.css', import.meta.url), 'utf8');
    assert.match(account, /\.app-header\{[^}]*block-size:60px[^}]*\}/);
    assert.ok(!/\.app-header[^{]*\{[^}]*flex-wrap/.test(account + app), 'nothing in the header may wrap to a second row');
    assert.match(account, /@media \(max-width:1180px\)\{[^}]*\.app-header__address\{ display:none/);
  });
  it('the pill and sheet are bounded to the viewport and the assistant targets are 44px', () => {
    const as = readFileSync(new URL('../src/styles/assistant.css', import.meta.url), 'utf8');
    assert.match(as, /\.assistant-pill\{ max-inline-size:calc\(100% - 2 \* var\(--assistant-inset\)\)/);
    assert.match(as, /\.modal__footer \.btn[^}]*min-block-size:44px/);
  });
});

describe('QA 87: R-N1 and T1b stylesheet guards (320px geometry was measured in Chromium: scrollWidth equals clientWidth on /)', () => {
  const app = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');
  it('Home grid items and the bottom-nav items may shrink below their content', () => {
    assert.match(app, /\.home-columns > \*\{ min-inline-size:0; \}/);
    assert.match(app, /\.app-nav li\{ flex:1; min-inline-size:0; \}/);
  });
  it('the privacy note close button is a 44px target', () => {
    const as = readFileSync(new URL('../src/styles/assistant.css', import.meta.url), 'utf8');
    assert.match(as, /\.assistant-privacy \.btn[^{]*\{ min-block-size:44px/);
  });
});
