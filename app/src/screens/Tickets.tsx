/** Questions to the people who run Laiby, from the app and from support@. Only the founder sees them, and answers here; the answer leaves by mail. */
import { useState } from 'react'
import { api, connected } from '../data/api'
import { idsOf, waitsFor, withVideo, type Box } from '../data/attach'
import { me, newId } from '../data/db'
import { changeTicket, drafts, readTalk, readTickets, useTickets } from '../data/desk'
import { kindOf, sizeText } from '../data/files'
import * as ops from '../data/ops'
import { ANSWER_MAX, answerError, isLoom, pieces, TABS, type Ticket, type TicketChange, type TicketFile, type TicketLine, type TicketStatus } from '../data/tickets'
import { Attach, pasted } from '../shell/Attach'
import { navigate, useRoute } from '../shell/router'
import { Button, Field, Icon, IconButton, SkeletonRows, StateMessage, Tabs, toast } from '../ui'
import { pageName } from './Corrections'
import { ListFrame, LoadError, PanelHead, rowKeys, When } from './frame'

const EMPTY: Record<TicketStatus, [string, string]> = {
  open: ['אין פניות שממתינות', 'מה שכותבים לתמיכה, מתוך Laiby או במייל, מגיע לכאן.'], answered: ['אין פניות שנענו', 'פנייה עוברת לכאן כששולחים תשובה. אם משיבים לה, היא חוזרת לממתינות.'],
  closed: ['אין פניות סגורות', 'פנייה שסגרת עוברת לכאן.'], spam: ['אין כאן דבר', 'מייל שנראה כמו ספאם מגיע לכאן.'],
}
let kept: TicketStatus = 'open'
const change = async (c: TicketChange, said: string, back?: TicketChange) => { const bad = await changeTicket(c); toast(bad ?? said, !bad && back ? { label: 'ביטול', run: () => void change(back, 'הוחזר') } : undefined); return bad }

export function Tickets() {
  const { id } = useRoute(), mine = me(), { status, list, lines } = useTickets(mine?.founder ? id : undefined), [tab, setTab] = useState(kept), rows = list.filter((t) => t.status === tab), one = list.find((t) => t.id === id)
  if (mine && !mine.founder) return <ListFrame title="פניות לתמיכה"><StateMessage icon="lock" title="המסך הזה לא פתוח לך">חזרה לשאר המסכים מהתפריט.</StateMessage></ListFrame>
  const count = (s: TicketStatus) => list.filter((t) => t.status === s).length, tabs = (Object.keys(TABS) as TicketStatus[]).filter((s) => s !== 'spam' || tab === 'spam' || count('spam'))
  return (
    <ListFrame title="פניות לתמיכה" onClose={() => navigate('tickets')} detail={one && <Detail key={one.id} t={one} lines={lines[one.id]} />}>
      <div className="toolbar"><Tabs label="מצב הפניות" value={tab} onChange={(v) => { kept = v as TicketStatus; setTab(kept) }} items={tabs.map((value) => ({ value, label: TABS[value], count: status === 'ready' ? count(value) : undefined }))} /></div>
      <div className="scroll" data-scroll="" key={tab}>
        {status === 'error' ? <LoadError retry={() => void readTickets()} /> : status === 'loading' ? <SkeletonRows rows={6} />
          : !rows.length ? <StateMessage icon="chats" title={EMPTY[tab][0]}>{EMPTY[tab][1]}</StateMessage>
            : <div className="table tickets" role="table" aria-label="פניות" onKeyDown={rowKeys}>
              <div className="tr head" role="row"><span role="columnheader" className="cName">נושא</span><span role="columnheader" className="cMail">מי פנה</span><span role="columnheader" className="cDate">עודכן</span></div>
              {rows.map((t) => (
                <div key={t.id} role="row" className={'tr' + (t.id === id ? ' selected' : '')} onClick={(e) => { if (!(e.target as Element).closest('button')) navigate('tickets/' + t.id) }}>
                  <span role="cell" className="cName"><button type="button" className="rowMain" aria-current={t.id === id || undefined} onClick={() => navigate('tickets/' + t.id)}><bdi>{t.subject}</bdi></button></span>
                  <span role="cell" className="cMail"><bdi>{t.business || t.name || t.email}</bdi></span><span role="cell" className="cDate"><When at={t.updated} /></span>
                </div>))}
            </div>}
      </div>
    </ListFrame>
  )
}

const LEFT: Record<NonNullable<TicketLine['mail']>, string> = { waiting: 'בדרך', sent: 'נשלחה', failed: 'לא נשלחה' }
/** Words of a line. Links can be opened, always with their own address in sight; a Loom video by its name. */
const Said = ({ text }: { text: string }) => <p dir="auto">{pieces(text).map((x, i) => (x.url ? <a key={i} href={x.url} target="_blank" rel="noopener noreferrer nofollow">{isLoom(x.url) ? 'צפייה ב־Loom' : <bdi dir="ltr">{x.text}</bdi>}</a> : x.text))}</p>
const PICTURES = ['png', 'jpg', 'jpeg', 'gif', 'webp']
function Files({ files }: { files: TicketFile[] }) {
  return <ul className="ticketFiles">{files.map((f) => {
    const picture = connected && !f.gone && PICTURES.includes(kindOf(f.name)), inside = <>{picture ? <img src={api.ticketFileUrl(f.id)} alt="" loading="lazy" /> : <Icon name={PICTURES.includes(kindOf(f.name)) ? 'image' : 'attachment'} />}<span><bdi>{f.name}</bdi><small>{f.gone ? 'הקובץ נמחק' : sizeText(f.size)}</small></span></>
    return <li key={f.id}>{connected && !f.gone ? <a href={api.ticketFileUrl(f.id)} target="_blank" rel="noopener noreferrer">{inside}</a> : <div>{inside}</div>}</li>
  })}</ul>
}
const fresh = (): { key: string; text: string; box: Box } => ({ key: newId('a'), text: '', box: { files: [] } })
function Detail({ t, lines }: { t: Ticket; lines?: TicketLine[] | 'error' }) {
  const [draft, set] = useState(() => drafts.get(t.id) ?? fresh()), [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  // Changed words are a new answer. The same words sent again after a lost connection are the same one.
  const write = (text: string) => { const next = { key: text === draft.text ? draft.key : newId('a'), text, box: draft.box }; drafts.set(t.id, next); set(next); setError(undefined) }
  const edited = () => { const next = { ...(drafts.get(t.id) ?? draft), key: newId('a') }; drafts.set(t.id, next); set(next); setError(undefined) }
  const send = async () => {
    const { box, key } = draft, text = withVideo(draft.text, box), bad = answerError(draft.text) ?? waitsFor(box) ?? answerError(text); if (bad) return setError(bad)
    setBusy(true); const no = await changeTicket({ do: 'answer', id: t.id, key, text, files: idsOf(box) }, box.files.map((f) => ({ id: f.id!, name: f.name, size: f.size }))); setBusy(false)
    if (no) return setError(no)
    drafts.delete(t.id); set(fresh()); toast(connected ? 'התשובה בדרך במייל' : 'התשובה נוספה כאן. זו הדגמה, ולכן לא נשלח מייל')
  }
  const shut = t.status === 'closed', to = shut || t.status === 'spam' ? 'open' : 'close'
  return (
    <section className="art detail" aria-label="פרטי הפנייה">
      <PanelHead title="פרטי הפנייה" onClose={() => navigate('tickets')}><IconButton icon={to === 'open' ? 'restore' : 'check'} label={to === 'open' ? 'החזרה לממתינות' : 'סגירת הפנייה'} onClick={() => void change({ do: to, id: t.id }, to === 'open' ? 'הפנייה חזרה לממתינות' : 'הפנייה נסגרה', t.status === 'answered' || t.status === 'spam' ? undefined : { do: to === 'open' ? 'close' : 'open', id: t.id })} /></PanelHead>
      <div className="detailBody" data-scroll="">
        <div className="who"><h2 className="big"><bdi>{t.subject}</bdi></h2><p className="quiet">{t.name && <><bdi>{t.name}</bdi> · </>}<bdi dir="ltr">{t.email}</bdi>{t.business && t.business !== t.name && <> · <bdi>{t.business}</bdi></>}{t.page && ` · נכתב במסך ${pageName(t.page)}`}</p>
          {t.unproven && <p className="quiet">הגיע במייל, ולא ניתן לאמת שנשלח מהכתובת הזאת. לא כדאי למסור כאן פרטים על חשבון.</p>}</div>
        {lines === 'error' ? <LoadError retry={() => void readTalk(t.id)} /> : !lines ? <SkeletonRows rows={3} />
          : <ol className="ticketTalk">{lines.map((l) => <li key={l.id} className={l.ours ? 'ours' : undefined}><small>{l.ours ? 'התשובה שלך' : t.name || <bdi dir="ltr">{t.email}</bdi>} · {ops.when(l.at, true)}{l.mail && connected && ` · ${LEFT[l.mail]}`}</small><Said text={l.text} />{l.files && <Files files={l.files} />}</li>)}</ol>}
        <form id="answer" className="answer" onSubmit={(e) => { e.preventDefault(); if (!busy) void send() }}>
          <Field label="תשובה" error={error}>{(id, d) => <textarea id={id} rows={5} maxLength={ANSWER_MAX} value={draft.text} aria-invalid={!!error} aria-describedby={d} onChange={(e) => write(e.target.value)} onPaste={pasted(draft.box, 'answer', edited, busy)} />}</Field>
          <Attach box={draft.box} rule="answer" off={busy} onEdit={edited} />
        </form>
      </div>
      <div className="bar"><Button type="submit" form="answer" cls="dark" disabled={busy}>{busy ? 'שולחים' : 'שליחת התשובה'}</Button></div>
    </section>
  )
}
