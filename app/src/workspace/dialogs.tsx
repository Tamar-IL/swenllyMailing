import { useRef, useState } from 'react'
import { Button, Icon, IconButton } from '../ui/core'
import { Radio, Select, Switch, Tabs } from '../ui/controls'
import { closeDialog, copyString, openDialog, toast } from '../ui/overlay'
import { byLaiby, navigate } from '../shell/router'
import type { Answer } from '../data/ask'
import { Records } from '../ui/records'
import { askSubject } from '../data/files'
import { connected } from '../data/api'
import { when } from '../data/calendar'
import { contentError } from '../data/campaign'
import { liveContent, withPictures } from '../data/content'
import { send, useData } from '../data/db'
import { BlockView } from './Blocks'
import { kindIcon, labelFor, NAMES, readImage, SAMPLES, type Block, type Doc } from './model'
import { blocks, build, change, checkpoint, copyFavorite, edit, emit, openChat, OPENERS, real, restoreVersion, save, start, storeItems, targetChange, targetOptions, versionBlocks, ws, setBlock } from './store'

const TypeOptions = () => <>
  <Button cls="option" icon="mail" onClick={() => start(0)}>תבנית מייל</Button>
  <Button cls="option" icon="branch" onClick={() => build(1)}>תרשים זרימה</Button>
  <Button cls="option" icon="template" onClick={() => build(2)}>טופס הרשמה</Button>
</>
export const types = () => openDialog({ title: 'מה ניצור?', body: <TypeOptions /> })
export function ideas() {
  if (ws.current?.kind) return edit()
  if (ws.current) return openDialog({ title: 'עריכת הטיוטה', body: ['קצרי את המייל', 'שני את שורת הנושא', 'הוסיפי נימה אישית', 'הציעי סיום אחר'].map((t, i) => <Button key={t} cls="option" onClick={() => change(i)}>{t}</Button>) })
  openDialog({ title: 'בחרי בקשה', body: <><TypeOptions />{SAMPLES.map((s, i) => <Button key={i} cls="option" icon="draft" onClick={() => start(i)}>{real() ? OPENERS[i].trim() + '…' : s[1]}</Button>)}</> })
}
export const unsupported = () => openDialog({ title: 'איזה שינוי להדגים?', body: <><p>הדגמה זו תומכת בקיצור, שינוי נושא, נימה אישית ושינוי הסיום. אפשר גם לערוך ישירות את הטקסט.</p><Button cls="dark" onClick={() => edit()}>עריכה ישירה</Button></> })
export const info = () => openDialog({ title: 'סביבת העבודה של לייבי', body: <><p>בחרי בקשה לדוגמה כדי ליצור מייל, טופס הרשמה או תרשים זרימה. גררי את הקווים בין החלוניות כדי לשנות את הרוחב. לחיצה כפולה מחזירה את הרוחב המקורי.</p><small>הסוכן פועל עם תרחישים מוכנים. השיחות נשמרות מקומית אם הדפדפן מאפשר זאת. הדגמה זו אינה שולחת מיילים ואינה שומרת נרשמים.</small></> })
export function targetHelp() {
  openDialog({ title: 'שינוי הבלוק הנבחר', body: <><p>בהדגמה אפשר לבחור פעולה או להקליד בקשה כמו ״הדגישי״, ״מרכזי״ או ״קצרי״. להחלפת מלל כתבי ״כתבי במקום:״ ואחר כך את הטקסט החדש.</p>{targetOptions().map((s) => <Button key={s} cls="option" onClick={() => { closeDialog(); targetChange(s) }}>{s}</Button>)}</> })
}

/* Rename */
export function rename(doc: Doc) {
  const Body = () => {
    const ref = useRef<HTMLInputElement>(null)
    const commit = () => { const v = ref.current!.value.trim(); if (!v) return ref.current!.focus(); doc.title = v; save(); closeDialog(); emit() }
    return <><input id="newTitle" data-autofocus="" ref={ref} aria-label={byLaiby() ? 'שם השיחה' : 'שם הדיוור'} maxLength={90} defaultValue={doc.title} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} /><Button cls="dark" id="saveName" onClick={commit}>שמירה</Button></>
  }
  openDialog({ title: byLaiby() ? 'שינוי שם השיחה' : 'שם הדיוור', body: <Body /> })
}

/* Search */
function Finder() {
  const [q, setQ] = useState(''), [pos, setPos] = useState(0), hits = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null)
  const term = q.trim().toLowerCase(), results = ws.data.filter((d) => (d.title + ' ' + d.msgs.join(' ')).toLowerCase().includes(term))
  const move = (n: number) => { if (!results.length) return; const i = (pos + n + results.length) % results.length; setPos(i); hits.current!.querySelectorAll('button')[i].scrollIntoView({ block: 'nearest' }) }
  return <>
    <div className="lookup"><Icon name="find" /><input data-autofocus="" ref={input} type="search" autoComplete="off" id="query" aria-label="חיפוש" placeholder="חיפוש לפי שם השיחה או התוכן שלה" value={q} onChange={(e) => { setQ(e.target.value); setPos(0); hits.current!.scrollTop = 0 }}
      onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1) } if (e.key === 'Enter' && results[pos]) { e.preventDefault(); openChat(results[pos].id) } }} />
      <IconButton icon="x" label="סגירה" onClick={closeDialog} /></div>
    <div id="hits" ref={hits}>
      <small>{term ? 'תוצאות החיפוש · ' + results.length : 'שיחות אחרונות'}</small>
      {results.map((d, i) => {
        let line = d.msgs.find((m) => m.toLowerCase().includes(term)) || d.msgs[0]
        const k = line.toLowerCase().indexOf(term)
        if (k > 28) line = '…' + line.slice(k - 20)
        return <button type="button" key={d.id} className={i === pos ? 'chosen' : ''} onPointerMove={() => setPos(i)} onClick={() => openChat(d.id)}><Icon name="bubble" /><span><b>{d.title}</b><small>{line}</small></span><small>{d.day}</small><Icon name="enter" /></button>
      })}
      {!results.length && <p>לא נמצאו שיחות. נסי מילה אחרת.</p>}
    </div>
    <div className="keys"><span>↑ ↓　ניווט</span><span>↵　פתיחה</span><span>Esc　סגירה</span></div>
  </>
}
export const finder = () => openDialog({ label: 'חיפוש בשיחות', cls: 'finder', bare: true, body: <Finder /> })

/* Favourites */
export function favorites() {
  openDialog({
    title: 'מועדפים',
    body: ws.savedItems.length
      ? ws.savedItems.map((f, i) => <div className="favItem" key={f.origin}><Icon name={kindIcon(f.kind)} /><div><b>{f.title}</b><small>{labelFor(f.kind)} · גרסה {f.num}</small></div><Button cls="line" onClick={() => copyFavorite(i)}>יצירת עותק</Button><IconButton icon="x" label="הסרה מהמועדפים" onClick={() => { if (storeItems(ws.savedItems.filter((_, j) => i !== j))) { emit(); favorites() } }} /></div>)
      : <p>לחצי על הכוכב מעל המייל, הטופס או התרשים כדי לשמור עותק לשימוש חוזר.</p>,
  })
}

/* Version history */
function History() {
  const c = ws.current!, latest = c.versions.length, [n, setN] = useState(latest), flow = c.kind === 'flow'
  return <>
    <div className="vBody">
      <div id="vList">{c.versions.map((_, i) => { const k = i + 1, m = c.notes?.[k]; return (
        <button type="button" key={k} aria-pressed={k === n} onClick={() => setN(k)}><b>גרסה {k} {k === latest && <em>נוכחית</em>}</b><span>{m?.title || (k === 1 ? 'טיוטה ראשונה' : 'עדכון טיוטה')}</span><small>{m?.at ? new Date(m.at).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</small></button>
      ) }).reverse()}</div>
      <div id="vPreview" key={n}><article inert className={flow ? 'tree' : 'mail'}>{versionBlocks(n).flatMap((b, i, a) => [<BlockView key={i} b={b} n={i} kind={c.kind} />, flow && i < a.length - 1 && <div className="thread" key={'t' + i} />])}</article></div>
    </div>
    <div className="vActions">{n === latest
      ? <><small>הגרסה הנוכחית פתוחה בעורך</small><Button cls="dark" onClick={closeDialog}>חזרה לעורך</Button></>
      : <><small>השחזור ייצור גרסה חדשה וישמור את הקודמות</small><Button cls="dark" onClick={() => restoreVersion(n)}>שחזור גרסה {n}</Button></>}</div>
  </>
}
export function historyOpen() {
  if (ws.job) return toast('הטיוטה עדיין בהכנה')
  checkpoint(); ws.ed = null; save(); emit()
  openDialog({ title: 'היסטוריית גרסאות', cls: 'timeline', body: <History /> })
}

/** Two people wrote in one draft. Both see both, one goes on, and the other stays among the versions. */
export function conflict(o: { who: string; self: boolean; at: string; mine: Block[]; theirs: Block[]; pick: (mine: boolean) => void }) {
  const Side = ({ title, note, list, cls, keep }: { title: string; note: string; list: Block[]; cls: string; keep: boolean }) => <section aria-label={title}><div className="sideTop"><b>{title}</b><small>{note}</small></div><article inert className="mail">{list.map((b, i) => <BlockView key={i} b={b} n={-1} kind={undefined} />)}</article><Button cls={cls} onClick={() => o.pick(keep)}>{keep ? 'להמשיך עם שלי' : 'להמשיך עם האחרת'}</Button></section>
  openDialog({ title: 'יש שתי גרסאות לטיוטה', cls: 'clash', body: <><p>{o.self ? 'הטיוטה נערכה גם במקום אחר.' : `הטיוטה נערכה באותו זמן אצלך ואצל ${o.who}.`} בוחרים עם מה ממשיכים, והגרסה השנייה תישמר בהיסטוריית הגרסאות.</p>
    <div className="sides"><Side title="הגרסה שלך" note="עוד לא נשמרה" list={o.mine} cls="dark" keep /><Side title={o.self ? 'הגרסה האחרת' : `הגרסה של ${o.who}`} note={when(o.at, true)} list={o.theirs} cls="line" keep={false} /></div></> })
}

/* Test send. Only addresses already verified on the account are offered. */
const ADDRESSES = [{ id: 'owner', address: 'tamar@example.com', verified: true }, { id: 'team', address: 'studio@example.com', verified: true }]
function TestSend() {
  const owner = useData().db.studio.owner, verified = connected ? (owner ? [{ id: 'owner', address: owner }] : []) : ADDRESSES.filter((a) => a.verified), [to, setTo] = useState(connected ? 'owner' : ''), [done, setDone] = useState(false), pick = verified.find((a) => a.id === to)
  /** With a server the mail really goes out, to the owner only. */
  const go = () => {
    if (!connected) return setDone(true)
    const doc = ws.current!, c = { id: '', title: doc.title, docId: doc.id, status: 'draft', audience: 'all', updated: '' } as const, content = liveContent(c), why = contentError(content)
    if (why) return toast(why)
    setDone(true); withPictures(content, c, (ready) => void send({ do: 'try', content: ready }).then((ok) => { if (ok) toast('הטסט בדרך לתיבת המייל') ; else setDone(false) }), (e) => { setDone(false); toast(e) })
  }
  return (
    <div className="testbox">
      {!connected && <small>הדגמה בלבד · לא יישלח מייל בפועל</small>}
      <label htmlFor="toTest">כתובת מאומתת בחשבון</label>
      <Select id="toTest" value={to} onChange={setTo} placeholder="בחרי כתובת מאומתת" disabled={done || !verified.length} ltr options={verified.map((a) => ({ value: a.id, label: a.address }))} />
      <small>ניתן לשלוח טסט רק לכתובת שכבר אומתה בחשבון.</small>
      <div className="vActions">
        <small id="testNote" role="status">{!verified.length ? 'אין כתובות מאומתות בחשבון. יש לאמת כתובת לפני שליחת טסט.' : done && !connected ? `הבדיקה הסתיימה עבור ${pick!.address}. לא נשלח מייל בפועל.` : ''}</small>
        <Button cls="dark" id="sendTest" disabled={!pick || done} onClick={go}>{done ? (connected ? 'נשלח' : 'נבדק בהדגמה') : 'שליחת טסט'}</Button>
      </div>
    </div>
  )
}
export function testOpen() {
  if (ws.job || !ws.current || ws.current.kind) return
  checkpoint(); ws.ed = null; save(); emit()
  openDialog({ title: 'שליחת טסט', cls: 'testDlg', body: <TestSend /> })
}

/* Block inspector */
const toHex = (x: string) => '#' + (x.match(/\d+/g) || []).slice(0, 3).map((n) => (+n).toString(16).padStart(2, '0')).join('')
const RESET = ['fg', 'bg', 'size', 'pad', 'radius', 'align', 'bold', 'width', 'height'] as const
function Inspector({ initial, n, base }: { initial: Block; n: number; base: { fg: string; size: number; bold: boolean; pad: number } }) {
  const [c, set] = useState(() => structuredClone(initial)), [tab, setTab] = useState(0), [error, setError] = useState(''), [busy, setBusy] = useState(false), body = useRef<HTMLDivElement>(null)
  const files = useData().db.files, t = c.type, put = (p: Partial<Block>) => set((old) => ({ ...old, ...p }))
  const box = (k: 'caption' | 'url' | 'placeholder', title: string, extra = {}) => <label>{title}<input value={c[k] ?? ''} onChange={(e) => put({ [k]: e.target.value })} {...extra} /></label>
  const num = (k: 'pad' | 'radius' | 'size' | 'width' | 'height', title: string, min: number, max: number, v: number) => <label>{title}<span className="measure"><input type="number" min={min} max={max} defaultValue={c[k] ?? v} onChange={(e) => { if (e.target.value && e.target.validity.valid) put({ [k]: +e.target.value }) }} /><small>{k === 'width' ? '%' : 'px'}</small></span></label>
  const color = (k: 'fg' | 'bg', title: string, v: string) => <label>{title}<span className="colorWell"><input type="color" value={c[k] || v} onChange={(e) => { const p: Partial<Block> = { [k]: e.target.value }; if (t === 'cover' && k === 'bg') { p.src = undefined; p.photo = false } put(p) }} /><bdi>{(c[k] || v).toUpperCase()}</bdi></span></label>
  const pick = async (f?: File) => {
    if (!f) return
    setBusy(true)
    try { const src = await readImage(f); put({ src, photo: false }); setError('') } catch { setError('בחרי PNG, JPG או WebP עד 4.5MB') } finally { setBusy(false) }
  }
  const content = <>
    {t === 'file' && <div className="fieldLabel"><span id="ffile">הקובץ</span><Select labelledBy="ffile" value={c.file ?? ''} placeholder="בחירת קובץ" onChange={(v) => { const f = files.find((x) => x.id === v)!; put({ file: v, caption: f.title, ...(c.text === askSubject(c.caption ?? '') ? { text: askSubject(f.title) } : {}) }) }} options={files.map((f) => ({ value: f.id, label: f.title }))} /></div>}
    {t === 'file' && <div className="stack"><Radio name="fway" checked={!c.ask} onChange={() => put({ ask: undefined })}>מצורף לכל מייל</Radio><Radio name="fway" checked={!!c.ask} onChange={() => put({ ask: true })}>לפי בקשה, בלחיצה על כפתור</Radio></div>}
    {c.caption != null && t !== 'file' && box('caption', 'כותרת משנה')}
    {!['gap', 'rule'].includes(t) && !(t === 'file' && !c.ask) && <label>{t === 'picture' ? 'תיאור תמונה' : t === 'cover' ? 'כותרת ראשית' : 'תוכן'}<textarea rows={t === 'text' ? 4 : 2} value={c.text} onChange={(e) => put({ text: e.target.value })} /></label>}
    {t === 'button' && box('url', 'קישור', { type: 'url', dir: 'ltr', placeholder: 'https://' })}
    {t === 'field' && <><div className="two"><div className="fieldLabel"><span id="ftype">סוג שדה</span><Select labelledBy="ftype" value={c.fieldType || 'text'} onChange={(v) => put({ fieldType: v })} options={Object.entries({ text: 'טקסט', email: 'אימייל', tel: 'טלפון', number: 'מספר', date: 'תאריך' }).map(([value, label]) => ({ value, label }))} /></div>{box('placeholder', 'טקסט לדוגמה')}</div><Switch label="שדה חובה" checked={!!c.required} onChange={(v) => put({ required: v })} /></>}
    {(t === 'picture' || t === 'cover') && <div className="pictureLine"><label className="uploadPic"><Icon name="image" />{t === 'cover' ? 'החלפת רקע' : 'בחירת תמונה'}<input type="file" id="photoPick" accept="image/png,image/jpeg,image/webp" onChange={(e) => pick(e.target.files?.[0])} /></label>{t === 'cover' && <Switch label="רקע המותג" checked={!!c.photo && !c.src} onChange={(v) => put({ photo: v, src: undefined })} />}</div>}
  </>
  const look = t === 'gap' ? num('height', 'גובה המרווח', 4, 240, 24) : <>
    {t === 'picture' && num('width', 'רוחב התמונה', 10, 100, 100)}
    {!['picture', 'rule'].includes(t) && <><div className="two">{num('size', 'גודל טקסט', 10, 76, base.size)}<div className="fieldLabel"><span>יישור</span><span className="alignSet">{(['right', 'center', 'left'] as const).map((a, i) => <button type="button" key={a} aria-label={['ימין', 'מרכז', 'שמאל'][i]} data-tip={['ימין', 'מרכז', 'שמאל'][i]} aria-pressed={(c.align || 'right') === a} onClick={() => put({ align: a })}><svg viewBox="0 0 24 24"><path d={`M3 5h18M${[9, 6, 3][i]} 10h12M3 15h18M${[9, 6, 3][i]} 20h12`} /></svg></button>)}</span></div></div><Switch label="טקסט מודגש" checked={c.bold ?? base.bold} onChange={(v) => put({ bold: v })} /></>}
    <div className="two">{color('fg', t === 'rule' ? 'צבע הקו' : 'טקסט', base.fg)}{color('bg', 'רקע', ['cover', 'button', 'file', 'submit', 'trigger'].includes(t) ? '#003e35' : '#ffffff')}</div>
  </>
  const pages = [{ title: 'תוכן', body: content, has: !['gap', 'rule'].includes(t) }, { title: 'עיצוב', body: look, has: true }, { title: 'מרווחים', body: <div className="two">{num('pad', 'ריווח אנכי', 0, 90, base.pad)}{num('radius', 'עיגול פינות', 0, 60, 0)}</div>, has: true }].filter((p) => p.has)
  const commit = (b: Block) => { const clean = JSON.parse(JSON.stringify(b)) as Block; if (JSON.stringify(clean) !== JSON.stringify(initial)) setBlock(n, clean); closeDialog(); ws.formatOpen = false; emit() }
  const apply = () => {
    const bad = body.current!.querySelector<HTMLInputElement>('input:invalid')
    if (bad) { bad.reportValidity(); return }
    if (t === 'picture' && !c.src) { setTab(0); return setError('בחרי תמונה לפני השמירה') }
    if (t === 'button' && c.url && !/^https?:\/\//i.test(c.url)) { setTab(0); return setError('הקישור צריך להתחיל ב־https://') }
    commit(c)
  }
  return <>
    <div className="liveBlock" inert><BlockView b={c} n={-1} kind={ws.current?.kind} /></div>
    <Tabs cls="sTabs" label="הגדרות בלוק" value={String(tab)} onChange={(v) => setTab(+v)} items={pages.map((p, i) => ({ value: String(i), label: p.title }))} />
    <div className="sBody" ref={body}><section>{pages[tab].body}</section></div>
    <small id="sError" role="alert">{error}</small>
    <div className="sEnd"><Button icon="undo" onClick={() => { const b = { ...c }; for (const k of RESET) delete b[k]; if (t === 'cover') { delete b.src; b.photo = true } commit(b) }}>איפוס עיצוב</Button><Button cls="dark" icon="check" disabled={busy} onClick={apply}>שמירה</Button></div>
  </>
}
export function settings() {
  const n = ws.ix, b = blocks()[n], unit = document.querySelector('.unit.picked')!, style = getComputedStyle(unit.querySelector('[data-prop=text]') || unit)
  openDialog({ title: NAMES[b.type], cls: 'inspector', body: <Inspector initial={b} n={n} base={{ fg: toHex(style.color), size: Math.round(parseFloat(style.fontSize)), bold: Number(style.fontWeight) >= 600, pad: Math.round(parseFloat(getComputedStyle(unit).paddingTop)) }} /> })
}

/* Links inside rich text */
export function linkDialog(apply: (url: string) => void) {
  const Body = () => {
    const ref = useRef<HTMLInputElement>(null)
    const go = () => { const url = ref.current!.value.trim(); if (!/^https?:\/\//i.test(url)) return ref.current!.focus(); closeDialog(); apply(url) }
    return <><input id="richUrl" data-autofocus="" ref={ref} type="url" dir="ltr" placeholder="https://" aria-label="כתובת הקישור" onKeyDown={(e) => { if (e.key === 'Enter') go() }} /><Button cls="dark" id="attachLink" onClick={go}>הוספה</Button></>
  }
  openDialog({ title: 'הוספת קישור', body: <Body /> })
}
/** An answer that has its own screen, given while a mail is open. */
export const guide = (a: Answer) => openDialog({ title: 'לייבי', body: <><p className="lines">{a.text}</p>{a.lines && <Records lines={a.lines} domain={a.domain!} />}<Button cls="dark" onClick={() => { closeDialog(); navigate(a.to!) }}>{a.action}</Button></> })
export const linkPreview = (url: string) => openDialog({ title: 'קישור לדוגמה', body: <><p dir="ltr">{url}</p><Button cls="dark" onClick={() => copyString(url)}>העתקת הקישור</Button></> })
