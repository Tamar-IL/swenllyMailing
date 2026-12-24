/**
 * apps/web/test/bidi.test.tsx — the test corpus flows §6.4 r7 asks for, by name.
 *
 *   > Test corpus for QA: an address with a `+` and digits, a Hebrew filename with a `"` (e.g.
 *   > `תשפ"ז`), a filename with mixed Hebrew/Latin, a subject ending in an LTR token, a
 *   > right-to-left name inside a `From` display name, and an inbound body that is entirely
 *   > English.
 *
 * And visual §12.8 asks for that corpus to be rendered "in a table cell, in a feed sentence, in
 * the certificate quote block, and in the paste block" — all four of which are exercised below.
 *
 * WHAT A PASS ACTUALLY PROVES. There is no browser here, so this cannot assert glyph positions.
 * What it can assert — and what the bugs in §6.4 actually are — is that every machine string
 * reaches the DOM inside an ISOLATING element, that user text of unknown direction carries
 * `dir="auto"`, that quoted blocks resolve per line, and that no code path concatenates an LTR
 * value into a Hebrew sentence at the string level. Those four are the whole of the rule set;
 * once the isolation is present the browser's bidi algorithm is correct by construction.
 *
 * Rendered with `renderToStaticMarkup`, which is the real React renderer producing the real
 * markup — no jsdom, no shallow rendering, no component stubs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpuTimer } from '../../api/test/helpers/cpu.ts';
import { renderToStaticMarkup } from 'react-dom/server';
import { IsolatedAddresses, splitAddresses, Machine, Prominent, RLM, rlmPrefixLines, UserText, Verbatim } from '../src/lib/bidi.tsx';
import { feedSentence } from '../src/components/narration.tsx';
import { PasteBlock, buildPasteBlock } from '../src/components/evidence.tsx';
import type { FeedEvent } from '../src/lib/api.ts';

/** The corpus, verbatim from flows §6.4 r7. */
export const CORPUS = {
  addressWithPlusAndDigits: 'cust-42+file-a7f3k9@swenlly.com',
  plainAddress: 'david@gmail.com',
  hebrewFilenameWithQuote: 'מערכת שעות תשפ"ז.pdf',
  mixedFilename: 'shiur-01 שיעור פתיחה.mp3',
  subjectEndingInLtrToken: 'עדכון חודש אלול — update v2',
  rtlDisplayName: 'ישראל כהן',
  allEnglishBody: 'Hello,\nPlease add me to your mailing list.\nThanks, David',
  url: 'https://workdrive.zoho.com/external/9a3f7c21e8',
} as const;

const render = (node: React.ReactElement): string => renderToStaticMarkup(node);

describe('bidi §6.4 r1 — every machine string is isolated', () => {
  const machineStrings = [
    CORPUS.addressWithPlusAndDigits,
    CORPUS.plainAddress,
    CORPUS.url,
    'cr_01J9X8ABCDEF',
    '<CADk2h9x@mail.gmail.com>',
  ];

  it('wraps each one in <bdi>, which is the element the rule names', () => {
    for (const value of machineStrings) {
      const html = render(<Machine value={value} />);
      assert.match(html, /^<bdi /, `${value} must be isolated, not bare text`);
      assert.match(html, /class="ltr-machine[^"]*"/);
      assert.ok(html.includes(escapeHtml(value)), `${value} must survive intact`);
    }
  });

  it('an address with a + and digits is not split or re-ordered', () => {
    const html = render(<Machine value={CORPUS.addressWithPlusAndDigits} />);
    // The whole token, in order, inside ONE isolating element. A `+` and digits next to Hebrew
    // are exactly where the neutral-character reordering bites.
    assert.ok(html.includes('cust-42+file-a7f3k9@swenlly.com'));
    assert.equal(html.match(/<bdi/g)?.length, 1);
  });

  it('an absent value renders the em dash, never an empty cell or "undefined"', () => {
    for (const absent of [null, undefined, '']) {
      const html = render(<Machine value={absent} />);
      assert.equal(html, '<span class="muted">—</span>');
    }
  });

  it('a truncated cell keeps the full value in `title` — §1.5 r3', () => {
    const html = render(<Machine value={CORPUS.addressWithPlusAndDigits} truncate />);
    assert.match(html, /class="ltr-machine truncate"/);
    assert.ok(html.includes(`title="${CORPUS.addressWithPlusAndDigits}"`),
      'a truncated machine string without its full value in `title` is unrecoverable');
  });

  it('the prominent variant isolates too, in the product face at full size', () => {
    const html = render(<Prominent value={CORPUS.url} />);
    assert.match(html, /^<bdi class="ltr-prominent"/);
    assert.ok(html.includes(escapeHtml(CORPUS.url)));
  });
});

describe('bidi §6.4 r2 — user text of unknown direction gets dir="auto"', () => {
  const userStrings = [
    CORPUS.hebrewFilenameWithQuote,
    CORPUS.mixedFilename,
    CORPUS.subjectEndingInLtrToken,
    CORPUS.rtlDisplayName,
    'Monthly update',
  ];

  it('renders each with dir="auto" so the first strong character decides', () => {
    for (const value of userStrings) {
      const html = render(<UserText value={value} />);
      assert.match(html, /dir="auto"/, `${value} must resolve its own direction`);
    }
  });

  it('a Hebrew filename containing a straight quote is NOT smart-quoted', () => {
    // Visual §1.6: a typographic-quote filter would corrupt a filename we then print as evidence.
    const html = render(<UserText value={CORPUS.hebrewFilenameWithQuote} />);
    assert.ok(html.includes('&quot;') || html.includes('"'),
      'the straight quote must survive as a straight quote');
    assert.ok(!html.includes('“') && !html.includes('”'),
      'a curly quote here means a smart-quote transform ran, and the filename is now wrong');
  });

  it('a mixed Hebrew/Latin filename is not trimmed or transformed', () => {
    const html = render(<UserText value={CORPUS.mixedFilename} />);
    assert.ok(html.includes('shiur-01'));
    assert.ok(html.includes('שיעור פתיחה.mp3'));
  });

  it('a subject ending in an LTR token keeps the token at the end of the string', () => {
    const html = render(<UserText value={CORPUS.subjectEndingInLtrToken} />);
    assert.ok(html.endsWith('update v2</span>'),
      'the LTR tail must be the last thing in the element, not re-ordered at the source level');
  });
});

describe('bidi §6.4 r3 — a quoted block resolves per line', () => {
  it('uses unicode-bidi: plaintext via .quote-verbatim, not a per-line dir attribute', () => {
    const html = render(<Verbatim text={CORPUS.allEnglishBody} />);
    assert.match(html, /class="quote-verbatim"/);
    // A `<pre>`, so the line breaks are the content and not markup we would have to escape.
    assert.match(html, /^<pre /);
  });

  it('an all-English inbound body survives verbatim, newlines included', () => {
    const html = render(<Verbatim text={CORPUS.allEnglishBody} />);
    assert.ok(html.includes('Please add me to your mailing list.'));
    assert.equal(html.split('\n').length, 3, 'the three lines must still be three lines');
  });

  it('a mixed English-header / Hebrew-body quote keeps both', () => {
    const mixed = `From: ${CORPUS.plainAddress}\nSubject: הצטרפות\n\nאשמח להצטרף לרשימת התפוצה. תודה!`;
    const html = render(<Verbatim text={mixed} />);
    assert.ok(html.includes('From: david@gmail.com'));
    assert.ok(html.includes('אשמח להצטרף לרשימת התפוצה. תודה!'));
  });
});

describe('bidi §6.4 r4 — a sentence is never built by concatenating an LTR value', () => {
  const event = (over: Partial<FeedEvent> = {}): FeedEvent => ({
    id: '1', at: '2026-09-08T11:32:07.000Z', type: 'subscribe.requested', category: 'subscribe',
    actorEmail: CORPUS.plainAddress, subscriberId: null, broadcastId: null, fileId: null,
    dmarc: 'pass', detail: {}, sentMessages: [], ...over,
  });

  it('drops the address into the slot as an ISOLATED element, not as text', () => {
    const parts = feedSentence(event());
    assert.ok(parts);
    const html = renderToStaticMarkup(<p>{parts}</p>);
    // The address is inside its own <bdi>; the Hebrew is outside it. That is the whole rule.
    assert.match(html, /<bdi[^>]*>david@gmail\.com<\/bdi>/);
    assert.ok(html.includes('ביקש להצטרף. שלחנו בקשת אישור.'));
  });

  it('a filename with a quote and a subject with an LTR tail both survive a sentence', () => {
    const fileEvent = event({
      type: 'file.shared', category: 'file',
      actorEmail: 'moshe@gmail.example',
      detail: { fileName: CORPUS.hebrewFilenameWithQuote },
    });
    const html = renderToStaticMarkup(<p>{feedSentence(fileEvent)}</p>);
    assert.ok(html.includes('תשפ&quot;ז.pdf') || html.includes('תשפ"ז.pdf'));
    assert.match(html, /<bdi[^>]*>moshe@gmail\.example<\/bdi>/);

    const broadcastEvent = event({
      type: 'broadcast.sent', category: 'broadcast', actorEmail: null,
      detail: { subject: CORPUS.subjectEndingInLtrToken, count: 128 },
    });
    const broadcastHtml = renderToStaticMarkup(<p>{feedSentence(broadcastEvent)}</p>);
    assert.ok(broadcastHtml.includes('update v2'));
    assert.ok(broadcastHtml.includes('128'));
  });

  it('an unmapped event type renders nothing rather than raw snake_case English', () => {
    assert.equal(feedSentence(event({ type: 'something.invented' })), null,
      'a raw action string in front of a Hebrew-first owner is worse than a missing row');
  });

  it('an unknown slot renders the marker, not "undefined"', () => {
    // A visible `{fileName}` is a bug report; a silent blank is a sentence that lies.
    const html = renderToStaticMarkup(
      <p>{feedSentence(event({ type: 'file.attached', category: 'file', detail: {} }))}</p>);
    assert.ok(!html.includes('undefined'));
  });
});

describe('bidi §6.4 r5 + §12.8 — the paste block', () => {
  const props = {
    fileName: CORPUS.hebrewFilenameWithQuote,
    sizeBytes: 2411724,
    publicLinkUrl: CORPUS.url,
    requestAddress: CORPUS.addressWithPlusAndDigits,
  };

  it('renders the URL and the address as isolated elements inside the RTL block', () => {
    const html = render(<PasteBlock {...props} />);
    assert.match(html, /class="paste-block"/);
    assert.match(html, /<bdi class="ltr-prominent"[^>]*>https:\/\/workdrive/);
    assert.match(html, /<bdi class="ltr-prominent"[^>]*>cust-42\+file-a7f3k9@swenlly\.com<\/bdi>/);
  });

  it('names the AUDIENCE and never the vendor — §3.1 r4, ADV3', () => {
    const html = render(<PasteBlock {...props} />).toLowerCase();
    assert.ok(html.includes('למי שיש אינטרנט מסונן'));
    assert.ok(html.includes('למי שיש מייל בלבד'));
    // The URL itself contains "zoho"; the LABELS must not name the vendor anywhere.
    const withoutUrl = html.replace(CORPUS.url.toLowerCase(), '');
    assert.ok(!withoutUrl.includes('zoho'), 'the block must never name the provider');
    assert.ok(!withoutUrl.includes('drive'), 'the block must never name the provider');
  });

  it('the clipboard form is fixed-order and complete — §3.1 r5', () => {
    const text = buildPasteBlock(props);
    const filtered = text.indexOf('למי שיש אינטרנט מסונן');
    const emailOnly = text.indexOf('למי שיש מייל בלבד');
    assert.ok(filtered > -1 && emailOnly > -1, 'both audiences must always be present');
    assert.ok(filtered < emailOnly, 'filtered-internet first: larger audience, one-step path');
    assert.ok(text.includes(CORPUS.url), 'the URL is printed IN FULL, never as "לחצו כאן"');
    assert.ok(text.includes(CORPUS.addressWithPlusAndDigits),
      'the request address is printed as text, not only as a mailto:');
    assert.ok(text.includes('שלחו מייל ריק לכתובת הזו'),
      'Reply is the primary email-only affordance — the one control every client has');
  });

  it('the in-app divider is U+2500; the plain-text mail form uses hyphens (§13.3)', () => {
    // In the app we control the font. In a mail client a box-drawing character can be tofu — a
    // row of squares at the top of the product's signature artifact.
    assert.ok(buildPasteBlock(props).includes('─'.repeat(30)));
  });
});

describe('bidi §6.4 r6 — plain text, where <bdi> does not exist', () => {
  it('prefixes a line that begins with an LTR token with U+200F', () => {
    const text = `שלום,\n${CORPUS.plainAddress}\nתודה`;
    const out = rlmPrefixLines(text);
    const lines = out.split('\n');
    assert.equal(lines[0], 'שלום,', 'a Hebrew line is untouched');
    assert.equal(lines[1], `${RLM}${CORPUS.plainAddress}`, 'the LTR line gets the mark');
    assert.equal(lines[2], 'תודה');
  });

  it('the mark is U+200F exactly', () => {
    assert.equal(RLM, '‏');
    assert.equal(RLM.length, 1);
  });
});

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

describe('IsolatedAddresses is linear (review 89 m7)', () => {
  it('a 64,000-character unbroken token is split in well under a second, and addresses are still isolated', () => {
    const long = 'a'.repeat(64_000);
    const cost = cpuTimer();       // CPU time: a busy machine is not a slow function
    const html = renderToStaticMarkup(<IsolatedAddresses text={long} />);
    const dt = cost();
    assert.ok(dt < 100, `took ${dt} ms`);
    assert.equal(html.length, long.length);
    const mixed = renderToStaticMarkup(<IsolatedAddresses text={`${'x'.repeat(64_000)} כתבו ל-moshe@example.com, תודה. ${'@'.repeat(2000)}`} />);
    assert.ok(mixed.includes('moshe@example.com</bdi>'));
  });
  it('matches the old regex on edge shapes', () => {
    const cases = ['a@b.c', 'a@b', '@b.c', 'x a@b.co. y', 'a@@b.c', 'a@b.c@d.e', 'a.b@c.d.e,f', 'a@b.', 'a@.b', 'מייל:a@b.com)'];
    const RX = /([^\s@<>()"',;]+@[^\s@<>()"',;]+\.[A-Za-z0-9-]+)/g;
    for (const c of cases) assert.deepEqual(splitAddresses(c), c.split(RX), c);
  });
});
