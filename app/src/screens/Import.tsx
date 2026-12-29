import { useMemo, useRef, useState, type ReactNode } from 'react'
import { connected } from '../data/api'
import { act, db as current, load, newId, useData } from '../data/db'
import { freeSlug } from '../data/join'
import { addressError } from '../data/email'
import { begin, pause, put, restart, resume, useImport, type Job, type Step } from '../data/importJob'
import { LIMITS, withOptions } from '../data/table'
import { assign, fits, guess, leftoverCsv, review, ROLES, tally, type Role, type Row } from '../data/importer'
import * as ops from '../data/ops'
import { check, FileProblem, parsePaste, readFile, type Sheet } from '../data/parse'
import { sampleSheet } from '../data/sample'
import { navigate } from '../shell/router'
import { AppShell, MenuButton } from '../shell/AppShell'
import { Button, Checkbox, Dropzone, Field, Icon, IconButton, LaibyNote, Progress, Radio, Select, SkeletonRows, StateMessage, Switch, Tabs, toast } from '../ui'
import { LoadError, MockBadge } from './frame'
import { showGroup } from './Subscribers'

const STEPS: [Step, string][] = [['file', 'רשימה'], ['columns', 'עמודות'], ['review', 'בדיקה'], ['confirm', 'אישור']]
const count = (n: number) => (n === 1 ? 'כתובת אחת' : `${ops.num(n)} כתובות`)
const ORIGINS = { form: 'טופס הרשמה באתר או בדף', event: 'הרשמה באירוע או בסדנה', clients: 'לקוחות שביקשו לקבל עדכונים', other: 'מקור אחר' }

export function Import() {
  const { status, db } = useData(), job = useImport(), ready = status === 'ready'
  const rows = useMemo(() => (job.sheet && job.roles.includes('email') ? review(job.sheet.rows, job.header, job.roles, job.fixes, db, job.kept, job.sheet.top) : []), [job.sheet, job.header, job.roles, job.fixes, job.kept, db])
  const at = STEPS.findIndex(([s]) => s === job.step), fits = rows.filter((r) => r.verdict === 'new'), join = job.group ? rows.filter((r) => r.verdict === 'known') : []
  const start = (sheet: Sheet) => { const g = guess(sheet.rows, db.fields); put({ sheet, header: g.header, roles: g.roles, fixes: {}, kept: [], step: 'columns' }) }
  const problem = job.step === 'confirm' && (!job.origin ? 'יש לציין מאיפה הרשימה' : job.origin === 'other' && !job.note.trim() ? 'יש לתאר את המקור' : !job.agreed ? 'יש לאשר שהנמענים ביקשו לקבל דיוורים' : '')
  const [tried, setTried] = useState(false)
  const next = () => {
    if (job.step === 'columns') put({ step: 'review' })
    else if (job.step === 'review') { setTried(false); put({ step: 'confirm' }) }
    else if (problem) setTried(true)
    else begin([...fits, ...join], job.group, job.origin === 'other' ? job.note.trim() : ORIGINS[job.origin as keyof typeof ORIGINS], rows.filter((r) => r.verdict !== 'new' && !join.includes(r)))
  }
  return (
    <AppShell cls="solo">
      <div className="pair"><section className="chat page import" aria-label="ייבוא מנויים">
        <header><div className="row"><MenuButton /><IconButton icon="back" label="חזרה למנויים" onClick={() => navigate('subscribers')} /><b role="heading" aria-level={1}>ייבוא מנויים</b>{!connected && <MockBadge />}</div>
          {at >= 0 && <ol className="steps" aria-label="שלבי הייבוא">{STEPS.map(([s, label], i) => <li key={s} aria-current={i === at ? 'step' : undefined} className={i < at ? 'past' : ''}><button type="button" disabled={i >= at} onClick={() => put({ step: s })}>{label}</button></li>)}</ol>}
        </header>
        <div className="scroll" data-scroll="" key={job.step}><div className="flow1">
          {status === 'error' ? <LoadError retry={load} /> : !ready ? <SkeletonRows rows={6} />
            : job.step === 'file' ? <FileStep onSheet={start} sample={() => start(sampleSheet(db))} />
              : job.step === 'columns' ? <Columns job={job} />
                : job.step === 'review' ? <Review rows={rows} job={job} />
                  : job.step === 'confirm' ? <Confirm rows={rows} job={job} problem={tried ? problem || '' : ''} />
                    : <Running />}
        </div></div>
        {ready && at > 0 && <div className="bar stepBar"><Button onClick={() => put({ step: STEPS[at - 1][0] })}>חזרה</Button><div className="row">
          {job.step === 'columns' && !job.roles.includes('email') && <small className="error" role="alert">יש לבחור את עמודת הכתובות</small>}
          {job.step === 'review' && <small>{fits.length ? `${count(fits.length)} לייבוא` : 'אין כתובות חדשות לייבוא'}</small>}
          <Button cls="dark" onClick={next} disabled={!job.roles.includes('email') || (job.step !== 'columns' && !fits.length)}>{job.step === 'confirm' ? `ייבוא ${count(fits.length)}` : 'המשך'}</Button>
        </div></div>}
      </section></div>
    </AppShell>
  )
}

function FileStep({ onSheet, sample }: { onSheet: (s: Sheet) => void; sample: () => void }) {
  const [paste, setPaste] = useState(false), [text, setText] = useState(''), [error, setError] = useState<string>(), [reading, setReading] = useState('')
  const attempt = async (name: string, f: () => Promise<Sheet> | Sheet) => { setError(undefined); setReading(name); try { onSheet(await f()) } catch (e) { setError(e instanceof FileProblem ? e.message : 'הקובץ לא נקרא. אפשר לשמור אותו כ־CSV ולנסות שוב'); setReading('') } }
  if (reading) return <div className="reading" role="status"><SkeletonRows rows={5} /><small>קריאת <bdi>{reading}</bdi></small></div>
  return (
    <>
      <Tabs label="דרך הייבוא" value={paste ? 'paste' : 'file'} onChange={(v) => { setPaste(v === 'paste'); setError(undefined) }} items={[{ value: 'file', label: 'קובץ' }, { value: 'paste', label: 'הדבקת רשימה' }]} />
      {paste
        ? <form className="stack" onSubmit={(e) => { e.preventDefault(); void attempt('הרשימה', () => { if (!text.trim()) throw new FileProblem('עוד לא הודבקה רשימה'); return check({ rows: parsePaste(text), name: 'רשימה שהודבקה' }) }) }}>
            <Field label="כתובת בכל שורה, או עמודות שהועתקו מגיליון" error={error}>{(id, d) => <textarea id={id} className="pasteBox" aria-describedby={d} aria-invalid={!!error} value={text} dir="auto" placeholder={'שרה לוי <sara@example.com>\ndavid@example.com'} onChange={(e) => { setText(e.target.value); setError(undefined) }} />}</Field>
            <div className="row"><Button type="submit" cls="dark">בדיקת הרשימה</Button></div>
          </form>
        : <Dropzone accept=".csv,.tsv,.txt,.xlsx" title="אפשר לגרור לכאן קובץ" hint="CSV, ‏XLSX או TXT, עד 10MB. הקובץ נקרא במכשיר הזה ואינו נשלח." error={error} onFile={(f) => void attempt(f.name, () => readFile(f))} />}
      <div className="tryRow"><span>אין רשימה בהישג יד?</span><Button cls="link" onClick={sample}>ניסיון עם רשימה לדוגמה</Button></div>
      <ul className="promise"><li>מייבאים רק מי שביקשו לקבל דיוורים.</li><li>בזמן הייבוא לא נשלח שום מייל.</li><li>מי שהוסרו בעבר לא יתווספו שוב.</li></ul>
    </>
  )
}

function Columns({ job }: { job: Job }) {
  const { rows, name } = job.sheet!, body = rows.slice(job.header ? 1 : 0), { db } = useData(), fields = db.fields ?? [], options = [...(Object.keys(ROLES) as (keyof typeof ROLES)[]).filter((r) => r !== 'skip').map((r) => ({ value: r as string, label: ROLES[r] })), ...fields.map((f) => ({ value: 'f:' + f.id, label: f.name })), ...(fields.length < LIMITS.fields ? [{ value: 'new', label: 'שדה חדש בשם העמודה' }] : []), { value: 'skip', label: ROLES.skip }]
  const choose = (i: number, title: string, v: string) => {
    if (v === 'new') { const id = newId('f'), bad = act({ do: 'addField', id, name: title.trim().slice(0, 40), type: 'text' }, 'השדה נוסף'); if (bad) return toast(bad); v = 'f:' + id }
    put({ roles: assign(job.roles, i, v as Role), fixes: {}, kept: [] })
  }
  const lost = (role: Role, i: number) => { const f = fields.find((x) => 'f:' + x.id === role); if (!f) return 0; const room = f.type === 'choice' ? new Set(withOptions(f, body.map((r) => r[i] ?? '')).options) : undefined; return body.filter((r) => { if (!r[i]?.trim()) return false; const v = fits(f, r[i]); return v === undefined || (!!v && !!room && !room.has(v)) }).length }
  return (
    <>
      <div className="stepHead"><h2>מה יש בכל עמודה?</h2><p><bdi>{name}</bdi> · {body.length === 1 ? 'שורה אחת' : `${ops.num(body.length)} שורות`}</p></div>
      <Switch label="השורה הראשונה היא כותרות" checked={job.header} onChange={(header) => put({ header, fixes: {}, kept: [] })} />
      <div className="columns">{job.roles.map((role, i) => {
        const title = (job.header && rows[0][i]) || `עמודה ${i + 1}`, some = [...new Set(body.map((r) => r[i]).filter(Boolean))].slice(0, 3)
        return <div key={i} className={role === 'skip' ? 'skip' : ''}><div><b id={'col' + i}>{title}</b><small>{some.length ? some.map((s, k) => <bdi key={k}>{s}</bdi>) : 'עמודה ריקה'}</small>{lost(role, i) > 0 && <small className="error">{lost(role, i) === 1 ? 'ערך אחד לא מתאים לשדה, ולא ייובא' : `${ops.num(lost(role, i))} ערכים לא מתאימים לשדה, ולא ייובאו`}</small>}</div><Select id={'role' + i} labelledBy={'col' + i} value={role} onChange={(v) => choose(i, title, v)} options={options} /></div>
      })}</div>
    </>
  )
}

type Bucket = 'fix' | 'new' | 'known' | 'left' | 'repeat'
const BUCKET: Record<Bucket, string> = { fix: 'לבדיקה', new: 'לייבוא', known: 'כבר ברשימה', repeat: 'כפולות', left: 'לא ייובאו' }
const ABOUT: Record<Bucket, string> = { fix: 'שורות שלא יתוקנו לא ייובאו.', new: '', known: 'המצב שלהן לא ישתנה. אם תיבחר קבוצה, הן יצורפו אליה.', repeat: 'כל כתובת תיובא פעם אחת.', left: 'הוסרו או נחסמו בעבר. רק בקשה חדשה מהנמען תחזיר אותם.' }
function Review({ rows, job }: { rows: Row[]; job: Job }) {
  const n = tally(rows), inBucket = (r: Row, b: Bucket) => r.verdict === (b === 'fix' ? 'invalid' : b)
  const fix = rows.filter((r) => r.verdict === 'invalid'), hints = fix.filter((r) => r.hint), sizes: Record<Bucket, number> = { fix: fix.length, new: n.new, known: n.known, repeat: n.repeat, left: n.left }
  const [bucket, setBucket] = useState<Bucket>(fix.length ? 'fix' : 'new'), [limit, setLimit] = useState(60), list = rows.filter((r) => inBucket(r, bucket))
  const change = (p: Job['fixes'], message: string, kept = job.kept) => { const before = { fixes: job.fixes, kept: job.kept }; put({ fixes: { ...job.fixes, ...p }, kept }); toast(message, { label: 'ביטול', run: () => put(before) }) }
  return (
    <>
      <div className="stepHead"><h2>{fix.length ? (fix.length === 1 ? 'שורה אחת לבדיקה' : `${ops.num(fix.length)} שורות לבדיקה`) : 'הרשימה מוכנה'}</h2><p>{count(n.new)} {n.new === 1 ? 'תיובא' : 'ייובאו'}{n.known + n.repeat + n.left > 0 && ` · ${ops.num(n.known + n.repeat + n.left)} ידולגו`}</p></div>
      <Tabs label="סינון שורות" value={bucket} onChange={(v) => { setBucket(v as Bucket); setLimit(60) }} items={(Object.keys(BUCKET) as Bucket[]).filter((b) => sizes[b] || b === bucket || b === 'new').map((b) => ({ value: b, label: BUCKET[b], count: sizes[b] }))} />
      {bucket === 'fix' && hints.length > 1 && <LaibyNote action={`תיקון ${hints.length} הכתובות`} onAction={() => change(Object.fromEntries(hints.map((r) => [r.line, r.hint!])), `${hints.length} כתובות תוקנו`)}>ב־{hints.length} שורות אפשר לזהות את הכתובת הנכונה.</LaibyNote>}
      {ABOUT[bucket] && !!list.length && <p className="quiet about">{ABOUT[bucket]}</p>}
      <div className={'reviewList ' + bucket}>{list.slice(0, limit).map((r) => bucket === 'fix'
        ? <FixRow key={r.line + r.email} r={r} onFix={(v) => change({ [r.line]: v }, 'הכתובת תוקנה')} onKeep={() => change({}, 'הכתובת תיובא כפי שהיא', [...job.kept, r.line])} onDrop={() => change({ [r.line]: null }, 'השורה הוסרה מהייבוא')} />
        : <div key={r.line}><small className="line1">{r.line}</small><span className="grow">{r.name && <b>{r.name}</b>}<bdi dir="ltr">{r.email}</bdi></span>{r.reason && <small>{r.reason}</small>}</div>)}</div>
      {list.length > limit && <Button cls="link" onClick={() => setLimit(limit + 200)}>הצגת שורות נוספות ({ops.num(list.length - limit)})</Button>}
      {!list.length && <StateMessage icon="check" title={bucket === 'fix' ? 'כל השורות תקינות' : 'אין כאן כתובות'}>{bucket === 'fix' ? 'אפשר להמשיך לשלב האישור.' : undefined}</StateMessage>}
    </>
  )
}
function FixRow({ r, onFix, onKeep, onDrop }: { r: Row; onFix: (v: string) => void; onKeep: () => void; onDrop: () => void }) {
  const [v, set] = useState(r.email), [error, setError] = useState<string>(), ref = useRef<HTMLInputElement>(null)
  const save = () => { if (v.trim() === r.email) return; const bad = addressError(v); if (bad) { setError(bad); return } onFix(v) }
  return (
    <div className="fixRow"><small className="line1">{r.line}</small>
      <div className="grow">{r.name && <b>{r.name}</b>}<input ref={ref} dir="ltr" value={v} aria-label={`כתובת בשורה ${r.line}`} aria-invalid={!r.soft || !!error} placeholder="name@example.com" onChange={(e) => { set(e.target.value); setError(undefined) }} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save() } if (e.key === 'Escape') { set(r.email); setError(undefined) } }} />
        <small className={!r.soft || error ? 'error' : undefined} role={error ? 'alert' : undefined}>{error ?? r.reason}</small></div>
      <div className="row">{r.hint && <Button cls="line" onMouseDown={(e) => e.preventDefault()} onClick={() => onFix(r.hint!)}><span>תיקון ל־<bdi dir="ltr">{r.hint.slice(r.hint.indexOf('@'))}</bdi></span></Button>}{r.soft && <Button onClick={onKeep}>להשאיר</Button>}<IconButton icon="trash" label={`הסרת שורה ${r.line}`} onMouseDown={(e) => e.preventDefault()} onClick={onDrop} /></div>
    </div>
  )
}

function Confirm({ rows, job, problem }: { rows: Row[]; job: Job; problem: string }) {
  const { db } = useData(), n = tally(rows), [name, setName] = useState<string | null>(null), [bad, setBad] = useState<string>()
  const create = () => { const e = ops.nameError(current(), name ?? ''); if (e) return setBad(e); const id = newId('g'); act({ do: 'createGroup', id, name: name!, slug: freeSlug(ops.slugs(current())) }); put({ group: id }); setName(null) }
  return (
    <div className="stack confirm">
      <div className="stepHead"><h2>{n.new === 1 ? 'כתובת אחת תצטרף לרשימה' : `${count(n.new)} יצטרפו לרשימה`}</h2><p>הן יקבלו את הדיוור הבא. בכל דיוור יש דרך פשוטה להסרה.</p></div>
      <Field label="צירוף לקבוצה (לא חובה)" error={bad}>{(id) => name == null
        ? <Select id={id} labelledBy={id + 'l'} value={job.group} onChange={(v) => (v === '+' ? setName('') : put({ group: v }))} options={[{ value: '', label: 'ללא קבוצה' }, ...db.groups.map((g) => ({ value: g.id, label: g.name })), { value: '+', label: 'קבוצה חדשה', icon: 'plus' }]} />
        : <form className="addLine" onSubmit={(e) => { e.preventDefault(); create() }}><input id={id} autoFocus value={name} placeholder="שם הקבוצה" maxLength={40} aria-invalid={!!bad} onChange={(e) => { setName(e.target.value); setBad(undefined) }} /><Button type="submit" cls="line">יצירה</Button><Button onClick={() => { setName(null); setBad(undefined) }}>ביטול</Button></form>}</Field>
      <fieldset className="field"><legend>מאיפה הרשימה?</legend>{Object.entries(ORIGINS).map(([k, l]) => <Radio key={k} name="origin" checked={job.origin === k} onChange={() => put({ origin: k })}>{l}</Radio>)}
        {job.origin === 'other' && <input className="otherInput" value={job.note} aria-label="תיאור המקור" placeholder="למשל, כרטיסי ביקור מתערוכה" maxLength={120} onChange={(e) => put({ note: e.target.value })} />}</fieldset>
      <Checkbox checked={job.agreed} onChange={(agreed) => put({ agreed })}>הנמענים ברשימה ביקשו לקבל דיוורים מהסטודיו</Checkbox>
      {problem && <small className="error" role="alert">{problem}</small>}
      <p className="quiet">המקור והאישור יישמרו בפרטי כל מנוי, עם תאריך הייבוא.</p>
    </div>
  )
}

function download(rows: Row[]) {
  const url = URL.createObjectURL(new Blob([leftoverCsv(rows)], { type: 'text/csv;charset=utf-8' })), a = document.createElement('a')
  a.href = url; a.download = 'laiby-skipped.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const TITLES: Record<string, ReactNode> = { running: 'הרשימה מיובאת', paused: 'הייבוא מושהה', failed: 'החיבור נקטע' }
function Running() {
  const { run } = useImport(), { db } = useData(), r = run!, total = r.rows.length
  if (r.state !== 'done') return (
    <div className="running">
      <h2>{TITLES[r.state]}</h2>
      <Progress value={r.done} max={total} label="התקדמות הייבוא" />
      <p role="status">{ops.num(r.done)} מתוך {ops.num(total)}{r.state === 'failed' ? '. מה שכבר יובא נשמר, ואפשר להמשיך מאותה נקודה.' : r.state === 'running' ? ' · אפשר לעבור למסך אחר בינתיים' : ''}</p>
      <div className="row">{r.state === 'running' ? <Button cls="line" icon="pauseIcon" onClick={pause}>השהיה</Button> : <><Button cls="dark" onClick={resume}>המשך הייבוא</Button><Button onClick={restart}>סיום כאן</Button></>}</div>
    </div>
  )
  const skipped = tally(r.skipped), barred = r.barred ?? 0, fresh = total - r.known - barred
  return (
    <div className="running done">
      <Icon name="check" /><h2>{count(fresh)} {fresh === 1 ? 'נוספה' : 'נוספו'} לרשימה</h2>
      <p>{r.group && <>צורפו לקבוצה ״{ops.groupName(db, r.group)}״{r.known > 0 && `, יחד עם ${r.known === 1 ? 'מנוי אחד שכבר היה' : `${ops.num(r.known)} שכבר היו`} ברשימה`}. </>}לא נשלח אליהן מייל.</p>
      <div className="row"><Button cls="dark" onClick={() => { restart(); showGroup(r.group) }}>למנויים</Button><Button onClick={restart}>ייבוא נוסף</Button></div>
      {barred > 0 && <p>{barred === 1 ? 'כתובת אחת לא נוספה' : `${ops.num(barred)} כתובות לא נוספו`}, כי הפרטים נמחקו בעבר לבקשת הנמען.</p>}
      {!!r.skipped.length && <section><h3>לא יובאו</h3><dl className="facts">{([['invalid', 'לא תוקנו'], ['repeat', 'כפולות'], ['known', 'כבר ברשימה'], ['left', 'הוסרו או נחסמו בעבר']] as const).filter(([k]) => skipped[k]).map(([k, l]) => <div key={k}><dt>{l}</dt><dd>{ops.num(skipped[k])}</dd></div>)}</dl><Button cls="link" onClick={() => download(r.skipped)}>הורדת השורות שלא יובאו</Button></section>}
    </div>
  )
}
