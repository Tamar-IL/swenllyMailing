/** The packages and their prices. One table for the homepage and for the screen inside, so they never disagree. */
import { useState, type ReactNode } from 'react'
import { FREE, mailsOf, PLANS, price, dollars, tierFor, TIERS, TRIAL, writesOf, YEARLY_OFF, type PlanId } from '../data/plans'
import { num } from '../data/ops'
import { Button, Range, Tabs } from '../ui'

const ORDER: PlanId[] = ['pro', 'business', 'free'], MORE = TIERS.length // one step after the last size
export type Pick = { plan: PlanId; tier: number; yearly: boolean }
type Props = { /** The size to begin with. */ people?: number; /** The package they are in now. */ now?: { plan: PlanId; tier: number }; action: (p: Pick) => ReactNode; /** For a list larger than the packages. */ larger: ReactNode; /** Laiby really writes on this server. */ writes: boolean }
export function Packages({ people = 500, now, action, larger, writes }: Props) {
  const [at, setAt] = useState(() => { const t = tierFor(people); return t ? TIERS.indexOf(t) : MORE }), [term, setTerm] = useState('year'), yearly = term === 'year', big = at === MORE, tier = TIERS[Math.min(at, MORE - 1)]
  const size = big ? `יותר מ־${num(TIERS[MORE - 1])}` : `עד ${num(tier)}`
  return (
    <div className="packages">
      <div className="sizing">
        <Range label="כמה מנויים יש ברשימה?" value={at} max={MORE} text={size} onChange={setAt} />
        <Tabs cls="sTabs" label="תשלום" value={term} onChange={setTerm} items={[{ value: 'year', label: `שנתי, ${YEARLY_OFF}% הנחה` }, { value: 'month', label: 'חודשי' }]} />
      </div>
      <div className="planRow">
        {ORDER.map((id) => {
          const p = PLANS[id], free = id === 'free', cost = free || big ? undefined : price(id, tier, yearly), mails = mailsOf(id, tier), mine = now?.plan === id && (free || now.tier === tier)
          return (
            <section key={id} className={'plan' + (id === 'business' ? ' lead' : '')} aria-label={`מסלול ${p.name}`}>
              <h3>{p.name}{mine && <small>המסלול שלך</small>}</h3><p>{p.text}</p>
              {!free && big ? <><p className="cost"><b>לפי הגודל</b></p><div className="billing">מתאימים מחיר לרשימה</div></> : <>
                <p className="cost"><b>{cost ? dollars(cost.month) : '$0'}</b><span>{cost ? 'לחודש' : 'תמיד'}</span></p>
                <div className="billing">{!cost ? 'בלי כרטיס אשראי' : yearly ? <><s>{dollars(cost.full)}</s> {dollars(cost.total)} לשנה. עם מע״מ {dollars(cost.paid)}</> : `עם מע״מ ${dollars(cost.paid)}`}</div></>}
              {!free && big ? larger : mine ? <Button cls="line" disabled>המסלול הנוכחי</Button> : action({ plan: id, tier: free ? 0 : tier, yearly })}
              <ul className="plain">
                <li><b>{free ? `עד ${num(FREE.people)}` : size}</b> מנויים</li>
                <li>{mails === undefined ? <><b>בלי מכסה</b> של מיילים, בשימוש הוגן</> : !free && big ? <><b>פי 10</b> מיילים ממספר המנויים, בכל חודש</> : <><b>{num(mails)}</b> מיילים בחודש</>}</li>
                <li>{p.seats ? <><b>{p.seats}</b> אנשים בצוות</> : <><b>בלי הגבלה</b> על הצוות</>}</li>
                {writes && <li><b>{num(writesOf(id))}</b> בקשות כתיבה ללייבי בחודש</li>}
                <li>כל היכולות של Laiby</li>
              </ul>
            </section>
          )
        })}
      </div>
      <p className="terms">המחירים בדולרים, לפני מע״מ. כל עסק חדש מתחיל ב־{TRIAL.days} ימי ניסיון, עם הכול פתוח ועד {num(TRIAL.people)} מנויים.</p>
    </div>
  )
}
