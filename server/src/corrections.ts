/** Notes about the screens, written by the one person who runs Laiby and handed to Claude as text. Nothing is sent anywhere. */
import type { Correction, CorrectionChange, Place } from '../../app/src/data/corrections.ts'
import { NOTE_MAX } from '../../app/src/data/corrections.ts'
import type { Who } from './account.ts'
import type { Database, Row } from './db.ts'
import { Problem } from './studio.ts'

const word = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : '')
const PARTS = ['path', 'label', 'kind', 'size', 'menu', 'version', 'role'] as const
/** Whoever runs Laiby, and nobody else. To others the page does not exist. */
export const only = (w: Who, founder?: string) => { if (!founder || w.email !== founder) throw new Problem('not found', 404); if (!w.has) throw new Problem('כדי לפתוח את המסך הזה צריך להוסיף אימות נוסף בחשבון', 403) }
export async function corrections(db: Database, w: Who, founder?: string): Promise<Correction[]> {
  only(w, founder)
  const rows = await db.system((q) => q('select * from corrections where user_id = $1 order by at desc limit 500', [w.id]))
  return rows.map((r: Row) => ({ id: r.id, at: r.at.toISOString(), page: r.page, place: r.place, note: r.note, ...(r.done_at ? { done: r.done_at.toISOString() } : {}) }))
}
export async function changeCorrection(db: Database, w: Who, founder: string | undefined, c: CorrectionChange, now: Date): Promise<void> {
  only(w, founder)
  const id = word(c.id, 81); if (!/^[\w-]{1,80}$/.test(id)) throw new Problem('מזהה לא תקין', 400)
  await db.system(async (q) => {
    if (c.do === 'add') {
      const note = word(c.note, NOTE_MAX), raw = (c.place && typeof c.place === 'object' ? c.place : {}) as Record<string, unknown>
      if (!note) throw new Problem('התיקון ריק', 400)
      const place = Object.fromEntries(PARTS.map((k) => [k, word(raw[k], 400)]).filter(([, v]) => v)) as Place
      await q('insert into corrections (id, user_id, at, page, place, note) values ($1, $2, $3, $4, $5, $6) on conflict do nothing', [id, w.id, now, word(c.page, 200), JSON.stringify(place), note])
    } else if (c.do === 'done') await q('update corrections set done_at = $3 where id = $1 and user_id = $2', [id, w.id, c.on === true ? now : null])
    else if (c.do === 'delete') await q('delete from corrections where id = $1 and user_id = $2', [id, w.id])
    else throw new Problem('פעולה לא מוכרת', 400)
  })
}
