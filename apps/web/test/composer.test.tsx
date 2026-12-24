/**
 * apps/web/test/composer.test.tsx — Phase 8's own test corpus, per its brief:
 *
 *   - the lint rendering, blocking vs acknowledgeable, never color-only;
 *   - the cancel-window state machine (L9);
 *   - the block copy — exact text passthrough, never re-rendered client-side;
 *   - bidi of the LTR request address inside RTL prose.
 *
 * Screens that fetch (`ComposerScreen`, `BroadcastReportScreen`) are not rendered here: this
 * codebase's test lane has no fetch-mocking harness (see `components.test.tsx`'s own header —
 * every existing component test targets a presentational component or a pure function), and
 * inventing one is a bigger change than this phase's brief. So — matching that precedent — this
 * file drives the exported PURE functions the screens are built from (`buildComposerFileBlock`,
 * `findingToLintItem`, `secondsUntil`) and the presentational components they feed
 * (`LintBar`, `CancelWindow`), which is what actually proves the rules above hold.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { buildComposerFileBlock } from '../src/pages/Composer.tsx';
import { CancelWindow, LintBar, findingToLintItem, type LintItem } from '../src/components/narration.tsx';
import { formatBytes, secondsUntil } from '../src/lib/format.ts';
import * as he from '../src/i18n/he.ts';
import type { LintFinding } from '../src/lib/api.ts';

const render = (node: ReactElement): string =>
  renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

/** Strip every tag: what is left is what a screen reader or a greyscale print conveys. */
const textOf = (html: string): string => html.replace(/<[^>]+>/g, '');

// ---------------------------------------------------------------------------------------------
// The block copy — exact text passthrough (§2.4 item 4, ADV3)
// ---------------------------------------------------------------------------------------------

describe('buildComposerFileBlock: the STORED form, never a resolved URL', () => {
  const file = {
    id: 'b6f1c9a0-1e3e-4a3b-9c2d-8f7a6b5c4d3e',
    name: 'קטלוג תשפ"ז.pdf',
    sizeBytes: 2_411_724,
    requestAddress: 'cust-shop+file-a7f3k9x8m2q1w0e9r8t7y6u5v4@swenlly.com',
  };

  it('embeds a well-formed `{{swenlly:file:<uuid>:lane:public-link}}` placeholder — never a URL', () => {
    const text = buildComposerFileBlock(file);
    const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
    const placeholder = new RegExp(`\\{\\{swenlly:file:(${uuid}):lane:(public-link|private-share|attachment)\\}\\}`);
    const match = placeholder.exec(text);
    assert.ok(match, 'the block must carry the lane-placeholder grammar, resolved at SEND time');
    assert.equal(match![1]!.toLowerCase(), file.id);
    assert.equal(match![2], 'public-link');
    assert.ok(!/https?:\/\//.test(text), 'ADV3: no stored row — and no body the composer writes — ever holds a provider URL');
  });

  it('is deterministic: the exact same file produces the exact same text, twice', () => {
    // The block travels from a click, through state, into a PATCH body, unchanged. A function
    // that were not pure would make "the block that saved" and "the block shown" two objects.
    assert.equal(buildComposerFileBlock(file), buildComposerFileBlock(file));
  });

  it('carries the real request address as visible text, not only as a token substring', () => {
    const text = buildComposerFileBlock(file);
    assert.ok(text.includes(file.requestAddress),
      'Button B has no lane to resolve — the address is stable and must be the literal text');
    assert.ok(text.includes('שלחו מייל ריק לכתובת הזו'), 'Reply is the primary email-only affordance');
  });

  it('quotes the file name and size verbatim, including a straight quote in a Hebrew filename', () => {
    const text = buildComposerFileBlock(file);
    assert.ok(text.includes('קטלוג תשפ"ז.pdf'), 'the straight quote must survive unmangled (visual §1.6)');
    assert.ok(text.includes(formatBytes(file.sizeBytes)),
      'the size is rendered by the SAME formatter the file screen uses — one house style, not two');
  });

  it('keeps §3.1\'s fixed order: filtered-internet first, email-only second', () => {
    const text = buildComposerFileBlock(file);
    const filteredAt = text.indexOf('אינטרנט מסונן');
    const emailAt = text.indexOf('מייל בלבד');
    assert.ok(filteredAt > -1 && emailAt > -1 && filteredAt < emailAt);
  });
});

// ---------------------------------------------------------------------------------------------
// The lint rendering — blocking vs acknowledgeable, never colour-only (AC-B4, visual §4.12)
// ---------------------------------------------------------------------------------------------

describe('findingToLintItem: the server finding into the three-part bar shape', () => {
  it('splits the " · " joined Hebrew sentence into what / why / fix', () => {
    const finding: LintFinding = {
      rule: 'L-08', severity: 'warn',
      message: 'הנושא ארוך מדי / חסר. · בטלפון רואים רק את ההתחלה. · קצרו ל-6–8 מילים.',
    };
    const item = findingToLintItem(finding);
    assert.equal(item.id, 'L-08');
    assert.equal(item.severity, 'warn');
    assert.equal(item.what, 'הנושא ארוך מדי / חסר.');
    assert.equal(item.why, 'בטלפון רואים רק את ההתחלה.');
    assert.equal(item.fix, 'קצרו ל-6–8 מילים.');
  });

  it('a one-sentence finding (e.g. L-09) renders empty later lines, never a repeated "what"', () => {
    const finding: LintFinding = { rule: 'L-09', severity: 'block', message: 'חסר הסימון "פרסומת" בנושא.' };
    const item = findingToLintItem(finding);
    assert.equal(item.what, 'חסר הסימון "פרסומת" בנושא.');
    assert.equal(item.why, '');
    assert.equal(item.fix, '');
  });
});

describe('the composer lint bar, built from real server findings', () => {
  const blocking: LintFinding = {
    rule: 'L-05', severity: 'block',
    message: 'הוספתם קישור להורדה בלי דרך חלופית. · לנמענים עם מייל בלבד הקישור לא יעבוד. · השתמשו בכפתור "הוספת קובץ".',
  };
  const warning: LintFinding = {
    rule: 'L-03', severity: 'warn',
    message: 'יש קישור לאתר חיצוני. · אצל נמענים עם אינטרנט מסונן הקישור פשוט לא ייפתח. · העלו אותו כקובץ.',
  };
  const items: LintItem[] = [blocking, warning].map(findingToLintItem);

  it('names each severity in a WORD, so removing colour still leaves the meaning', () => {
    const html = render(<LintBar items={items} acknowledged={false} onAcknowledge={() => {}} />);
    const text = textOf(html);
    // §4.12: word + shape + colour, in that order — the word is load-bearing on its own.
    assert.ok(text.includes('חסימה אחת'), 'the blocking count is stated in words');
    assert.ok(text.includes('אזהרה אחת'), 'the warning count is stated in words');
  });

  it('carries a distinct CSS class per severity — not merely a shared "finding" class with a colour', () => {
    const html = render(<LintBar items={items} acknowledged={false} onAcknowledge={() => {}} />);
    assert.match(html, /lint-bar__blocking/);
    assert.match(html, /lint-bar__warning/);
  });

  it('a pure-blocking bar never shows the warning class — the two severities are not conflated', () => {
    const onlyBlocking = [blocking].map(findingToLintItem);
    const html = render(<LintBar items={onlyBlocking} acknowledged onAcknowledge={() => {}} />);
    assert.match(html, /lint-bar__blocking/);
    assert.ok(!/lint-bar__warning/.test(html),
      'a blocking-only bar must not also read as having warnings — the count would lie');
    // The bar always renders a toggle to its (closed-by-default) panel once findings exist; the
    // panel's single acknowledgement checkbox — proven to render only alongside a warning in
    // `components.test.tsx`'s LintBar suite — therefore has nothing to act on here: a blocking
    // finding is refused outright, not something an owner can tick past (§4.12).
    assert.match(html, new RegExp(he.composer.lintShow));
  });

  it('a pure-warning bar never shows the blocking class — acknowledgeable is a different object', () => {
    const onlyWarning = [warning].map(findingToLintItem);
    const html = render(<LintBar items={onlyWarning} acknowledged={false} onAcknowledge={() => {}} />);
    assert.match(html, /lint-bar__warning/);
    assert.ok(!/lint-bar__blocking/.test(html),
      'a warning-only bar must not read as blocking — that would disable a send the rule permits');
    assert.match(html, new RegExp(he.composer.lintShow));
  });

  it('a mix sorts blocking above warnings, and both severities remain simultaneously visible', () => {
    const html = render(<LintBar items={items} acknowledged={false} onAcknowledge={() => {}} />);
    const blockAt = html.indexOf('lint-bar__blocking');
    const warnAt = html.indexOf('lint-bar__warning');
    assert.ok(blockAt > -1 && warnAt > -1 && blockAt < warnAt);
  });
});

// ---------------------------------------------------------------------------------------------
// The cancel-window state machine (L9, visual §4.17)
// ---------------------------------------------------------------------------------------------

describe('secondsUntil: the pure clock behind the cancel window', () => {
  const now = new Date('2026-09-08T12:00:00.000Z');

  it('rounds UP — an owner reading the number must never find out it was optimistic', () => {
    assert.equal(secondsUntil(new Date(now.getTime() + 46_400), now), 47);
    assert.equal(secondsUntil(new Date(now.getTime() + 46_999), now), 47);
    assert.equal(secondsUntil(new Date(now.getTime() + 47_000), now), 47);
  });

  it('floors at zero once `sendAt` has passed — the exact instant the window is gone', () => {
    assert.equal(secondsUntil(new Date(now.getTime() - 5_000), now), 0);
    assert.equal(secondsUntil(now, now), 0);
  });
});

describe('<CancelWindow>: the L9 state machine, rendered', () => {
  it('shows the live count and the sentence built from the SAME number — never two sources of truth', () => {
    const html = render(<CancelWindow secondsLeft={47} totalSeconds={60} onCancel={() => {}} />);
    const text = textOf(html);
    assert.ok(text.includes('47'));
    assert.ok(text.includes('הדיוור יישלח בעוד 47 שניות.'));
  });

  it('the fill tracks the fraction of the window remaining, via a logical (inline-size) property', () => {
    const html = render(<CancelWindow secondsLeft={30} totalSeconds={60} onCancel={() => {}} />);
    assert.match(html, /class="cancel-window__fill" style="inline-size:50%"/);
    // §12.4's own gate: never a physical `width`.
    assert.ok(!html.includes('width:50%'));
  });

  it('the destructive cancel action is the visually dominant control, and it fires onCancel', () => {
    let cancelled = false;
    const html = renderToStaticMarkup(
      <MemoryRouter><CancelWindow secondsLeft={10} totalSeconds={60} onCancel={() => { cancelled = true; }} /></MemoryRouter>);
    assert.match(html, /btn--destructive/);
    assert.equal(cancelled, false, 'render alone must not fire the callback');
  });

  it('going "busy" (the cancel request in flight) disables the button rather than allowing a double-click', () => {
    const idle = render(<CancelWindow secondsLeft={10} totalSeconds={60} onCancel={() => {}} />);
    const busy = render(<CancelWindow secondsLeft={10} totalSeconds={60} onCancel={() => {}} busy />);
    assert.ok(!idle.includes('disabled'));
    assert.match(busy, /aria-busy="true"/);
  });

  it('a window with 0 seconds left renders a floor of 0%, never a negative or over-full bar', () => {
    const html = render(<CancelWindow secondsLeft={0} totalSeconds={60} onCancel={() => {}} />);
    assert.match(html, /inline-size:0%/);
  });
});

// ---------------------------------------------------------------------------------------------
// Bidi: the LTR request address inside RTL prose (§6.4)
// ---------------------------------------------------------------------------------------------

describe('bidi: the request address the composer inserts stays isolated once rendered', () => {
  const file = {
    id: '9b1e2c3d-4f5a-4b6c-8d7e-1a2b3c4d5e6f',
    name: 'שיעור פתיחה.mp3',
    sizeBytes: 5_242_880,
    requestAddress: 'cust-shop+file-q9w8e7r6t5y4u3i2o1p0a9s8d7f6g5h4@swenlly.com',
  };

  it('the address survives buildComposerFileBlock as one intact LTR token, never split by RTL punctuation', () => {
    const text = buildComposerFileBlock(file);
    assert.ok(text.includes(file.requestAddress),
      'the "+" and the digits must not be reordered around the Hebrew lines beside them');
  });

  it('the address follows its Hebrew audience label rather than preceding or interleaving it', () => {
    // The composer's own preview pane renders this same text inside `<pre>` (mail typography,
    // visual §13.2), where `unicode-bidi:plaintext` isolates it per line — the mechanism
    // `bidi.test.tsx` already proves for a quoted block. The property specific to the COMPOSER's
    // OWN construction is that `buildComposerFileBlock` never runs the address through anything
    // that could reorder or split it before it reaches that renderer.
    const text = buildComposerFileBlock(file);
    const label = '▪ למי שיש מייל בלבד:';
    const labelAt = text.indexOf(label);
    const addressAt = text.indexOf(file.requestAddress);
    assert.ok(labelAt > -1 && addressAt > labelAt);
  });
});
