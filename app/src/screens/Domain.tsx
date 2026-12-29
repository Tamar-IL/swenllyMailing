/** The studio's own domain: where to buy one, what to add to its DNS, and whether it works. */
import { useState } from 'react'
import { connected } from '../data/api'
import { load, useData } from '../data/db'
import { BUY, besideOf, cleanDomain, CLOUDFLARE, IL, shortName, WHY_CLOUDFLARE, zoneFile, type OwnDomain } from '../data/domain'
import { addressOf } from '../data/join'
import * as ops from '../data/ops'
import { domainStep } from '../data/owner'
import type { Db } from '../data/types'
import { Button, confirmDialog, copyString, Field, Fold, IconButton, LaibyNote, Progress, SkeletonRows, Status, toast } from '../ui'
import { ListFrame, LoadError } from './frame'

const open = (url: string) => window.open(url, '_blank', 'noopener')
function useStep() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>()
  return { busy, error, clear: () => setError(undefined), run: async (step: Parameters<typeof domainStep>[0], d?: string) => { setBusy(true); setError(undefined); const bad = await domainStep(step, d); setBusy(false); setError(bad); return !bad } }
}
const Hero = ({ db }: { db: Db }) => {
  const own = db.studio.own, on = own?.status === 'active', address = addressOf(db.studio, '')
  return <section className="joinHero" aria-label="הכתובת הראשית"><div><small>{on ? 'הדומיין מחובר' : 'הכתובת שלך עכשיו'}</small><h2><bdi dir="ltr">{address}</bdi></h2><p>{on ? <>גם <bdi dir="ltr">{db.studio.handle}@{db.studio.home}</bdi> ממשיכה לעבוד.</> : 'היא תמשיך לעבוד גם אחרי שמחברים דומיין משלך.'}</p></div><IconButton icon="copy" label="העתקת הכתובת" cls="limeRound" onClick={() => void copyString(address)} /></section>
}

export function Domain() {
  const { status, db } = useData(), own = db.studio.own
  return (
    <ListFrame title="דומיין">
      <div className="scroll domainPage" data-scroll="" key={status}>
        {status === 'error' ? <LoadError retry={load} /> : status !== 'ready' ? <SkeletonRows rows={6} /> : <><Hero db={db} />{own ? <Connect key={own.domain} own={own} db={db} /> : <Begin db={db} />}</>}
      </div>
    </ListFrame>
  )
}

function Begin({ db }: { db: Db }) {
  const [d, setD] = useState(''), step = useStep(), beside = besideOf(cleanDomain(d)), closed = connected && !db.canConnect
  return (
    <div className="duo">
      <section>
        <h3>כבר יש לי דומיין</h3>
        {closed ? <p>אפשר לקנות דומיין כבר עכשיו. החיבור ייפתח כאן בקרוב.</p> : <form className="stack" onSubmit={(e) => { e.preventDefault(); void step.run('connect', d) }}>
          <Field label="הדומיין" error={step.error} hint={<>הכתובת תהיה <bdi dir="ltr">{db.studio.handle}@{cleanDomain(d) || 'studio.com'}</bdi></>}>{(id, n) => <input id={id} dir="ltr" autoComplete="off" spellCheck={false} placeholder="studio.com" value={d} aria-invalid={!!step.error} aria-describedby={n} onChange={(e) => { setD(e.target.value); step.clear() }} />}</Field>
          <div className="row"><Button type="submit" cls="dark" disabled={step.busy}>{step.busy ? 'בודקים…' : 'חיבור הדומיין'}</Button>{step.error?.includes(beside) && <Button cls="line" onClick={() => { setD(beside); void step.run('connect', beside) }}>חיבור <bdi dir="ltr">{beside}</bdi></Button>}</div>
        </form>}
        <p className="quiet">תיבות המייל והאתר שכבר עובדים בדומיין לא ייפגעו.</p>
      </section>
      <section>
        <h3>עוד אין לי דומיין</h3>
        <p>{WHY_CLOUDFLARE}</p>
        <ol className="guide">{BUY.map((t) => <li key={t}>{t}</li>)}</ol>
        <Button cls="line" icon="link" onClick={() => open(CLOUDFLARE.buy)}>קנייה ב־Cloudflare</Button>
        <p className="quiet">{IL}</p>
      </section>
    </div>
  )
}

function download(own: OwnDomain) {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([zoneFile(own.lines)], { type: 'text/plain' }))
  a.href = url; a.download = `laiby-${own.domain}.txt`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function Records({ own }: { own: OwnDomain }) {
  return <div className="records">{own.lines.map((l, i) => (
    <div key={i} className="record"><div className="recordHead"><b>{l.type}</b><Status tone={l.ok ? 'live' : 'wait'}>{l.ok ? 'נמצאה' : l.edit ? 'יש לעדכן רשומה קיימת' : 'חסרה'}</Status></div>
      <dl className="facts"><dt>שם</dt><dd><bdi dir="ltr">{shortName(l.name, own.domain)}</bdi></dd><dt>ערך</dt><dd><bdi dir="ltr">{l.value}</bdi><IconButton icon="copy" label="העתקת הערך" onClick={() => void copyString(l.value)} /></dd>{l.priority != null && <><dt>עדיפות</dt><dd>{l.priority}</dd></>}</dl></div>
  ))}</div>
}
function Connect({ own, db }: { own: OwnDomain; db: Db }) {
  const step = useStep(), found = own.lines.filter((l) => l.ok).length, edit = own.lines.some((l) => l.edit && !l.ok), on = own.status === 'active', [shown, setShown] = useState(false)
  const check = async () => { if (await step.run('check')) toast('הבדיקה הסתיימה') }
  const off = () => confirmDialog({ title: on ? `לנתק את ${own.domain}?` : 'להפסיק את החיבור?', text: on ? `המיילים ייצאו מעכשיו מ־${db.studio.handle}@${db.studio.home}. מיילים לכתובת הקודמת ימשיכו להגיע כל עוד הרשומות במקומן.` : 'אפשר להתחיל מחדש בכל עת.', action: on ? 'ניתוק הדומיין' : 'הפסקת החיבור', run: () => void domainStep('off').then((bad) => toast(bad ?? 'הדומיין לא מחובר')) })
  return <>
    <section className="domainState">
      <div className="row"><h3><bdi dir="ltr">{own.domain}</bdi></h3><Status tone={on ? 'live' : own.status === 'lost' ? 'bad' : 'wait'}>{on ? 'מחובר' : own.status === 'lost' ? 'הפסיק לעבוד' : 'ממתין לרשומות'}</Status></div>
      {on ? <p>כל המיילים יוצאים מהדומיין שלך. לייבי בודקת אותו כמה פעמים ביום, ואם משהו ישתנה יגיע אליך מייל.</p>
        : own.status === 'lost' ? <LaibyNote>חלק מהרשומות נעלמו, ובינתיים המיילים יוצאים מהכתובת הרגילה. כדאי לבדוק שהדומיין חודש, ולהחזיר את הרשומות החסרות.</LaibyNote>
          : <><Progress value={found} max={own.lines.length} label="רשומות שנמצאו" /><p className="quiet">{found === own.lines.length ? 'כל הרשומות נמצאו. האישור הסופי לוקח עוד כמה דקות, וכדאי לבדוק שוב' : `נמצאו ${found} מתוך ${own.lines.length} רשומות`}{own.checked ? ` · ${ops.when(own.checked)}` : ''}</p></>}
    </section>
    {!on && <ol className="guide long">
      <li><b>פותחים את ניהול הדומיין</b><p>ב־Cloudflare: לוחצים על הדומיין, ואז על DNS ועל Records. בכל חברה אחרת: נכנסים לאתר שבו קנית את הדומיין, ומחפשים ״ניהול DNS״.</p><Button cls="line" icon="link" onClick={() => open(CLOUDFLARE.records)}>פתיחת Cloudflare</Button></li>
      <li><b>מוסיפים את הרשומות</b><p>ב־Cloudflare אפשר להוסיף הכול בבת אחת: לוחצים על Import and Export, בוחרים את הקובץ, ומבטלים את הסימון Proxy imported DNS records.</p><Button cls="line" icon="import" onClick={() => download(own)}>הורדת קובץ הרשומות</Button><p>במקום אחר מעתיקים אותן מהרשימה שלמטה, אחת אחת. לא מוחקים רשומות שכבר נמצאות שם.</p>{edit && <LaibyNote>רשומה אחת כבר קיימת ולכן אינה בקובץ. מחליפים את הערך שלה בערך שמופיע כאן ברשימה.</LaibyNote>}</li>
      <li><b>בודקים</b><p>בדרך כלל זה לוקח כמה דקות, ולפעמים עד יומיים. אפשר לצאת מהעמוד ולחזור.</p><div className="row"><Button cls="dark" icon="repeat" disabled={step.busy} onClick={() => void check()}>{step.busy ? 'בודקים…' : 'בדיקת הרשומות'}</Button></div>{step.error && <small className="error" role="alert">{step.error}</small>}</li>
    </ol>}
    <Fold plain label={`הרשומות (${own.lines.length})`} open={shown || (!on && edit)} onToggle={() => setShown(!shown)}><Records own={own} /></Fold>
    <p><Button cls="danger" onClick={off}>{on ? 'ניתוק הדומיין' : 'הפסקת החיבור'}</Button></p>
  </>
}
