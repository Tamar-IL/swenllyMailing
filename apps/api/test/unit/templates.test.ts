/**
 * UX §4 — the Hebrew transactional copy, and the §4.0 rules that a machine can check.
 *
 * The rule that earns its own test is decision A9: NO HTTP LINK IN ANY MESSAGE WE SEND. The
 * whole product exists because a link on an unwhitelisted domain does not load for this
 * audience. A template that grows a "click here" is not a cosmetic regression — it is the
 * product's thesis broken in the one place nobody looks.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FormContent } from '../../src/domain/forms/model.ts';
import { mailedConsent } from '../../src/domain/forms/submit.ts';
import { TEMPLATE_IDS, assertTemplateRules, renderTemplate } from '../../src/domain/mail/templates.ts';

const params = {
  ownerName: 'הוצאת אור',
  ownerContact: 'owner@shop.co.il',
  at: new Date('2026-09-07T11:32:00Z'),
  pendingTtlDays: 7,
};

describe('UX §4.0: the rules every transactional message obeys', () => {
  for (const id of TEMPLATE_IDS) {
    it(`${id} satisfies every machine-checkable rule`, () => {
      const mail = renderTemplate(id, { ...params, ownerWelcomeText: 'תודה שהצטרפתם.' });
      assert.deepEqual(assertTemplateRules(mail), []);
    });

    it(`${id} carries the owner's identity block and no Swenlly-only sender`, () => {
      const mail = renderTemplate(id, params);
      assert.match(mail.textBody, /הוצאת אור/);
      assert.match(mail.textBody, /ההודעה נשלחה באמצעות Swenlly/);
    });
  }

  it('A9: not one template contains an http link', () => {
    for (const id of TEMPLATE_IDS) {
      const mail = renderTemplate(id, params);
      assert.doesNotMatch(mail.textBody, /https?:\/\//, `${id} must contain no link`);
    }
  });
});

describe('UX §4.1: the confirmation asks for a reply, not a click', () => {
  const mail = renderTemplate('subscribe_confirmation', params);

  it('puts the reply word alone on its own line (§4.0 rule 4)', () => {
    const lines = mail.textBody.split('\n');
    assert.ok(lines.includes('כן'), 'the word כן must sit alone on a line at maximum visual weight');
  });

  it('says explicitly that no link and no account are needed', () => {
    assert.match(mail.textBody, /אין צורך ללחוץ על שום קישור/);
    assert.match(mail.textBody, /אין צורך להירשם/);
  });

  it('renders AC-S5 to the recipient: doing nothing is safe and the request expires', () => {
    assert.match(mail.textBody, /אל תעשו כלום/);
    assert.match(mail.textBody, /תוך 7 ימים/);
  });

  it('honours a non-default TTL rather than printing a hard-coded 7', () => {
    const other = renderTemplate('subscribe_confirmation', { ...params, pendingTtlDays: 14 });
    assert.match(other.textBody, /תוך 14 ימים/);
  });

  it('the subject says what happened', () => {
    assert.equal(mail.subject, 'אישור הצטרפות לרשימת התפוצה של הוצאת אור');
  });

  it('stamps the request time in Hebrew-locale Israel time, never ISO', () => {
    assert.match(mail.textBody, /ב-07\/09\/2026 בשעה 14:32/);
    assert.doesNotMatch(mail.textBody, /\d{4}-\d{2}-\d{2}T/);
  });
});

describe('UX §4.2: the welcome', () => {
  it('includes the owner-editable paragraph when there is one, and reads fine without it', () => {
    const withText = renderTemplate('welcome', { ...params, ownerWelcomeText: 'שלום וברוכים הבאים.' });
    assert.match(withText.textBody, /שלום וברוכים הבאים\./);
    const without = renderTemplate('welcome', { ...params, ownerWelcomeText: null });
    assert.deepEqual(assertTemplateRules(without), []);
    assert.match(without.textBody, /ההצטרפות שלכם אושרה/);
  });
});

describe('the confirmation of a sign-up form', () => {
  it('quotes the consent sentence, wrapped, and without it says nothing about one', () => {
    const consentText = `${'אני מבקש לקבל הודעות ודברי פרסומת מהחנות. '.repeat(6).trim()}\nאפשר להפסיק בכל רגע.`;
    const mail = renderTemplate('form_confirmation', { ...params, consentText });
    assert.deepEqual(assertTemplateRules(mail), []);
    assert.ok(mail.textBody.replace(/\s+/g, ' ').includes(consentText.replace(/\s+/g, ' ')));
    assert.ok(!renderTemplate('form_confirmation', params).textBody.includes('אתם מסכימים'));
  });
  it('somebody on the list already is told so, and is asked for a yes only when it would add something', () => {
    const asks = (reason: string) => { const m = renderTemplate('form_already_member', { ...params, reason }); assert.deepEqual(assertTemplateRules(m), []); assert.match(m.textBody, /כבר רשומה ומאושרת/); return /^כן$/m.test(m.textBody); };
    assert.deepEqual(['nothing', 'topics', 'details'].map(asks), [false, true, true]);
  });
  it('leaves out a link the owner wrote into the sentence, and the evidence quotes the same words', () => {
    assert.equal(mailedConsent({ consent: 'אני מסכים לתנאים https://x.example/t של החנות' } as FormContent), 'אני מסכים לתנאים של החנות');
  });
});

describe('D6: the clarification', () => {
  const mail = renderTemplate('confirm_clarification', params);

  it('uses the designer\'s sentence verbatim', () => {
    assert.match(mail.textBody, /לא הצלחנו לקרוא את התשובה\. כדי לאשר, השיבו במילה "כן" בלבד\./);
  });

  it('repeats the word alone on its own line, like the confirmation does', () => {
    assert.ok(mail.textBody.split('\n').includes('כן'));
  });

  it('reassures that nothing will be sent without a confirmation', () => {
    assert.match(mail.textBody, /לא תקבלו מאיתנו שום הודעה/);
  });
});

describe('UX §4.3: the unsubscribe acknowledgement', () => {
  const mail = renderTemplate('unsubscribe_ack', params);

  it('states the removal is done and final', () => {
    assert.match(mail.textBody, /הוסרתם מרשימת התפוצה/);
    assert.match(mail.textBody, /לא יישלחו אליכם עוד הודעות/);
  });

  it('offers the way back, which is why its Reply-To must reach a machine and not the owner', () => {
    assert.match(mail.textBody, /השיבו להודעה הזו במילה "הצטרפות"/);
  });

  it('contains no "are you sure" — a second confirmation would itself be an unlawful send', () => {
    assert.doesNotMatch(mail.textBody, /בטוחים|לאשר את ההסרה/);
  });
});
