/** The bell in the header of every screen one works on alone. */
import { useEffect, useState } from 'react'
import { ACTORS, mayRead, noteOf } from '../data/activity'
import { changeNotices, readNotices, useNotices } from '../data/bell'
import * as ops from '../data/ops'
import { me } from '../data/db'
import { gather, SORTS, sortsFor, unread, type Notice, type Notices } from '../data/notices'
import { Button, Checkbox, closePop, IconButton, openPop, SkeletonRows } from '../ui'
import { navigate } from './router'

const dayOf = (iso: string) => ops.fullDate(new Date(iso)), linesOf = (v: Notices) => gather(v, dayOf)
export function Bell() {
  const { value, failed } = useNotices(), n = value ? unread(linesOf(value)) : 0
  const open = (el: HTMLElement) => { if (el.getAttribute('aria-expanded') === 'true') return closePop(); openPop({ anchor: el, owner: el, cls: 'bellPop', focus: true, body: <List start={value?.seen} /> }) }
  if (!value && !failed) return null
  return <IconButton icon="bell" label={n ? `התראות, ${n === 1 ? 'אחת חדשה' : `${n} חדשות`}` : 'התראות'} cls="bell" aria-haspopup="dialog" aria-expanded="false" onClick={(e) => open(e.currentTarget)}>{n > 0 && <span className="bellDot" aria-hidden="true">{n > 9 ? '9+' : n}</span>}</IconButton>
}
/** Looking is reading: everything counts as seen once the list opens, and what was new stays marked until it closes. */
function List({ start }: { start?: string }) {
  const { value, failed } = useNotices(), [was] = useState(start), [choose, setChoose] = useState(false), role = me()?.role
  const newest = value?.items[0]?.at
  useEffect(() => { if (value && newest && newest > value.seen) void changeNotices({ do: 'seen', at: newest }) })
  const list = value ? linesOf({ ...value, seen: was ?? value.seen }) : [], name = (id: string) => value?.names?.[id] ?? ACTORS[id] ?? 'מישהו מהצוות', go = (to: string) => { closePop(); navigate(to) }
  return (
    <div role="dialog" aria-label="התראות">
      <header><b>{choose ? 'על מה להודיע לך' : 'התראות'}</b><IconButton icon={choose ? 'back' : 'adjust'} label={choose ? 'חזרה להתראות' : 'על מה להודיע לי'} onClick={() => setChoose(!choose)} /></header>
      {failed ? <p className="quiet">ההתראות לא נטענו. <Button cls="link" onClick={() => void readNotices()}>ניסיון נוסף</Button></p> : !value ? <SkeletonRows rows={3} />
        : choose ? <div className="bellSorts">{sortsFor(role).map((s) => <Checkbox key={s} checked={!value.off.includes(s)} onChange={(on) => void changeNotices({ do: 'off', off: on ? value.off.filter((x) => x !== s) : [...value.off, s] })}>{SORTS[s].label}</Checkbox>)}</div>
          : !list.length ? <p className="quiet">אין התראות מהחודש האחרון.</p>
            : <ul>{list.slice(0, 40).map((x) => <li key={x.key}><button type="button" className={x.fresh ? 'fresh' : undefined} onClick={() => go(x.to)}><Text x={x} name={name} /><time dateTime={x.at}>{ops.when(x.at)}</time></button></li>)}</ul>}
      {!choose && mayRead(role) && <footer><Button cls="link" onClick={() => go('activity')}>ליומן הפעילות</Button></footer>}
    </div>
  )
}
function Text({ x, name }: { x: Notice; name: (id: string) => string }) {
  const e = x.one, f = e?.facts, about = e && (e.on ?? f!.title ?? f!.name ?? f!.email ?? f!.sender ?? f!.domain ?? (f!.count ? (f!.count === 1 ? 'מנוי אחד' : `${ops.num(f!.count)} מנויים`) : '')), who = e && !Object.hasOwn(ACTORS, e.by) ? name(e.by) : '', note = e && [about, who, noteOf(e)].filter(Boolean)
  return <span className="grow"><b>{x.title}{x.fresh && <span className="visuallyHidden">, חדש</span>}</b>{!!note?.length && <small>{note.map((t, i) => <span key={i}>{i > 0 && ' · '}<bdi>{t}</bdi></span>)}</small>}</span>
}
