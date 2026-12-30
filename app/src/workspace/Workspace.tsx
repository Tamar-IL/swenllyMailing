import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppShell, Divider, MenuButton } from '../shell/AppShell'
import { connected } from '../data/api'
import { db, me, useData } from '../data/db'
import { num } from '../data/ops'
import { byLaiby } from '../shell/router'
import { Arriving } from '../screens/frame'
import { sideFits } from './store'
import { Button, Icon, IconButton, Logo, Signature } from '../ui/core'
import type { IconName } from '../ui/icons'
import { closePop, copyString, dialogOpen, openPop, popOpen, toast } from '../ui/overlay'
import { Artifact } from './Artifact'
import * as dlg from './dialogs'
import { kindIcon, labelFor, NAMES, type Doc } from './model'
import { blocks, build, cancelMsg, cancelTarget, change, continueWork, draftKey, edit, editMsg, emit, newSession, panel, pauseWork, quick, real, retryMsg, setQuote, start, stopAsking, stopWork, submitText, targetChange, targetOptions, undoKeys, useWorkspace, ws } from './store'

/* Quick actions, opened with "/" in an empty composer */
type Command = [IconName, string, string, () => void]
function commandList(): Command[] {
  const c = ws.current, all: Command[] = [['mail', 'מייל חדש', 'mail', () => start(0)], ['branch', 'תרשים זרימה', 'flow', () => build(1)], ['template', 'טופס הרשמה', 'form', () => build(2)], ['star', 'מועדפים', 'favorites', dlg.favorites], ['find', 'חיפוש בשיחות', 'search', dlg.finder]]
  if (c && c.kind !== 'talk') { all.push(['clock', 'היסטוריית גרסאות', 'history', dlg.historyOpen]); if (!c.kind) all.push(['envelope', 'שליחת טסט', 'test', dlg.testOpen]) }
  const q = (ws.drafts[draftKey()] ?? '').slice(1).trim().toLowerCase()
  return all.filter((x) => (x[1] + ' ' + x[2]).includes(q))
}
const runCommand = (c?: Command) => { if (!c) return; delete ws.drafts[draftKey()]; ws.slash = -1; emit(); c[3]() }
function Commands() {
  const ref = useRef<HTMLDivElement>(null), list = commandList()
  useLayoutEffect(() => {
    const m = ref.current!, r = document.querySelector('.composer')!.getBoundingClientRect(), above = r.top > innerHeight - r.bottom
    m.style.width = Math.min(335, r.width) + 'px'; m.style.right = innerWidth - r.right + 'px'; m.style.maxHeight = Math.max(110, (above ? r.top : innerHeight - r.bottom) - 16) + 'px'
    m.style[above ? 'bottom' : 'top'] = (above ? innerHeight - r.top + 6 : r.bottom + 6) + 'px'
    m.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
  })
  return <div className="commands" ref={ref}><small>פעולות מהירות</small>{list.map((c, i) => <button type="button" key={c[2]} className={i === ws.slash ? 'on' : ''} onPointerMove={() => { if (ws.slash !== i) { ws.slash = i; emit() } }} onMouseDown={(e) => e.preventDefault()} onClick={() => runCommand(c)}><Icon name={c[0]} />{c[1]}<small dir="ltr">/{c[2]}</small></button>)}{!list.length && <p>לא נמצאה פעולה</p>}</div>
}

function Composer() {
  const s = useWorkspace(), c = s.current, doc = c && c.kind !== 'talk', key = draftKey(), text = s.drafts[key] ?? '', target = s.target, quote = c && s.quoted[c.id]
  const set = (v: string) => { s.drafts[key] = v; s.slash = v.startsWith('/') && !s.job ? 0 : -1; emit() }
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    if (s.slash >= 0 && ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(e.key)) {
      e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation()
      const list = commandList()
      if (e.key === 'Escape') s.slash = -1
      else if (e.key === 'Enter') return runCommand(list[s.slash])
      else if (list.length) s.slash = (s.slash + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length
      return emit()
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitText() }
  }
  const slash = () => { document.querySelector<HTMLElement>('.composer textarea')?.focus(); if (!text) set('/'); else toast('התחילי שורה חדשה עם / בשדה ריק') }
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); submitText() }}>
      {!!quote && !target && <div className="quotebox"><span>{quote}</span><IconButton icon="x" label="ביטול ציטוט" onClick={() => { delete s.quoted[c.id]; emit() }} /></div>}
      {target && <div className="targetCard"><Icon name="bubble" /><span><b>{NAMES[target.type]} · בלוק {blocks().indexOf(target) + 1}</b><small>{(target.text || target.caption || NAMES[target.type]).slice(0, 85)}</small></span><IconButton icon="x" label="ביטול הבחירה" onClick={cancelTarget} /></div>}
      <textarea maxLength={real() ? 3000 : 600} aria-label="בקשה לסוכן" placeholder={target ? 'מה לשנות בבלוק הזה?' : doc ? 'מה תרצי לשנות בטיוטה?' : 'ספרי לי מה תרצי לשלוח ולמי…'} value={text} onChange={(e) => set(e.target.value)} onKeyDown={onKeyDown} />
      <div className="tools">
        {target ? <Button onClick={dlg.targetHelp}>הצעות לשינוי</Button> : <Button icon="template" onClick={dlg.ideas}>{doc ? 'אפשרויות עריכה' : 'בקשות לדוגמה'}</Button>}
        <Button cls="slashKey" tip="פעולות מהירות" onClick={slash}>/</Button>
        <button className="send" aria-label="שליחת בקשה"><Icon name="send" /></button>
      </div>
      {s.slash >= 0 && <Commands />}
    </form>
  )
}

function ResumeBox() {
  const [t, setT] = useState(''), [hint, setHint] = useState<string | void>(), ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => ref.current!.focus(), [])
  return <div className="resumeBox"><b><Icon name="pauseIcon" /> היצירה מושהית</b>{hint ? <small role="status">{hint}</small> : null}<textarea ref={ref} aria-label="הנחיה להמשך" placeholder="אפשר לדייק לפני ההמשך, למשל ״קצרי את המייל״" value={t} onChange={(e) => setT(e.target.value)} /><div className="bar"><Button onClick={() => stopWork(true)}>ביטול</Button><Button cls="dark" onClick={() => setHint(continueWork(t.trim()))}>המשך יצירה ←</Button></div></div>
}

function EditMessage({ i, text }: { i: number; text: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => { const q = ref.current!; q.focus(); q.setSelectionRange(q.value.length, q.value.length); q.closest('.message')!.scrollIntoView({ block: 'nearest' }) }, [])
  const commit = () => { const t = ref.current!.value.trim(); if (t) retryMsg(i, t) }
  return <><textarea ref={ref} aria-label="עריכת הודעה" maxLength={1800} defaultValue={text} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); cancelMsg() } if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit() } }} /><div className="row"><Button onClick={cancelMsg}>ביטול</Button><Button cls="dark" onClick={commit}>שמירה ושליחה</Button></div></>
}
function Message({ c, i }: { c: Doc; i: number }) {
  const m = c.msgs[i], ai = i % 2 === 1, last = i === c.msgs.length - 1, writing = !!ws.job && last && ai, [tapped, setTapped] = useState(false), ref = useRef<HTMLDivElement>(null)
  useEffect(() => { if (!tapped) return; const f = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setTapped(false) }; document.addEventListener('pointerdown', f); return () => document.removeEventListener('pointerdown', f) }, [tapped])
  if (ws.editIndex === i) return <div className="message user editing" data-num={i}><EditMessage i={i} text={m} /></div>
  return (
    <div ref={ref} className={`message ${ai ? 'assistant' : 'user'}${writing ? ' creating' : ''}${tapped ? ' tapped' : ''}${ws.fresh && last ? ' showpiece' : ''}`} data-num={i} tabIndex={0} onPointerDown={(e) => { if (e.pointerType !== 'mouse') setTapped(true) }}>
      {ai && <div className="row"><Signature /><b>Laiby</b>{ws.doneMsg === i && <span className="donecheck">מוכן לעריכה</span>}</div>}
      {c.quotes?.[i] && <blockquote>{c.quotes[i]}</blockquote>}
      <span className="messageText">{writing ? m.slice(0, Math.ceil(m.length * ws.job!.progress * 1.42)) : m}</span>
      {ai && last && c.kind !== 'talk' && !writing && <button type="button" className={'filelink' + (ws.doneMsg === i ? ' showpiece' : '')} onClick={() => panel(1)}><Icon name={kindIcon(c.kind)} /><span><b>{labelFor(c.kind)}</b><small>פתיחה · גרסה {c.versions.length}</small></span><Icon name="arrow" /></button>}
      <div className="msgtools" role="group" aria-label="פעולות הודעה">
        <IconButton icon="copy" label="העתקה" onClick={() => copyString(m)} /><IconButton icon="quote" label="ציטוט" onClick={() => setQuote(m)} />
        {!ai && <IconButton icon="pencil" label="עריכת הודעה" onClick={() => editMsg(i)} />}<IconButton icon="repeat" label={ai ? 'יצירת תשובה מחדש' : 'שליחה חוזרת'} onClick={() => retryMsg(i)} />
      </div>
    </div>
  )
}

function Chips() {
  const c = ws.current!
  if (ws.target) return targetOptions().map((s) => <Button key={s} onClick={() => targetChange(s)}>{s}</Button>)
  if (c.kind === 'talk') return <><Button icon="mail" onClick={() => start(0)}>תבנית מייל</Button><Button icon="branch" onClick={() => build(1)}>תרשים זרימה</Button><Button icon="template" onClick={() => build(2)}>טופס הרשמה</Button></>
  if (c.kind) return <><Button onClick={() => edit()}>עריכת תוכן</Button><Button onClick={quick}>{c.kind === 'flow' ? 'שינוי זמן ההמתנה' : 'שינוי הכפתור'}</Button></>
  return <><Button onClick={() => change(0)}>קצרי את המייל</Button><Button onClick={() => change(1)}>שני נושא</Button><Button onClick={() => change(2)}>נימה אישית</Button></>
}

/** The conversation itself, shared by the workspace and by the bubble beside a mail. */
export function ChatBody() {
  const s = useWorkspace(), c = s.current
  if (s.job?.waiting) return <><div className="messages"><div className="message user">{s.job.d.msgs.at(-2)}</div><div className="message busy" role="status"><Signature /><span>{s.job.paused ? 'ממתינה להמשך' : s.job.status}</span></div></div><div className="bottom">{s.job.paused ? <ResumeBox /> : <div className="stopline"><span>{s.job.live ? 'זה לוקח כמה שניות' : 'מכינה טיוטה לדוגמה'}</span><button type="button" data-tip="עצירה" aria-label="עצירה" onClick={pauseWork} /></div>}</div></>
  if (!c) return null
  return <>
      <div className="messages" aria-live="polite" key={c.id}>{c.msgs.map((_, i) => <Message key={i} c={c} i={i} />)}{s.asking && <><div className="message user"><span className="messageText">{s.asking.text}</span></div><div className="message busy" role="status"><Signature /><span>כותבת</span></div></>}</div>
      <div className="bottom">{s.asking ? <div className="stopline"><span>זה לוקח כמה שניות</span><button type="button" data-tip="עצירה" aria-label="עצירה" onClick={stopAsking} /></div> : s.job?.paused ? <ResumeBox /> : s.job
        ? <><div className="prompt" style={{ visibility: 'hidden' }}><Chips /></div><div className="composer"><textarea aria-label="בקשה לסוכן" disabled /><div className="tools"><small role="status">כותבת טיוטה…</small><Button cls="pauseIt" onClick={pauseWork}>השהיה</Button><Button cls="dark" onClick={() => stopWork(true)}>הצגת הכול</Button></div></div></>
        : <><div className="prompt"><Chips /></div><Composer /></>}</div>
  </>
}
function Chat() {
  const s = useWorkspace(), c = s.current!, narrow = !sideFits(), solo = s.layout === 'solo'
  return (
    <div className="chat">
      <header><div className="row"><MenuButton /><b>{c.title}</b></div><div className="row">
        {narrow && <IconButton icon="compose" label="שיחה חדשה" onClick={() => newSession()} />}
        {c.kind !== 'talk' && <><IconButton icon="split" label="פתיחת התוצר" cls="mini" onClick={() => panel(1)} /><IconButton icon={solo ? 'restore' : 'expand'} label={solo ? 'חזרה לפיצול' : 'הרחבת השיחה'} cls="wide" onClick={() => panel(solo ? 1 : 0)} /></>}
      </div></header>
      <ChatBody />
    </div>
  )
}

/** Shown while Laiby plans, before there is anything to open. */
function Waiting() {
  const { job } = useWorkspace(), j = job!
  return (
    <div className="pair"><div className="chat">
      <header><div className="row"><MenuButton /><b>{j.d.title}</b></div><IconButton icon="plus" label="שיחה חדשה" onClick={() => newSession()} /></header>
      <div className="messages"><div className="message user showpiece">{j.d.msgs.at(-2)}</div><div className="message busy" role="status"><Signature /><span>{j.paused ? 'ממתינה להמשך' : j.status}</span></div></div>
      <div className="bottom">{j.paused ? <ResumeBox /> : <div className="stopline"><span>{j.live ? 'זה לוקח כמה שניות' : `מכינה ${labelFor(j.d.kind)} לדוגמה`}</span><button type="button" data-tip="עצירה" aria-label="עצירה" onClick={pauseWork} /></div>}</div>
    </div></div>
  )
}

function Home() {
  useData()
  return (
    <div className="work">
      <header><div className="row"><MenuButton />{sideFits() ? <b>הסוכן של לייבי</b> : <Logo />}</div><div className="row">{real() ? <small className="writesLeft">נשארו {num(db().studio.writes!.left)} בקשות החודש</small> : <button type="button" className="demo" onClick={dlg.info}>מצב הדגמה</button>}</div></header>
      <div className="home"><Signature /><h1>{connected ? (me()?.name ? `היי ${me()!.name!.split(' ')[0]}, מה ניצור היום?` : 'מה ניצור היום?') : 'היי תמר, מה ניצור היום?'}</h1><Composer />
        <div className="prompt"><Button icon="draft" onClick={() => start(0)}>הזמנה לסדנה</Button><Button icon="contacts" onClick={() => start(1)}>מייל הצטרפות</Button><Button icon="mail" onClick={() => start(2)}>ניוזלטר חודשי</Button></div>
      </div>
    </div>
  )
}

/** Keyboard and selection behaviour of the workspace, wherever a mail is open. */
export function useKeys() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) { if (dialogOpen()) return; if (ws.overlay) { ws.overlay = false; emit() } else if (ws.job) stopWork(true); else if (!byLaiby()) return; else if (ws.view) panel(0); else if (ws.layout === 'focus') panel(1) }
      if (!dialogOpen()) undoKeys(e)
    }
    // Selecting text inside one message offers quote and copy next to the selection.
    const select = () => {
      if (ws.job || dialogOpen()) return
      const sel = getSelection(), box = (n: Node | null | undefined) => n?.parentElement?.closest('.messageText'), a = box(sel?.anchorNode), text = sel?.toString().trim() ?? ''
      if (!sel?.rangeCount || !a || a !== box(sel.focusNode) || !text) { if (popOpen()?.cls === 'selection') closePop(); return }
      openPop({ anchor: sel.getRangeAt(0), cls: 'selection', body: <><IconButton icon="quote" label="ציטוט" onClick={() => setQuote(text)}>ציטוט</IconButton><IconButton icon="copy" label="העתקה" onClick={() => { void copyString(text); closePop() }}>העתקה</IconButton></> })
    }
    const away = (e: PointerEvent) => { if (ws.slash >= 0 && !(e.target as Element).closest('.commands,.composer textarea')) { ws.slash = -1; emit() } }
    document.addEventListener('keydown', key); document.addEventListener('selectionchange', select); document.addEventListener('pointerdown', away, true)
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('selectionchange', select); document.removeEventListener('pointerdown', away, true) }
  }, [])
}
export function Workspace() {
  const s = useWorkspace(), waiting = s.job?.waiting
  useKeys()
  const c = s.current
  return (
    <AppShell cls={waiting ? 'activeChat solo loading' : (c ? 'activeChat ' : '') + s.layout + (s.view ? ' view' : '')}>
      {waiting ? <Waiting /> : !c ? <Home /> : c.partial ? <div className="work"><header><div className="row"><MenuButton /><b>{c.title}</b></div></header><Arriving doc={c} /></div> : <div className="pair"><Chat />{c.kind !== 'talk' && <><Divider /><Artifact /></>}</div>}
    </AppShell>
  )
}
