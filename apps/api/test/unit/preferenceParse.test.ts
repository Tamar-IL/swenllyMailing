/**
 * Attacks on the preference parser: what must never be read as a choice, and what must always be read as leaving.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asksPreferences, isAutomated, isForwarded, mentionsLeaving, ownWords, parseAnswer } from '../../src/domain/preferences/parse.ts';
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
