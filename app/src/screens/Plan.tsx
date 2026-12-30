/** The package of the business: what is used, and moving to another one. */
import { useState } from 'react'
import { api, connected } from '../data/api'
import { load, me, newId, useData } from '../data/db'
import { fullDate } from '../data/calendar'
import { when, num } from '../data/ops'
import { PLANS, price, dollars, TIERS, type Allowance } from '../data/plans'
import { Button, confirmDialog, Progress, SkeletonRows, StateMessage, toast } from '../ui'
import { ListFrame, LoadError } from './frame'
import { Packages, type Pick } from './Packages'

export function Plan() {
  const { status, db } = useData(), [asked, setAsked] = useState(false), people = db.subscribers.filter((s) => s.status === 'active').length, mayAsk = me()?.role === 'admin'
  // MOCK. Without a server: an invented package around the invented list.
  const plan: Allowance | undefined = connected ? db.studio.plan : { plan: 'business', tier: 2500, people, mostPeople: 2500, mails: 4960, mostMails: 25_000, mostSeats: 3, renews: new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).toISOString() }
  const ask = async (text: string) => {
    if (!connected) return toast('זו הדגמה, ולכן הבקשה לא נשלחה')
    try { await api.support({ id: newId('m'), text, page: 'plan' }); setAsked(true); toast('הבקשה נשלחה. נחזור אליך במייל') } catch (e) { toast((e as Error).message) }
  }
  const choose = (p: Pick) => {
    const name = `${PLANS[p.plan].name}${p.plan === 'free' ? '' : `, עד ${num(p.tier)} מנויים`}`, cost = p.plan === 'free' ? undefined : price(p.plan, p.tier, p.yearly), pays = cost ? (p.yearly ? `${dollars(cost.total)} לשנה` : `${dollars(cost.month)} לחודש`) : 'חינם'
    confirmDialog({ title: `לבקש מעבר ל${name}?`, text: `${pays}${cost ? ` לפני מע״מ, ${dollars(cost.paid)} עם מע״מ` : ''}. הבקשה תגיע אלינו, ונחזור אליך במייל כדי להשלים אותה. עד אז המסלול לא משתנה, ולא יהיה חיוב.`, action: 'שליחת הבקשה', tone: 'dark', run: () => void ask(`בקשה למעבר למסלול: ${name}. ${pays}.`) })
  }
  return (
    <ListFrame title="מסלול">
      <div className="scroll planPage" data-scroll="">
        {status === 'error' ? <LoadError retry={load} /> : status !== 'ready' ? <SkeletonRows rows={6} />
          : !plan ? <StateMessage icon="check" title="בלי הגבלה">העסק הזה לא מוגבל במספר המנויים, במיילים או בצוות.</StateMessage> : <>
            <section className="usage" aria-labelledby="uNow"><h2 id="uNow">{plan.trial ? 'תקופת ניסיון' : `מסלול ${PLANS[plan.plan].name}`}</h2>
              <p className="quiet">{plan.trial ? `הכול פתוח עד ${when(plan.trial)}. אחר כך עוברים למסלול חינם, ושום דבר לא נמחק.` : plan.mostSeats ? `עד ${plan.mostSeats} אנשים בצוות.` : 'בלי הגבלה על הצוות.'}</p>
              <Used label="מנויים פעילים" n={plan.people} most={plan.mostPeople} />
              <Used label="מיילים החודש" n={plan.mails} most={plan.mostMails} note={plan.mostMails === undefined ? undefined : `הספירה מתחילה מחדש ב${fullDate(new Date(plan.renews))}`} />
              {db.studio.writes && <Used label="בקשות ללייבי החודש" n={db.studio.writes.most - db.studio.writes.left} most={db.studio.writes.most} />}
              {plan.people > plan.mostPeople && <p className="blockedNow"><span>הרשימה גדולה מהמסלול. אנשים ממשיכים להצטרף, אבל דיוור לא יוצא עד שעוברים למסלול גדול יותר.</span></p>}
            </section>
            {asked && <p className="note" role="status">הבקשה נשלחה. נחזור אליך במייל.</p>}
            <h2>כל המסלולים</h2>
            <Packages writes={!connected || !!db.studio.writes} people={plan.trial ? Math.max(plan.people, 1) : Math.max(plan.people, plan.tier)} now={plan.trial ? undefined : plan}
              action={(p) => mayAsk && (p.plan !== 'free' || !plan.trial) && <Button cls={p.plan === 'business' && plan.plan !== 'pro' ? 'dark' : 'line'} onClick={() => choose(p)}>בקשה למעבר</Button>}
              larger={mayAsk && <Button cls="line" onClick={() => confirmDialog({ title: 'לבקש הצעה לרשימה גדולה?', text: `הבקשה תגיע אלינו, ונחזור אליך במייל עם מחיר ליותר מ־${num(TIERS[TIERS.length - 1])} מנויים.`, action: 'שליחת הבקשה', tone: 'dark', run: () => void ask('בקשה להצעה לרשימה גדולה מהמסלולים.') })}>בקשת הצעה</Button>} />
          </>}
      </div>
    </ListFrame>
  )
}
const Used = ({ label, n, most, note }: { label: string; n: number; most?: number; note?: string }) => <div className="used"><div className="row"><span className="grow">{label}</span><b>{num(n)}</b>{most !== undefined && <span>מתוך {num(most)}</span>}</div>{most !== undefined && <Progress label={label} value={Math.min(n, most)} max={most} />}{note && <small>{note}</small>}</div>
/** What the overview says about it, only when there is something to do. */
export function planNews(a: Allowance | undefined, now = Date.now()): { text: string; note: string } | undefined {
  if (!a) return
  if (a.people > a.mostPeople) return { text: 'הרשימה גדולה מהמסלול', note: `${num(a.people)} מנויים, מתוך ${num(a.mostPeople)}. דיוורים לא יוצאים` }
  if (a.mostMails !== undefined && a.mails >= a.mostMails * 0.9) return { text: 'המיילים של החודש עומדים להסתיים', note: `נשארו ${num(Math.max(0, a.mostMails - a.mails))}` }
  if (a.trial && new Date(a.trial).getTime() - now < 4 * 864e5) return { text: 'תקופת הניסיון מסתיימת בקרוב', note: `ב${fullDate(new Date(a.trial))}` }
}
