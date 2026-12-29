/** The bell: what happened that this person may want to know. It is read from the activity log, never written twice. Pure, and shared with the server. */
import { mayRead, titleOf, type Entry } from './activity.ts'
import type { Role } from './roles.ts'

type Sort = { label: string; do: string[]; /** For whoever may read this part of the log. */ who?: 'manage' | 'team'; to: string }
export const SORTS = {
  asks: { label: 'פניות שמחכות לאישור', do: ['held'], to: 'groups' },
  joined: { label: 'הצטרפויות במייל', do: ['joined', 'returned'], to: 'subscribers' },
  drafts: { label: 'טיוטות שהועברו לשליחה, או חזרו לתיקון', do: ['handDraft', 'returnDraft'], to: 'campaigns' },
  mail: { label: 'דיוורים שיצאו, או שלא יצאו בזמן', do: ['started', 'missed'], to: 'campaigns' },
  left: { label: 'הסרות, דיווחי ספאם וכתובות שגויות', do: ['removed', 'left', 'spam', 'bounce'], to: 'subscribers' },
  files: { label: 'בקשות לקבצים', do: ['file.asked', 'file.refused'], to: 'files' },
  domain: { label: 'מצב הדומיין', do: ['domain.active', 'domain.lost'], to: 'domain' },
  changes: { label: 'שליחות, ייבוא ומחיקות של הצוות', do: ['plan', 'move', 'send', 'unplan', 'import', 'remove', 'deleteGroup', 'deleteFile'], who: 'manage', to: 'activity' },
  team: { label: 'שינויים בצוות ובאבטחה', do: ['member.joined', 'member.role', 'member.removed', 'second.locked', 'second.reset', 'export'], who: 'team', to: 'team' },
} as const satisfies Record<string, Sort>
export type SortName = keyof typeof SORTS
const ALL = Object.keys(SORTS) as SortName[], rule = (s: SortName): Sort => SORTS[s]
/** The kinds this role may hear about at all. */
export const sortsFor = (role: Role | undefined) => ALL.filter((s) => { const w = rule(s).who; return !w || mayRead(role, w === 'team' ? 'team' : undefined) })
export const isSort = (v: unknown): v is SortName => typeof v === 'string' && Object.hasOwn(SORTS, v)
export const actionsFor = (role: Role | undefined, off: readonly string[]) => sortsFor(role).filter((s) => !off.includes(s)).flatMap((s) => rule(s).do)
const sortOf = (action: string) => ALL.find((s) => rule(s).do.includes(action))

/** What the server keeps for one person in one business, and what it answers. `seen`: everything up to this moment was looked at. */
export type Item = Entry & { /** Several alike on one day; this is the last of them. */ n?: number }
export type Notices = { items: Item[]; seen: string; off: SortName[]; names?: Record<string, string> }
export type NoticeChange = { do: 'seen'; at: string } | { do: 'off'; off: string[] }
export const NOTICE_DAYS = 30
/** Someone who opens the bell for the first time is not told about the whole past. */
export const firstSeen = (now: Date) => new Date(now.getTime() - 3 * 864e5).toISOString()

/** Told together, a line for each day. The server counts these, so a busy day costs one line and hides nothing. */
export const MANY: Record<string, string> = { held: 'פניות שמחכות לאישור', joined: 'הצטרפויות במייל', returned: 'חזרות לרשימה במייל', removed: 'בקשות הסרה במייל', left: 'הסרות מתוך דיוור', spam: 'דיווחים כדואר זבל', bounce: 'כתובות שלא קיימות', 'file.asked': 'בקשות לקבצים', 'file.refused': 'בקשות לקבצים שנדחו' }
export type Notice = { key: string; title: string; n: number; at: string; fresh: boolean; to: string; /** The entry itself, when it stands alone. */ one?: Entry }
/** One line for each thing, and one for everything alike on the same day: "12 הצטרפויות במייל". */
export function gather(v: Notices, dayOf: (iso: string) => string): Notice[] {
  const out = new Map<string, Notice>()
  for (const e of v.items) {
    const sort = sortOf(e.do); if (!sort) continue
    const key = MANY[e.do] ? e.do + ' ' + dayOf(e.at) : e.id, fresh = e.at > v.seen, had = out.get(key)
    if (!had) out.set(key, { key, at: e.at, fresh, ...((e.n ?? 1) > 1 ? { title: `${e.n} ${MANY[e.do]}`, n: e.n!, to: rule(sort).to } : { title: titleOf(e.do), n: 1, to: e.to ?? rule(sort).to, one: e }) })
    // What was read and what is new are counted together only when some of it is new.
    else out.set(key, { ...had, n: had.n + (e.n ?? 1), title: `${had.n + (e.n ?? 1)} ${MANY[e.do]}`, fresh: had.fresh || fresh, to: rule(sort).to, one: undefined })
  }
  return [...out.values()]
}
export const unread = (list: Notice[]) => list.filter((n) => n.fresh).length
