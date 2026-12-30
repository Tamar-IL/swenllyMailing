/** The homepage: what Laiby is, how it works and what it costs. Open to everyone. It promises only what works today. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api, connected } from '../data/api'
import { FREE, TRIAL } from '../data/plans'
import { FIRST_DAY } from '../data/opening'
import { num } from '../data/ops'
import type { Block } from '../workspace/block'
import { navigate } from '../shell/router'
import { Button, Fold, Icon, Logo, type IconName } from '../ui'
import { LegalLinks } from './Legal'
import { Art } from './MailArt'
import { Packages } from './Packages'

/** MOCK. An invented business, as an example of a mail. */
const MAIL: Block[] = [
  { type: 'cover', text: 'סדנת החורף נפתחת.', caption: 'EGOZ　/　STUDIO', photo: false, bg: '#cae6d8', fg: '#003e35' },
  { type: 'text', text: 'שלום מרים,\n\nההרשמה לסדנת הצילום של טבת נפתחה, ונשארו עשרה מקומות.' },
  { type: 'heading', text: 'שישה מפגשים, בימי שני' }, { type: 'text', text: 'מתחילים מהמצלמה, וממשיכים לאור ולקומפוזיציה. אין צורך בניסיון.' },
  { type: 'cta', text: 'להרשמה, השיבו למייל הזה עם שם מלא.' }, { type: 'footer', text: 'סטודיו אגוז　·　להסרה השיבו ״הסרה״' },
]
const STEPS = (domain: string): { title: string; text: string; from: ReactNode; line: string }[] => [
  { title: 'מצטרפים במייל', text: 'מפרסמים כתובת אחת. מי ששולחים אליה מייל נכנסים לרשימה, ומקבלים מייל תשובה בנוסח שלכם.', from: <>אל <bdi dir="ltr">egoz@{domain}</bdi></>, line: 'אשמח להצטרף לעדכונים' },
  { title: 'כותבים ושולחים', text: 'בוחרים תבנית או מתחילים מדף ריק, קובעים מועד, ובוחרים קבוצה או את כל הרשימה.', from: 'יום ראשון, 10:00', line: 'סדנת החורף נפתחת, אל 1,248 מנויים' },
  { title: 'מקבלים תשובות', text: 'הנמענים פשוט משיבים. רואים מי השיב, ומי שכתב ״הסרה״ יוצא מהרשימה מיד.', from: 'מרים כהן', line: 'אשמח להירשם, תודה' },
]
const WRITES = 'לייבי כותבת איתכם'
const HAS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'template', title: 'עורך ותבניות', text: 'כותבים בתוך המייל עצמו, ורואים איך הוא ייראה אצל הנמענים.' },
  { icon: 'attachment', title: 'קבצים לפי בקשה', text: 'מצרפים כפתור למייל, ומי שלוחצים עליו מקבלים את הקובץ במייל.' },
  { icon: 'schedule', title: 'שבת ומועדים', text: 'דיוור לא יוצא בשבת, בחג ובערביהם. מה שנעצר ממשיך ביום הפתוח הבא.' },
  { icon: 'contacts', title: 'קבוצות ושדות', text: 'לכל קבוצה כתובת הצטרפות משלה, ולכל אדם הפרטים שחשובים לכם.' },
  { icon: 'import', title: 'ייבוא מ־Excel', text: 'מעלים קובץ קיים, והמערכת מסמנת כתובות שגויות וכפולות.' },
  { icon: 'link', title: 'הדומיין שלכם', text: 'שולחים מהכתובת של העסק, או מכתובת מוכנה אצלנו.' },
  { icon: 'team', title: 'צוות והרשאות', text: 'קובעים מי כותבים, מי שולחים ומי רק צופים.' },
  { icon: 'draft', title: WRITES, text: 'כותבים מה רוצים לומר, ומקבלים טיוטה בעברית. אפשר לבקש שינוי, והשליחה תמיד בידיים שלכם.' },
  { icon: 'lock', title: 'הסכמה מתועדת', text: 'לכל אדם ברשימה שמור מתי הצטרף, ובאילו מילים ביקש.' },
]
const ASKED: [string, string][] = [
  ['איך סופרים מנויים?', 'רק מי שפעילים ברשימה. מי שביקשו הסרה, ומי שהכתובת שלהם לא קיימת, לא נספרים. אדם שנמצא בכמה קבוצות נספר פעם אחת.'],
  ['מה קורה כשהרשימה גדלה מעבר למסלול?', 'אנשים ממשיכים להצטרף, לקבל תשובה ולבקש הסרה כרגיל. שליחת דיוורים וייבוא נעצרים עד שעוברים למסלול גדול יותר. שום דבר לא נמחק.'],
  [`מה קורה אחרי ${TRIAL.days} ימי הניסיון?`, `עוברים לבד למסלול חינם, עם עד ${num(FREE.people)} מנויים ו־${num(FREE.mails)} מיילים בחודש. לא מבקשים כרטיס אשראי, ולכן אין חיוב מפתיע.`],
  ['איך משלמים?', 'בוחרים מסלול בתוך המערכת, ואנחנו חוזרים במייל כדי להשלים את התשלום. תשלום ישיר בתוך המערכת עוד לא מחובר.'],
  ['אפשר לשלוח לכל הרשימה כבר ביום הראשון?', `עסק חדש מתחיל ב־${num(FIRST_DAY)} מיילים ביום, והכמות גדלה עם השליחה. דיוור גדול יותר מתחלק לבד לכמה ימים. כך שירותי המייל לומדים להכיר את העסק, והמיילים מגיעים.`],
  ['למי מותר לשלוח?', 'רק למי שביקשו. רשימה קנויה או שנאספה בלי הסכמה תיעצר.'],
  ['אפשר להחליף מסלול או לעזוב?', 'כן, בכל זמן. את כל הנתונים אפשר לייצא לקובץ, בכל המסלולים.'],
]

export function Welcome({ at }: { at: string }) {
  const [door, setDoor] = useState<{ open: boolean; domain: string; writes: boolean }>({ open: !connected, domain: 'laiby.app', writes: !connected }), [asked, setAsked] = useState(0), prices = useRef<HTMLElement>(null), how = useRef<HTMLElement>(null)
  useEffect(() => { if (connected) void api.me().then((e) => setDoor({ open: !!e.signup, domain: e.domain ?? 'laiby.app', writes: !!e.writes }), () => undefined) }, [])
  useEffect(() => { if (at === 'pricing') prices.current?.scrollIntoView() }, [at])
  const mail = `support@${door.domain}`, enter = () => navigate(connected ? 'enter' : 'home'), write = (subject: string) => { location.href = `mailto:${mail}?subject=${encodeURIComponent(subject)}` }
  /** While the sign-up is closed, a mail is the honest way in. */
  const join = () => (door.open ? enter() : write('בקשה לפתיחת חשבון ב־Laiby')), said = door.open ? 'פתיחת חשבון' : 'בקשה לפתיחת חשבון'
  return (
    <main className="site" data-scroll="">
      <header className="siteHead"><Logo /><nav aria-label="בעמוד הזה"><Button onClick={() => how.current?.scrollIntoView({ behavior: 'smooth' })}>איך זה עובד</Button><Button onClick={() => prices.current?.scrollIntoView({ behavior: 'smooth' })}>מחירים</Button></nav><Button cls="line" onClick={enter}>כניסה</Button></header>
      <section className="siteHero" aria-label="Laiby">
        <div><h1>דיוור שמגיע גם למי שיש רק מייל</h1><p>Laiby היא מערכת דיוור לעסקים ולמוסדות. מצטרפים, משיבים ומבקשים הסרה במייל עצמו, בלי אתר ובלי טפסים.</p>
          <Button cls="onPine" onClick={join}>{said}</Button><small>{TRIAL.days} ימי ניסיון, בלי כרטיס אשראי</small></div>
        <Art list={MAIL} width={330} />
      </section>
      <section className="siteBand" ref={how} aria-labelledby="wHow"><h2 id="wHow">הכול קורה במייל</h2>
        <ol className="siteSteps">{STEPS(door.domain).map((s) => <li key={s.title}><h3>{s.title}</h3><p>{s.text}</p><div className="slip"><small>{s.from}</small><span>{s.line}</span></div></li>)}</ol>
      </section>
      <section className="siteBand" ref={prices} aria-labelledby="wPrice"><h2 id="wPrice">משלמים לפי גודל הרשימה</h2><p className="siteLead">כל היכולות פתוחות בכל המסלולים.</p>
        <Packages writes={door.writes} action={(p) => <Button cls={p.plan === 'business' ? 'dark' : 'line'} onClick={join}>{!door.open ? 'בקשת חשבון' : p.plan === 'free' ? 'מתחילים בחינם' : 'מתחילים בניסיון'}</Button>} larger={<Button cls="line" onClick={() => write('מסלול לרשימה גדולה')}>כתבו לנו</Button>} />
      </section>
      <section className="siteBand" aria-labelledby="wHas"><h2 id="wHas">כלול בכל מסלול</h2><ul className="siteHas plain">{HAS.filter((h) => h.title !== WRITES || door.writes).map((h) => <li key={h.title}><Icon name={h.icon} /><div><h3>{h.title}</h3><p>{h.text}</p></div></li>)}</ul></section>
      <section className="siteBand narrow" aria-labelledby="wAsk"><h2 id="wAsk">שאלות</h2>{ASKED.map(([q, a], i) => <Fold key={q} plain label={q} open={asked === i} onToggle={() => setAsked(asked === i ? -1 : i)}><p>{a}</p></Fold>)}</section>
      <footer className="siteFoot"><span>שאלה אחרת? <a href={`mailto:${mail}`}><bdi dir="ltr">{mail}</bdi></a></span><LegalLinks /></footer>
    </main>
  )
}
