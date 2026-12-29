/** The person's own account: name, ways to sign in, the second step, and where they are signed in now. */
import { useState } from 'react'
import { api, connected, type AccountChange } from '../data/api'
import { load } from '../data/db'
import { DATES, setDateStyle, useDates, type DateStyle } from '../data/dates'
import { LegalLinks } from './Legal'
import * as ops from '../data/ops'
import { ROLES, type Account as Data } from '../data/roles'
import { useAccount } from '../data/team'
import { GoogleButton } from '../shell/Google'
import { addWay, passkeys, RecoveryCodes } from '../shell/Second'
import { Button, closeDialog, confirmDialog, IconButton, InlineEdit, openDialog, SkeletonRows, Status, Tabs, toast } from '../ui'
import { ListFrame, LoadError } from './frame'

export function Account() {
  const { status, value, again } = useAccount()
  return (
    <ListFrame title="החשבון שלי">
      <div className="scroll" data-scroll="">
        {status === 'error' ? <LoadError retry={again} /> : !value ? <SkeletonRows rows={6} /> : <Body a={value} again={again} />}
      </div>
    </ListFrame>
  )
}
function Body({ a, again }: { a: Data; again: () => void }) {
  const [busy, setBusy] = useState(false), dates = useDates()
  const run = async (c: AccountChange, said: string) => {
    if (!connected) return toast('זו הדגמה, ולכן דבר לא השתנה')
    setBusy(true)
    try { const r = await api.change(c); again(); if (r.codes) openDialog({ title: 'קודי שחזור חדשים', body: <RecoveryCodes codes={r.codes} done={closeDialog} action="שמרתי" /> }); else toast(said) } catch (e) { toast((e as Error).message) }
    setBusy(false)
  }
  const drop = (c: AccountChange, what: string) => confirmDialog({ title: `להסיר את ${what}?`, text: 'אי אפשר יהיה לאשר איתו כניסות.', action: 'הסרה', run: () => void run(c, 'הוסר') })
  const linkGoogle = () => void api.me().then((m) => (m.google ? openDialog({ title: 'חיבור חשבון Google', body: <><p>בוחרים את החשבון, ומעכשיו נכנסים איתו.</p><GoogleButton link client={m.google} nonce={m.nonce!} done={() => { closeDialog(); again(); toast('חשבון Google חובר') }} fail={toast} /></> }) : toast('כניסה עם Google עוד לא נפתחה כאן')), (e: Error) => toast(e.message))
  const others = a.sessions.filter((s) => !s.here).length
  return (
    <div className="setPage">
      <section className="meHead"><div className="avatar" aria-hidden="true">{(a.name || a.email)[0]}</div><div>
        <InlineEdit cls="big" label="השם שלך" value={a.name} placeholder="איך קוראים לך?" validate={(v) => (v ? undefined : 'חסר שם')} onSave={(name) => void run({ do: 'name', name }, 'השם עודכן').then(() => { if (connected) void load(true) })} />
        <p className="quiet"><bdi dir="ltr">{a.email}</bdi> · {ROLES[a.role].label}</p></div></section>

      {a.invited.length > 0 && <section><h2>הזמנות</h2><ul className="setList">{a.invited.map((i) => <li key={i.id}><div className="grow"><b>{i.name}</b><small>בתפקיד ״{ROLES[i.role].label}״. מי שמנהלים שם יראו את השם שלך ומתי נכנסת.</small></div><Button cls="line" disabled={busy} onClick={() => void run({ do: 'join', tenant: i.id }, `הצטרפת אל ${i.name}. המעבר בתפריט שנפתח מהשם שלך`)}>הצטרפות</Button><Button cls="link" disabled={busy} onClick={() => void run({ do: 'decline', tenant: i.id }, 'ההזמנה נדחתה')}>דחייה</Button></li>)}</ul></section>}
      <section><h2>כניסה</h2><ul className="setList">
        <li><div className="grow"><b>קוד במייל</b><small>תמיד זמין</small></div><Status tone="live">פעיל</Status></li>
        <li><div className="grow"><b>Google</b><small>{a.google ? 'אפשר להיכנס בלחיצה אחת' : 'כניסה בלחיצה אחת, בלי לחכות לקוד'}</small></div>{a.google ? <><Status tone="live">מחובר</Status><Button cls="link" disabled={busy} onClick={() => void run({ do: 'unlinkGoogle' }, 'Google נותק')}>ניתוק</Button></> : <Button cls="line" onClick={connected ? linkGoogle : () => toast('זו הדגמה, ולכן אין חיבור')}>חיבור</Button>}</li>
      </ul></section>

      <section><h2>אימות נוסף</h2><p className="quiet">{a.required ? 'לתפקיד שלך חייבים לפחות דרך אחת. כדאי שתיים, למקרה שמכשיר יאבד.' : 'לא חובה בתפקיד שלך, אבל מומלץ.'}</p><ul className="setList">
        {a.passkeys.map((k) => <li key={k.id}><div className="grow"><b>מפתח גישה</b><small>{k.name} · נוסף {ops.when(k.at)}</small></div><IconButton icon="trash" label={`הסרת מפתח הגישה ${k.name}`} disabled={busy} onClick={() => drop({ do: 'dropPasskey', id: k.id }, 'מפתח הגישה')} /></li>)}
        {a.app && <li><div className="grow"><b>אפליקציית אימות</b><small>קוד בן 6 ספרות</small></div><IconButton icon="trash" label="הסרת אפליקציית האימות" disabled={busy} onClick={() => drop({ do: 'dropApp' }, 'אפליקציית האימות')} /></li>}
        {(a.app || a.passkeys.length > 0) && <li><div className="grow"><b>קודי שחזור</b><small>{a.recovery > 1 ? `נשארו ${a.recovery} קודים` : a.recovery ? 'נשאר קוד אחד' : 'לא נשארו קודים'}</small></div>{a.recovery < 4 && <Status tone="wait">כדאי להחליף</Status>}<Button cls="link" disabled={busy} onClick={() => confirmDialog({ title: 'להחליף את קודי השחזור?', text: 'הקודים הקודמים יפסיקו לעבוד מיד.', action: 'קודים חדשים', tone: 'dark', run: () => void run({ do: 'recovery' }, '') })}>קודים חדשים</Button></li>}
      </ul><div className="row">{passkeys() && <Button cls="line" icon="key" onClick={() => addWay('passkey', again)}>מפתח גישה במכשיר הזה</Button>}{!a.app && <Button cls="line" icon="phone" onClick={() => addWay('app', again)}>אפליקציית אימות</Button>}</div></section>

      <section><h2>תאריכים</h2><p className="quiet">במכשיר הזה. המועד לתזמון תמיד מוצג בשני הלוחות.</p><Tabs cls="sTabs" label="לוח השנה" value={dates} onChange={(v) => setDateStyle(v as DateStyle)} items={Object.entries(DATES).map(([value, label]) => ({ value, label }))} /></section>

      <section><h2>איפה החשבון פתוח</h2><ul className="setList">
        {a.sessions.map((s) => <li key={s.id}><div className="grow"><b>{s.agent}</b><small>נכנסו {ops.when(s.at, true)}</small></div>{s.here ? <Status tone="live">כאן ועכשיו</Status> : <><small>{ops.when(s.seen, true)}</small><Button cls="link" aria-label={`ניתוק ${s.agent}`} disabled={busy} onClick={() => void run({ do: 'end', id: s.id }, 'החיבור נותק')}>ניתוק</Button></>}</li>)}
      </ul>{others > 0 && <Button cls="line" disabled={busy} onClick={() => void run({ do: 'others' }, 'כל החיבורים האחרים נותקו')}>ניתוק כל האחרים</Button>}</section>

      <LegalLinks />
    </div>
  )
}
