import { useEffect, useState, type ReactNode } from 'react'
import tokensCss from '../design/tokens.css?raw'
import { AppShell, MenuButton } from '../shell/AppShell'
import { Button, Calendar, Checkbox, Chip, closeDialog, confirmDialog, Dropzone, Field, Fold, FoldAll, Icon, IconButton, InlineEdit, LaibyNote, openDialog, openMenu, Progress, Radio, Range, SearchField, SearchTool, Select, Signature, SkeletonRows, StateMessage, Status, Switch, Tabs, toast, ToolButton, useFolds } from '../ui'
import { BRAND, LINE, type IconName } from '../ui/icons'
import { dayClosed } from '../data/calendar'
import { installForcedStates } from './forced'

const TOKENS = [...tokensCss.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => ({ name: m[1], value: m[2] }))
const group = (re: RegExp) => TOKENS.filter((t) => re.test(t.name))
const COLORS: [string, RegExp][] = [['מותג', /^(pine|lime|mint|paper|white)/], ['טקסט', /^text(-(nav|icon|label|muted|subtle|placeholder|inverse|code))?$/], ['משטחים', /^surface/], ['מילוי', /^(fill|select|thumb|selection|scrim)/], ['קווים', /^line/], ['מצבים', /^(focus|status|danger)/]]
const STATES = [['רגיל', ''], ['ריחוף', 'f-hover'], ['מיקוד', 'f-focus'], ['לחיצה', 'f-active']] as const

const Part = ({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) => <section id={'part-' + id}><h2>{title}</h2>{note && <p className="quiet">{note}</p>}{children}</section>
const Spec = ({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) => <div className={'spec' + (wide ? ' wideSpec' : '')}><small>{label}</small><div>{children}</div></div>
const MONTHS = [{ key: 'a', label: 'דצמבר 2026', rows: ['שרה לוי', 'דוד אדלר'] }, { key: 'b', label: 'נובמבר 2026', rows: ['חנה פולק'] }], foldsKept = { b: false }
function Lists() {
  const [q, setQ] = useState(''), folds = useFolds(foldsKept, MONTHS), [plain, setPlain] = useState(true)
  return (
    <Part id="lists" title="רשימות ונתונים" note="לשוניות עם קו, כלים כאייקונים בלבד, וקבוצות שנפתחות ונסגרות.">
      <div className="listTools"><ToolButton icon="lines" label="סינון" on onClick={() => toast('סינון')} /><ToolButton icon="sort" label="מיון" onClick={() => toast('מיון')} /><SearchTool value={q} onChange={setQ} placeholder="שם או כתובת" /><small className="count">3 מנויים</small><FoldAll any={folds.any} onClick={folds.toggleAll} /></div>
      <div className="table">{MONTHS.map((g) => <Fold key={g.key} label={g.label} count={g.rows.length} open={folds.isOpen(g.key)} onToggle={() => folds.toggle(g.key)}>{g.rows.map((r) => <p key={r}>{r}</p>)}</Fold>)}</div>
      <Fold plain label="מקטע בפרטים" open={plain} onToggle={() => setPlain(!plain)}>תוכן המקטע</Fold>
    </Part>
  )
}
const OPTIONS = ['בני ברק', 'ירושלים', 'בית שמש', 'אלעד', 'אשדוד', 'מודיעין עילית', 'ביתר עילית', 'נתיבות', 'צפת'].map((l) => ({ value: l, label: l }))

function Controls() {
  const [on, setOn] = useState(true), [pick, setPick] = useState('ירושלים'), [size, setSize] = useState(2), [radio, setRadio] = useState('a'), [tab, setTab] = useState('a'), [q, setQ] = useState('צילום'), [name, setName] = useState('סדנת צילום'), [mail, setMail] = useState('dana@example.com'), [day, setDay] = useState(new Date())
  return (
    <>
      <Part id="buttons" title="כפתורים" note="פעולה ראשית אחת בכל תצוגה. פעולה חלופית במסגרת, וכל השאר ללא רקע.">
        <div className="matrix"><span />{STATES.map(([l]) => <small key={l}>{l}</small>)}<small>מושבת</small>
          {([['dark', 'שמירה'], ['line', 'ניסיון נוסף'], ['', 'ביטול'], ['link', 'לבדיקה'], ['danger', 'הסרה'], ['red', 'מחיקה']] as const).map(([v, l]) => [<small key={v + l}>{{ dark: 'ראשי', line: 'חלופי', '': 'שקט', link: 'קישור', danger: 'מסוכן', red: 'אישור מחיקה' }[v]}</small>, ...STATES.map(([, f]) => <span key={v + f}><Button cls={`${v} ${f}`}>{l}</Button></span>), <span key={v + 'd'}><Button cls={v} disabled>{l}</Button></span>])}
          <small>אייקון</small>{STATES.map(([, f]) => <span key={f}><IconButton icon="copy" label="העתקה" cls={f} /></span>)}<span><IconButton icon="copy" label="העתקה" disabled /></span>
        </div>
      </Part>
      <Part id="fields" title="שדות">
        <div className="specs">
          <Spec label="ריק"><Field label="שם">{(id) => <input id={id} placeholder="שם מלא" />}</Field></Spec>
          <Spec label="מלא"><Field label="שם">{(id) => <input id={id} defaultValue="שרה לוי" />}</Field></Spec>
          <Spec label="מיקוד"><Field label="שם">{(id) => <input id={id} className="f-focus" defaultValue="שרה לוי" />}</Field></Spec>
          <Spec label="שגיאה"><Field label="כתובת מייל" error="חסר הסימן @">{(id, d) => <input id={id} aria-describedby={d} aria-invalid dir="ltr" defaultValue="dana.example.com" />}</Field></Spec>
          <Spec label="מושבת"><Field label="שם">{(id) => <input id={id} disabled defaultValue="שרה לוי" />}</Field></Spec>
          <Spec label="טקסט ארוך"><textarea className="pasteBox small" aria-label="טקסט" defaultValue="טקסט בכמה שורות" /></Spec>
          <Spec label="חיפוש"><SearchField value={q} onChange={setQ} placeholder="חיפוש" /></Spec>
          <Spec label="עריכה במקום"><InlineEdit value={name} label="שם" onSave={setName} /><InlineEdit value={mail} label="כתובת" ltr onSave={setMail} /></Spec>
        </div>
      </Part>
      <Part id="choice" title="בחירה">
        <div className="specs">
          <Spec label="בחירה מרשימה"><Select label="עיר" value={pick} onChange={setPick} options={OPTIONS.slice(0, 5)} /></Spec>
          <Spec label="עם חיפוש"><Select label="עיר" value={pick} onChange={setPick} options={OPTIONS} search="חיפוש עיר" /></Spec>
          <Spec label="לפני בחירה"><Select label="עיר" value="" onChange={setPick} options={OPTIONS} placeholder="בחירת עיר" /></Spec>
          <Spec label="שגיאה, מושבת"><Select label="עיר" value="" onChange={setPick} options={OPTIONS} placeholder="בחירת עיר" invalid /><Select label="עיר" value={pick} onChange={setPick} options={OPTIONS} disabled /></Spec>
          <Spec label="תיבת סימון"><Checkbox checked={on} onChange={setOn}>מסומן</Checkbox><Checkbox checked={false} mixed onChange={setOn}>חלקי</Checkbox><Checkbox checked={!on} onChange={(v) => setOn(!v)}>לא מסומן</Checkbox><Checkbox checked disabled onChange={setOn}>מושבת</Checkbox></Spec>
          <Spec label="בחירה יחידה"><Radio name="r" checked={radio === 'a'} onChange={() => setRadio('a')}>כל המנויים</Radio><Radio name="r" checked={radio === 'b'} onChange={() => setRadio('b')}>קבוצה</Radio></Spec>
          <Spec label="מתג"><Switch label="שדה חובה" checked={on} onChange={setOn} /><Switch label="כבוי" checked={!on} onChange={(v) => setOn(!v)} /><Switch label="מושבת" checked disabled onChange={setOn} /></Spec>
          <Spec label="בחירת גודל"><Range label="כמה מנויים?" value={size} max={4} text={String(size * 500)} onChange={setSize} /></Spec>
          <Spec label="מצבים"><Tabs cls="sTabs" label="מצב" value={tab} onChange={setTab} items={[{ value: 'a', label: 'תוכן' }, { value: 'b', label: 'עיצוב' }, { value: 'c', label: 'מרווחים' }]} /></Spec>
          <Spec label="תצוגות" wide><Tabs label="תצוגה" value={tab} onChange={setTab} items={[{ value: 'a', label: 'פעילים', count: 1248 }, { value: 'b', label: 'הוסרו', count: 19 }, { value: 'c', label: 'הוסרו', count: 0 }]} /></Spec>
          <Spec label="לוח שנה"><Calendar value={day} onChange={setDay} min={new Date()} blocked={dayClosed} /></Spec>
        </div>
      </Part>
    </>
  )
}

export function Showcase() {
  useEffect(installForcedStates, [])
  return (
    <AppShell cls="solo"><div className="pair"><section className="chat page">
      <header><div className="row"><MenuButton /><b role="heading" aria-level={1}>מערכת העיצוב</b></div></header>
      <div className="scroll" data-scroll=""><div className="showcase">
        <Part id="color" title="צבע" note="ליים שמור לפעולה אחת, לסימן של לייבי ולמצב פעיל בתוך פקד. הוא אינו צבע רקע.">
          {COLORS.map(([title, re]) => <div key={title} className="swatches"><h3>{title}</h3>{group(re).map((t) => <div key={t.name}><i style={{ background: `var(--${t.name})` }} /><code dir="ltr">{t.name}</code></div>)}</div>)}
        </Part>
        <Part id="type" title="טיפוגרפיה" note="שני משקלים בלבד: 400 ו־700.">{group(/^text-(\d+|hero)$/).reverse().map((t) => <div key={t.name} className="typeRow"><code dir="ltr">{t.name}</code><span style={{ fontSize: `var(--${t.name})`, lineHeight: 1.3 }}>דיוור אחד, קריא ורגוע 123</span></div>)}</Part>
        <Part id="shape" title="רווח, פינות והגבהה">
          <div className="boxes">{group(/^s-\d/).map((t) => <div key={t.name}><i className="space" style={{ width: `var(--${t.name})` }} /><code dir="ltr">{t.name} · {t.value}</code></div>)}</div>
          <div className="boxes">{group(/^r-/).map((t) => <div key={t.name}><i style={{ borderRadius: `var(--${t.name})` }} /><code dir="ltr">{t.name} · {t.value}</code></div>)}</div>
          <div className="boxes">{group(/^e-/).map((t) => <div key={t.name}><i className="lift" style={{ boxShadow: `var(--${t.name})` }} /><code dir="ltr">{t.name}</code></div>)}</div>
        </Part>
        <Part id="icons" title="אייקונים"><div className="icons">{[...Object.keys(LINE), ...Object.keys(BRAND)].map((n) => <span key={n} data-tip={n} tabIndex={0} aria-label={n} role="img"><Icon name={n as IconName} /></span>)}</div></Part>
        <Controls />
        <Lists />
        <Part id="feedback" title="מצב ומשוב">
          <div className="specs">
            <Spec label="חיווי מצב"><Status tone="live">פעיל</Status><Status tone="wait">ממתין לאישור</Status><Status tone="off">הוסר</Status><Status tone="bad">חסום</Status><Status tone="busy">בשליחה</Status></Spec>
            <Spec label="תגיות"><div className="chips"><Chip>סדנת צילום</Chip><Chip onRemove={() => toast('הוסר מהקבוצה')}>לקוחות הסטודיו</Chip><button type="button" className="toggle" aria-pressed>נבחר</button><button type="button" className="toggle" aria-pressed={false}>לא נבחר</button></div></Spec>
            <Spec label="התקדמות"><Progress value={62} max={100} label="דוגמה" /></Spec>
            <Spec label="לייבי עובדת"><Signature /></Spec>
            <Spec label="הערה של לייבי" wide><LaibyNote action="לבדיקה" onAction={() => toast('הפעולה של ההערה')} onDismiss={() => toast('ההערה הוסתרה')}>ב־2 כתובות יש כנראה שגיאת הקלדה.</LaibyNote></Spec>
            <Spec label="טעינה" wide><SkeletonRows rows={3} /></Spec>
            <Spec label="ריק"><StateMessage icon="mail" title="אין מתוזמנים">דיוור שנקבע לו מועד יופיע כאן.</StateMessage></Spec>
            <Spec label="שגיאה"><StateMessage icon="alert" title="הרשימה לא נטענה" action={<Button cls="line" icon="repeat" onClick={() => toast('ניסיון נוסף')}>ניסיון נוסף</Button>}>הנתונים שלך לא השתנו.</StateMessage></Spec>
            <Spec label="בחירת קובץ" wide><Dropzone accept=".csv" title="אפשר לגרור לכאן קובץ" hint="CSV או XLSX" error="הקובץ ריק" onFile={(f) => toast(f.name)} /></Spec>
          </div>
        </Part>
        <Part id="layers" title="שכבות" note="חלון אחד, תפריט אחד והודעה אחת בכל רגע. Escape סוגר את השכבה העליונה ומחזיר את המיקוד.">
          <div className="row wrapRow">
            <Button cls="line" onClick={() => openDialog({ title: 'חלון קצר', body: <><p>תוכן אחד והחלטה אחת.</p><Button cls="dark" onClick={closeDialog}>הבנתי</Button></> })}>חלון</Button>
            <Button cls="line" onClick={() => confirmDialog({ title: 'למחוק את הטיוטה?', text: 'אי אפשר לשחזר אותה.', action: 'מחיקת הטיוטה', run: () => toast('נמחק') })}>אישור מחיקה</Button>
            <Button cls="line" aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget, [{ icon: 'pencil', label: 'שינוי שם', run: () => toast('שינוי שם') }, { icon: 'check', label: 'מסומן', checked: true, run: () => toast('מסומן') }, null, { icon: 'trash', label: 'מחיקה', danger: true, run: () => toast('מחיקה') }])}>תפריט</Button>
            <Button cls="line" onClick={() => toast('המנוי הוסר', { label: 'ביטול', run: () => toast('השינוי בוטל') })}>הודעה עם ביטול</Button>
            <Button cls="line" tip="הסבר קצר לפעולה">הסבר בריחוף</Button>
          </div>
        </Part>
      </div></div>
    </section></div></AppShell>
  )
}
