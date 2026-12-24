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
import type { Role } from '../team/roles.ts';
import { formatIsraeliDateTime } from '../../lib/hebrew.ts';
import type { Lang } from '../../i18n/lang.ts';
import { ENGLISH_TEMPLATES } from './dashboardMail.en.ts';
import { oneLine, said, wrap } from './ownerMailText.ts';

export type DashboardTemplateId = 'password_reset_code' | 'reply_to_verification_code' | 'broadcast_paused_notice'
  | 'automation_notice' | 'team_invite_code' | 'team_changed_notice' | 'webhook_paused_notice' | 'api_invites_notice' | 'form_paused_notice'
  | 'broadcast_done_notice' | 'broadcast_failed_notice' | 'new_subscribers_notice' | 'import_done_notice' | 'trouble_notice' | 'account_approved_notice'
  | 'draft_ready_notice' | 'draft_returned_notice';

/** Templates whose job payload carries a live code (and so must scrub it). */
export const CODE_TEMPLATE_IDS: readonly DashboardTemplateId[] = ['password_reset_code', 'reply_to_verification_code', 'team_invite_code'];

export type DashboardTemplateParams = {
  code: string;
  /** Where to sign in, without a scheme: a mail of ours carries no link. */
  site?: string | undefined;
  /** broadcast_paused_notice only. */
  broadcastSubject?: string | undefined;
  sentCount?: number | undefined;
  /** How many: not reached, bounced, joined or invited, by template. */
  count?: number | undefined;
  /** broadcast_paused_notice: it is about an automation, and `broadcastSubject` is its name. */
  automation?: boolean | undefined;
  reason?: string | undefined;
  /** team_* only: the role offered, until when, and the person a change is about. */
  role?: Role | undefined;
  until?: Date | undefined;
  who?: string | undefined;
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
      said(p.tenantName, 20)
        ? `התבקשנו להפנות לכאן את התשובות של הנמענים של ${said(p.tenantName, 20)}.`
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
  const subject = said(p.broadcastSubject, 40);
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

/** To the invited address. A person who gets this by mistake must be able to see who asked, and that ignoring it is enough. */
function teamInviteCode(p: DashboardTemplateParams): RenderedMail {
  const until = p.until ? formatIsraeliDateTime(p.until) : null;
  return {
    subject: `הזמנה לצוות של ${said(p.tenantName, 40) || 'עסק'} ב-Swenlly`,
    textBody: [
      'שלום,',
      '',
      `הוזמנתם להצטרף לצוות של ${said(p.tenantName, 40) || 'עסק'} ב-Swenlly.`,
      ROLE_COPY[p.role ?? 'member'],
      '',
      'הקוד שלכם:',
      '',
      p.code,
      '',
      ...(p.site ? ['כתובת האתר, להקלדה בדפדפן:', p.site, ''] : []),
      'במסך הכניסה בחרו "קיבלתי הזמנה", והזינו את הכתובת הזו ואת הקוד.',
      ...(until ? [`הקוד תקף עד ${until.date} בשעה ${until.time}, לשימוש אחד.`] : []),
      '',
      'לא מכירים את העסק? אפשר להתעלם. בלי הקוד לא קורה דבר.',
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
      `האוטומציה "${said(p.automationName, 40)}" ביקשה לעדכן אתכם.`,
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
  now_viewer: 'איש צוות הוגדר כצופה:', now_bookkeeper: 'איש צוות הוגדר כמנהל חשבונות:', areas_changed: 'השתנו התחומים שבהם עורך יכול לעבוד:',
};
const ROLE_COPY = { owner: 'התפקיד: בעלים, עם גישה מלאה.', member: 'התפקיד: עורך. הכנת דיוורים, בלי לשלוח.',
  viewer: 'התפקיד: צופה. נתונים ודוחות בלבד, בלי פרטי נרשמים.', bookkeeper: 'התפקיד: מנהל חשבונות. המסלול והשימוש בלבד.' } as const satisfies Record<Role, string>;
/** To the person it happened to. */
const YOU_COPY: Record<string, string> = {
  you_removed: 'הוסרתם מהצוות. אין לכם יותר גישה לעסק הזה.', you_now_owner: 'קיבלתם הרשאת בעלים, עם גישה מלאה.',
  you_now_editor: 'התפקיד שלכם שונה לעורך: הכנת דיוורים, בלי לשלוח.',
  you_now_viewer: 'התפקיד שלכם שונה לצופה: נתונים ודוחות בלבד, בלי פרטי נרשמים.',
  you_now_bookkeeper: 'התפקיד שלכם שונה למנהל חשבונות: המסלול והשימוש בלבד.',
  you_areas_changed: 'השתנו התחומים שבהם אתם יכולים לעבוד. התפריט מראה מה פתוח.',
};
function teamChangedNotice(p: DashboardTemplateParams): RenderedMail {
  const { date, time } = formatIsraeliDateTime(p.at);
  const you = YOU_COPY[p.reason ?? ''];
  if (you) {
    return {
      subject: `שינוי בגישה שלכם אל ${said(p.tenantName, 40) || 'עסק'}`,
      textBody: ['שלום,', '', `זה נוגע לעסק ${said(p.tenantName, 40)} ב-Swenlly.`, you, '', `זה קרה ב-${date} בשעה ${time}.`,
        'לא ציפיתם לזה? השיבו להודעה הזו, ונבדוק יחד.', ''].join('\n'),
    };
  }
  return {
    subject: `שינוי בצוות של ${said(p.tenantName, 40)}`,
    textBody: ['שלום,', '', TEAM_CHANGE_COPY[p.reason ?? ''] ?? 'היה שינוי בצוות:', said(p.who, 60), ...(p.reason === 'joined' && p.role ? [ROLE_COPY[p.role]] : []), '', `זה קרה ב-${date} בשעה ${time}.`,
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
  if (p.reason === 'partly') {
    return {
      subject: 'חלק מהדיוור שלכם לא נשלח',
      textBody: ['שלום,', '', `${what} נשלח אל ${people(sent, 'נמען אחד', 'נמענים')}.`, `שירות הדואר דחה ${people(p.count ?? 0, 'הודעה אחת', 'הודעות')}.`, '',
        'הסיבה לכל נמען מופיעה בדוח, במסך "דיוורים".', ''].join('\n'),
    };
  }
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

/** The wait for our approval is over. What had been waiting has already gone on, or needs the owner once more. */
function accountApprovedNotice(p: DashboardTemplateParams): RenderedMail {
  const n = p.peopleCount ?? 0;
  const again = p.count ?? 0;
  const opened = p.reason === 'plan' ? 'המסלול שלכם פעיל, ואפשר להזמין ולשלוח.' : 'בדקנו את החשבון ואישרנו אותו. מעכשיו אפשר להזמין ולשלוח.';
  return {
    subject: again > 0 ? 'החשבון אושר, והרשימה מחכה לכם' : n > 0 ? 'החשבון אושר, וההזמנות יוצאות' : 'החשבון שלכם אושר',
    textBody: ['שלום,', '', opened, '',
      ...(n > 0 ? [...wrap(n === 1 ? 'הייבוא שאישרתם התחיל מעצמו: אדם אחד יקבל מייל הזמנה.' : `הייבוא שאישרתם התחיל מעצמו: ${n.toLocaleString('en-US')} אנשים יקבלו מייל הזמנה.`), 'אין צורך לעשות דבר. דיוורים יישלחו רק למי שיאשר.', ''] : []),
      ...(again > 0 ? [...wrap('הרשימה ששמרתם השתנתה בזמן ההמתנה, ולכן לא שלחנו ממנה כלום. היכנסו למסך "נרשמים", בדקו אותה ואשרו שוב.'), ''] : []),
      ...(n === 0 && again === 0 ? ['אפשר להיכנס ללוח הבקרה ולהמשיך.', ''] : [])].join('\n'),
  };
}

/** To each owner. The words in quotes were typed by a person, so they go through `said`, like the subject. */
function draftReadyNotice(p: DashboardTemplateParams): RenderedMail {
  return {
    subject: 'דיוור מוכן ומחכה לאישור שלכם',
    textBody: ['שלום,', '', ...wrap(`דיוור מוכן ומחכה לאישור שלכם. הועבר על ידי ${said(p.who, 40) || 'עורך בצוות'}.`), ...wrap(`הנושא: ${said(p.broadcastSubject, 60)}`), '',
      'היכנסו ללוח הבקרה, למסך "דיוורים", ופתחו את הטיוטה. משם אפשר לבדוק', 'ולשלוח, או להחזיר אותה עם הערה.', '', 'שום דבר לא נשלח בלי אישור שלכם.', ''].join('\n'),
  };
}

function draftReturnedNotice(p: DashboardTemplateParams): RenderedMail {
  const note = said(p.note, 500);
  return {
    subject: 'דיוור שהכנתם חזר אליכם לתיקון',
    textBody: ['שלום,', '', ...wrap(`${said(p.who, 40) || 'בעל העסק'} בדק את הדיוור והחזיר אותו אליכם.`), ...wrap(`הנושא: ${said(p.broadcastSubject, 60)}`), '',
      ...(note === '' ? [] : ['ההערה:', ...wrap(note), '']), 'תקנו את הטיוטה במסך "דיוורים", וסמנו שוב שהיא מוכנה.', ''].join('\n'),
  };
}

function troubleNotice(p: DashboardTemplateParams): RenderedMail {
  const n = p.count ?? 0;
  if (p.reason === 'stopped_bounces' || p.reason === 'stopped_complaints') {
    // Exactly what happened, with the number: one person is said as one person. `automation` = it was not a mailing.
    const many = (p.sentCount ?? 0).toLocaleString('en-US');
    const what = p.automation ? 'מיילים אוטומטיים (אישורים והזמנות)' : 'הדיוורים';
    const happened = p.reason === 'stopped_complaints'
      ? (n === 1 ? 'אדם אחד סימן הודעה שלכם כדואר זבל.' : `${n.toLocaleString('en-US')} אנשים סימנו הודעות שלכם כדואר זבל.`)
      : n === 1 ? `הודעה אחת מתוך ${what} שלכם חזרה מכתובת שלא קיימת.` : `${n.toLocaleString('en-US')} הודעות מתוך ${what} שלכם חזרו מכתובות שלא קיימות.`;
    return {
      subject: 'עצרנו את השליחה שלכם',
      textBody: ['שלום,', '', ...wrap(happened), ...wrap(`זה נמדד על ${many} הודעות מהיממה האחרונה. ספקיות הדואר מחמירות מאוד, ולכן עוצרים מוקדם.`), '',
        ...wrap('מה עכשיו: הדיוורים והאוטומציות עצורים. אישורי הצטרפות, ברוכים הבאים ובקשות הסרה ממשיכים כרגיל. מה שכבר נשלח לא נפגע, ומה שממתין לא יאבד.'), '',
        ...wrap('מי מחדש: צוות Swenlly. קיבלנו התראה על העצירה. השיבו להודעה הזו וספרו מאיפה הגיעו הכתובות, ואחרי הבדיקה נחדש את השליחה.'), ''].join('\n'),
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
      ...wrap(`סגרנו לבינתיים את הטופס "${said(p.formName, 40)}".`),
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
  team_invite_code: teamInviteCode,
  team_changed_notice: teamChangedNotice,
  broadcast_done_notice: broadcastDoneNotice,
  broadcast_failed_notice: broadcastFailedNotice,
  new_subscribers_notice: newSubscribersNotice,
  import_done_notice: importDoneNotice,
  trouble_notice: troubleNotice,
  account_approved_notice: accountApprovedNotice,
  draft_ready_notice: draftReadyNotice,
  draft_returned_notice: draftReturnedNotice,
  webhook_paused_notice: webhookPausedNotice,
  api_invites_notice: apiInvitesNotice,
  automation_notice: automationNotice,
  form_paused_notice: formPausedNotice,
};

export const DASHBOARD_TEMPLATE_IDS = Object.keys(TEMPLATES) as DashboardTemplateId[];

export function renderDashboardMail(
  id: DashboardTemplateId, params: DashboardTemplateParams, lang: Lang = 'he',
): RenderedMail {
  const fn = (lang === 'en' ? ENGLISH_TEMPLATES : TEMPLATES)[id];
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
  /** The inviter's screen language, for a recipient who has no account. */
  lang?: Lang;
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
  role?: Role | undefined;
  /** ISO instant an invitation ends. */
  until?: string | undefined;
  who?: string | undefined;
  webhookHost?: string | undefined;
  automationName?: string | undefined;
  note?: string | null | undefined;
  peopleCount?: number | undefined;
  people?: readonly string[] | undefined;
  formName?: string | undefined;
  tenantId?: string | null;
  tenantName?: string | null;
};
