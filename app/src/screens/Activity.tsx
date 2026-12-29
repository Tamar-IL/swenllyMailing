/** The activity log: what was done, by whom and when. Quiet rows by day; everything else is behind the tabs and two small icons. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ACTORS, kindOf, KINDS, mayRead, noteOf, titleOf, type Entry, type Kind, type Log } from '../data/activity'
import { api, connected } from '../data/api'
import { away, db as current, me, signOut, useData } from '../data/db'
import { readJournal } from '../data/journal'
import { pair, useDates } from '../data/dates'
import * as ops from '../data/ops'
import { navigate, useRoute } from '../shell/router'
import { Button, Chip, Fold, FoldAll, groupBy, Icon, openMenu, SkeletonRows, StateMessage, Tabs, ToolButton, useFolds, type IconName } from '../ui'
import { ListFrame, LoadError, More } from './frame'

type View = keyof typeof KINDS
const kept: { view: View; by: string; folds: Record<string, boolean> } = { view: 'all', by: '', folds: {} }
const ICONS: Record<Kind, IconName> = { people: 'contacts', mail: 'mail', groups: 'tag', files: 'attachment', team: 'team', other: 'key' }
const dayOf = (e: Entry) => { const at = new Date(e.at), label = ops.fullDate(at), near = ops.when(e.at).split(',')[0]; return { key: label, label: pair(near === 'היום' || near === 'אתמול' ? `${near}, ${label}` : label, ops.hebrewDate(at)) } }

/** A page at a time. A change anywhere reads the top again, and what was already loaded further down stays. */
function useLog(view: View, by: string) {
  const { status, db } = useData(), [log, set] = useState<Log>(), [state, setState] = useState<'loading' | 'ready' | 'error'>('loading'), turn = useRef(0), [arm, rearm] = useState(0), busy = useRef<unknown>(undefined)
  const read = useCallback((before?: string): Promise<Log> => (connected ? api.activity({ ...(view === 'all' ? {} : { kind: view }), ...(by ? { by } : {}), ...(before ? { before } : {}) }) : Promise.resolve(readJournal(current(), { kind: view === 'all' ? undefined : view, by, team: mayRead(me()?.role, 'team') }))), [view, by])
  const again = useCallback(async () => {
    const mine = ++turn.current
    try {
      const top = await read(); if (mine !== turn.current) return
      set((o) => { const last = top.items.at(-1), rest = last && top.more ? (o?.items ?? []).slice((o?.items ?? []).findIndex((e) => e.id === last.id) + 1 || Infinity) : []; return { items: [...top.items, ...rest], more: rest.length ? o!.more : top.more, names: { ...o?.names, ...top.names } } }); setState('ready')
    } catch (e) { if (mine !== turn.current) return; if (away(e)) signOut(); else setState((s) => (s === 'ready' ? s : 'error')) }
  }, [read])
  useEffect(() => { set(undefined); setState('loading'); return () => { busy.current = undefined } }, [read])
  useEffect(() => { if (status === 'ready') void again() }, [again, status, db])
  const more = async () => {
    const last = log?.items.at(-1), mine = read; if (!log || !last || !log.more || busy.current === mine) return
    busy.current = mine // each tab has its own turn
    try { const next = await read(last.id); if (busy.current === mine) set((o) => (o?.items.at(-1)?.id === last.id ? { items: [...o.items, ...next.items], more: next.more, names: { ...o.names, ...next.names } } : o)) } catch { await new Promise((r) => setTimeout(r, 3000)) } finally { if (busy.current === mine) { busy.current = undefined; rearm((n) => n + 1) } }
  }
  return { log, state: status === 'error' ? 'error' as const : status === 'ready' ? state : 'loading' as const, again: () => { setState('loading'); void again() }, more, arm }
}

export function Activity() {
  useRoute(); useDates()
  const role = me()?.role, [view, setView] = useState(kept.view), [by, setBy] = useState(kept.by), { log, state, again, more, arm } = useLog(view, by), days = groupBy(log?.items ?? [], dayOf), folds = useFolds(kept.folds, days, false, 25)
  if (role && !mayRead(role)) return <ListFrame title="יומן פעילות"><StateMessage icon="lock" title="היומן פתוח למנהלים">כאן רואים מי שינה מה ומתי. אפשר לפנות אליהם כדי לברר משהו.</StateMessage></ListFrame>
  const names = { ...current().names, ...log?.names }, name = (id: string) => names[id] ?? ACTORS[id] ?? 'מישהו מהצוות', tabs = (Object.keys(KINDS) as View[]).filter((k) => k !== 'team' || mayRead(role, 'team'))
  const pickView = (v: string) => { kept.view = v as View; setView(kept.view) }, pickBy = (v: string) => { kept.by = v; setBy(v) }
  const people = (el: HTMLElement) => openMenu(el, [{ label: 'כולם', checked: !by, run: () => pickBy('') }, null, ...Object.entries(names).map(([id, label]) => ({ label, checked: by === id, run: () => pickBy(id) })), null, { label: 'מה שהגיע במייל', checked: by === 'mail', run: () => pickBy('mail') }, { label: 'פעולות של המערכת', checked: by === 'system', run: () => pickBy('system') }])
  return (
    <ListFrame title="יומן פעילות">
      <div className="toolbar"><Tabs label="סוג הפעולה" value={view} onChange={pickView} items={tabs.map((value) => ({ value, label: KINDS[value] }))} /></div>
      <div className="listTools"><ToolButton icon="person" label="סינון לפי אדם" on={!!by} aria-haspopup="menu" disabled={state !== 'ready'} onClick={(e) => people(e.currentTarget)} />{by && <Chip label="ביטול הסינון" onRemove={() => pickBy('')}>{name(by)}</Chip>}<small className="count" />{days.length > 1 && <FoldAll any={folds.any} onClick={folds.toggleAll} />}</div>
      <div className="scroll" data-scroll="" key={view + by}>
        {state === 'error' ? <LoadError retry={again} /> : !log || state === 'loading' ? <SkeletonRows rows={8} />
          : !days.length ? <StateMessage icon="clock" title="אין כאן פעולות" action={(by || view !== 'all') && <Button cls="line" onClick={() => { pickView('all'); pickBy('') }}>הצגת הכול</Button>}>{by || view !== 'all' ? 'לא נמצא דבר בסינון הזה.' : 'כל שינוי שתעשו יירשם כאן.'}</StateMessage>
            : <>{days.map((d) => <Fold key={d.key} label={d.label} count={d.rows.length} open={folds.isOpen(d.key)} onToggle={() => folds.toggle(d.key)}><ol className="logList">{d.rows.map((e) => <Line key={e.id} e={e} who={name(e.by)} />)}</ol></Fold>)}{log.more && <More key={log.items.length + '.' + arm} onSeen={() => void more()} />}</>}
      </div>
    </ListFrame>
  )
}
/** One action. The thing it was done to opens, when it still exists. */
function Line({ e, who }: { e: Entry; who: string }) {
  const f = e.facts, about = e.on ?? f.title ?? f.name ?? f.email ?? f.sender ?? f.domain ?? (f.count ? (f.count === 1 ? 'מנוי אחד' : `${ops.num(f.count)} מנויים`) : undefined), note = noteOf(e)
  return (
    <li><span className={'logMark is-' + kindOf(e.do)} aria-hidden="true"><Icon name={ICONS[kindOf(e.do)]} /></span>
      <div className="grow"><p><b>{titleOf(e.do)}</b>{about && <> · {e.to ? <Button cls="link" onClick={() => navigate(e.to!)}><bdi>{about}</bdi></Button> : <bdi>{about}</bdi>}</>}</p>{note && <small><bdi>{note}</bdi></small>}</div>
      <small className="logWho">{who}</small><time dateTime={e.at}>{ops.hour(e.at)}</time></li>
  )
}
