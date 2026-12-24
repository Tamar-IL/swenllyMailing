/**
 * apps/api/src/domain/mail/templates.ts — the Hebrew transactional copy (UX flows §4).
 *
 * The copy is implemented AS WRITTEN in `docs/design/11-ux-flows.md §4`. It is not paraphrased,
 * shortened or "improved" here: the wording is a product decision made by the product-designer
 * and, in the unsubscribe case, a legal one.
 *
 * Every message obeys the §4.0 rules, and the ones that are code-enforceable are enforced by
 * `assertTemplateRules()` at the bottom, which the unit test runs over every rendered template:
 *   - plain text is the real message; there is no HTML part in this phase;
 *   - zero images, zero tracking pixels, zero web fonts;
 *   - NO HTTP LINKS ANYWHERE (decision A9 — a link on an unwhitelisted domain does not load,
 *     and this audience's browsers cannot open arbitrary URLs);
 *   - the action is a reply, and the reply word sits alone on its own line;
 *   - the subject says what happened, not what we want;
 *   - every message ends with the owner's identity block.
 *
 * §8 of the architecture does not name a `domain/mail/` module. It is added here because the
 * templates are shared by subscribe, file-request and broadcast, and putting them under any one
 * of those would make the other two import across a sibling boundary. Flagged in the handoff
 * note rather than done silently.
 */
import { RLM, formatIsraeliDateTime } from '../../lib/hebrew.ts';
import type { DigestContent } from '../digest/compose.ts';
import { comingBackLines, confirmMail, helpMail, menuMail, type PreferenceMail } from '../../i18n/preferences.he.ts';

export type TemplateId =
  | 'subscribe_confirmation'
  /** A sign-up form was filled in with this address (`domain/forms/submit.ts`). Says nothing of what was typed: a stranger may have typed it. */
  | 'form_confirmation'
  /** The same, for an address that is already on the list. */
  | 'form_already_member'
  | 'welcome'
  | 'subscribe_already_active'
  | 'unsubscribe_ack'
  | 'confirm_clarification'
  // Phase 6 — file delivery (UX §4.4 to §4.7)
  | 'file_delivery_attachment'
  | 'file_delivery_private_share'
  | 'file_request_confirm'
  | 'file_request_rejected'
  /** D9 — the owner's daily digest (UX §4.11). The one template addressed to the OWNER, not a
   *  recipient/requester, which is why it opens `שלום {ownerName},` rather than the bare `שלום,`
   *  every other template uses (§4.0 rule 10 is about never inferring a RECIPIENT'S name from a
   *  forgeable `From` header — it says nothing about addressing the tenant by their own,
   *  self-chosen `display_name`, which every other template already interpolates as `{ownerName}`
   *  in its subject line). */
  | 'owner_digest'
  /** FT-2 B1 — the ONE first-contact mail to an imported person. Purely transactional: who asked,
   *  reply כן to join, reply לא ביקשתי (or ignore) and you will hear nothing more. Never reuses
   *  `subscribe_confirmation`. Sent once ever per (tenant, address). No link of any kind. */
  | 'import_invite'
  /** The preference centre by mail (`domain/preferences/`): the numbered list, "I did not understand", what changed. */
  | 'preference_menu'
  | 'preference_help'
  | 'preference_confirm';

export type TemplateParams = {
  ownerName: string;
  ownerContact: string;
  /** Optional owner-editable paragraph in the welcome mail (UX §4.2), capped at ~400 chars. */
  ownerWelcomeText?: string | null;
  at: Date;
  /** Days a PENDING row survives — rendered to the recipient in §4.1. */
  pendingTtlDays?: number;
  /** unsubscribe_ack only: the owner chose to ask why (`domain/subscribe/reason.ts`). */
  askReason?: boolean;
  /** File-delivery parameters (UX §4.4 to §4.7). */
  fileName?: string;
  fileSize?: string;
  recipientEmail?: string;
  /** Drive connection tier, UX §5.2 — the connected-owner variant's `{ownerDriveEmail}`. */
  ownerDriveEmail?: string;
  reason?: string;
  remedy?: string;
  /** D9 — the already-composed digest content (`domain/digest/compose.ts`'s pure output). Carried
   *  through the job payload as DATA (subject fragment + Hebrew lines), not as rendered text: see
   *  `jobs/handlers/digest.ts`'s header for why the digest's numbers cannot be re-derived from
   *  `tenant + at` the way every other template's params can, and so cannot follow `send.ts`'s
   *  usual "render at send time from an instant" rule. */
  digest?: DigestContent;
  /** owner_digest only: the owner's saved screen language. */
  lang?: 'he' | 'en';
  /** form_confirmation: the published consent sentence, as `mailedConsent` cleaned it. */
  consentText?: string;
  /** form_already_member: names of left-out topics that a "כן" brings back. */
  comingBack?: string[];
  preferences?: PreferenceMail;
};

export type RenderedMail = { subject: string; textBody: string };

/** UX §4.0 rule 6: every message ends with the owner's identity block and one quiet Swenlly line. */
const signature = (p: TemplateParams): string =>
  ['--', ...wrap72(p.ownerName), ...wrap72(RLM + p.ownerContact), 'ההודעה נשלחה באמצעות Swenlly'].join('\n');

const render = (subject: string, lines: string[], p: TemplateParams): RenderedMail => ({
  subject,
  textBody: `${lines.join('\n')}\n\n${signature(p)}\n`,
});

/** UX §4.1 — the double-opt-in confirmation. Reply-To is `cust-<id>+confirm-<token>@`. */
function subscribeConfirmation(p: TemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  const ttl = p.pendingTtlDays ?? 7;
  return render(`אישור הצטרפות לרשימת התפוצה של ${p.ownerName}`, [
    'שלום,',
    '',
    ...wrap72(`קיבלנו מהכתובת הזו בקשה להצטרף לרשימת התפוצה של ${p.ownerName}.`),
    '',
    'כדי לאשר, השיבו להודעה הזו במילה:',
    '',
    'כן',
    '',
    'זה הכול. אין צורך ללחוץ על שום קישור ואין צורך להירשם לשום דבר.',
    '',
    'אם לא ביקשתם להצטרף — אל תעשו כלום. בלי אישור מכם לא תקבלו שום הודעה,',
    `והבקשה תימחק מעצמה בתוך ${ttl} ימים.`,
    '',
    `הבקשה התקבלה ב-${date} בשעה ${time}.`,
  ], p);
}

/** The same question as `subscribeConfirmation`, for somebody who may not have asked: it names the form, and "לא ביקשתי" ends it. */
function formConfirmation(p: TemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  const ttl = p.pendingTtlDays ?? 7;
  return render(`אישור הצטרפות לרשימת התפוצה של ${p.ownerName}`, [
    'שלום,',
    '',
    ...wrap72(`בטופס ההרשמה של ${p.ownerName} מילאו את הכתובת הזו וביקשו להצטרף לרשימת התפוצה.`),
    '',
    ...(p.consentText ? ['למה אתם מסכימים אם תשיבו "כן":', '', ...p.consentText.split('\n').flatMap((l) => wrap72(l)), ''] : []),
    'כדי לאשר, השיבו להודעה הזו במילה:',
    '',
    'כן',
    '',
    'זה הכול. אין צורך ללחוץ על שום קישור. רק אחרי התשובה תצטרפו,',
    'והפרטים שמולאו בטופס יישמרו.',
    '',
    'לא אתם ביקשתם? אל תעשו כלום, ולא תקבלו שום הודעה.',
    'אפשר גם להשיב: לא ביקשתי. אז לא נשלח שוב אישור כזה.',
    '',
    `הבקשה התקבלה ב-${date} בשעה ${time}, ותימחק מעצמה בתוך ${ttl} ימים.`,
  ], p);
}

/** They are on the list already. Nothing to do, unless they want what was ticked now. It goes to their own mailbox only; the page never says it. */
function formAlreadyMember(p: TemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  // `reason`: what a "כן" would still add. What was typed or ticked is not repeated: a stranger may have done it.
  const back = p.comingBack ?? [];
  const ask = back.length > 0 ? [...comingBackLines(back).flatMap((l) => wrap72(l)), 'כדי לאשר,']
    : p.reason === 'topics' ? ['בטופס נבחרו גם נושאים שעוד לא קיבלתם. כדי להוסיף אותם,']
    : p.reason === 'details' ? ['בטופס מולאו גם פרטים נוספים. כדי שנוסיף מה שעוד חסר,'] : [];
  const more = ask.length > 0 ? [...ask, 'השיבו להודעה הזו במילה:', '', 'כן', ''] : [];
  return render(`אתם כבר ברשימת התפוצה של ${p.ownerName}`, [
    'שלום,',
    '',
    ...wrap72(`בטופס ההרשמה של ${p.ownerName} מילאו את הכתובת הזו.`),
    'היא כבר רשומה ומאושרת, ותמשיכו לקבל את ההודעות כרגיל.',
    ...(more.length > 0 ? [] : ['אין צורך לעשות דבר.']),
    '',
    ...more,
    'לא אתם מילאתם את הטופס? אפשר להתעלם. שום דבר לא השתנה.',
    'רוצים להפסיק לקבל הודעות? השיבו במילה: הסר',
    '',
    `הטופס מולא ב-${date} בשעה ${time}.`,
  ], p);
}

/**
 * FT-2 B1 `import_invite`. English gloss: *{ownerName} added this address to their contact list
 * and asks whether you want to receive their messages. To join, reply כן to this message. If you
 * did not ask for this, reply לא ביקשתי, or ignore it: you will not be contacted again. Nothing is
 * sent to you unless you reply כן. The request expires after {ttl} days.* Text is final only after
 * counsel (doc 24 B1).
 */
function importInvite(p: TemplateParams): RenderedMail {
  const ttl = p.pendingTtlDays ?? 7;
  return render(`${p.ownerName} מבקש/ת לשלוח לכם הודעות — נדרש אישור`, [
    'שלום,',
    '',
    ...wrap72(`${p.ownerName} הוסיף/ה את הכתובת הזו לרשימת אנשי הקשר שלו/ה ושואל/ת אם תרצו לקבל ממנו/ה הודעות.`),
    '',
    'כדי להצטרף, השיבו להודעה הזו במילה:',
    '',
    'כן',
    '',
    'אם לא ביקשתם את זה, השיבו:',
    '',
    'לא ביקשתי',
    '',
    ...wrap72(`או התעלמו מההודעה. לא תקבלו שום הודעה נוספת. בלי תשובה מכם לא יישלח אליכם דבר, והבקשה תימחק מעצמה בתוך ${ttl} ימים.`),
    '',
    'אין צורך ללחוץ על שום קישור.',
  ], p);
}

/** UX §4.2 — the welcome, sent only after a confirmed consent record exists. */
function welcome(p: TemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  const lines = [
    'שלום,',
    '',
    `ההצטרפות שלכם אושרה ב-${date} בשעה ${time}.`,
    ...wrap72(`מעכשיו תקבלו לכתובת הזו את ההודעות של ${p.ownerName}.`),
  ];
  const ownerText = (p.ownerWelcomeText ?? '').trim();
  // The owner's own paragraph is free text capped at ~400 chars by the settings screen — a
  // paragraph, so its own newlines are kept and each of its lines is wrapped in turn.
  if (ownerText !== '') lines.push('', ...wrapParagraph(ownerText));
  lines.push(
    '',
    'להסרה בכל רגע: בתחתית כל הודעה שתקבלו מופיעה כתובת להסרה.',
    'מייל ריק אליה מסיר אתכם מיד. אין צורך בשום קישור.',
  );
  return render(`ההצטרפות אושרה — ${p.ownerName}`, lines, p);
}

/**
 * Decision B4 (`docs/design/13-orchestrator-decisions.md` Round 3) — a short acknowledgement when
 * an already-ACTIVE address sends another subscribe request. Not in UX §4's original table: the
 * flow it was written against (§4.1) covers a NEW request only, and a repeat request from a
 * confirmed subscriber fell through to silence. Silence here is the "invisible automation" risk
 * PRD §10 risk 3 names in miniature — the person gets no evidence their email was ever read — so
 * this is a direct reply to that DMARC-verified request, the same class as the confirmation mail
 * (a service reply, not marketing), and it is rate-gate-bounded exactly like every other reply
 * because it is sent from inside the same gated inbound pipeline.
 *
 * English gloss: *We received another request from this address to join {ownerName}'s mailing
 * list. This address is already registered and confirmed, so no further action is needed — you
 * will keep receiving {ownerName}'s messages as usual. Every message you receive carries a
 * removal address at the bottom; an empty email to it removes you immediately.*
 */
function subscribeAlreadyActive(p: TemplateParams): RenderedMail {
  return render(`כבר רשומים לרשימת התפוצה של ${p.ownerName}`, [
    'שלום,',
    '',
    ...wrap72(`קיבלנו מהכתובת הזו בקשה נוספת להצטרף לרשימת התפוצה של ${p.ownerName}.`),
    'הכתובת הזו כבר רשומה ומאושרת, ולא נדרשת פעולה נוספת.',
    '',
    ...wrap72(`תמשיכו לקבל את ההודעות של ${p.ownerName} כרגיל.`),
    '',
    'אם ברצונכם להסיר את עצמכם, בתחתית כל הודעה שתקבלו מופיעה כתובת',
    'להסרה. מייל ריק אליה מסיר אתכם מיד.',
  ], p);
}

/**
 * UX §4.3 — the unsubscribe acknowledgement. This is the ONLY message ever sent after an
 * unsubscribe, it is sent ONCE, and nothing follows it. A second "are you sure?" would itself be
 * an unlawful send.
 */
function unsubscribeAck(p: TemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  return render(`הוסרתם מרשימת התפוצה של ${p.ownerName}`, [
    'שלום,',
    '',
    ...wrap72(`קיבלנו את בקשתכם. הוסרתם מרשימת התפוצה של ${p.ownerName}`),
    `ב-${date} בשעה ${time}. לא יישלחו אליכם עוד הודעות.`,
    '',
    'אם זו הייתה טעות ותרצו לחזור, השיבו להודעה הזו במילה "הצטרפות".',
    // After the fact and optional, and it says both: nobody may think the removal waits for an answer.
    ...(p.askReason ? ['', 'ההסרה כבר בוצעה, ואין צורך לענות. אם תרצו לספר למה,', 'השיבו במספר אחד:', '', '1. יותר מדי הודעות', '2. התוכן לא מתאים לי', '3. לא ביקשתי להצטרף', '4. סיבה אחרת'] : []),
  ], p);
}

/**
 * Decision D6 — the clarification. Sent ONCE when a reply on a confirmation address cannot be
 * read as an affirmative; the subscriber stays PENDING. The sentence is the designer's, verbatim
 * (`11-ux-flows.md §8 concern 6`).
 */
function confirmClarification(p: TemplateParams): RenderedMail {
  return render('לא הצלחנו לקרוא את התשובה', [
    'שלום,',
    '',
    'לא הצלחנו לקרוא את התשובה. כדי לאשר, השיבו במילה "כן" בלבד.',
    '',
    'כן',
    '',
    'עד שנקבל אישור לא תקבלו מאיתנו שום הודעה.',
    'אם לא ביקשתם להצטרף — אל תעשו כלום, והבקשה תימחק מעצמה.',
  ], p);
}

// ---------------------------------------------------------------------------------------------
// Phase 6 — file delivery (UX §4.4 to §4.7). Same discipline: the copy is the designer's, and it
// is reproduced rather than rewritten. Every one of these is sent ONLY to a DMARC-verified
// sender's own address (UX §4.7's hard rule: a message that fails sender verification gets
// nothing at all, because replying would make us the spoofer's delivery mechanism).
// ---------------------------------------------------------------------------------------------

/**
 * Wrap one line to the §4.0 rule-2 ceiling of 72 characters, breaking on spaces.
 *
 * WHY THIS EXISTS, and it is not cosmetic: every line below interpolates `{ownerName}` and
 * `{ownerContact}`, which are FREE TEXT a customer types into the settings screen and are not
 * length-bounded anywhere. `assertTemplateRules` is enforced in `sendMailHandler`, so a long
 * business name does not produce an ugly email — it produces a message that **throws at send
 * time and never reaches the recipient**. Caught by the AC-F4 "no lane available" case, where a
 * refusal mail silently failed to send: exactly the invisible-automation failure this codebase
 * is built against.
 *
 * INTEGRATION STEP (decision C5): the Phase-2 templates above were flagged with the same latent
 * risk and are now wrapped too. EVERY interpolation of an unbounded value — `{ownerName}`, the
 * owner's editable welcome paragraph, `{fileName}` — goes through this function. A wrapped line
 * reads slightly worse than a hand-set one; a message that never leaves reads not at all.
 */
export function wrap72(line: string, limit = 72): string[] {
  if (line.length <= limit) return [line];
  const out: string[] = [];
  let current = '';
  for (const word of line.split(' ')) {
    if (current === '') { current = word; continue; }
    if (`${current} ${word}`.length <= limit) { current = `${current} ${word}`; continue; }
    out.push(current);
    current = word;
  }
  if (current !== '') out.push(current);
  // A single unbreakable token (a very long address) still has to fit: hard-split it.
  return out.flatMap((l) => (l.length <= limit ? [l] : hardSplit(l, limit)));
}

/**
 * Wrap a PARAGRAPH: free text that may already contain its own newlines (the owner's welcome
 * text, UX §4.2). Each existing line is wrapped in turn, so the owner's own paragraph breaks
 * survive and only over-long lines are re-flowed.
 */
export const wrapParagraph = (text: string, limit = 72): string[] =>
  text.split('\n').flatMap((line) => wrap72(line, limit));

const hardSplit = (s: string, limit: number): string[] => {
  const parts: string[] = [];
  for (let i = 0; i < s.length; i += limit) parts.push(s.slice(i, i + limit));
  return parts;
};

/** §4.0 rule 8: a line that BEGINS with an LTR token gets a RIGHT-TO-LEFT MARK so it does not jump. */
const ltrLine = (s: string): string => (/^[\x21-\x7e]/.test(s) ? RLM + s : s);

/** C5: a file name is unbounded free text too, so the line it produces is wrapped like the rest. */
const fileLine = (p: TemplateParams): string[] =>
  wrap72(ltrLine(`${p.fileName ?? ''}${p.fileSize ? ` (${p.fileSize})` : ''}`));

/** UX §4.4 — the attachment lane. Reply-To is the same `+file-<token>@`, so "שוב" works. */
function fileDeliveryAttachment(p: TemplateParams): RenderedMail {
  return render(`הקובץ שביקשתם: ${p.fileName ?? ''}`, [
    'שלום,',
    '',
    'מצורף להודעה הזו הקובץ שביקשתם:',
    ...fileLine(p),
    '',
    'הקובץ נשלח רק לכתובת הזו, שממנה הגיעה הבקשה.',
    '',
    'לא רואים את הקובץ המצורף? ייתכן שתוכנת הסינון או שרת',
    'הדואר הסירו אותו. השיבו להודעה הזו במילה "שוב", ונשלח',
    'אותו שוב בדרך אחרת.',
  ], p);
}

/**
 * UX §4.5 — the private-share lane. The one flow with an unavoidable link, and we still do not
 * write one: the link lives inside Google's OWN notification, on a domain this audience can open
 * by definition. Our message's whole job is to make that second, foreign email *expected*.
 */
function fileDeliveryPrivateShare(p: TemplateParams): RenderedMail {
  // UX §5.2's connected-owner variant, selected at SEND time by which lane actually served the
  // request — never guessed at render time. The unconnected/default lines below are UX §4.5,
  // unchanged.
  const connected = typeof p.ownerDriveEmail === 'string' && p.ownerDriveEmail.length > 0;
  return render(`הקובץ שביקשתם: ${p.fileName ?? ''}`, [
    'שלום,',
    '',
    ...(connected
      ? [
          ...wrap72(`הקובץ שביקשתם גדול מדי לשליחה כקובץ מצורף, ולכן ${p.ownerName} שיתפ/ה`),
          'אותו איתכם באופן פרטי, ישירות מחשבון ה-Google Drive שלו/שלה:',
        ]
      : [
          'הקובץ שביקשתם גדול מדי לשליחה כקובץ מצורף, ולכן שיתפנו',
          'אותו איתכם באופן פרטי בגוגל דרייב:',
        ]),
    ...fileLine(p),
    '',
    'מה קורה עכשיו:',
    '',
    ...(connected
      ? [
          ...wrap72(`1. בדקות הקרובות תגיע לתיבה הזו הודעה מגוגל, בשם ${ltrLine(p.ownerDriveEmail ?? '')},`),
          '   בנושא שיתוף הקובץ.',
        ]
      : ['1. בדקות הקרובות תגיע לתיבה הזו הודעה מגוגל בנושא שיתוף הקובץ.']),
    '2. פתחו אותה ולחצו על כפתור פתיחת הקובץ שבתוכה.',
    '3. אם תתבקשו לאמת את הכתובת — גוגל ישלח לכאן קוד בן שש ספרות.',
    '   הזינו אותו, וזהו.',
    '',
    'אין צורך בחשבון גוגל ואין צורך להירשם לשום דבר.',
    '',
    ...wrap72(`הקובץ שותף אך ורק עם הכתובת ${p.recipientEmail ?? ''}.`),
    'מכתובת אחרת לא ניתן לפתוח אותו.',
    '',
    'לא הגיעה הודעה מגוגל תוך עשר דקות? בדקו בתיקיית הספאם,',
    'ואם אינה שם — השיבו להודעה הזו במילה "שוב".',
  ], p);
}

/**
 * UX §4.6 — decision A3's confirm-to-receive. `research/03` specifies a confirmation LINK; a link
 * cannot be used for this audience, so the confirmation is a REPLY — which preserves the security
 * property exactly: an attacker who forged the `From` does not control that mailbox and cannot
 * send the reply.
 */
function fileRequestConfirm(p: TemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  return render(`אישור לקבלת הקובץ ${p.fileName ?? ''}`, [
    'שלום,',
    '',
    ...wrap72(`התקבלה מהכתובת הזו בקשה לקבל את הקובץ "${p.fileName ?? ''}" מ${p.ownerName}.`),
    '',
    'זו הפעם הראשונה שאנחנו מקבלים בקשה מהכתובת הזו, ולכן לפני',
    'שאנחנו שולחים את הקובץ אנחנו מבקשים אישור אחד קצר.',
    '',
    'כדי לקבל את הקובץ, השיבו להודעה הזו במילה:',
    '',
    'כן',
    '',
    'אם לא ביקשתם את הקובץ — אל תעשו כלום. בלי אישור לא יישלח דבר,',
    'והבקשה תימחק מעצמה בתוך 24 שעות.',
    '',
    `הבקשה התקבלה ב-${date} בשעה ${time}.`,
  ], p);
}

/** UX §4.7 — a refusal, sent ONLY to a verified sender. `reason` and `remedy` are a closed set. */
function fileRequestRejected(p: TemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  return render('לא הצלחנו לשלוח את הקובץ', [
    'שלום,',
    '',
    `קיבלנו את בקשתכם ב-${date} בשעה ${time}, אבל לא הצלחנו`,
    'לשלוח את הקובץ.',
    '',
    ...wrap72(`הסיבה: ${p.reason ?? ''}`),
    '',
    ...wrap72(`מה אפשר לעשות: ${p.remedy ?? ''}`),
  ], p);
}

/** §4.7's table, as data. The wording is the designer's; only the substitutions are ours. */
export type RejectionCase =
  | 'token_unknown' | 'token_revoked' | 'token_expired' | 'file_deleted'
  | 'rate_limited' | 'confirmation_expired' | 'lane_unavailable';

export function rejectionCopy(
  reason: RejectionCase, ownerName: string, ownerContact: string,
): { reason: string; remedy: string } {
  switch (reason) {
    case 'token_unknown':
    case 'token_revoked':
    case 'token_expired':
      return {
        reason: 'כתובת הבקשה כבר אינה בתוקף.',
        remedy: `בקשו מ${ownerName} את ההודעה המעודכנת עם הקובץ.`,
      };
    case 'file_deleted':
      return {
        reason: 'הקובץ כבר אינו זמין.',
        remedy: `אפשר לפנות ישירות ל${ownerName} בכתובת ${ownerContact}.`,
      };
    case 'rate_limited':
      return {
        reason: 'התקבלו יותר מדי בקשות מהכתובת הזו בשעה האחרונה.',
        remedy: `נסו שוב בעוד שעה. אם זו טעות, פנו ל${ownerName}.`,
      };
    case 'confirmation_expired':
      return {
        reason: 'בקשת האישור פגה אחרי 24 שעות.',
        remedy: 'שלחו את הבקשה שוב, והפעם השיבו "כן" להודעת האישור.',
      };
    case 'lane_unavailable':
      // Not in the §4.7 table: the case where every lane is disabled or cannot carry the file.
      // Added rather than reusing "no longer valid", which would be a lie — the token is fine.
      return {
        reason: 'לא הצלחנו להכין את הקובץ למשלוח כרגע.',
        remedy: `נסו שוב מאוחר יותר, או פנו ל${ownerName} בכתובת ${ownerContact}.`,
      };
  }
}

/**
 * D9 — UX §4.11. `p.digest` is required in practice (`jobs/handlers/digest.ts` always supplies
 * it); a missing one renders a one-line stand-in rather than throwing, because a template that
 * throws on a malformed payload sends NOTHING (the AC-F4 "invisible automation" failure this
 * codebase is built against, `templates.ts`'s own file header) — better a visibly broken digest an
 * owner can complain about than a silently missing one.
 */
function ownerDigest(p: TemplateParams): RenderedMail {
  const content = p.digest ?? { subjectFragment: 'שגיאה בהכנת הסיכום', lines: ['לא הצלחנו להכין את תוכן הסיכום היום.'] };
  if (p.lang === 'en') {
    // To the owner, so it follows the owner's saved language. Nothing a reader gets reads `lang`.
    return {
      subject: `Swenlly · Daily summary: ${content.subjectFragment}`,
      textBody: `${[`Hello ${p.ownerName},`, '', ...content.lines].join('\n')}\n\n${['--', ...wrap72(p.ownerName), ...wrap72(p.ownerContact), 'Sent with Swenlly'].join('\n')}\n`,
    };
  }
  return render(`Swenlly · סיכום יומי: ${content.subjectFragment}`, [
    `שלום ${p.ownerName},`,
    '',
    ...content.lines,
  ], p);
}

const preference = (compose: typeof confirmMail) => (p: TemplateParams): RenderedMail => {
  const mail = compose(p.ownerName, p.preferences ?? { topics: [], general: true, pausedUntil: null, pauseOffered: false, topicsOnly: false });
  return render(mail.subject, mail.textBody.split('\n').flatMap((l) => wrap72(ltrLine(l))), p);
};

const TEMPLATES: Record<TemplateId, (p: TemplateParams) => RenderedMail> = {
  subscribe_confirmation: subscribeConfirmation,
  form_confirmation: formConfirmation,
  form_already_member: formAlreadyMember,
  welcome,
  subscribe_already_active: subscribeAlreadyActive,
  unsubscribe_ack: unsubscribeAck,
  confirm_clarification: confirmClarification,
  file_delivery_attachment: fileDeliveryAttachment,
  file_delivery_private_share: fileDeliveryPrivateShare,
  file_request_confirm: fileRequestConfirm,
  file_request_rejected: fileRequestRejected,
  owner_digest: ownerDigest,
  import_invite: importInvite,
  preference_menu: preference(menuMail),
  preference_help: preference(helpMail),
  preference_confirm: preference(confirmMail),
};

export function renderTemplate(id: TemplateId, params: TemplateParams): RenderedMail {
  const fn = TEMPLATES[id];
  if (!fn) throw new Error(`unknown mail template: ${id}`);
  return fn(params);
}

export const TEMPLATE_IDS = Object.keys(TEMPLATES) as TemplateId[];

/**
 * The §4.0 rules that a machine can check. Exported so the unit test runs it over every template
 * and so a future template cannot quietly introduce a link.
 */
export function assertTemplateRules(mail: RenderedMail): string[] {
  const problems: string[] = [];
  // A9 / §4.0 rule 3: no HTTP links. The one documented exception (Google's own Drive
  // notification, §4.5) is not a message WE compose.
  if (/https?:\/\//i.test(mail.textBody) || /https?:\/\//i.test(mail.subject)) {
    problems.push('contains an http(s) link (decision A9: every message must work with no link resolving)');
  }
  if (/<img|cid:|<a\s/i.test(mail.textBody)) problems.push('contains markup or an image reference');
  if (mail.subject.trim() === '') problems.push('has an empty subject');
  if (!mail.textBody.includes('\n--\n')) problems.push('has no owner identity block (§4.0 rule 6)');
  for (const line of mail.textBody.split('\n')) {
    // §4.0 rule 2: line length <= 72 chars in the plain part.
    if (line.length > 72) problems.push(`line exceeds 72 characters: ${JSON.stringify(line.slice(0, 40))}…`);
  }
  return problems;
}
