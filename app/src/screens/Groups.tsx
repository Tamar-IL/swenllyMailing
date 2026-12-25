/** Groups and joining: every group has its own address, and its own reply. A mail to the address is all it takes to join. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { connected } from '../data/api'
import { act, arrived, db as current, load, newId, onArrival, simulateJoin, useData } from '../data/db'
import { addressOf, EXIT, fill, freeSlug, LIMITS, NAME, replyError, type Join } from '../data/join'
import * as ops from '../data/ops'
import type { Db, Group } from '../data/types'
import { navigate, useRoute } from '../shell/router'
import { Button, closeDialog, confirmDialog, copyString, Count, Field, Fold, Icon, IconButton, InlineEdit, LaibyNote, openDialog, SkeletonRows, Tabs } from '../ui'
import { showGroup } from './Subscribers'
import { ListFrame, LoadError, PanelHead, rowKeys } from './frame'

const people = (n: number) => (n === 1 ? 'מנוי אחד' : `${ops.num(n)} מנויים`)
const kept: { panel: Record<string, boolean>; recent: boolean } = { panel: {}, recent: true }

/* The brand's "parallel turn": a mail goes out along the line and a reply comes back. It runs once whenever someone joins. */
const TURNS = Array.from({ length: 9 }, (_, i) => { const r = 30 + i * 24; return `M${16 + i * 14} ${245 - r}H550a${r} ${r} 0 0 1 0 ${r * 2}H16` })
function Turn({ beat }: { beat: number }) {
  return <svg className="turn" viewBox="0 0 810 490" aria-hidden="true">{TURNS.map((d, i) => <path key={i} d={d} />)}<path className="way" d="M100 71H550a174 174 0 0 1 0 348H16" />{beat > 0 && <path key={beat} className="run" pathLength={1} d="M100 71H550a174 174 0 0 1 0 348H16" />}</svg>
}
function useBeat() { const [n, set] = useState(0); useEffect(() => onArrival(() => set((x) => x + 1)), []); return n }

function Hero({ db }: { db: Db }) {
  const beat = useBeat(), address = addressOf(db.studio, '')
  return (
    <section className="joinHero" aria-label="כתובת ההצטרפות הראשית">
      <Turn beat={beat} />
      <div><small>כתובת ההצטרפות</small><h2><bdi dir="ltr">{address}</bdi></h2><p>שולחים אליה מייל, וזהו. מצטרפים לרשימה ומקבלים תשובה.</p></div>
      <IconButton icon="copy" label="העתקת הכתובת" cls="limeRound" onClick={() => void copyString(address)} />
    </section>
  )
}

function NewGroup() {
  const { db } = useData(), [name, setName] = useState(''), [error, setError] = useState<string>()
  const go = () => {
    const id = newId('g'), bad = act({ do: 'createGroup', id, name, slug: freeSlug(ops.slugs(current())) })
    if (bad) return setError(bad)
    closeDialog(); navigate('groups/' + id)
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); go() }}>
      <Field label="שם הקבוצה" error={error} hint={<>כתובת ההצטרפות תהיה <bdi dir="ltr">{addressOf(db.studio, freeSlug(ops.slugs(db)))}</bdi>. אפשר לשנות אותה אחר כך.</>}>{(id, d) => <input id={id} data-autofocus="" autoComplete="off" maxLength={40} value={name} placeholder="למשל, סדנאות" aria-invalid={!!error} aria-describedby={d} onChange={(e) => { setName(e.target.value); setError(undefined) }} />}</Field>
      <div className="row"><Button type="submit" cls="dark">יצירת הקבוצה</Button><Button onClick={closeDialog}>ביטול</Button></div>
    </form>
  )
}
const createGroup = () => openDialog({ title: 'קבוצה חדשה', body: <NewGroup /> })
function removeGroup(g: Group) {
  const planned = current().campaigns.filter((c) => c.audience === g.id && c.status === 'scheduled').length
  confirmDialog({ title: `למחוק את ״${g.name}״?`, text: `המנויים יישארו ברשימה. מי שישלחו מייל לכתובת הקבוצה יצטרפו לרשימה הכללית.${planned ? ` ${planned === 1 ? 'דיוור מתוזמן אחד יחזור' : `${planned} דיוורים מתוזמנים יחזרו`} לטיוטה בלי קהל.` : ''}`, action: 'מחיקת הקבוצה', run: () => { act({ do: 'deleteGroup', id: g.id }, 'הקבוצה נמחקה', true); navigate('groups') } })
}

/* Mail whose sender could not be verified */
function HeldList() {
  const { db } = useData()
  if (!db.held.length) return <><p>אין פניות שמחכות להחלטה.</p><Button cls="dark" onClick={closeDialog}>סגירה</Button></>
  return <><p>אפשר לצרף רק את מי שמוכר לך. מי שלא יצורפו לא יקבלו דבר.</p><div className="heldList">{db.held.map((h) => (
    <div key={h.id}><div className="grow"><b>{h.name || <bdi dir="ltr">{h.email}</bdi>}</b>{h.name && <small><bdi dir="ltr">{h.email}</bdi></small>}<p>״{h.text}״</p><small>{ops.groupName(db, h.group)} · {ops.when(h.at)} · {h.reason}</small></div>
      <div className="row"><Button cls="line" onClick={() => act({ do: 'admit', id: h.id }, 'נוסף לרשימה')}>צירוף</Button><IconButton icon="trash" label={`מחיקת הפנייה של ${h.name || h.email}`} onClick={() => act({ do: 'dismiss', id: h.id })} /></div></div>
  ))}</div></>
}
const openHeld = () => openDialog({ title: 'פניות שלא אומתו', body: <HeldList /> })

export function Groups() {
  const { status, db } = useData(), { id } = useRoute(), ready = status === 'ready', open = ready && (id === 'all' || db.groups.some((g) => g.id === id))
  const recent = useMemo(() => db.subscribers.filter((s) => s.source === 'mail' && s.status === 'active').sort((a, b) => b.joined.localeCompare(a.joined)).slice(0, 6), [db.subscribers]), [showRecent, setRecent] = useState(kept.recent)
  const rows: { id: string; name: string; join: Join }[] = [{ id: 'all', name: 'כל המנויים', join: db.studio.join }, ...db.groups]
  return (
    <ListFrame title="קבוצות" onClose={() => navigate('groups')} actions={<Button cls="dark" icon="plus" disabled={!ready} onClick={createGroup}><span className="wideLabel">קבוצה חדשה</span></Button>} detail={open && <Detail key={id} id={id} db={db} />}>
      <div className="scroll groupsPage" data-scroll="" key={status}>
        {status === 'error' ? <LoadError retry={load} /> : !ready ? <SkeletonRows rows={8} /> : <>
          <Hero db={db} />
          {!!db.held.length && <LaibyNote action="לבדיקה" onAction={openHeld}>{db.held.length === 1 ? 'פנייה אחת לא צורפה, כי לא ניתן לאמת מי שלח אותה' : `${db.held.length} פניות לא צורפו, כי לא ניתן לאמת מי שלח אותן`}.</LaibyNote>}
          <div className="table joins" role="table" aria-label="קבוצות" onKeyDown={rowKeys}>
            <div className="tr head" role="row"><span role="columnheader" className="cName">קבוצה</span><span role="columnheader" className="cMail">כתובת ההצטרפות</span><span role="columnheader" className="cDate">ב־30 יום</span><span role="columnheader" className="cCount">מנויים</span><span role="columnheader" className="cDots"><span className="visuallyHidden">העתקה</span></span></div>
            {rows.map((g) => { const month = ops.joinedIn(db, g.id, 30), address = addressOf(db.studio, g.join.slug); return (
              <div key={g.id} role="row" className={'tr' + (g.id === id ? ' selected' : '')} onClick={(e) => { if (!(e.target as Element).closest('button')) navigate('groups/' + g.id) }}>
                <span role="cell" className="cName"><button type="button" className="rowMain" aria-current={g.id === id || undefined} onClick={() => navigate('groups/' + g.id)}>{g.name}</button></span>
                <span role="cell" className="cMail"><bdi dir="ltr">{address}</bdi></span>
                <span role="cell" className="cDate">{month ? <bdi dir="ltr">+{ops.num(month)}</bdi> : ''}</span>
                <span role="cell" className="cCount"><Count n={ops.recipients(db, g.id).length} /></span>
                <span role="cell" className="cDots"><IconButton icon="copy" cls="dots plainIcon" label={`העתקת הכתובת של ${g.name}`} onClick={() => void copyString(address)} /></span>
              </div>) })}
          </div>
          {!db.groups.length && <p className="quiet about">קבוצה עוזרת לכתוב רק למי שהנושא נוגע לו. לכל קבוצה יש כתובת ותשובה משלה.</p>}
          <div className="recent"><Fold label="הצטרפו לאחרונה במייל" open={showRecent} onToggle={() => { kept.recent = !showRecent; setRecent(!showRecent) }}>{recent.length ? <ul className="plain">{recent.map((s) => <li key={s.id} className={arrived(s.id) ? 'arrived' : undefined}><button type="button" onClick={() => navigate('subscribers/' + s.id)}><span>{s.name || <bdi dir="ltr">{s.email}</bdi>}</span><small className="grow">{s.groups.map((g) => ops.groupName(db, g)).join(' · ')}</small><small>{ops.when(s.joined)}</small></button></li>)}</ul> : <p className="quiet">מי שישלחו מייל לאחת הכתובות יופיעו כאן מיד.</p>}</Fold></div>
        </>}
      </div>
    </ListFrame>
  )
}

const GUESTS = ['מרים שטרן:miriam.stern', 'יעקב רוט:yaakov.roth', 'חנה פולק:chana.pollak', 'אליהו ברגר:eliyahu.berger', 'טובה וייס:tova.weiss', 'שמואל חדד:shmuel.hadad', 'אסתר לוי:ester.levi', 'דוד אדלר:david.adler']
function tryJoin(group: string) {
  const n = current().subscribers.length, [name, mail] = GUESTS[n % GUESTS.length].split(':')
  simulateJoin({ email: `${mail}${n}@example.com`, name, group, text: 'שלום, אשמח להצטרף לרשימה' })
}

function Detail({ id, db }: { id: string; db: Db }) {
  const group = db.groups.find((g) => g.id === id), join = ops.joinOf(db, id)!, count = ops.recipients(db, id).length, address = addressOf(db.studio, join.slug)
  return (
    <section className="art detail" aria-label="פרטי הקבוצה">
      <PanelHead title={group ? 'פרטי הקבוצה' : 'הרשימה הכללית'} onClose={() => navigate('groups')}>{group && <IconButton icon="trash" label="מחיקת הקבוצה" onClick={() => removeGroup(group)} />}</PanelHead>
      <div className="detailBody" data-scroll="">
        <div className="who">
          {group ? <InlineEdit cls="big groupName" value={group.name} label="שם הקבוצה" validate={(v) => ops.nameError(db, v, id)} onSave={(name) => act({ do: 'renameGroup', id, name }, 'שם הקבוצה עודכן', true)} /> : <b className="bigName">כל המנויים</b>}
          <Button cls="link" onClick={() => showGroup(id === 'all' ? '' : id)}>{people(count)}</Button>
        </div>
        <section>
          <h3>כתובת ההצטרפות</h3>
          <div className="addressLine" dir="ltr">
            {group ? <><span>{db.studio.handle}.</span><InlineEdit value={join.slug} label="הכתובת" ltr validate={(v) => ops.joinSlugError(db, id, v)} onSave={(slug) => act({ do: 'join', group: id, set: { slug } }, 'הכתובת עודכנה. גם הקודמת תמשיך לעבוד', true)} /><span>@{db.studio.domain}</span></> : <span>{address}</span>}
            <IconButton icon="copy" label="העתקת הכתובת" onClick={() => void copyString(address)} />
          </div>
          <p className="quiet">{group ? 'מייל לכתובת הזאת מצרף לקבוצה וגם לרשימה הכללית.' : 'מייל לכתובת הזאת מצרף לרשימה, בלי קבוצה.'}</p>
        </section>
        <section><Reply id={id} db={db} join={join} address={address} /></section>
      </div>
      <div className="bar">{connected ? <Button cls="dark" icon="mail" onClick={() => act({ do: 'test', group: id }, 'מייל ניסיון נשלח אליך')}>שליחת ניסיון אליי</Button> : <Button cls="dark" icon="envelope" onClick={() => tryJoin(id)}>הדמיית הצטרפות</Button>}</div>
    </section>
  )
}

/** The reply is edited inside the mail itself. The last line belongs to the recipient and cannot be changed. */
function Reply({ id, db, join, address }: { id: string; db: Db; join: Join; address: string }) {
  const [view, setView] = useState('edit'), [subject, setSubject] = useState(join.subject), [text, setText] = useState(join.text), area = useRef<HTMLTextAreaElement>(null), error = replyError({ subject, text })
  // A change from elsewhere (undo, another window) replaces the words, unless they are being edited right now.
  const base = useRef(join)
  useEffect(() => { const b = base.current; base.current = join; setSubject((s) => (s === b.subject || s === join.subject ? join.subject : s)); setText((t) => (t === b.text ? join.text : t)) }, [join])
  useLayoutEffect(() => { const el = area.current; if (el && !CSS.supports('field-sizing', 'content')) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px' } }, [text, view])
  const save = (s = subject, t = text) => { if (replyError({ subject: s, text: t }) || (s === join.subject && t === join.text)) return; act({ do: 'join', group: id, set: { subject: s.trim(), text: t } }, 'מייל ההצטרפות נשמר', true) }
  const latest = useRef(save); latest.current = save
  useEffect(() => () => latest.current(), []) // closing the panel saves too: no blur event arrives then
  const addName = () => { const el = area.current!, at = el.selectionStart, end = el.selectionEnd, t = text.slice(0, at) + NAME + text.slice(end); setText(t); requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at + NAME.length, at + NAME.length) }) }
  const shown = (t: string) => fill(t, 'מרים')
  return (
    <>
      <div className="replyHead"><h3>תשובה אוטומטית</h3><Tabs cls="sTabs" label="מצב התצוגה" value={view} onChange={(v) => { save(); setView(v) }} items={[{ value: 'edit', label: 'עריכה' }, { value: 'see', label: 'תצוגה' }]} /></div>
      <div className="exchange">
        <p className="incoming"><small>מרים כותבת אל <bdi dir="ltr">{address}</bdi></small>שלום, אשמח להצטרף לרשימה</p>
        <article className={'replyMail ' + view} aria-label="מייל ההצטרפות">
          <header><span className="avatar" aria-hidden="true">{db.studio.name.split(' ').map((w) => w[0]).join('').slice(0, 2)}</span><div><b>{db.studio.name}</b><small>נשלח מיד, בתוך אותה התכתבות</small></div></header>
          {view === 'edit'
            ? <><input className="replySubject" aria-label="שורת הנושא" value={subject} maxLength={LIMITS.subject} aria-invalid={!subject.trim()} onChange={(e) => setSubject(e.target.value)} onBlur={() => save()} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); area.current?.focus() } }} />
              <textarea ref={area} className="replyText" aria-label="תוכן המייל" value={text} maxLength={LIMITS.text} aria-invalid={!text.trim()} onChange={(e) => setText(e.target.value)} onBlur={() => save()} />
              <div className="replyTools"><Button icon="person" onMouseDown={(e) => e.preventDefault()} onClick={addName}>שם הנמען</Button>{error && <small className="error" role="alert">{error}</small>}</div></>
            : <><b className="replySubject">{shown(subject)}</b><div className="replyText">{shown(text)}</div></>}
          <footer data-tip="השורה הזאת נמצאת בכל מייל, ואי אפשר להסיר אותה"><Icon name="lock" /><span>{db.studio.name} · {EXIT}</span></footer>
        </article>
      </div>
    </>
  )
}
