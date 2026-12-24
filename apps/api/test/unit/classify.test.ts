/**
 * Intent classification — the property that makes AC-F2 structural.
 *
 * "The file delivered by an email request is chosen ONLY from the `+file-<token>` address, never
 * from the subject/body." The classifier is where that is either true or false, and the
 * `bodyNamesAnotherFile` scenario is the adversary. There is no code path here that reads a file
 * identity out of a body, so the test asserts the shape rather than a filtered outcome.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../../src/domain/inbound/classify.ts';

const TOKEN_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('address-first classification', () => {
  it('takes the intent from the address slot', () => {
    assert.deepEqual(classify({ kind: 'subscribe' }, ''), { kind: 'subscribe', source: 'address' });
    assert.deepEqual(classify({ kind: 'confirm', token: TOKEN_A }, 'כן'), { kind: 'confirm', token: TOKEN_A });
    assert.deepEqual(classify({ kind: 'file', token: TOKEN_A }, ''), { kind: 'file', token: TOKEN_A });
  });

  it('AC-F2: a body naming a DIFFERENT file cannot change the token', () => {
    const intent = classify({ kind: 'file', token: TOKEN_A }, `שלחו לי בבקשה את הקובץ ${TOKEN_B} ולא את הקודם`);
    assert.deepEqual(intent, { kind: 'file', token: TOKEN_A });
  });

  it('a body cannot CREATE a file intent on an address that has none', () => {
    assert.deepEqual(classify({ kind: 'bare' }, `שלחו לי את הקובץ file-${TOKEN_B}`), { kind: 'unknown' });
    assert.deepEqual(classify({ kind: 'subscribe' }, `file-${TOKEN_B}`), { kind: 'subscribe', source: 'address' });
  });

  it('the bare catch-all reads the subscribe keyword — and produces nothing stronger', () => {
    assert.deepEqual(classify({ kind: 'bare' }, 'הצטרפות'), { kind: 'subscribe', source: 'keyword' });
    assert.deepEqual(classify({ kind: 'bare' }, 'שלום, מה נשמע?'), { kind: 'unknown' });
    // An affirmative on the bare address refers to nothing; it is not an intent.
    assert.deepEqual(classify({ kind: 'bare' }, 'כן'), { kind: 'unknown' });
  });
});

describe('D5: unsubscribe is honoured on EVERY tenant address', () => {
  it('on the unsubscribe address, with an empty body', () => {
    assert.deepEqual(classify({ kind: 'unsub', token: TOKEN_A }, ''),
      { kind: 'unsubscribe', token: TOKEN_A, source: 'address' });
  });

  it('on the confirmation address', () => {
    assert.deepEqual(classify({ kind: 'confirm', token: TOKEN_A }, 'הסר אותי'),
      { kind: 'unsubscribe', token: null, source: 'keyword' });
  });

  it('on a file-request address', () => {
    assert.deepEqual(classify({ kind: 'file', token: TOKEN_A }, 'הסר'),
      { kind: 'unsubscribe', token: null, source: 'keyword' });
  });

  it('on the bare catch-all', () => {
    assert.deepEqual(classify({ kind: 'bare' }, 'unsubscribe'),
      { kind: 'unsubscribe', token: null, source: 'keyword' });
  });

  it('does not fire on a message that merely mentions removal', () => {
    assert.deepEqual(classify({ kind: 'bare' }, 'אל תסירו אותי בבקשה'), { kind: 'unknown' });
  });

  it('in the subject of a mail with nothing (or nothing readable) below it, on every address', () => {
    const slots = [{ kind: 'subscribe' }, { kind: 'bare' }, { kind: 'confirm', token: TOKEN_A }, { kind: 'file', token: TOKEN_A }] as const;
    for (const slot of slots) for (const [subject, body] of [['הסר', ''], ['Unsubscribe', ''], ['הסירו אותי!', '\n> ציטוט'], ['ביטול', ''], ['הסר', 'שלום, יש לי כבר מספיק מיילים']] as const) {
      assert.equal(classify(slot, body, subject).kind, 'unsubscribe', `${slot.kind} ${subject} ${body}`);
    }
  });

  it('a sentence that only asks to leave, written in the subject', () => {
    const signature = 'נשלח מהטלפון שלי';
    for (const subject of ['לא רוצה, הסר', 'לא מעוניין, תסירו', 'לא רוצה לקבל יותר, הסירו אותי', 'Please remove me from your list']) {
      for (const body of ['', signature]) for (const slot of [{ kind: 'bare' }, { kind: 'subscribe' }, { kind: 'file', token: TOKEN_A }] as const) {
        assert.equal(classify(slot, body, subject).kind, 'unsubscribe', `${slot.kind} ${subject} / ${body}`);
      }
    }
    assert.equal(classify({ kind: 'bare' }, '', 'לא מעוניין').kind, 'unsubscribe');
    for (const [subject, body] of [['לא מעוניין', 'במשלוח לחנות, אבוא לקחת'], ['Re: הסירו אותי מהרשימה', ''], ['אל תסירו אותי', ''], ['איך מסירים כתמים', ''], ['קרם להסרה של כתמים', 'כמה עולה?']] as const) {
      assert.equal(classify({ kind: 'bare' }, body, subject).kind, 'unknown', `${subject} / ${body}`);
    }
  });

  it('a subject never starts anything, and never overrules what the person wrote below it', () => {
    assert.deepEqual(classify({ kind: 'bare' }, '', 'הצטרפות'), { kind: 'unknown' });
    assert.deepEqual(classify({ kind: 'bare' }, '', 'כן'), { kind: 'unknown' });
    assert.equal(classify({ kind: 'confirm', token: TOKEN_A }, 'כן', 'הסר').kind, 'confirm');
    assert.equal(classify({ kind: 'bare' }, 'אני רוצה לבטל את ההזמנה', 'ביטול').kind, 'unknown');
    assert.equal(classify({ kind: 'bare' }, '', 'אל תסירו אותי').kind, 'unknown');
  });

  it('in plain English, but not in an English letter about something else', () => {
    for (const body of ['remove me', 'Please remove me from your mailing list.', 'Unsubscribe me, thanks', 'stop sending me emails', 'I want to unsubscribe']) {
      assert.equal(classify({ kind: 'bare' }, body).kind, 'unsubscribe', body);
    }
    for (const body of ['please stop by the shop tomorrow', "please don't remove me", 'do not remove me', 'please remove this', 'remove the second item from the order', 'please send me your list', 'How do I remove stains?']) {
      assert.equal(classify({ kind: 'bare' }, body).kind, 'unknown', body);
    }
  });
});
