/** The founder's notes about the screens. One button copies them all, ready to paste to Claude. */
import { useState } from 'react'
import { connected } from '../data/api'
import { me } from '../data/db'
import { forClaude, type Correction } from '../data/corrections'
import { fix, readFixes, useFixes } from '../data/fixes'
import * as ops from '../data/ops'
import { startPick } from '../shell/Pick'
import { Button, Checkbox, copyString, IconButton, SkeletonRows, StateMessage, Tabs, toast } from '../ui'
import { ListFrame, LoadError } from './frame'

const PAGES: Record<string, string> = { '': 'לייבי', home: 'סקירה', templates: 'תבניות', write: 'כתיבה', campaigns: 'דיוורים', groups: 'קבוצות', files: 'קבצים', domain: 'דומיין', team: 'צוות', account: 'החשבון שלי', subscribers: 'מנויים', import: 'ייבוא רשימה', activity: 'יומן פעילות', trash: 'סל מחזור', tickets: 'פניות לתמיכה', businesses: 'עסקים', corrections: 'תיקונים' }
export const pageName = (p: string) => PAGES[p.split('/')[0]] ?? p
const say = async (c: Parameters<typeof fix>[0], text?: string, back?: Parameters<typeof fix>[0], then?: Parameters<typeof fix>[0]) => { const bad = await fix(c); if (bad ?? text) toast(bad ?? text!, !bad && back ? { label: 'ביטול', run: () => void fix(back).then(() => then && fix(then)) } : undefined) }

export function Corrections() {
  const mine = me(), { status, list } = useFixes(), [tab, setTab] = useState('open'), open = list.filter((c) => !c.done), done = list.filter((c) => c.done), rows = tab === 'open' ? open : done
  if (mine && !mine.founder) return <ListFrame title="תיקונים"><StateMessage icon="lock" title="המסך הזה לא פתוח לך">חזרה לשאר המסכים מהתפריט.</StateMessage></ListFrame>
  return (
    <ListFrame title="תיקונים" actions={<><Button cls="line" icon="pick" onClick={startPick}><span className="wideLabel">תיקון חדש</span></Button><Button cls="dark" icon="copy" disabled={!open.length} onClick={() => void copyString(forClaude([...open].reverse(), pageName))}><span className="wideLabel">העתקה ל־Claude</span></Button></>}>
      <div className="toolbar"><Tabs label="מצב התיקונים" value={tab} onChange={setTab} items={[{ value: 'open', label: 'פתוחים', count: open.length }, { value: 'done', label: 'טופלו', count: done.length }]} /></div>
      <div className="scroll" data-scroll="" key={tab}>
        {status === 'error' ? <LoadError retry={() => void readFixes()} /> : status === 'loading' ? <SkeletonRows rows={4} />
          : !rows.length ? <StateMessage icon="pick" title={tab === 'open' ? 'אין תיקונים פתוחים' : 'עוד לא סומן דבר'}>{tab === 'open' ? 'לוחצים על סמל החץ שליד שמך, מצביעים על מקום במסך וכותבים מה לשנות. אחר כך מעתיקים מכאן את הכול ומדביקים ל־Claude.' : 'תיקון שסימנת כאן עובר לרשימה הזאת.'}</StateMessage>
            : <><p className="quiet filesLead">{connected ? 'רק לך יש גישה לרשימה הזאת, ודבר לא נשלח מעצמו.' : 'בהדגמה התיקונים נשמרים בדפדפן הזה.'}</p><ul className="setList fixList">{rows.map((c) => <Item key={c.id} c={c} />)}</ul></>}
      </div>
    </ListFrame>
  )
}
const Item = ({ c }: { c: Correction }) => (
  <li><Checkbox checked={!!c.done} label={`טופל: ${c.note.slice(0, 60)}`} onChange={(on) => void say({ do: 'done', id: c.id, on }, on ? 'סומן כטופל' : 'חזר לפתוחים', { do: 'done', id: c.id, on: !on })} />
    <div className="grow"><p>{c.note}</p><small>{pageName(c.page)}{c.place.label && <> · <bdi>״{c.place.label}״</bdi></>} · {ops.when(c.at, true)}</small></div>
    <IconButton icon="trash" label="מחיקת התיקון" onClick={() => void say({ do: 'delete', id: c.id }, 'התיקון נמחק', { do: 'add', id: c.id, page: c.page, place: c.place, note: c.note }, c.done ? { do: 'done', id: c.id, on: true } : undefined)} /></li>
)
