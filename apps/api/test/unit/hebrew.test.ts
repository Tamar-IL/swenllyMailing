/**
 * Decision D6 — "normalize, then match a small closed set", and never widen consent.
 *
 * These cases are the ones the product-designer named in `11-ux-flows.md §8 concern 6`: the real
 * replies people send. If any of them regressed, a consenting person would sit in PENDING
 * forever and the owner would watch a stuck counter — the top design risk firing.
 *
 * The adversarial half matters just as much: nothing that merely CONTAINS כן may be read as
 * consent, and an unsubscribe must beat an affirmative in the same message.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AFFIRMATIVES, normalizeReply, readReply, stripQuotedAndSignature, formatIsraeliDateTime,
} from '../../src/lib/hebrew.ts';

describe('D6: reading a Hebrew confirmation reply', () => {
  it('accepts the bare word', () => {
    assert.equal(readReply('כן'), 'affirmative');
  });

  it('accepts the real replies people actually send', () => {
    for (const reply of ['כן!', 'כן תודה', 'כן, בשמחה', 'אישור', 'מאשר', 'אני מאשר', 'ok', 'OK', ' כן \n']) {
      assert.equal(readReply(reply), 'affirmative', `expected ${JSON.stringify(reply)} to confirm`);
    }
  });

  it('accepts a "כן" that sits above a quoted original (the Gmail reply shape)', () => {
    const reply = [
      'כן',
      '',
      'בתאריך יום א׳, 7 בספט׳ 2026 ב-9:00 מאת swenlly <no-reply@mg.swenlly.test>:',
      '> שלום,',
      '> קיבלנו מהכתובת הזו בקשה להצטרף לרשימת התפוצה',
      '> כדי לאשר, השיבו להודעה הזו במילה:',
      '> כן',
    ].join('\n');
    assert.equal(readReply(reply), 'affirmative');
  });

  it('accepts a reply above an Outlook quoted header block', () => {
    assert.equal(readReply('מאשר\n\nFrom: swenlly\nSent: Monday\nSubject: אישור הצטרפות\n\nכדי לאשר...'), 'affirmative');
  });

  it('ignores a signature block below the answer', () => {
    assert.equal(readReply('כן\n\n--\nיוסי כהן\n050-0000000'), 'affirmative');
    assert.equal(readReply('כן\nנשלח מהאייפון שלי'), 'affirmative');
  });

  it('strips niqqud and bidi marks before matching', () => {
    assert.equal(readReply('‏כֵּן‎'), 'affirmative');
  });

  // ---- the adversarial half: consent is never widened -------------------------------------
  it('does NOT confirm a message that merely contains כן', () => {
    for (const reply of ['לא כן', 'כן, אבל תסירו אותי', 'למה כן ולא לא?', 'אולי כן אולי לא']) {
      assert.notEqual(readReply(reply), 'affirmative', `${JSON.stringify(reply)} must not be read as consent`);
    }
  });

  it('does NOT confirm an empty reply, a bare thank-you, or a refusal', () => {
    for (const reply of ['', '   ', 'תודה', 'לא', 'לא מעוניין', 'מי אתם?']) {
      assert.notEqual(readReply(reply), 'affirmative');
    }
  });

  it('does NOT confirm when only the QUOTED original contains כן', () => {
    const reply = '> כדי לאשר, השיבו במילה:\n> כן';
    assert.equal(readReply(reply), 'unreadable');
  });

  it('unsubscribe beats an affirmative in the same message (stop always wins over start)', () => {
    assert.equal(readReply('הסר'), 'unsubscribe');
    assert.equal(readReply('הסר אותי בבקשה'), 'unsubscribe');
    assert.equal(readReply('unsubscribe'), 'unsubscribe');
  });

  it('does NOT unsubscribe on a negated request', () => {
    assert.notEqual(readReply('אל תסירו אותי'), 'unsubscribe');
  });

  it('reads the subscribe keyword for the bare catch-all', () => {
    assert.equal(readReply('הצטרפות'), 'subscribe');
    assert.equal(readReply('אני רוצה להצטרף'), 'subscribe');
  });
});

describe('D6: the normalizer', () => {
  it('reduces a reply to bare letters', () => {
    assert.equal(normalizeReply('כן, תודה רבה!'), 'כןתודהרבה');
    assert.equal(normalizeReply('  OK.  '), 'ok');
  });

  it('drops everything from the first quote marker onward', () => {
    assert.equal(stripQuotedAndSignature('כן\n> הודעה מקורית\n> כן כן כן'), 'כן');
  });

  it('the closed set is small enough to review and contains no accidental members', () => {
    assert.ok(AFFIRMATIVES.size <= 90, `the affirmative set has grown to ${AFFIRMATIVES.size}; D6 says SMALL and CLOSED`);
    for (const member of ['תודה', 'לא', '', 'הסר']) {
      assert.equal(AFFIRMATIVES.has(member), false, `${JSON.stringify(member)} must not be an affirmative`);
    }
  });
});

describe('UX §4.0 rule 7: Hebrew-locale dates in Israel time', () => {
  it('renders numeric day/month/year and 24-hour time', () => {
    const { date, time } = formatIsraeliDateTime(new Date('2026-09-07T11:32:00Z'));
    assert.match(date, /^\d{2}\/\d{2}\/\d{4}$/);
    assert.match(time, /^\d{2}:\d{2}$/);
    assert.equal(date, '07/09/2026');
    // Asia/Jerusalem is UTC+3 in September (IDT).
    assert.equal(time, '14:32');
  });
});
