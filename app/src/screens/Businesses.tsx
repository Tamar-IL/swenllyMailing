/** Every business in Laiby, for whoever runs it: who opened one, how its mail is received, and stopping one that harms the others. */
import { useEffect, useState } from 'react'
import { api, connected } from '../data/api'
import { away, me, signOut } from '../data/db'
import { PAUSED, type Business, type BusinessChange, type Businesses as All } from '../data/opening'
import { PLANS, TIERS, type PlanId } from '../data/plans'
import * as ops from '../data/ops'
import { navigate, useRoute } from '../shell/router'
import { Button, confirmDialog, Count, Select, SkeletonRows, StateMessage, Status, Switch, toast } from '../ui'
import { ListFrame, LoadError, PanelHead, rowKeys } from './frame'

const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString()
/** MOCK. Made-up businesses for the demo; what is changed lives until the page closes. */
let demo: All = { open: false, list: [
  { id: 'b1', name: 'חוגי דינה', handle: 'dina', owner: 'dina@example.com', at: day(2), self: true, trusted: false, plan: 'free', tier: 0, trial: day(-12), people: 180, sent: 164, bounced: 31, complaints: 0, paused: 'bounce' },
  { id: 'b2', name: 'גן הדובדבן', handle: 'gan', owner: 'rivka@example.com', at: day(6), self: true, trusted: false, plan: 'business', tier: 500, people: 412, sent: 380, bounced: 4, complaints: 0 },
  { id: 'b3', name: 'סטודיו אגוז', handle: 'egoz', owner: 'tamar@example.com', at: day(90), self: false, trusted: false, people: 1248, sent: 1240, bounced: 9, complaints: 1, mine: true },
] }
const changed = (a: All, c: BusinessChange): All => (c.do === 'signup' ? { ...a, open: c.on } : c.do === 'remove' ? { ...a, list: a.list.filter((b) => b.id !== c.id) } : { ...a, list: a.list.map((b) => (b.id !== c.id ? b : c.do === 'trust' ? { ...b, trusted: c.on } : c.do === 'plan' ? { ...b, plan: c.plan, tier: c.tier, trial: undefined } : { ...b, paused: c.do === 'pause' ? 'founder' : undefined })) })

export function Businesses() {
  const { id } = useRoute(), mine = me()?.founder, [all, setAll] = useState<All | 'error' | undefined>(connected ? undefined : demo)
  const read = async () => { if (connected) try { setAll(await api.businesses.read()) } catch (e) { if (away(e)) signOut(); else setAll((was) => (typeof was === 'object' ? was : 'error')) } }
  useEffect(() => { if (mine) void read() }, [mine]) // eslint-disable-line
  const change = async (c: BusinessChange, said: string) => {
    try { if (connected) await api.businesses.change(c); else demo = changed(demo, c); setAll((a) => (typeof a === 'object' ? changed(a, c) : a)); toast(said); void read() } catch (e) { toast((e as Error).message) }
  }
  if (me() && !mine) return <ListFrame title="עסקים"><StateMessage icon="lock" title="המסך הזה לא פתוח לך">חזרה לשאר המסכים מהתפריט.</StateMessage></ListFrame>
  const list = typeof all === 'object' ? all.list : [], one = list.find((b) => b.id === id), open = typeof all === 'object' && all.open
  const sign = (on: boolean) => confirmDialog({ title: on ? 'לפתוח את ההרשמה לכולם?' : 'לסגור את ההרשמה?', text: on ? 'כל מי שנכנסים עם כתובת מייל יוכלו לפתוח עסק. עסק חדש מתחיל עם 200 מיילים ביום, ונעצר לבד אם הרבה מיילים חוזרים.' : 'העסקים שכבר נפתחו ימשיכו לעבוד. עסק חדש לא ייפתח.', action: on ? 'פתיחת ההרשמה' : 'סגירת ההרשמה', tone: 'dark', run: () => void change({ do: 'signup', on }, on ? 'ההרשמה פתוחה לכולם' : 'ההרשמה סגורה') })
  return (
    <ListFrame title="עסקים" onClose={() => navigate('businesses')} detail={one && <Detail b={one} change={change} />}>
      <div className="scroll" data-scroll="">
        {all === 'error' ? <LoadError retry={() => { setAll(undefined); void read() }} /> : !all ? <SkeletonRows rows={6} /> : <>
          <div className="signupRow"><Switch label="הרשמה פתוחה לכולם" checked={open} onChange={sign} /><small>{open ? 'כל אחד יכול לפתוח עסק בכניסה' : 'כרגע רק מי שהוזמנו לעסק קיים נכנסים'}</small></div>
          {!list.length ? <StateMessage icon="contacts" title="עוד אין עסקים">עסק שייפתח יופיע כאן.</StateMessage>
            : <div className="table businesses" role="table" aria-label="עסקים" onKeyDown={rowKeys}>
              <div className="tr head" role="row"><span role="columnheader" className="cName">עסק</span><span role="columnheader" className="cCount">מנויים</span><span role="columnheader" className="cSent">נשלחו השבוע</span><span role="columnheader" className="cState">מצב</span></div>
              {list.map((b) => <div key={b.id} role="row" className={'tr' + (b.id === id ? ' selected' : '')} onClick={(e) => { if (!(e.target as Element).closest('button')) navigate('businesses/' + b.id) }}>
                <span role="cell" className="cName"><button type="button" className="rowMain" aria-current={b.id === id || undefined} onClick={() => navigate('businesses/' + b.id)}><bdi>{b.name}</bdi></button></span>
                <span role="cell" className="cCount"><Count n={b.people} /></span><span role="cell" className="cSent"><Count n={b.sent} /></span><span role="cell" className="cState"><Status tone={b.paused ? 'bad' : 'live'}>{b.paused ? 'השליחה נעצרה' : 'פעיל'}</Status></span>
              </div>)}
            </div>}
        </>}
      </div>
    </ListFrame>
  )
}

const PACKAGES = [{ value: '', label: 'בלי הגבלה' }, { value: 'free-0', label: 'חינם' }, ...(['business', 'pro'] as const).flatMap((p) => TIERS.map((t) => ({ value: `${p}-${t}`, label: `${PLANS[p].name}, עד ${ops.num(t)}` })))]
const share = (n: number, of: number) => (of ? `${ops.num(n)} (${(n / of * 100).toFixed(1)}%)` : '0')
function Detail({ b, change }: { b: Business; change: (c: BusinessChange, said: string) => Promise<void> }) {
  return (
    <section className="art detail" aria-label="פרטי העסק">
      <PanelHead title="פרטי העסק" onClose={() => navigate('businesses')} />
      <div className="detailBody" data-scroll="">
        <div className="who"><h2 className="big"><bdi>{b.name}</bdi></h2><p className="quiet"><bdi dir="ltr">{b.owner}</bdi></p></div>
        {b.paused && <p className="blockedNow"><span>השליחה נעצרה: {PAUSED[b.paused]}.</span></p>}
        <dl className="facts"><dt>הכתובת</dt><dd><bdi dir="ltr">{b.handle}</bdi></dd><dt>נפתח</dt><dd>{ops.when(b.at)}</dd><dt>מנויים</dt><dd>{ops.num(b.people)}</dd><dt>נשלחו השבוע</dt><dd>{ops.num(b.sent)}</dd><dt>חזרו</dt><dd>{share(b.bounced, b.sent)}</dd><dt>סומנו כזבל</dt><dd>{share(b.complaints, b.sent)}</dd></dl>
        <div className="signupRow"><span>מסלול</span><Select label="מסלול" search="חיפוש מסלול" value={b.plan ? `${b.plan}-${b.tier ?? 0}` : ''} options={PACKAGES} onChange={(v) => { const [p, t] = v.split('-'), name = PACKAGES.find((o) => o.value === v)!.label; confirmDialog({ title: `להעביר את ״${b.name}״ למסלול ״${name}״?`, text: 'השינוי חל מיד. תשלום עוד לא מחובר, ולכן בודקים קודם שהכסף התקבל.', action: 'שינוי המסלול', tone: 'dark', run: () => void change({ do: 'plan', id: b.id, ...(p ? { plan: p as PlanId, tier: Number(t) } : {}) }, 'המסלול השתנה') }) }} /><small>{b.trial ? `בתקופת ניסיון עד ${ops.when(b.trial)}` : 'המסלול קובע כמה מנויים, מיילים ואנשי צוות'}</small></div>
        {b.self && <div className="signupRow"><Switch label="עסק מוכר" checked={b.trusted} onChange={(on) => void change({ do: 'trust', id: b.id, on }, on ? 'ההגבלות הוסרו' : 'ההגבלות חזרו')} /><small>בלי ההגבלות של עסק חדש: מכסה יומית, גודל הרשימה ומקום לקבצים</small></div>}
      </div>
      <div className="bar">{b.self && !b.people && !b.sent && <Button cls="danger" onClick={() => confirmDialog({ title: `למחוק את ״${b.name}״?`, text: 'העסק הזה נפתח ואין בו כלום. הכתובת שלו תתפנה. אי אפשר לשחזר.', action: 'מחיקת העסק', run: () => void change({ do: 'remove', id: b.id }, 'העסק נמחק').then(() => navigate('businesses')) })}>מחיקה</Button>}{b.paused ? <Button cls="dark" onClick={() => void change({ do: 'resume', id: b.id }, 'השליחה חודשה')}>חידוש השליחה</Button>
        : <Button cls="danger" onClick={() => confirmDialog({ title: `לעצור את השליחה של ״${b.name}״?`, text: 'דיוורים לא ייצאו עד לחידוש, ותישלח על כך הודעה לעסק. מיילי ההצטרפות ימשיכו כרגיל.', action: 'עצירת השליחה', tone: 'red', run: () => void change({ do: 'pause', id: b.id }, 'השליחה נעצרה') })}>עצירת השליחה</Button>}</div>
    </section>
  )
}
