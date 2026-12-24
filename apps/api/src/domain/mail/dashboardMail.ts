/**
 * apps/api/src/domain/mail/dashboardMail.ts — the mail Swenlly sends to its OWN customer.
 *
 * This is a separate module from `templates.ts` on purpose, and the boundary is not cosmetic:
 *
 *   templates.ts   messages sent to a RECIPIENT **on the owner's behalf**. `From` carries the
 *                  owner's name, and §4.0 rule 6 requires the owner's identity block so a
 *                  stranger never gets unexplained mail from a domain they do not know.
 *   this module    messages sent to the OWNER **by the platform**. The owner has an account with
 *                  us and typed their address into our form thirty seconds ago; an owner-identity
 *                  block would be Swenlly signing a letter as the customer, which is nonsense.
 *
 * Everything else is identical, and the important half is identical: **no HTTP link, anywhere**
 * (decision A9). The buyer may be behind the same NetFree/Rimon filter as their audience
 * (founder question F5), so a reset LINK on `swenlly.com` may simply never load. Every
 * authentication artifact here is a 6-digit code that travels in the plain-text body and — per
 * UX §4.9 — is repeated **in the subject**, so it is readable from a phone notification without
 * opening the message. On a restricted device that is the shortest path there is.
 */
import { formatIsraeliDateTime } from '../../lib/hebrew.ts';

export type DashboardTemplateId = 'password_reset_code' | 'reply_to_verification_code' | 'broadcast_paused_notice' | 'webhook_paused_notice' | 'api_invites_notice' | 'automation_notice' | 'form_paused_notice';

/** Templates whose job payload carries a live code (and so must scrub it). */
export const CODE_TEMPLATE_IDS: readonly DashboardTemplateId[] = ['password_reset_code', 'reply_to_verification_code'];

export type DashboardTemplateParams = {
  code: string;
  /** broadcast_paused_notice only. */
  broadcastSubject?: string | undefined;
  sentCount?: number | undefined;
  reason?: string | undefined;
  /** webhook_paused_notice only: the name of the server, never the whole address (it can hold a token). */
  webhookHost?: string | undefined;
  /** automation_notice only. */
  automationName?: string | undefined;
  note?: string | null | undefined;
  peopleCount?: number | undefined;
  people?: readonly string[] | undefined;
  /** form_paused_notice only (with `reason`). */
  formName?: string | undefined;
  at: Date;
  /** The tenant's business name, when there is one. Absent for a pre-tenant password reset. */
  tenantName?: string | null;
};

export type RenderedMail = { subject: string; textBody: string };

/**
 * UX §4.9's copy, with the one honest change: this system's login is a password, so the code is
 * a RESET code rather than a login code and the message says so. Everything else — the subject
 * carrying the code, the ten-minute validity, the "if you did not ask, ignore this" line — is
 * §4.9 as written, because each of those sentences is doing a job (§4.9's rationale).
 */
function passwordResetCode(p: DashboardTemplateParams): RenderedMail {
  const { time } = formatIsraeliDateTime(p.at);
  return {
    subject: `קוד לאיפוס הסיסמה שלכם: ${p.code}`,
    textBody: [
      'שלום,',
      '',
      'קוד לאיפוס הסיסמה שלכם ב-Swenlly:',
      '',
      p.code,
      '',
      'הקוד תקף ל-10 דקות. אם לא ביקשתם לאפס סיסמה, התעלמו מההודעה',
      'ולא ישתנה דבר.',
      '',
      `הבקשה התקבלה בשעה ${time}.`,
      '',
    ].join('\n'),
  };
}

/**
 * UX §2.9A: the reply-to address "requires an emailed verification code before it takes effect".
 * The message goes to the PROPOSED address — that is the whole control: only somebody who can
 * read that mailbox can finish the change, so a typo can fail but cannot silently redirect every
 * recipient reply to a stranger.
 */
function replyToVerificationCode(p: DashboardTemplateParams): RenderedMail {
  return {
    subject: `קוד לאימות כתובת התשובות: ${p.code}`,
    textBody: [
      'שלום,',
      '',
      p.tenantName
        ? `התבקשנו להפנות לכאן את התשובות של הנמענים של ${p.tenantName}.`
        : 'התבקשנו להפנות לכאן את התשובות של הנמענים שלכם.',
      '',
      'כדי לאשר, הזינו במסך ההגדרות את הקוד:',
      '',
      p.code,
      '',
      'הקוד תקף ל-10 דקות. אם לא ביקשתם את השינוי, התעלמו מההודעה —',
      'בלי הקוד הזה שום דבר לא ישתנה.',
      '',
    ].join('\n'),
  };
}

/** Why a broadcast stopped, in the owner's words (no internal codes). */
const PAUSE_REASON_COPY: Record<string, string> = {
  audience_changed: 'חברי הקבוצה השתנו אחרי התזמון',
  audience_empty: 'בקבוצה אין נמענים שאפשר לשלוח אליהם',
  audience_group_unusable: 'הקבוצה נמחקה או הועברה לארכיון',
  audience_unchosen: 'צריך לבחור קהל לשליחה',
  plan_limit: 'המסלול שלכם לא כיסה את השליחה במועד הזה',
  owner_inactive: 'החשבון אינו פעיל',
  picture_missing: 'אחת התמונות בהודעה חסרה, או שאינה התמונה שאישרתם',
  operator: 'השליחה הושהתה על ידי הצוות שלנו',
  unrecorded: 'הסיבה להשהיה לא נשמרה',
};

/** S-2: a send-time pause must reach the owner, with how much already went out. No link: act in the dashboard. */
function broadcastPausedNotice(p: DashboardTemplateParams): RenderedMail {
  const sent = p.sentCount ?? 0;
  const reason = PAUSE_REASON_COPY[p.reason ?? ''] ?? 'נדרשת בדיקה שלכם';
  const subject = (p.broadcastSubject ?? '').replace(/https?:\/\/\S*/gi, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return {
    subject: 'השליחה שלכם הושהתה',
    textBody: [
      'שלום,',
      '',
      subject ? `השליחה "${subject}" הושהתה.` : 'אחת השליחות שלכם הושהתה.',
      `הסיבה: ${reason}.`,
      sent > 0 ? `עד כה נשלחו ${sent} הודעות.` : 'עדיין לא נשלחו הודעות.',
      '',
      'כדי להמשיך, היכנסו ללוח הבקרה ובדקו את השליחה.',
      '',
    ].join('\n'),
  };
}

const WEBHOOK_REASON_COPY: Record<string, string> = {
  timeout: 'המערכת לא ענתה בזמן', connection_failed: 'לא הצלחנו להתחבר למערכת', dns_failed: 'שם השרת לא נמצא',
  tls_failed: 'תעודת האבטחה של השרת אינה תקינה', redirect: 'המערכת הפנתה אותנו לכתובת אחרת', http_error: 'המערכת ענתה בשגיאה',
  address_not_allowed: 'הכתובת מובילה לרשת פנימית', secret_unreadable: 'צריך ליצור סוד חתימה חדש',
};

/** An address the owner's own system listens on stopped answering, and we stopped calling it. */
function webhookPausedNotice(p: DashboardTemplateParams): RenderedMail {
  return {
    subject: 'הפסקנו לשלוח עדכונים למערכת שלכם',
    textBody: [
      'שלום,',
      '',
      'ניסינו שוב ושוב לשלוח עדכונים למערכת שחיברתם, ולא הצלחנו:',
      (p.webhookHost ?? '').slice(0, 70),
      '',
      `הסיבה: ${WEBHOOK_REASON_COPY[p.reason ?? ''] ?? 'השליחה נכשלה'}.`,
      '',
      'הפסקנו לנסות. הדיוורים והנרשמים שלכם לא נפגעו.',
      'כשהמערכת תחזור לעבוד, היכנסו ללוח הבקרה, לעמוד החיבורים,',
      'שלחו בדיקה והפעילו שוב.',
      '',
    ].join('\n'),
  };
}

/** One line of the owner's own words in our mail: no address to click, and short enough for the 72-character rule. */
const oneLine = (v: string, max: number): string => { const t = v.replace(/https?:\/\/\S*/gi, '').replace(/\s+/g, ' ').trim(); return [...t].length > max ? `${[...t].slice(0, max - 1).join('')}…` : t; };
function wrap(text: string, width = 66): string[] {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(oneLine(word, width));
  }
  return lines;
}

const INVITES_PAUSE_COPY: Record<string, string> = {
  few_answers: 'כמעט אף אחד לא אישר את ההזמנה', declines: 'כמה אנשים ענו שהם לא ביקשו להצטרף',
  bounces: 'הרבה מהכתובות לא קיימות', complaints: 'אנשים סימנו את ההזמנה כדואר זבל',
};
/** Invitations that another system sends in the owner's name: near today's number, or stopped. */
function apiInvitesNotice(p: DashboardTemplateParams): RenderedMail {
  if (p.reason === 'near_limit') return {
    subject: 'הזמנות מהמערכת שחיברתם: כמעט הגעתם למכסה היומית',
    textBody: ['שלום,', '', ...wrap('המערכת שחיברתם וטפסי ההרשמה שלכם שלחו היום כמעט את כל מיילי האישור שאפשר לשלוח ביום. אחרי שהמכסה תיגמר, הזמנות נוספות יידחו עד מחר.'), '',
      ...wrap('המכסה גדלה מעצמה ככל שיותר אנשים מאשרים שהם רוצים להצטרף. אם לא ציפיתם לכל כך הרבה הזמנות, בדקו בלוח הבקרה, בעמוד החיבורים, אילו מפתחות פעילים.'), ''].join('\n'),
  };
  return {
    subject: 'הפסקנו את ההזמנות מהמערכת שחיברתם',
    textBody: ['שלום,', '', ...wrap('המערכת שחיברתם לא תוכל בינתיים להזמין אנשים לרשימה.'), `הסיבה: ${INVITES_PAUSE_COPY[p.reason ?? ''] ?? 'נדרשת בדיקה שלכם'}.`, '',
      ...wrap('בדרך כלל זה אומר שהוזמנו אנשים שלא ביקשו לשמוע מכם. מי שכבר הצטרף נשאר ברשימה, והדיוורים שלכם ממשיכים כרגיל.'), '',
      ...wrap('בדקו מאיפה הגיעו הכתובות, ואז היכנסו ללוח הבקרה, לעמוד החיבורים, והפעילו את ההזמנות שוב.'), ''].join('\n'),
  };
}

/** People reached a "tell me" step. The addresses are the owner's own subscribers, and are the point of the message. */
function automationNotice(p: DashboardTemplateParams): RenderedMail {
  const n = p.peopleCount ?? 0;
  const people = p.people ?? [];
  const note = oneLine(p.note ?? '', 200);
  return {
    subject: n === 1 ? 'אדם אחד הגיע לשלב באוטומציה שלכם' : `${n} אנשים הגיעו לשלב באוטומציה שלכם`,
    textBody: [
      'שלום,', '',
      `האוטומציה "${oneLine(p.automationName ?? '', 40)}" ביקשה לעדכן אתכם.`,
      ...(note === '' ? [] : ['', ...wrap(note)]),
      '', n === 1 ? 'מי הגיע:' : 'מי הגיעו:',
      ...people.map((x) => oneLine(x, 70)),
      ...(n > people.length ? [`ועוד ${n - people.length}.`] : []),
      '',
    ].join('\n'),
  };
}

const FORM_PAUSE_COPY: Record<string, string> = {
  few_answers: 'כמעט אף אחד לא ענה למיילי האישור',
  declines: 'כמה אנשים ענו שהם לא ביקשו להירשם',
  bounces: 'הרבה מהכתובות שהוקלדו לא קיימות',
  complaints: 'אנשים סימנו את מייל האישור כדואר זבל',
};
/** A form closed itself (`domain/forms/health.ts`): what happened, what still works, and what to do. */
function formPausedNotice(p: DashboardTemplateParams): RenderedMail {
  return {
    subject: 'טופס ההרשמה שלכם הושהה',
    textBody: [
      'שלום,', '',
      ...wrap(`סגרנו לבינתיים את הטופס "${oneLine(p.formName ?? '', 40)}".`),
      `הסיבה: ${FORM_PAUSE_COPY[p.reason ?? ''] ?? 'נדרשת בדיקה שלכם'}.`, '',
      ...wrap('בדרך כלל זה אומר שמישהו מילא בטופס כתובות של אחרים. מי שכבר הצטרף נשאר ברשימה, ומי שרוצה להצטרף עדיין יכול לעשות את זה במייל.'), '',
      ...wrap('כדי לפתוח את הטופס שוב, היכנסו ללוח הבקרה, לנרשמים ואז לטפסים. כדאי לבדוק קודם איפה הקישור מפורסם.'),
      '',
    ].join('\n'),
  };
}

const TEMPLATES: Record<DashboardTemplateId, (p: DashboardTemplateParams) => RenderedMail> = {
  password_reset_code: passwordResetCode,
  reply_to_verification_code: replyToVerificationCode,
  broadcast_paused_notice: broadcastPausedNotice,
  webhook_paused_notice: webhookPausedNotice,
  api_invites_notice: apiInvitesNotice,
  automation_notice: automationNotice,
  form_paused_notice: formPausedNotice,
};

export const DASHBOARD_TEMPLATE_IDS = Object.keys(TEMPLATES) as DashboardTemplateId[];

export function renderDashboardMail(
  id: DashboardTemplateId, params: DashboardTemplateParams,
): RenderedMail {
  const fn = TEMPLATES[id];
  if (!fn) throw new Error(`unknown dashboard mail template: ${id}`);
  return fn(params);
}

/**
 * The machine-checkable half of the §4.0 rules that applies to platform mail. It is deliberately
 * NOT `assertTemplateRules` from `templates.ts`: that one requires an owner identity block, which
 * these messages must not have (see the module header). Everything else is the same bar.
 *
 * Exported so the unit test runs it over every template and a future one cannot quietly
 * introduce a link.
 */
export function assertDashboardMailRules(mail: RenderedMail): string[] {
  const problems: string[] = [];
  if (/https?:\/\//i.test(mail.textBody) || /https?:\/\//i.test(mail.subject)) {
    problems.push('contains an http(s) link (decision A9: no link may be required to act)');
  }
  if (/<img|cid:|<a\s/i.test(mail.textBody)) problems.push('contains markup or an image reference');
  if (mail.subject.trim() === '') problems.push('has an empty subject');
  for (const line of mail.textBody.split('\n')) {
    if (line.length > 72) problems.push(`line exceeds 72 characters: ${JSON.stringify(line.slice(0, 40))}…`);
  }
  return problems;
}

/** The `send_dashboard_mail` job payload. No rendered text on the queue — only the inputs. */
export type SendDashboardMailPayload = {
  templateId: DashboardTemplateId;
  to: string;
  /** ISO instant of the event, so a retry renders the time the owner would originally have seen. */
  at: string;
  /** Required for the code templates only. */
  code?: string;
  broadcastSubject?: string | undefined;
  sentCount?: number | undefined;
  reason?: string | undefined;
  webhookHost?: string | undefined;
  automationName?: string | undefined;
  note?: string | null | undefined;
  peopleCount?: number | undefined;
  people?: readonly string[] | undefined;
  formName?: string | undefined;
  tenantId?: string | null;
  tenantName?: string | null;
};
