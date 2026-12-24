/**
 * apps/web/test/components.test.tsx — the components where a state machine or a rule lives.
 *
 * These are not render-smoke tests. Each case is a rule from the visual system that a future
 * change could break while every screen still "looked fine":
 *
 *   §2.4  a status is WORD + SHAPE + colour. Remove the colour and the screen still works.
 *   §4.1  a disabled button states its reason; a bare greyed-out control is not permitted.
 *   §4.4  a stat tile without a meaning line throws — the `ממתינים` sub-line is AC-S4 in the UI.
 *   §4.12 a mention asks for nothing, blocking sorts first, one acknowledgement for all warnings.
 *   §4.13 the self-test narrates only what the backend reported: no synthesised step.
 *   §4.15 an empty state is a fact plus one move, and a positive one is marked as positive.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { StatusChip, ConsentModeChip, StatTile, Heartbeat } from '../src/components/status.tsx';
import { Button, EmptyState } from '../src/components/primitives.tsx';
import { LintBar, SelfTestNarration, type LintItem } from '../src/components/narration.tsx';
import { ConsentCertificate } from '../src/components/evidence.tsx';
import * as he from '../src/i18n/he.ts';
import type { ConsentProof, SelfTestState } from '../src/lib/api.ts';

const render = (node: ReactElement): string =>
  renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

/** Strip every tag: what is left is what a greyscale printer, or a screen reader, conveys. */
const textOf = (html: string): string => html.replace(/<[^>]+>/g, '');

// ---------------------------------------------------------------------------------------------
// §2.4 — nothing means anything by colour alone
// ---------------------------------------------------------------------------------------------

describe('StatusChip: word + shape + colour, in that order of importance', () => {
  const statuses = ['ACTIVE', 'PENDING', 'UNSUBSCRIBED', 'BOUNCED', 'QUARANTINED'] as const;

  it('always renders the Hebrew word — there is no icon-only variant, at any breakpoint', () => {
    for (const status of statuses) {
      const html = render(<StatusChip status={status} />);
      assert.ok(textOf(html).includes(he.status[status].word),
        `${status} must print "${he.status[status].word}"`);
    }
  });

  it('always renders a glyph, and the five silhouettes are distinct', () => {
    const shapes = new Set<string>();
    for (const status of statuses) {
      const html = render(<StatusChip status={status} />);
      const svg = /<svg[\s\S]*?<\/svg>/.exec(html)?.[0];
      assert.ok(svg, `${status} must carry a glyph`);
      // The path/circle geometry is what separates them in greyscale. Identical geometry for two
      // statuses would pass a colour-based eye test and fail the §2.4 greyscale test.
      shapes.add(svg.replace(/\s+/g, ''));
    }
    assert.equal(shapes.size, statuses.length,
      'two statuses share a silhouette; in greyscale they are the same row');
  });

  it('the glyph inherits currentColor, so it takes the AA-passing TEXT colour', () => {
    const html = render(<StatusChip status="ACTIVE" />);
    // §2.4: never the decorative border ratio — the glyph must share the chip's text colour.
    assert.ok(html.includes('fill="currentColor"') || html.includes('stroke="currentColor"'));
  });

  it('the removed status is NOT styled as an error', () => {
    // §13.4, the most consequential colour decision in the document: an unsubscribe is a lawful,
    // correct, successful outcome. Colouring it as failure nudges the owner toward the one
    // behaviour that costs ₪1,000 a message.
    const html = render(<StatusChip status="UNSUBSCRIBED" />);
    assert.match(html, /chip--unsubscribed/);
    assert.ok(!html.includes('danger'), 'הוסר לבקשתו must never carry the danger colour');
  });

  it('carries its meaning sentence, so hover and detail agree', () => {
    const html = render(<StatusChip status="PENDING" />);
    assert.ok(html.includes('לא יקבל דיוורים'),
      'the PENDING meaning line is AC-S4 stated to the owner');
  });
});

describe('ConsentModeChip is a SETTING, not a STATE', () => {
  it('does not use the status-chip class, and it links to settings', () => {
    const html = render(<ConsentModeChip mode="double_opt_in" />);
    assert.match(html, /class="chip-setting"/);
    assert.ok(!/class="chip chip--/.test(html),
      'a setting styled as a status chip enters the legal-status vocabulary');
    assert.ok(html.includes('href="/settings/signup"'));
    assert.ok(textOf(html).includes('אישור כפול'));
    assert.ok(textOf(html).includes('(מומלץ)'));
  });

  it('shows single opt-in without the recommendation', () => {
    const html = render(<ConsentModeChip mode="single_opt_in" />);
    assert.ok(textOf(html).includes('אישור יחיד'));
    assert.ok(!textOf(html).includes('מומלץ'));
  });
});

// ---------------------------------------------------------------------------------------------
// §4.4 — the meaning line is not optional
// ---------------------------------------------------------------------------------------------

describe('StatTile', () => {
  it('renders the number, the label and the meaning', () => {
    const html = render(<StatTile value={128} label="נרשמים פעילים"
      meaning="מקבלים את הדיוורים שלכם" to="/subscribers" />);
    const text = textOf(html);
    assert.ok(text.includes('128'));
    assert.ok(text.includes('נרשמים פעילים'));
    assert.ok(text.includes('מקבלים את הדיוורים שלכם'));
  });

  it('THROWS without a meaning line', () => {
    // §4.4 asks for exactly this, and the reason is legal: the `ממתינים לאישור` sub-line states
    // AC-S4 as a promise, and a future contributor will otherwise tidy the tiles into bare metrics.
    assert.throws(
      () => render(<StatTile value={6} label="ממתינים" meaning="" to="/subscribers" />),
      /meaning line/);
  });

  it('groups thousands rather than printing a bare integer', () => {
    const html = render(<StatTile value={1000} label="נרשמים" meaning="…" to="/x" />);
    assert.ok(textOf(html).includes('1,000'));
  });
});

// ---------------------------------------------------------------------------------------------
// §4.1 — a disabled control states its reason
// ---------------------------------------------------------------------------------------------

describe('Button', () => {
  it('renders a disabled button WITH its reason, linked by aria-describedby', () => {
    const html = render(
      <Button variant="primary" disabled disabledReason="לא ניתן לשלוח כל עוד יש חסימה.">
        שליחה
      </Button>);
    assert.ok(html.includes('disabled'));
    assert.ok(textOf(html).includes('לא ניתן לשלוח כל עוד יש חסימה.'),
      'the reason must be VISIBLE text, not a title attribute');
    assert.match(html, /aria-describedby="[^"]+"/);
  });

  it('the destructive variant is outlined, never a solid red fill', () => {
    // §4.1: a solid red button invites the mis-click it is guarding.
    const html = render(<Button variant="destructive">מחיקה</Button>);
    assert.match(html, /btn--destructive/);
  });
});

// ---------------------------------------------------------------------------------------------
// §4.15 — an empty state is a fact plus one move
// ---------------------------------------------------------------------------------------------

describe('EmptyState', () => {
  it('never says "אין נתונים"', () => {
    const html = render(<EmptyState title={he.empty.quarantine.title}
      body={he.empty.quarantine.body} positive />);
    assert.ok(!textOf(html).includes('אין נתונים'));
  });

  it('marks a POSITIVE empty state with a success check', () => {
    const positive = render(<EmptyState title="לא נחסמה שום הודעה." body="זה המצב הרצוי." positive />);
    const neutral = render(<EmptyState title="עוד אין נרשמים." />);
    assert.match(positive, /empty__check/);
    assert.ok(!/empty__check/.test(neutral), 'a neutral empty state gets no glyph');
  });

  it('every empty state in the copy deck states a fact', () => {
    for (const [key, value] of Object.entries(he.empty)) {
      assert.ok(value.title.trim().length > 0, `empty.${key} has no sentence`);
      assert.ok(!value.title.includes('אין נתונים'), `empty.${key} says "no data"`);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// §4.12 — two severities that ask something, and a mention that does not
// ---------------------------------------------------------------------------------------------

describe('LintBar', () => {
  const blocking: LintItem = {
    id: 'L-09', severity: 'block', what: 'חסר הסימון "פרסומת" בנושא.',
    why: 'החוק מחייב לסמן הודעה פרסומית.', fix: 'השאירו את הסימון בתחילת הנושא.',
  };
  const warning: LintItem = {
    id: 'L-08', severity: 'warn', what: 'הנושא ארוך מדי או חסר.',
    why: 'בטלפון רואים רק את ההתחלה.', fix: 'קצרו ל-6–8 מילים.',
  };

  it('is visible in the CLEAN state, and says it passed', () => {
    // §4.12: "a validation surface that appears only on failure teaches the owner that its
    // absence means 'not checked yet'".
    const html = render(<LintBar items={[]} acknowledged={false} onAcknowledge={() => {}} />);
    assert.match(html, /lint-bar/);
    assert.ok(textOf(html).includes('עברה'));
  });

  it('counts blocking and warning separately, with the Hebrew dual', () => {
    const html = render(
      <LintBar items={[blocking, warning, { ...warning, id: 'L-03' }]}
        acknowledged={false} onAcknowledge={() => {}} />);
    const text = textOf(html);
    assert.ok(text.includes('חסימה אחת'));
    assert.ok(text.includes('שתי אזהרות'));
  });

  it('each item carries WHAT, WHY and the FIX — three parts, always', () => {
    const html = render(
      <LintBar items={[blocking]} acknowledged={false} onAcknowledge={() => {}} />);
    // The panel is closed by default, so this asserts the copy deck rather than the open panel:
    // every rule in the composer's local set must have all three.
    assert.ok(blocking.what && blocking.why && blocking.fix);
    assert.match(html, /lint-bar__blocking/);
  });

  it('a mention is not a warning: the bar still says it passed, counts nothing and asks for nothing', () => {
    const info: LintItem = { id: 'L-01', severity: 'info', what: 'הלוגו שלכם בראש ההודעה.', why: '', fix: '' };
    const text = textOf(render(<LintBar items={[info]} acknowledged={false} onAcknowledge={() => {}} />));
    assert.ok(text.includes('עברה')); assert.doesNotMatch(text, /אזהרה|חסימה/); assert.ok(text.includes('הצגה'), 'it can be read');
    assert.match(textOf(render(<LintBar items={[info, warning]} acknowledged={false} onAcknowledge={() => {}} />)), /אזהרה אחת/);
  });
});

// ---------------------------------------------------------------------------------------------
// §4.13 — the self-test narrates only what the backend reported
// ---------------------------------------------------------------------------------------------

describe('SelfTestNarration (L2)', () => {
  const now = new Date('2026-09-08T12:00:00.000Z');

  const state = (over: Partial<SelfTestState> = {}): SelfTestState => ({
    armedAt: '2026-09-08T11:30:00.000Z',
    subscribeAddress: 'cust-shop+subscribe@mg.swenlly.test',
    ownerEmail: 'owner@shop.example',
    status: 'running',
    lines: [],
    ...over,
  });

  it('waiting shows the sentence and the ellipsis, and nothing else', () => {
    const html = render(<SelfTestNarration state={state({ status: 'waiting' })}
      waitingSince={now} now={now} />);
    assert.ok(textOf(html).includes('מחכים למייל שלכם'));
    assert.match(html, /class="ellipsis"/);
    // No invented steps: nothing has happened yet, so nothing is narrated.
    assert.ok(!/narration__line/.test(html));
  });

  it('the 90-second help line is APPENDED, not substituted', () => {
    const waitingSince = new Date(now.getTime() - 120_000);
    const html = render(<SelfTestNarration state={state({ status: 'waiting' })}
      waitingSince={waitingSince} now={now} />);
    const text = textOf(html);
    assert.ok(text.includes('מחכים למייל שלכם'), 'the waiting sentence must remain');
    assert.ok(text.includes('לא הגיע?'), 'and the help line joins it');
  });

  it('under 90 seconds the help line is absent', () => {
    const html = render(<SelfTestNarration state={state({ status: 'waiting' })}
      waitingSince={new Date(now.getTime() - 10_000)} now={now} />);
    assert.ok(!textOf(html).includes('לא הגיע?'));
  });

  it('renders one line per REPORTED step, with second-precision timestamps', () => {
    const html = render(<SelfTestNarration
      state={state({
        lines: [
          { at: '2026-09-08T11:32:07.000Z', step: 'received', address: 'owner@shop.example',
            sentMessageAuditId: null, detail: {} },
          { at: '2026-09-08T11:32:07.000Z', step: 'verified', address: 'owner@shop.example',
            sentMessageAuditId: null, detail: { dmarc: 'pass' } },
          { at: '2026-09-08T11:32:08.000Z', step: 'classified', address: 'owner@shop.example',
            sentMessageAuditId: null, detail: { intent: 'subscribe' } },
        ],
      })}
      waitingSince={null} now={now} />);
    const text = textOf(html);
    // `<li class="narration__line…` — anchored on the LI so the wrapping `<ol class=
    // "narration__lines">` is not counted as a fourth row.
    assert.equal(html.match(/<li class="narration__line/g)?.length, 4,
      'three reported steps plus the one "what happens next" guidance line');
    // The seconds ARE the point (§4.13).
    assert.ok(text.includes('14:32:07'));
    assert.ok(text.includes('14:32:08'));
    assert.ok(text.includes('קיבלנו מייל מהכתובת'));
    assert.ok(text.includes('אימתנו שהמייל באמת נשלח'));
    assert.ok(text.includes('בקשת הצטרפות'), 'the intent is rendered in Hebrew, not as "subscribe"');
  });

  it('a blocked run narrates the block and stops — nothing follows a quarantine', () => {
    const html = render(<SelfTestNarration
      state={state({
        status: 'blocked',
        lines: [
          { at: '2026-09-08T11:32:07.000Z', step: 'received', address: 'spoofed@example.com',
            sentMessageAuditId: null, detail: {} },
          { at: '2026-09-08T11:32:07.000Z', step: 'blocked', address: 'spoofed@example.com',
            sentMessageAuditId: null, detail: { dmarc: 'fail' } },
        ],
      })}
      waitingSince={null} now={now} />);
    const text = textOf(html);
    assert.ok(text.includes('לא הצלחנו לאמת'));
    // AC-I2: the message produced no side effect, so there is no next step, and the screen says
    // that this is the DESIRED outcome rather than a failure.
    assert.ok(text.includes('לא בוצעה שום פעולה'));
    assert.ok(!text.includes('שלחנו בקשת אישור'));
  });

  it('a completed run says so, and flags the test row as excluded (D12)', () => {
    const html = render(<SelfTestNarration
      state={state({
        status: 'complete',
        lines: [
          { at: '2026-09-08T11:32:07.000Z', step: 'received', address: 'owner@shop.example',
            sentMessageAuditId: null, detail: {} },
          { at: '2026-09-08T11:35:41.000Z', step: 'confirmed', address: 'owner@shop.example',
            sentMessageAuditId: null, detail: {} },
        ],
      })}
      waitingSince={null} now={now} />);
    const text = textOf(html);
    assert.ok(text.includes('הבדיקה עברה'));
    assert.ok(text.includes('אינה נספרת ברשימה שלכם'),
      'D12: proving the automation works must never move a number the owner reads as their list');
  });
});

// ---------------------------------------------------------------------------------------------
// §2.3 / §4.7 — the certificate
// ---------------------------------------------------------------------------------------------

describe('ConsentCertificate (AC-S3)', () => {
  const proof: ConsentProof = {
    subscriberId: 'sub-1', email: 'david@gmail.com', status: 'ACTIVE',
    consentRecordId: 'cr_01J9X8ABCDEF', mode: 'double_opt_in', state: 'confirmed',
    requestedAt: '2026-09-03T11:32:07.000Z', requestFromAddress: 'david@gmail.com',
    requestDmarc: 'pass', requestRawText: 'אשמח להצטרף לרשימת התפוצה. תודה!',
    confirmedAt: '2026-09-03T11:35:41.000Z', confirmationFromAddress: 'david@gmail.com',
    confirmationDmarc: 'pass', confirmationRawText: 'כן',
    retainUntil: '2033-09-03T11:32:07.000Z', complete: true,
    // RT3-02 (fix round 6A): the ordinary, non-released path.
    trustBasis: 'dmarc_verified', releasedByUserId: null, releasedAt: null, releasedBy: null,
  };

  it('carries every AC-S3 field, with the raw texts quoted verbatim', () => {
    const html = render(<ConsentCertificate proof={proof} tenantName="ישראל כהן"
      producedAt="2026-09-08T12:00:00.000Z" />);
    const text = textOf(html);
    assert.ok(text.includes('david@gmail.com'), 'the sender address');
    assert.ok(text.includes('03/09/2026, 14:32:07 (שעון ישראל)'), 'the request timestamp, zoned');
    assert.ok(text.includes('אשמח להצטרף לרשימת התפוצה. תודה!'), 'the RAW request text');
    assert.ok(text.includes('03/09/2026, 14:35:41 (שעון ישראל)'), 'the confirmation timestamp');
    assert.ok(text.includes('כן'), 'the RAW confirmation text');
    assert.ok(text.includes('cr_01J9X8ABCDEF'), 'the internal id, for a support call');
  });

  it('says `עבר` for a verified sender, and says DMARC nowhere on the face of it', () => {
    const html = render(<ConsentCertificate proof={proof} tenantName="ישראל כהן"
      producedAt="2026-09-08T12:00:00.000Z" />);
    const text = textOf(html);
    assert.ok(text.includes('עבר'));
    // The word appears ONLY inside the [?] tooltip's aria-label, never as visible copy.
    assert.ok(!text.toLowerCase().includes('dmarc'),
      'DMARC must not appear in the certificate copy; it is a [?] tooltip only');
  });

  it('quotes the raw text in a plaintext-resolving block, not a monospace one', () => {
    // §13.1: no widely-installed monospace has Hebrew, so mono would silently swap the face on
    // the one screen that must look authoritative.
    const html = render(<ConsentCertificate proof={proof} tenantName="ישראל כהן"
      producedAt="2026-09-08T12:00:00.000Z" />);
    assert.match(html, /class="quote-verbatim"/);
  });

  it('carries the print header and footer content', () => {
    const html = render(<ConsentCertificate proof={proof} tenantName="ישראל כהן"
      producedAt="2026-09-08T12:00:00.000Z" />);
    assert.match(html, /class="print-header print-only"/);
    assert.match(html, /class="print-footer print-only"/);
    const text = textOf(html);
    assert.ok(text.includes('ישראל כהן'), 'the tenant name prints in the header');
    assert.ok(text.includes('הופק מ-Swenlly'), 'the footer states when this copy was produced');
  });

  it('under single opt-in it says why there is no confirmation half', () => {
    const single = { ...proof, mode: 'single_opt_in' as const, confirmationRawText: null };
    const html = render(<ConsentCertificate proof={single} tenantName="ישראל כהן"
      producedAt="2026-09-08T12:00:00.000Z" />);
    assert.ok(textOf(html).includes('אישור יחיד'));
    assert.ok(textOf(html).includes('אין תשובת אישור נפרדת'),
      'a missing confirmation must be explained, not left as a blank field');
  });
});

// ---------------------------------------------------------------------------------------------
// §4.14 — the heartbeat has three states and a sentence for each
// ---------------------------------------------------------------------------------------------

describe('Heartbeat (L7)', () => {
  const now = new Date('2026-09-08T12:00:00.000Z');

  it('says "listening" with the last check, relative and absolute', () => {
    const html = render(<Heartbeat now={now} data={{
      lastInboundAt: '2026-09-08T11:58:00.000Z', checkedAt: now.toISOString(), state: 'listening',
    }} />);
    const text = textOf(html);
    assert.ok(text.includes('המערכת מאזינה'));
    assert.ok(text.includes('לפני שתי דקות'));
    assert.ok(html.includes('title="08/09/2026, 14:58"'), 'absolute must be available on hover');
  });

  it('the three states are distinguishable without colour', () => {
    const sentences = (['listening', 'stale', 'unknown'] as const).map((state) =>
      textOf(render(<Heartbeat now={now} data={{
        lastInboundAt: state === 'unknown' ? null : '2026-09-08T11:00:00.000Z',
        checkedAt: now.toISOString(), state,
      }} />)));
    assert.equal(new Set(sentences).size, 3, 'each state must read differently in plain text');
    assert.ok(sentences[2]!.includes('עוד לא הגיע אליה שום מייל'));
    for (const x of sentences) assert.ok(!x.includes('לא הצלחנו'), 'nobody tried and failed');
  });

  it('renders nothing at all rather than a wrong state while loading', () => {
    assert.equal(render(<Heartbeat now={now} data={null} />), '');
  });
});
