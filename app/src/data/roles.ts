/** Who may do what. The screens and the server read this one table, so a button never offers what the server refuses. */
import type { Action } from './actions'

export const ABILITIES = {
  people: { label: 'מנויים', text: 'הוספה, עריכה והסרה' },
  import: { label: 'ייבוא רשימות', text: 'צירוף אנשים רבים בבת אחת' },
  groups: { label: 'קבוצות', text: 'קבוצות, כתובות ומיילי הצטרפות' },
  files: { label: 'קבצים', text: 'העלאה, החלפה ומחיקה' },
  write: { label: 'כתיבת דיוורים', text: 'כתיבה, תמונות ושליחת בדיקה אליהם' },
  send: { label: 'שליחה ותזמון', text: 'שליחה לנמענים, תזמון וביטול' },
  domain: { label: 'דומיין', text: 'חיבור דומיין של העסק' },
} as const
export type Ability = keyof typeof ABILITIES
export const ALL = Object.keys(ABILITIES) as Ability[]
export const ROLES = {
  admin: { label: 'ניהול מלא', text: 'הכול, כולל הצוות', can: ALL },
  manager: { label: 'ניהול', text: 'הכול, חוץ מהצוות', can: ALL },
  staff: { label: 'צוות', text: 'מנויים, קבוצות, קבצים וכתיבה, בלי שליחה', can: ['people', 'groups', 'files', 'write'] },
  viewer: { label: 'צפייה', text: 'רואים הכול, בלי לשנות', can: [] },
} as const satisfies Record<string, { label: string; text: string; can: readonly Ability[] }>
export type Role = keyof typeof ROLES
export type Rights = { role: Role; /** A choice of its own for this person. Without it the role decides. */ can?: Ability[] | null }

export const isRole = (v: unknown): v is Role => typeof v === 'string' && Object.hasOwn(ROLES, v)
/** Keeps a personal choice only when it says something the role does not. A full manager is never cut down: that is another role. */
export function rights(role: Role, can?: readonly unknown[] | null): Rights {
  if (!can || role === 'admin') return { role, can: null }
  const own = ALL.filter((a) => can.includes(a)), usual = ROLES[role].can as readonly Ability[]
  return { role, can: own.length === usual.length && own.every((a) => usual.includes(a)) ? null : own }
}
export const abilities = (r: Rights): readonly Ability[] => (r.role === 'admin' ? ALL : r.can ?? ROLES[r.role].can)
export const may = (r: Rights | undefined, a: Ability) => !r || abilities(r).includes(a)
/** Whoever can reach the readers, or change who can, proves twice who they are. */
export const needsSecond = (r: Rights) => r.role === 'admin' || r.role === 'manager' || abilities(r).some((a) => a === 'send' || a === 'domain' || a === 'import')

export const NEEDS: Record<Action['do'], Ability> = {
  add: 'people', rename: 'people', face: 'people', address: 'people', group: 'people', remove: 'people', restore: 'people', erase: 'people', addField: 'people', editField: 'people', deleteField: 'people', restoreField: 'people', purgeField: 'people', setField: 'people', saveView: 'people', deleteView: 'people', exportList: 'people', admit: 'people', dismiss: 'people', import: 'import',
  createGroup: 'groups', renameGroup: 'groups', deleteGroup: 'groups', restoreGroup: 'groups', purgeGroup: 'groups', join: 'groups', test: 'groups', renameFile: 'files', deleteFile: 'files', restoreFile: 'files', purgeFile: 'files', recall: 'people', purgeHeld: 'people',
  try: 'write', discard: 'write', restoreDraft: 'write', purgeDraft: 'write', handDraft: 'write', returnDraft: 'write', plan: 'send', move: 'send', send: 'send', content: 'send', unplan: 'send', archive: 'send',
}
/** Cannot be undone, so it is for full managers alone. */
const ADMIN: readonly string[] = ['erase']
/** The whole list in a file leaves the business, so it is for whoever manages. */
const MANAGE: readonly string[] = ['exportList']
/** Whether this person may do this action. The one question both sides ask. */
export const mayDo = (r: Rights | undefined, action: string) => { const need = needs({ do: action }); return !!need && may(r, need) && (!r || r.role === 'admin' || (!ADMIN.includes(action) && (r.role === 'manager' || !MANAGE.includes(action)))) }
/** Undefined for something that is not an action at all. */
export const needs = (a: { do: string }): Ability | undefined => (Object.hasOwn(NEEDS, a.do) ? NEEDS[a.do as Action['do']] : undefined)
export const REFUSED = 'אין לך הרשאה לפעולה הזאת. אפשר לבקש ממי שמנהלים את הצוות'

export type Me = Rights & { id: string; name: string; email: string; /** Runs Laiby itself: answers the tickets and notes corrections. */ founder?: true; /** Tickets that wait for an answer. Only for the founder. */ tickets?: number }
export type Member = Rights & { id: string; name: string; email: string; /** Whether a second step is set. */ second: boolean; seen?: string; since: string }
export type Invitation = Rights & { id: string; email: string; at: string; until: string }
export type Team = { members: Member[]; invitations: Invitation[]; /** Who gets the notices of the business. */ notices: string }
export type Session = { id: string; agent: string; at: string; seen: string; here: boolean }
export type Account = Me & { google: boolean; app: boolean; passkeys: { id: string; name: string; at: string }[]; recovery: number; sessions: Session[]; businesses: { id: string; name: string }[]; /** Businesses that wait for an answer. */ invited: { id: string; name: string; role: Role }[]; required: boolean }
/** "Chrome · Windows", from what the browser says about itself. */
export function browserName(agent: string) {
  const app = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'דפדפן'
  const on = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Windows/.test(agent) ? 'Windows' : /Mac OS/.test(agent) ? 'Mac' : /Linux/.test(agent) ? 'Linux' : ''
  return on ? `${app} · ${on}` : app
}
/** MOCK. Who is looking, in the demo. */
export const DEMO_ME: Me = { id: 'u1', name: 'תמר אביטן', email: 'tamar@example.com', role: 'admin', founder: true }
/** MOCK. The made-up team. */
export const DEMO_NAMES: Record<string, string> = { u1: 'תמר אביטן', u2: 'אסתר רוזן', u3: 'נעמי ברקוביץ' }
