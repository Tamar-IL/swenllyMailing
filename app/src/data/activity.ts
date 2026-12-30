/** The activity log in words. The server keeps every action; this one table says what each is called, which tab it belongs to and who may read it. Pure, and shared with the server. */
import { ROLES, type Role } from './roles.ts'

export const KINDS = { all: 'הכול', people: 'מנויים', mail: 'דיוורים', groups: 'קבוצות', files: 'קבצים', team: 'צוות וכניסות', other: 'העסק' } as const
export type Kind = Exclude<keyof typeof KINDS, 'all'>
/** What an entry may tell the screen. Nothing else of the stored detail leaves the server. */
export type Facts = { name?: string; title?: string; email?: string; sender?: string; note?: string; was?: string; now?: string; count?: number; source?: string; role?: string; reason?: string; agent?: string; how?: string; domain?: string; group?: string; fields?: string[]; /** The person asked to be erased, and their details left the log too. */ erased?: true; /** Rows of an import that were left out, because those people were erased. */ barred?: number; from?: { role?: string }; to?: { role?: string } }
export type Entry = { id: string; at: string; /** A person's id, or mail, system, operator. */ by: string; do: string; facts: Facts; /** What it was done to, by its present name. */ on?: string; /** Where it can be opened, when it still exists. */ to?: string }
export type Log = { items: Entry[]; more: boolean; /** Who the ids are. */ names?: Record<string, string> }

const TABLE: Record<string, [Kind, string]> = {
  add: ['people', 'הוספת מנוי'], rename: ['people', 'שינוי שם'], face: ['people', 'תמונה של מנוי'], address: ['people', 'שינוי כתובת'], remove: ['people', 'הסרה מהרשימה'], restore: ['people', 'החזרה לרשימה'], setField: ['people', 'עדכון פרט'], addField: ['people', 'שדה חדש'], editField: ['people', 'עדכון שדה'], deleteField: ['people', 'מחיקת שדה'], restoreField: ['people', 'שחזור שדה'], purgeField: ['people', 'מחיקת שדה לצמיתות'], saveView: ['people', 'שמירת תצוגה'], deleteView: ['people', 'מחיקת תצוגה'], exportList: ['people', 'הורדת רשימת מנויים'], erase: ['people', 'מחיקת כל הפרטים של נמען'], admit: ['people', 'אישור פנייה'], dismiss: ['people', 'דחיית פנייה'], recall: ['people', 'שחזור פנייה'], purgeHeld: ['people', 'מחיקת פנייה לצמיתות'], import: ['people', 'ייבוא רשימה'],
  joined: ['people', 'הצטרפות במייל'], returned: ['people', 'חזרה לרשימה במייל'], grouped: ['people', 'הצטרפות לקבוצה במייל'], removed: ['people', 'בקשת הסרה במייל'], held: ['people', 'פנייה שממתינה לאישור'], forwarded: ['people', 'מייל שהועבר אליך'], ignored: ['people', 'מייל שלא דרש טיפול'], left: ['people', 'הסרה מתוך דיוור'], spam: ['people', 'דיווח כדואר זבל'], bounce: ['people', 'כתובת שלא קיימת'],
  'group.on': ['people', 'צירוף לקבוצה'], 'group.off': ['people', 'הוצאה מקבוצה'],
  plan: ['mail', 'תזמון דיוור'], move: ['mail', 'שינוי המועד או הקהל'], send: ['mail', 'שליחת דיוור'], started: ['mail', 'דיוור מתוזמן יצא'], missed: ['mail', 'דיוור שלא יצא בזמן'], content: ['mail', 'עדכון דיוור מתוזמן'], unplan: ['mail', 'ביטול תזמון'], discard: ['mail', 'מחיקת טיוטה'], newDraft: ['mail', 'טיוטה חדשה'], editDraft: ['mail', 'עריכת טיוטה'], restoreDraft: ['mail', 'שחזור טיוטה'], purgeDraft: ['mail', 'מחיקת טיוטה לצמיתות'], handDraft: ['mail', 'טיוטה הועברה לשליחה'], returnDraft: ['mail', 'טיוטה הוחזרה לתיקון'], 'archive.on': ['mail', 'העברה לארכיון'], 'archive.off': ['mail', 'החזרה מהארכיון'], try: ['mail', 'מייל בדיקה'],
  createGroup: ['groups', 'קבוצה חדשה'], renameGroup: ['groups', 'שינוי שם קבוצה'], deleteGroup: ['groups', 'מחיקת קבוצה'], restoreGroup: ['groups', 'שחזור קבוצה'], purgeGroup: ['groups', 'מחיקת קבוצה לצמיתות'], join: ['groups', 'עדכון מייל ההצטרפות'], test: ['groups', 'ניסיון של מייל ההצטרפות'],
  addFile: ['files', 'קובץ חדש'], replaceFile: ['files', 'החלפת קובץ'], renameFile: ['files', 'שינוי שם קובץ'], deleteFile: ['files', 'מחיקת קובץ'], restoreFile: ['files', 'שחזור קובץ'], purgeFile: ['files', 'מחיקת קובץ לצמיתות'], 'file.sent': ['files', 'קובץ נשלח לפי בקשה'], 'file.asked': ['files', 'בקשת קובץ ממי שלא ברשימה'], 'file.refused': ['files', 'בקשת קובץ שנדחתה'],
  login: ['team', 'כניסה'], 'member.invited': ['team', 'הזמנה לצוות'], 'member.uninvited': ['team', 'ביטול הזמנה'], 'member.joined': ['team', 'הצטרפות לצוות'], 'member.role': ['team', 'שינוי הרשאות'], 'member.removed': ['team', 'הסרה מהצוות'], notices: ['team', 'שינוי הכתובת להודעות'], 'sessions.ended': ['team', 'ניתוק מכשירים אחרים'],
  'second.added': ['team', 'הוספת דרך אימות'], 'second.removed': ['team', 'הסרת דרך אימות'], 'second.codes': ['team', 'קודי שחזור חדשים'], 'second.recovery': ['team', 'כניסה עם קוד שחזור'], 'second.wrong': ['team', 'קוד אימות שגוי'], 'second.locked': ['team', 'נעילה אחרי קודים שגויים'], 'second.reset': ['team', 'איפוס האימות הנוסף'], 'google.linked': ['team', 'חיבור חשבון Google'],
  opened: ['other', 'פתיחת העסק'], stopped: ['other', 'עצירת הדיוורים'], resumed: ['other', 'חידוש הדיוורים'], package: ['other', 'שינוי המסלול'], export: ['other', 'ייצוא הנתונים'], support: ['other', 'הודעה לתמיכה'], 'domain.connect': ['other', 'חיבור דומיין'], 'domain.active': ['other', 'הדומיין פעיל'], 'domain.lost': ['other', 'הדומיין הפסיק לעבוד'], 'domain.waiting': ['other', 'הדומיין ממתין לרשומות'], 'domain.off': ['other', 'ניתוק דומיין'],
}
/** `group` and `archive` are stored with the direction beside them. */
export const nameOf = (action: string, on?: unknown) => (action === 'group' || action === 'archive' ? `${action}.${on === false ? 'off' : 'on'}` : action)
export const known = Object.keys(TABLE)
export const kindOf = (action: string): Kind => TABLE[action]?.[0] ?? 'other'
export const titleOf = (action: string) => TABLE[action]?.[1] ?? 'פעולה אחרת'
/** The stored actions of a tab. */
export const actionsOf = (kind: Kind) => [...new Set(known.filter((a) => TABLE[a][0] === kind).map((a) => a.replace(/^(group|archive)\.(on|off)$/, '$1')))]

/** Sign-ins and the protection of accounts are for full managers; the rest is for whoever manages. */
export const mayRead = (role: Role | undefined, kind?: Kind) => role === 'admin' || (role === 'manager' && kind !== 'team')
export const ACTORS: Record<string, string> = { mail: 'במייל', system: 'Laiby', operator: 'התמיכה של Laiby', owner: 'הסטודיו' }

const FIELDS: Record<string, string> = { slug: 'הכתובת', subject: 'הנושא', text: 'התוכן' }, WAYS: Record<string, string> = { code: 'עם קוד במייל', google: 'עם Google', switch: 'מעבר מעסק אחר' }
const role = (r?: string) => (r && Object.hasOwn(ROLES, r) ? ROLES[r as Role].label : undefined)
/** The smaller line: what changed, from what, and why. */
export function noteOf(e: Pick<Entry, 'do' | 'facts'>): string {
  const f = e.facts, list = [
    e.do === 'setField' ? f.title : undefined,
    f.was != null && f.now != null ? `${f.was || (e.do === 'setField' ? 'ריק' : 'ללא שם')} ← ${f.now || (e.do === 'setField' ? 'ריק' : 'ללא שם')}` : undefined,
    f.note, f.group, f.source && `מקור: ${f.source}`, f.fields?.map((x) => FIELDS[x] ?? x).join(', '),
    f.from && f.to ? `${role(f.from.role)} ← ${role(f.to.role)}` : role(f.role),
    f.how && WAYS[f.how], f.agent, f.reason, f.barred && (f.barred === 1 ? 'כתובת אחת שנמחקה לבקשת הנמען לא נוספה' : `${f.barred} כתובות שנמחקו לבקשת הנמענים לא נוספו`), f.erased && 'הפרטים נמחקו לבקשת הנמען',
  ]
  return list.filter(Boolean).join(' · ')
}
