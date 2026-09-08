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

export type TemplateId =
  | 'subscribe_confirmation'
  | 'welcome'
  | 'unsubscribe_ack'
  | 'confirm_clarification';

export type TemplateParams = {
  ownerName: string;
  ownerContact: string;
  /** Optional owner-editable paragraph in the welcome mail (UX §4.2), capped at ~400 chars. */
  ownerWelcomeText?: string | null;
  at: Date;
  /** Days a PENDING row survives — rendered to the recipient in §4.1. */
  pendingTtlDays?: number;
};

export type RenderedMail = { subject: string; textBody: string };

/** UX §4.0 rule 6: every message ends with the owner's identity block and one quiet Swenlly line. */
const signature = (p: TemplateParams): string =>
  ['--', p.ownerName, RLM + p.ownerContact, 'ההודעה נשלחה באמצעות Swenlly'].join('\n');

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
    `קיבלנו מהכתובת הזו בקשה להצטרף לרשימת התפוצה של ${p.ownerName}.`,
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

/** UX §4.2 — the welcome, sent only after a confirmed consent record exists. */
function welcome(p: TemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  const lines = [
    'שלום,',
    '',
    `ההצטרפות שלכם אושרה ב-${date} בשעה ${time}.`,
    `מעכשיו תקבלו לכתובת הזו את ההודעות של ${p.ownerName}.`,
  ];
  const ownerText = (p.ownerWelcomeText ?? '').trim();
  if (ownerText !== '') lines.push('', ownerText);
  lines.push(
    '',
    'להסרה בכל רגע: בתחתית כל הודעה שתקבלו מופיעה כתובת להסרה.',
    'מייל ריק אליה מסיר אתכם מיד. אין צורך בשום קישור.',
  );
  return render(`ההצטרפות אושרה — ${p.ownerName}`, lines, p);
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
    `קיבלנו את בקשתכם. הוסרתם מרשימת התפוצה של ${p.ownerName}`,
    `ב-${date} בשעה ${time}. לא יישלחו אליכם עוד הודעות.`,
    '',
    'אם זו הייתה טעות ותרצו לחזור, השיבו להודעה הזו במילה "הצטרפות".',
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

const TEMPLATES: Record<TemplateId, (p: TemplateParams) => RenderedMail> = {
  subscribe_confirmation: subscribeConfirmation,
  welcome,
  unsubscribe_ack: unsubscribeAck,
  confirm_clarification: confirmClarification,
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
