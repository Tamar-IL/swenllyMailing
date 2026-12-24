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

export type DashboardTemplateId = 'password_reset_code' | 'reply_to_verification_code' | 'broadcast_paused_notice'
  | 'automation_notice' | 'team_invite_code' | 'team_changed_notice'
  | 'broadcast_done_notice' | 'broadcast_failed_notice' | 'new_subscribers_notice' | 'import_done_notice' | 'trouble_notice';

/** Templates whose job payload carries a live code (and so must scrub it). */
export const CODE_TEMPLATE_IDS: readonly DashboardTemplateId[] = ['password_reset_code', 'reply_to_verification_code', 'team_invite_code'];

export type DashboardTemplateParams = {
  code: string;
  /** broadcast_paused_notice only. */
  broadcastSubject?: string | undefined;
  sentCount?: number | undefined;
  /** How many: not reached, bounced, joined or invited, by template. */
  count?: number | undefined;
  /** broadcast_paused_notice: it is about an automation, and `broadcastSubject` is its name. */
  automation?: boolean | undefined;
  reason?: string | undefined;
  /** team_* only: the role offered, until when, and the person a change is about. */
  role?: 'owner' | 'member' | undefined;
  until?: Date | undefined;
  who?: string | undefined;
  /** automation_notice only. */
  automationName?: string | undefined;
  note?: string | null | undefined;
  peopleCount?: number | undefined;
  people?: readonly string[] | undefined;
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
  if (p.automation) {
    return {
      subject: 'אוטומציה הופסקה',
      textBody: ['שלום,', '', subject ? `האוטומציה "${subject}" הופסקה.` : 'אחת האוטומציות שלכם הופסקה.', `הסיבה: ${reason}.`, '',
        'עד שתפעילו אותה שוב, אף אחד לא יקבל ממנה הודעות.', 'כדי להמשיך, היכנסו ללוח הבקרה, למסך "אוטומציות".', ''].join('\n'),
    };
  }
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

/** One line of somebody else's words inside a mail of ours: no links, no line breaks, short enough for a 72-character line. */
const said = (v: string | null | undefined, max = 30): string =>
  (v ?? '').replace(/https?:\/\/\S*/gi, '').replace(/\s+/g, ' ').trim().slice(0, max);

/** To the invited address. A person who gets this by mistake must be able to see who asked, and that ignoring it is enough. */
function teamInviteCode(p: DashboardTemplateParams): RenderedMail {
  const until = p.until ? formatIsraeliDateTime(p.until) : null;
  return {
    subject: `הזמנה לצוות של ${said(p.tenantName, 40) || 'עסק'} ב-Swenlly`,
    textBody: [
      'שלום,',
      '',
      `הוזמנתם להצטרף לצוות של ${said(p.tenantName, 40) || 'עסק'} ב-Swenlly.`,
      p.role === 'owner' ? 'התפקיד: בעלים, עם גישה מלאה.' : 'התפקיד: עורך. הכנת דיוורים, בלי לשלוח.',
      '',
      'הקוד שלכם:',
      '',
      p.code,
      '',
      'במסך הכניסה בחרו "קיבלתי הזמנה", והזינו את הכתובת הזו ואת הקוד.',
      ...(until ? [`הקוד תקף עד ${until.date} בשעה ${until.time}, לשימוש אחד.`] : []),
      '',
      'לא מכירים את העסק? אפשר להתעלם. בלי הקוד לא קורה דבר.',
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

const TEAM_CHANGE_COPY: Record<string, string> = {
  joined: 'נוסף איש צוות:', removed: 'הוסר איש צוות:', now_owner: 'איש צוות קיבל הרשאת בעלים:', now_editor: 'איש צוות הוגדר כעורך:',
};
function teamChangedNotice(p: DashboardTemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  return {
    subject: `שינוי בצוות של ${said(p.tenantName, 40)}`,
    textBody: ['שלום,', '', TEAM_CHANGE_COPY[p.reason ?? ''] ?? 'היה שינוי בצוות:', said(p.who, 60), '', `זה קרה ב-${date} בשעה ${time}.`,
      'אם לא ידעתם על כך, היכנסו למסך "צוות" ובדקו מי יכול להיכנס.', ''].join('\n'),
  };
}

const people = (n: number, one: string, many: string): string => (n === 1 ? one : `${n.toLocaleString('en-US')} ${many}`);
const quoted = (v: string | null | undefined): string => { const s = said(v); return s ? ` "${s}"` : ''; };

function broadcastDoneNotice(p: DashboardTemplateParams): RenderedMail {
  const missed = p.count ?? 0;
  return {
    subject: 'הדיוור שלכם יצא',
    textBody: ['שלום,', '', `הדיוור${quoted(p.broadcastSubject)} נשלח.`, `נשלח אל ${people(p.sentCount ?? 0, 'נמען אחד', 'נמענים')}.`,
      ...(missed > 0 ? [`לא נשלח אל ${people(missed, 'נמען אחד', 'נמענים')}. הפירוט מופיע בדוח.`] : []), '',
      'הדוח המלא מחכה לכם בלוח הבקרה, במסך "דיוורים".', '', 'אפשר להפסיק את ההודעות האלה בהגדרות, תחת "התראות".', ''].join('\n'),
  };
}

function broadcastFailedNotice(p: DashboardTemplateParams): RenderedMail {
  const what = `הדיוור${quoted(p.broadcastSubject)}`;
  const sent = p.sentCount ?? 0;
  const lines = p.reason === 'stuck'
    ? [`${what} נעצר לפני הסוף, בגלל תקלה בשירות הדואר.`, sent > 0 ? `עד כה נשלח אל ${people(sent, 'נמען אחד', 'נמענים')}.` : 'עדיין לא נשלחו הודעות.', '',
      'השיבו להודעה הזו, ונעזור להשלים את השליחה.']
    : p.reason === 'refused'
      ? [`${what} לא הגיע לאף אחד.`, `שירות הדואר דחה ${people(p.count ?? 0, 'הודעה אחת', 'הודעות')}.`, '', 'הסיבה לכל נמען מופיעה בדוח, במסך "דיוורים".']
      : [`${what} לא נשלח לאף אחד.`, 'כשהגיע מועד השליחה, לא היה ברשימה נמען שאפשר לשלוח אליו.', '', 'הפירוט מופיע בדוח, במסך "דיוורים".'];
  return { subject: 'הדיוור שלכם לא הגיע ליעדו', textBody: ['שלום,', '', ...lines, ''].join('\n') };
}

function newSubscribersNotice(p: DashboardTemplateParams): RenderedMail {
  const n = p.count ?? 0;
  return {
    subject: n === 1 ? 'נרשם חדש הצטרף לרשימה' : `${n.toLocaleString('en-US')} נרשמים חדשים הצטרפו לרשימה`,
    textBody: ['שלום,', '', n === 1 ? 'בשעה האחרונה הצטרף לרשימה נרשם אחד.' : `בשעה האחרונה הצטרפו לרשימה ${n.toLocaleString('en-US')} נרשמים.`, '',
      'השמות מופיעים בלוח הבקרה, במסך "נרשמים".', '', 'אפשר להפסיק את ההודעות האלה בהגדרות, תחת "התראות".', ''].join('\n'),
  };
}

function importDoneNotice(p: DashboardTemplateParams): RenderedMail {
  const n = p.count ?? 0;
  return {
    subject: 'ייבוא אנשי הקשר הסתיים',
    textBody: ['שלום,', '', 'הייבוא שהתחלתם הסתיים.', n === 1 ? 'איש קשר אחד יקבל מייל עם בקשה לאשר הצטרפות.' : `${n.toLocaleString('en-US')} אנשי קשר יקבלו מייל עם בקשה לאשר הצטרפות.`,
      'המיילים יוצאים בהדרגה. דיוורים יישלחו רק למי שאישר.', '', 'אפשר לעקוב במסך "נרשמים", תחת "ייבוא".', '', 'אפשר להפסיק את ההודעות האלה בהגדרות, תחת "התראות".', ''].join('\n'),
  };
}

function troubleNotice(p: DashboardTemplateParams): RenderedMail {
  const n = p.count ?? 0;
  if (p.reason === 'stopped_bounces' || p.reason === 'stopped_complaints') {
    return {
      subject: 'עצרנו את השליחה שלכם',
      textBody: ['שלום,', '', p.reason === 'stopped_complaints' ? 'יותר מדי נמענים סימנו את ההודעות שלכם כדואר זבל.' : 'יותר מדי הודעות שלכם חזרו מכתובות שלא קיימות.',
        'כדי לשמור שההודעות שלכם ימשיכו להגיע, עצרנו את כל השליחות.', 'מה שכבר נשלח לא נפגע, ומה שממתין לא יאבד.', '',
        'השיבו להודעה הזו, ונעבור יחד על הרשימה לפני שממשיכים.', ''].join('\n'),
    };
  }
  return {
    subject: p.reason === 'complaints' ? 'כמה נמענים סימנו אתכם כדואר זבל' : 'הרבה הודעות חזרו בלי להגיע',
    textBody: ['שלום,', '',
      ...(p.reason === 'complaints'
        ? [`ביממה האחרונה ${n.toLocaleString('en-US')} נמענים סימנו את ההודעות שלכם כדואר זבל.`, 'הסרנו אותם מהרשימה, והם לא יקבלו מכם עוד הודעות.']
        : [`ביממה האחרונה ${n.toLocaleString('en-US')} הודעות חזרו מכתובות שלא קיימות.`, 'הפסקנו לשלוח לכתובות האלה.']), '',
      'כדאי לבדוק מאיפה הגיעו הכתובות. אם זה יימשך, נצטרך לעצור', 'את השליחה כדי לשמור שההודעות שלכם ימשיכו להגיע.', '',
      'אפשר להפסיק את ההודעות האלה בהגדרות, תחת "התראות".', ''].join('\n'),
  };
}

const TEMPLATES: Record<DashboardTemplateId, (p: DashboardTemplateParams) => RenderedMail> = {
  password_reset_code: passwordResetCode,
  reply_to_verification_code: replyToVerificationCode,
  broadcast_paused_notice: broadcastPausedNotice,
  team_invite_code: teamInviteCode,
  team_changed_notice: teamChangedNotice,
  broadcast_done_notice: broadcastDoneNotice,
  broadcast_failed_notice: broadcastFailedNotice,
  new_subscribers_notice: newSubscribersNotice,
  import_done_notice: importDoneNotice,
  trouble_notice: troubleNotice,
  automation_notice: automationNotice,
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
  count?: number | undefined;
  automation?: boolean | undefined;
  reason?: string | undefined;
  role?: 'owner' | 'member' | undefined;
  /** ISO instant an invitation ends. */
  until?: string | undefined;
  who?: string | undefined;
  automationName?: string | undefined;
  note?: string | null | undefined;
  peopleCount?: number | undefined;
  people?: readonly string[] | undefined;
  tenantId?: string | null;
  tenantName?: string | null;
};
