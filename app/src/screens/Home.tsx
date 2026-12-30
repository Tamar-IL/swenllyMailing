/** The first screen of doing it yourself: what goes out next, what waits for you, and how things are going. */
import { useMemo } from 'react'
import { connected } from '../data/api'
import { can, load, me, useData } from '../data/db'
import { PAUSED } from '../data/opening'
import * as ops from '../data/ops'
import { planNews } from './Plan'
import { openSupport } from '../shell/Support'
import { navigate } from '../shell/router'
import { Bars, Button, Count, Icon, SkeletonRows, Trend, type IconName } from '../ui'
import { nextOf, NextUp, percent, useDrafts, waitsFor } from './Campaigns'
import { ListFrame, LoadError } from './frame'

const greeting = () => { const h = ops.wall(new Date()).getHours(); return h < 5 ? 'לילה טוב' : h < 12 ? 'בוקר טוב' : h < 17 ? 'צהריים טובים' : h < 21 ? 'ערב טוב' : 'לילה טוב' }
type Todo = { icon: IconName; text: string; note: string; to: string }
export function Home() {
  const { status, db } = useData(); useDrafts()
  const next = nextOf(db), points = useMemo(() => ops.growth(db), [db]), month = points.at(-1)!.n - points.at(-2)!.n
  const sent = useMemo(() => db.campaigns.filter((c) => c.status === 'sent').sort((a, b) => a.at!.localeCompare(b.at!)).slice(-6), [db]), last = sent.at(-1)
  const todo = useMemo(() => {
    const typos = ops.suspicious(db), missed = db.campaigns.filter((c) => c.missed && c.status === 'draft'), drafts = db.campaigns.filter((c) => c.status === 'draft' && !c.missed && !c.hand).sort((a, b) => b.updated.localeCompare(a.updated)), out: Todo[] = []
    if (db.studio.paused) out.push({ icon: 'alert', text: 'שליחת הדיוורים נעצרה', note: `${PAUSED[db.studio.paused]}. אפשר לכתוב לתמיכה`, to: '' })
    const news = planNews(db.studio.plan); if (news) out.push({ icon: 'alert', ...news, to: 'plan' })
    if (can('send')) for (const c of db.campaigns.filter(waitsFor)) out.push({ icon: 'enter', text: `״${c.title}״ מחכה לאישור ולשליחה`, note: (c.hand?.by && db.names?.[c.hand.by]) || 'מהצוות', to: 'campaigns/' + c.id })
    for (const c of db.campaigns) if (c.status === 'draft' && c.hand?.back && (!c.by || c.by === me()?.id)) out.push({ icon: 'undo', text: `״${c.title}״ הוחזרה לתיקון`, note: c.hand.note ?? '', to: 'campaigns/' + c.id })
    for (const c of missed) out.push({ icon: 'alert', text: `״${c.title}״ לא נשלח במועד`, note: 'צריך לבחור מועד חדש', to: 'campaigns/' + c.id })
    if (db.held.length) out.push({ icon: 'mail', text: db.held.length === 1 ? 'פנייה אחת מחכה לאישור' : `${db.held.length} פניות מחכות לאישור`, note: 'לא ניתן לאמת מי שלח', to: 'groups' })
    if (typos.length) out.push({ icon: 'contacts', text: typos.length === 1 ? 'כתובת אחת לבדיקה' : `${typos.length} כתובות לבדיקה`, note: 'כנראה שגיאת הקלדה', to: 'subscribers' })
    for (const c of drafts.slice(0, 3)) out.push({ icon: 'draft', text: c.title, note: `טיוטה · ${ops.when(c.updated)}`, to: 'campaigns/' + c.id })
    return out
  }, [db])
  return (
    <ListFrame title="סקירה" actions={can('write') && <Button cls="dark" icon="plus" onClick={() => navigate('templates')}>דיוור חדש</Button>}>
      <div className="scroll overview" data-scroll="">
        {status === 'error' ? <LoadError retry={load} /> : status !== 'ready' ? <SkeletonRows rows={8} /> : <>
          <h2 className="hello">{greeting()}{!connected && ', תמר'}</h2>
          {next ? <NextUp c={next} db={db} /> : (
            <section className="joinHero startHero" aria-label="דיוור חדש"><div><small>אין דיוור מתוזמן</small><h2>מה שולחים הפעם?</h2><p>אפשר להתחיל מתבנית, או לבקש מלייבי לכתוב.</p><Button cls="onPine" onClick={() => navigate('templates')}>בחירת תבנית</Button></div></section>
          )}
          <div className="duo">
            <section aria-labelledby="hSubs">
              <h3 id="hSubs">מנויים</h3>
              <div className="lead"><b className="big28"><Count n={points.at(-1)!.n} /></b><span>{month === 0 ? 'פעילים' : <>פעילים, <bdi dir="ltr">{(month > 0 ? '+' : '−') + ops.num(Math.abs(month))}</bdi> החודש</>}</span><Button cls="link" onClick={() => navigate('subscribers')}>לרשימה</Button></div>
              <Trend name="מנויים פעילים בכל חודש" points={points} show={ops.num} />
            </section>
            <section aria-labelledby="hReplies">
              <h3 id="hReplies">תשובות לדיוורים</h3>
              {last ? <><div className="lead"><b className="big28">{percent(ops.replyRate(last))}</b><span>השיבו ל״{last.title}״</span><Button cls="link" onClick={() => navigate('campaigns/' + last.id)}>לתוצאות</Button></div>
                <Bars name="שיעור התשובות בדיוורים האחרונים" on={last.id} show={percent} pick={(id) => navigate('campaigns/' + id)} bars={sent.map((c) => ({ id: c.id, label: c.title, tick: ops.dayMonth(c.at!), n: ops.replyRate(c) }))} /></>
                : <p className="quiet">התשובות יופיעו כאן אחרי הדיוור הראשון.</p>}
            </section>
          </div>
          {!!todo.length && <section className="todo" aria-labelledby="hTodo"><h3 id="hTodo">מחכה לך</h3><ul className="plain">{todo.map((t) => <li key={t.to + t.text}><button type="button" onClick={() => (t.to ? navigate(t.to) : openSupport())}><Icon name={t.icon} /><span>{t.text}</span><small className="grow">{t.note}</small><Icon name="chev" /></button></li>)}</ul></section>}
        </>}
      </div>
    </ListFrame>
  )
}
