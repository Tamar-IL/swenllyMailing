/**
 * apps/api/test/unit/fileTemplates.test.ts — the file-delivery copy (UX §4.4 to §4.7).
 *
 * The regression case first, because it is why this file exists.
 *
 * **BUG, caught by the AC-F4 "no lane available" case, 2026-09-08.** `{ownerName}` and
 * `{ownerContact}` are free text a customer types into the settings screen, and they are
 * interpolated into lines that already carry fixed copy. With a realistic Hebrew business name
 * the §4.7 line `מה אפשר לעשות: ...` crossed the §4.0 rule-2 ceiling of 72 characters — and
 * because `sendMailHandler` ENFORCES those rules, the refusal mail did not merely look wrong, it
 * **threw at send time and the requester received nothing at all**. The job sat in `queued` with
 * the violation in `last_error` and no human-visible symptom: a silently invisible automation,
 * which is precisely the failure mode this product is built against.
 *
 * Root cause: unbounded interpolation into a length-constrained line. Fix: `wrap72`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertTemplateRules, rejectionCopy, renderTemplate, wrap72, type RejectionCase, type TemplateId,
} from '../../src/domain/mail/templates.ts';

const AT = new Date('2026-09-08T12:34:00.000Z');

/** A realistic long Hebrew business name and a long contact address. Neither is bounded anywhere. */
const LONG_OWNER = 'מוסדות תלמוד תורה וישיבת בני הישיבות דחסידי סאדיגורה בירושלים ת"ו';
const LONG_CONTACT = 'mazkirut.hanhala.mosdot@ttorah-benei-hayeshivot-sadigura.example.co.il';

const FILE_TEMPLATES: TemplateId[] = [
  'file_delivery_attachment', 'file_delivery_private_share', 'file_request_confirm',
  'file_request_rejected',
];

const REJECTIONS: RejectionCase[] = [
  'token_unknown', 'token_revoked', 'token_expired', 'file_deleted', 'rate_limited',
  'confirmation_expired', 'lane_unavailable',
];

describe('file templates: the 72-character rule survives an unbounded owner name', () => {
  for (const id of FILE_TEMPLATES) {
    it(`${id} obeys the §4.0 rules with a long owner name and contact`, () => {
      const copy = rejectionCopy('lane_unavailable', LONG_OWNER, LONG_CONTACT);
      const mail = renderTemplate(id, {
        ownerName: LONG_OWNER, ownerContact: LONG_CONTACT, at: AT,
        fileName: 'מערכת שעות לשנת הלימודים תשפ"ז — מחזור א׳ ומחזור ב׳.pdf',
        fileSize: '2.4 MB',
        recipientEmail: 'a-rather-long-address@some-long-domain.example.co.il',
        reason: copy.reason, remedy: copy.remedy,
      });
      assert.deepEqual(assertTemplateRules(mail), [], `${id} violated the §4.0 rules`);
    });
  }

  for (const reason of REJECTIONS) {
    it(`the §4.7 refusal for "${reason}" fits, with a long owner name`, () => {
      const copy = rejectionCopy(reason, LONG_OWNER, LONG_CONTACT);
      const mail = renderTemplate('file_request_rejected', {
        ownerName: LONG_OWNER, ownerContact: LONG_CONTACT, at: AT,
        reason: copy.reason, remedy: copy.remedy,
      });
      assert.deepEqual(assertTemplateRules(mail), []);
      assert.ok(mail.textBody.includes('הסיבה:'));
      assert.ok(mail.textBody.includes('מה אפשר לעשות:'));
    });
  }

  it('every rejection case has distinct, non-empty copy', () => {
    const seen = new Set<string>();
    for (const reason of REJECTIONS) {
      const copy = rejectionCopy(reason, 'שם', 'a@b.example');
      assert.ok(copy.reason.trim() !== '' && copy.remedy.trim() !== '', reason);
      seen.add(`${copy.reason}|${copy.remedy}`);
    }
    // The three token cases deliberately share one wording (§4.7's table groups them).
    assert.equal(seen.size, REJECTIONS.length - 2);
  });
});

describe('wrap72', () => {
  it('leaves a short line alone', () => {
    assert.deepEqual(wrap72('שלום'), ['שלום']);
  });

  it('breaks on spaces and never exceeds the limit', () => {
    const line = 'מה אפשר לעשות: '.repeat(12);
    for (const out of wrap72(line)) assert.ok(out.length <= 72, JSON.stringify(out));
  });

  it('hard-splits a single unbreakable token rather than emitting an over-long line', () => {
    const out = wrap72(`x${'y'.repeat(200)}`);
    assert.ok(out.length > 1);
    for (const l of out) assert.ok(l.length <= 72);
    assert.equal(out.join(''), `x${'y'.repeat(200)}`);
  });

  it('preserves the words', () => {
    const words = 'aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll mmm nnn ooo ppp qqq rrr sss';
    assert.equal(wrap72(words).join(' '), words);
  });
});

describe('file templates: the content the recipient actually needs', () => {
  const base = { ownerName: 'חנות הספרים', ownerContact: 'shop@example.com', at: AT };

  it('§4.4 tells the recipient the file was sent only to their own address', () => {
    const mail = renderTemplate('file_delivery_attachment', {
      ...base, fileName: 'a.pdf', fileSize: '1 MB', recipientEmail: 'x@y.example',
    });
    assert.equal(mail.subject, 'הקובץ שביקשתם: a.pdf');
    assert.ok(mail.textBody.includes('הקובץ נשלח רק לכתובת הזו, שממנה הגיעה הבקשה.'));
    assert.ok(mail.textBody.includes('"שוב"'), 'the recovery path is named');
  });

  it('§4.5 pre-explains the Google message and the six-digit code, and links to nothing', () => {
    const mail = renderTemplate('file_delivery_private_share', {
      ...base, fileName: 'b.pdf', fileSize: '60 MB', recipientEmail: 'x@y.example',
    });
    assert.ok(mail.textBody.includes('הודעה מגוגל'));
    assert.ok(mail.textBody.includes('קוד בן שש ספרות'));
    assert.ok(mail.textBody.includes('אין צורך בחשבון גוגל'));
    assert.ok(mail.textBody.includes('x@y.example'));
    assert.ok(!/https?:\/\//.test(mail.textBody), 'the only link lives in Google\'s own notification');
  });

  it('§4.6 asks for "כן" on its own line and promises nothing is sent without it', () => {
    const mail = renderTemplate('file_request_confirm', { ...base, fileName: 'c.pdf' });
    assert.ok(mail.textBody.split('\n').includes('כן'), 'the reply word sits alone (§4.0 rule 4)');
    assert.ok(mail.textBody.includes('בלי אישור לא יישלח דבר'));
    assert.ok(mail.textBody.includes('זו הפעם הראשונה'));
    assert.ok(mail.textBody.includes('24 שעות'));
  });
});
