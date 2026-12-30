/** Laiby beside the owner's own work: closed until asked. While a mail is open it is the same conversation as in the workspace; elsewhere it answers from the owner's data. */
import { useEffect, useRef, useState } from 'react'
import { answer, domainIn, QUESTIONS, topicOf, topicsFor, type Answer, type Topic } from '../data/ask'
import { connected } from '../data/api'
import { db, useData } from '../data/db'
import { domainStep } from '../data/owner'
import { Records } from '../ui/records'
import { Button, Icon, IconButton, Signature } from '../ui/core'
import { dialogOpen, popOpen } from '../ui/overlay'
import { matchSample } from '../workspace/model'
import { emit, start, stopAsking, stopWork, useWorkspace, ws } from '../workspace/store'
import { ChatBody } from '../workspace/Workspace'
import { navigate, useRoute } from './router'
import { openSupport } from './Support'

type Line = { me: string; laiby: Answer }
const kept: { lines: Line[] } = { lines: [] }
/** Opens the bubble, with words ready to send when they are given. */
export const openBubble = (draft?: string) => { ws.bubble = true; if (draft != null) ws.bubbleDraft = draft; emit() }
const wantsMail = (t: string) => /מייל|תבנית|ניוז|דיוור|הזמנ|תזכור|כתבי|נסחי/.test(t)

function Talk({ path }: { path: string }) {
  useData()
  const [lines, set] = useState(kept.lines), [busy, setBusy] = useState(false), s = useWorkspace(), box = useRef<HTMLTextAreaElement>(null), end = useRef<HTMLDivElement>(null)
  const say = (me: string, laiby: Answer) => { kept.lines = [...lines, { me, laiby }].slice(-12); set(kept.lines); s.bubbleDraft = '' }
  const ask = (k: Topic, me: string = QUESTIONS[k]) => say(me, answer(db(), k))
  // Asked for by name, so the domain is opened at the mail services and its own records come back.
  const connect = async (me: string, d: string) => {
    if (busy) return
    setBusy(true); const bad = connected && !db().canConnect ? 'חיבור דומיינים עוד לא נפתח. אפשר לקנות דומיין כבר עכשיו.' : await domainStep('connect', d); setBusy(false)
    say(me, bad ? { text: bad, to: 'domain', action: 'למסך הדומיין' } : answer(db(), 'records'))
  }
  const submit = () => {
    const t = s.bubbleDraft.trim(); if (!t) return box.current?.focus()
    const d = domainIn(t); if (d && !db().studio.own) return void connect(t, d)
    const k = topicOf(t); if (k && !/כתבי|נסחי|לכתוב/.test(t)) return ask(k, t)
    if (wantsMail(t)) { s.bubbleDraft = ''; if (ws.asking) stopAsking(); if (ws.job) stopWork(false); ws.current = null; navigate('write'); return start(Math.max(matchSample(t), 0), t) }
    say(t, { text: 'לזה עוד אין לי תשובה. אפשר לבקש ממני לכתוב מייל, או לשאול על הדיוורים, המנויים והקבוצות. אם משהו לא עובד, אפשר לכתוב לתמיכה.', to: 'support', action: 'הודעה לתמיכה' })
  }
  useEffect(() => { box.current?.focus({ preventScroll: true }) }, []); useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }) }, [lines])
  return <>
    <div className="talk" aria-live="polite">
      {!lines.length && <div className="hi"><Signature /><b>במה לעזור?</b><p>אפשר לשאול על הנתונים שלך, או לבקש ממני לכתוב.</p></div>}
      {lines.map((l, i) => <div key={i}><p className="mine">{l.me}</p><div className="hers"><p>{l.laiby.text}</p>{l.laiby.lines && <Records lines={l.laiby.lines} domain={l.laiby.domain!} />}{l.laiby.to && <Button cls="link" onClick={() => { if (l.laiby.to === 'support') return openSupport(); if (innerWidth <= 850) { ws.bubble = false; emit() } navigate(l.laiby.to!) }}>{l.laiby.action}</Button>}</div></div>)}
      {busy && <p role="status">מכינה את הרשומות…</p>}
      <div ref={end} />
    </div>
    <div className="asks">{topicsFor(path).map((k) => <button type="button" key={k} className="toggle" onClick={() => ask(k)}>{QUESTIONS[k]}</button>)}<button type="button" className="toggle" onClick={() => { s.bubbleDraft = 'כתבי דיוור על '; emit(); box.current?.focus() }}>לכתוב דיוור</button></div>
    <form className="composer" onSubmit={(e) => { e.preventDefault(); submit() }}><textarea ref={box} rows={1} maxLength={600} aria-label="בקשה מלייבי" placeholder="מה צריך?" value={s.bubbleDraft} onChange={(e) => { s.bubbleDraft = e.target.value; emit() }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} /><button className="send" aria-label="שליחת בקשה"><Icon name="send" /></button></form>
  </>
}

export function Bubble() {
  const s = useWorkspace(), { path } = useRoute(), knob = useRef<HTMLButtonElement>(null), writing = path === 'write' && (!!s.current || !!s.job), on = s.bubble
  const close = () => { ws.bubble = false; emit(); knob.current?.focus({ preventScroll: true }) }
  useEffect(() => {
    if (!on) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen() && !popOpen() && (e.target as Element).closest?.('.laiby')) { e.preventDefault(); e.stopPropagation(); close() } }
    document.addEventListener('keydown', key, true); return () => document.removeEventListener('keydown', key, true)
  }, [on])
  return (
    <div className={'laiby' + (on ? ' on' : '')}>
      {on && <section className="laibyPanel" aria-label="לייבי"><header><b>לייבי</b><IconButton icon="x" label="סגירת לייבי" onClick={close} /></header>{writing ? <ChatBody /> : <Talk path={path} />}</section>}
      <button ref={knob} type="button" className="laibyKnob" aria-label={on ? 'סגירת השיחה עם לייבי' : 'שיחה עם לייבי'} aria-expanded={on} onClick={() => (on ? close() : openBubble())}><span aria-hidden="true" />{s.job && !on && <i />}</button>
    </div>
  )
}
