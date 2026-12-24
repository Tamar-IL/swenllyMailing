/**
 * Attacks on the preference parser: what must never be read as a choice, and what must always be read as leaving.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asksPreferences, isAutomated, isForwarded, ownWords, parseAnswer } from '../../src/domain/preferences/parse.ts';
import { holdsLeaveWord, isPlainLeaveRequest, mentionsLeaving } from '../../src/domain/preferences/leaving.ts';
import { classify } from '../../src/domain/inbound/classify.ts';
import { confirmMail, footerLines, helpMail, menuMail, ownSentences, type PreferenceState } from '../../src/i18n/preferences.he.ts';

const STATE: PreferenceState = {
  topics: [{ name: 'שיעורי תורה', about: 'פעם בשבוע', on: true }, { name: 'מבצעים', about: '5 בחודש', on: false }],
  general: true, pausedUntil: null, pauseOffered: true, topicsOnly: false,
};
const ours = ownSentences('חנות', STATE);
const read = (body: string, count = 3) => parseAnswer(ownWords(body, ours), count);
const numbers = (body: string): number[] | null => { const a = read(body); return a.kind === 'numbers' ? a.numbers : null; };

describe('preference answers', () => {
  it('reads plain numbers in the ways people write them', () => {
    for (const body of ['1, 3', '1,3', '1 3', '1 ו-3', '1 ו 3', '3;1', '1+3', '1, 3 תודה', '1, 3.\n\nתודה רבה', '1,\u200f 3\u200f', '1, 3\n\n--\nדינה כהן\n052-1234567']) {
      assert.deepEqual(numbers(body), [1, 3], JSON.stringify(body));
    }
    assert.equal(read('הכול').kind, 'all'); assert.equal(read('הכל!').kind, 'all');
    assert.equal(read('0').kind, 'none'); assert.equal(read('הפסקה').kind, 'pause'); assert.equal(read('חזרה').kind, 'resume');
  });

  it('changes nothing for anything else', () => {
    for (const body of [
      '', 'לא 1', 'לא 1, 2', 'בלי 2', 'אל תשלחו 3', '1 לא', '1-3', '1.3', '1/3', '12/3/2026', '3.9.26', '052-1234567', '0521234567', '02 6543210',
      '10:30', '1 2 3 4', '4', '99', '100', '-1', '1, 3 אבל רק בחורף', 'אני רוצה 1', 'שלום 1', '1\nאני בחופשה עד 3', 'כן', 'אולי', '①',
      '1 בבקשה תחזרו אליי ל 03-5551234',
    ]) assert.equal(read(body).kind, 'unclear', JSON.stringify(body));
  });

  it('never reads the numbers of a quoted original, marked or not', () => {
    const menu = menuMail('חנות', STATE).textBody;
    assert.deepEqual(numbers(`2\n\n${menu.split('\n').map((l) => `> ${l}`).join('\n')}`), [2]);
    assert.deepEqual(numbers(`2\n\n${menu}`), [2], 'no quote mark at all');
    assert.deepEqual(numbers(`2\n\n-----Original Message-----\n1. x\n3`), [2]);
    for (const mail of [menu, helpMail('חנות', STATE).textBody, confirmMail('חנות', STATE).textBody]) {
      assert.equal(read(mail).kind, 'unclear', 'our own mail alone is not an answer');
      assert.equal(mentionsLeaving(null, `1\n\n${mail}`) && !/להסרה מלאה/.test(mail), false, 'our own words are not a request to leave');
    }
    // Quoted old numbers from an earlier reply of theirs, under the client's marker.
    assert.equal(read('מה?\nבתאריך 1 בספט׳ 2026 כתבת:\n> 1, 3').kind, 'unclear');
  });

  it('knows a forwarded mail', () => {
    assert.ok(isForwarded('Fwd: x', '1')); assert.ok(isForwarded('הועבר: x', '1')); assert.ok(isForwarded('x', 'ראה\n---------- Forwarded message ---------\n1'));
    assert.equal(isForwarded('Re: x', '1'), false);
  });

  it('knows a program', () => {
    const h = (name: string, value: string) => isAutomated([{ name, value }], 'a@b.example', 'x');
    for (const [n, v] of [['Auto-Submitted', 'auto-replied'], ['Precedence', 'bulk'], ['Precedence', 'list'], ['List-Id', '<l>'], ['List-Unsubscribe', '<m>'], ['X-Autoreply', 'yes'], ['Return-Path', '<>']] as const) assert.ok(h(n, v), n);
    assert.equal(h('Auto-Submitted', 'no'), false);
    for (const from of ['mailer-daemon@x.example', 'no-reply@x.example', 'bounces+1@x.example']) assert.ok(isAutomated([], from, 'x'), from);
    for (const s of ['Automatic reply: x', 'מענה אוטומטי', 'מחוץ למשרד', 'Out of office']) assert.ok(isAutomated([], 'a@b.example', s), s);
    assert.equal(isAutomated([], 'noa@b.example', 'העדפות'), false);
  });

  it('a request to leave wins, wherever it is; a negated one is not one', () => {
    for (const body of ['הסר', '1, 3 הסר', '1\nהסר', 'תסירו אותי בבקשה', 'unsubscribe', 'העדפות\nאני רוצה להסיר']) assert.ok(mentionsLeaving(null, body), body);
    assert.ok(mentionsLeaving('הסר', '1, 3'));
    for (const body of ['אל תסירו אותי', 'לא להסיר, רק 1', '1, 3']) assert.equal(mentionsLeaving(null, body), false, body);
  });

  it('asking: the word as the subject or the first line, not somewhere in a sentence', () => {
    for (const [subject, body] of [['העדפות', ''], ['Re: העדפות', ''], [null, 'העדפות'], [null, 'העדפות.\nתודה'], [null, 'ההעדפות שלי בבקשה']] as const) assert.ok(asksPreferences(subject, body), `${subject} ${body}`);
    for (const body of ['שלום\nהעדפות', 'יש לי שאלה על העדפות בחנות', '> העדפות', `שלום\n${footerLines('x@y.example').join('\n')}`]) assert.equal(asksPreferences(null, body), false, body);
  });

  it('classify: leaving beats choosing and asking, on every address', () => {
    for (const slot of [{ kind: 'prefs', token: 'a'.repeat(26) }, { kind: 'prefs', token: null }, { kind: 'bare' }, { kind: 'subscribe' }] as const) {
      assert.equal(classify(slot, 'העדפות\nהסר').kind, 'unsubscribe', slot.kind);
      assert.equal(classify(slot, '1, 3 הסר', 'העדפות').kind, 'unsubscribe', slot.kind);
    }
  });
});

const PREFS = { kind: 'prefs', token: 'a'.repeat(26) } as const;
const RE = 'Re: חנות: בחרו מה לקבל';
const kind = (body: string, subject: string | null = RE, sent: string[] = []) => classify(PREFS, body, subject, sent).kind;

describe('leaving: when in doubt it is leaving', () => {
  it('every probe the review found', () => {
    for (const body of ['לא, הסר', 'לא רוצה, הסר', 'לא מעוניין הסר', 'לא. תסירו אותי', 'לא תודה, להסיר', 'בלי הודעות, תסירו', '1\nלא תודה. הסר', '1 להסרה', 'להסרה בבקשה, 2',
      'תסירי אותי', 'הסירוני', 'אבקש להסיר1', '1, stop', '2 ביטול', 'תפסיקו לשלוח לי', 'לא לשלוח לי יותר', '0 הסר', 'די', 'מספיק, 1', 'remove 2', '1 unsubscribe', 'תורידו אותי', 'לא מעוניין']) {
      assert.equal(kind(body), 'unsubscribe', JSON.stringify(body));
    }
  });

  const WORDS = ['הסר', 'הסרה', 'להסרה', 'הסרו', 'הסירו', 'הסירי', 'הסירוני', 'להסיר', 'תסיר', 'תסירו', 'תסירי', 'והסר', 'ביטול', 'לבטל', 'בטלו', 'להפסיק', 'הפסיקו', 'תפסיקו', 'הפסק', 'stop', 'STOP', 'unsubscribe', 'remove', 'די', 'מספיק'];
  const NUMBERS = ['', '1', '2,3', '1, 2', '1 ו-3', '10', '0'];
  const POLITE = ['', 'בבקשה', 'תודה', 'נא', 'תודה רבה'];
  const PUNCT = ['', '.', '!', ',', '?', ' -', ':', '...'];

  it('generated: every leave word, before, after, on its own line and as the subject, with numbers, courtesy and punctuation', () => {
    const missed: string[] = [];
    let made = 0;
    for (const w of WORDS) for (const n of NUMBERS) for (const p of POLITE) for (const m of PUNCT) {
      // "Enough" asks to leave only beside numbers and courtesy.
      const word = `${w}${m}`;
      const bodies: [string, string][] = [
        [[word, p, n].filter(Boolean).join(' '), RE], [[n, p, word].filter(Boolean).join(' '), RE],
        [[n, p].filter(Boolean).join(' ') + `\n${word}`, RE], [[n, p].filter(Boolean).join(' '), `${w}`],
        [`${n}${w}${m}`, RE],
      ];
      for (const [body, subject] of bodies) { made++; if (kind(body, subject) !== 'unsubscribe') missed.push(JSON.stringify([body, subject])); }
    }
    assert.deepEqual(missed.slice(0, 10), [], `${missed.length} of ${made}`);
    assert.ok(made > 30_000);
  });

  it('the true negations, and a break, change nothing about being on the list', () => {
    for (const body of ['אל תסירו אותי', 'לא להסיר', 'לא להסיר, רק 1', 'אל תסירו, תודה', 'אל תפסיקו לשלוח', 'לא לבטל', 'אל תבטלו', 'אל תשלחו 3', 'לא 1', 'לא רוצה 3', '1, 3', 'הפסקה', 'הפסקה בבקשה', 'הפסקה של חודש', 'חזרה', 'כלום']) {
      assert.notEqual(kind(body), 'unsubscribe', JSON.stringify(body));
    }
  });

  it('"הפסקה" is a break; its near spellings are a request to stop, or nothing', () => {
    assert.equal(parseAnswer('הפסקה', 3).kind, 'pause');
    for (const body of ['הפסקו', 'הפסיקו', 'הפסק', 'הפסיקה', 'תפסיקו', 'להפסיק']) assert.equal(kind(body), 'unsubscribe', body);
    for (const body of ['הפסקהה', 'הפסקת', 'הפסאה']) { assert.equal(kind(body), 'preferences', body); assert.equal(parseAnswer(body, 3).kind, 'unclear', body); }
  });

  it('a quoted copy of our list is ours whatever the topics say, and so are the owner\'s own texts', () => {
    const state: PreferenceState = { ...STATE, topics: [{ name: 'טיפים להסיר כתמים', about: 'איך לבטל ריחות', on: true }] };
    for (const mail of [menuMail('חנות', state).textBody, helpMail('חנות', state).textBody]) assert.equal(kind(`1\n\n${mail}`), 'preferences');
    // A line of it on its own, without our frame: subtracted because it is what we sent.
    assert.equal(kind('1\n1. טיפים להסיר כתמים', RE, ['טיפים להסיר כתמים']), 'preferences');
    // And a word the reader really wrote beside the quoted list still counts.
    assert.equal(kind(`הסר\n\n${menuMail('חנות', state).textBody}`), 'unsubscribe');
    assert.equal(kind(`העדפות\n\n${footerLines('x@y.example').join('\n')}`, null), 'preferences');
    assert.ok(holdsLeaveWord('טיפים להסיר כתמים'));
    assert.equal(holdsLeaveWord('הסרת שיער ומבצעים'), false);
  });

  it('outside the conversation: a short request is caught, a letter that mentions the word is not', () => {
    for (const body of ['לא, הסר', 'לא תודה, להסיר', 'אבקש להסיר', 'להסרה בבקשה', 'תסירי אותי', 'הסירוני מהרשימה', 'אני מבקש להסיר אותי', 'תפסיקו לשלוח לי', 'לא לשלוח לי יותר', 'נא להסיר 1', 'שלום, אני לא מעוניין, תסירו אותי. תודה']) {
      assert.ok(isPlainLeaveRequest(body), body);
      assert.equal(classify({ kind: 'bare' }, body, null).kind, 'unsubscribe', body);
    }
    for (const body of ['אל תסירו אותי', 'איך להסיר כתמים מהחולצה?', 'אבקש ביטול של הזמנה 4821', 'ביטול 4821', 'יש לכם הסרת שיער?', 'תודה, זה מספיק לי', 'לא תודה', 'כן', 'אפשר להסיר את המוצר מהעגלה?']) {
      assert.equal(isPlainLeaveRequest(body), false, body);
    }
  });
});
