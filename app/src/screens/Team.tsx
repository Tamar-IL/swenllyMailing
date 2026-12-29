/** The people of the business: who they are, what each may do, and who was invited. */
import { useEffect, useRef, useState } from 'react'
import { me } from '../data/db'
import * as ops from '../data/ops'
import { ABILITIES, abilities, ALL, needsSecond, rights, ROLES, type Ability, type Invitation, type Member, type Rights, type Role, type Team as Data } from '../data/roles'
import { readEmails, teamDo, useTeam, type TeamChange } from '../data/team'
import { navigate, useRoute } from '../shell/router'
import { Button, closeDialog, confirmDialog, Field, Fold, IconButton, openDialog, openMenu, Radio, SkeletonRows, StateMessage, Status, Switch, toast } from '../ui'
import { ListFrame, LoadError, PanelHead, rowKeys } from './frame'

const NAMES = Object.keys(ROLES) as Role[], folds: Record<string, boolean> = { waiting: true }
const roleText = (r: Rights) => ROLES[r.role].label + (r.can ? ', מותאם' : '')
const run = async (c: TeamChange, said: string, back?: TeamChange) => { const bad = await teamDo(c); toast(bad ?? said, !bad && back ? { label: 'ביטול', run: () => void run(back, 'השינוי בוטל') } : undefined); return !bad }

/** A role, and under it the exact abilities. Moving a switch makes a choice of its own for this person. */
function Choose({ value, onChange, name }: { value: Rights; onChange: (r: Rights) => void; name: string }) {
  const [more, setMore] = useState(!!value.can), has = abilities(value), full = value.role === 'admin'
  const turn = (a: Ability, on: boolean) => onChange(rights(value.role, on ? [...has, a] : has.filter((x) => x !== a)))
  return <>
    <fieldset className="roles"><legend>תפקיד</legend>{NAMES.map((r) => <Radio key={r} name={name} checked={value.role === r} onChange={() => onChange(rights(r))}><b>{ROLES[r].label}</b><small>{ROLES[r].text}</small></Radio>)}</fieldset>
    {!full && <Fold plain label="הרשאות מדויקות" open={more} onToggle={() => setMore(!more)}>
      <div className="abilities">{ALL.map((a) => <div key={a}><Switch checked={has.includes(a)} label={ABILITIES[a].label} onChange={(on) => turn(a, on)} /><small>{ABILITIES[a].text}</small></div>)}</div>
      {value.can && <Button cls="link start" onClick={() => onChange(rights(value.role))}>חזרה להרשאות של ״{ROLES[value.role].label}״</Button>}
    </Fold>}
    {needsSecond(value) && <p className="quiet guardLine">בכניסה יידרש גם אימות נוסף.</p>}
  </>
}

const draft: { text: string; rights: Rights } = { text: '', rights: { role: 'staff' } }
function Invite({ team }: { team: Data }) {
  const [text, setText] = useState(draft.text), [who, setWho] = useState(draft.rights), [error, setError] = useState<string>(), [busy, setBusy] = useState(false), here = useRef(true)
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])
  const list = readEmails(text, team), n = list.emails.length
  const go = async () => {
    if (list.error) return setError(list.error)
    setBusy(true); const bad = await teamDo({ do: 'invite', emails: list.emails, role: who.role, can: who.can })
    if (bad) { if (here.current) { setError(bad); setBusy(false) } else toast(bad); return }
    draft.text = ''; draft.rights = { role: 'staff' }; folds.waiting = true; closeDialog(); toast(n > 1 ? `${n} הזמנות נשלחו` : 'ההזמנה נשלחה')
  }
  return <form className="invite" onSubmit={(e) => { e.preventDefault(); if (!busy) void go() }}>
    <Field label="כתובות מייל" error={error} hint="אפשר כמה, מופרדות ברווח או בפסיק">{(id, d) => <textarea id={id} data-autofocus="" dir="ltr" autoComplete="off" spellCheck={false} value={text} aria-invalid={!!error} aria-describedby={d} onChange={(e) => { draft.text = e.target.value; setText(e.target.value); setError(undefined) }} />}</Field>
    <Choose name="invite" value={who} onChange={(r) => { draft.rights = r; setWho(r) }} />
    <div className="row"><Button type="submit" cls="dark" disabled={busy}>{busy ? 'שולחים' : n > 1 ? `שליחת ${n} הזמנות` : 'שליחת הזמנה'}</Button><Button onClick={closeDialog}>ביטול</Button></div>
  </form>
}
const invite = (team: Data) => openDialog({ title: 'הזמנה לצוות', cls: 'inviteDlg', body: <Invite team={team} /> })

export function Team() {
  const { status, value: team, again } = useTeam(), { id } = useRoute(), mine = me(), open = team?.members.find((m) => m.id === id), [, redraw] = useState(0)
  if (mine && mine.role !== 'admin') return <ListFrame title="צוות"><StateMessage icon="lock" title="הצוות פתוח למי שבניהול מלא">כדי להזמין מישהו או לשנות הרשאות, פונים אליהם.</StateMessage></ListFrame>
  const waiting = team?.invitations ?? []
  return (
    <ListFrame title="צוות" onClose={() => navigate('team')} actions={<Button cls="dark" icon="plus" disabled={!team} onClick={() => invite(team!)}><span className="wideLabel">הזמנה</span></Button>} detail={open && <Detail key={open.id + open.role + abilities(open)} m={open} team={team!} mine={open.id === mine?.id} />}>
      <div className="scroll" data-scroll="">
        {status === 'error' ? <LoadError retry={again} /> : !team ? <SkeletonRows rows={5} /> : <>
          <div className="table crew" role="table" aria-label="אנשי הצוות" onKeyDown={rowKeys}>
            <div className="tr head" role="row"><span role="columnheader" className="cName">שם</span><span role="columnheader" className="cRole">תפקיד</span><span role="columnheader" className="cStatus">אימות נוסף</span><span role="columnheader" className="cDate">נראו לאחרונה</span></div>
            {team.members.map((m) => (
              <div key={m.id} role="row" className={'tr' + (m.id === id ? ' selected' : '')} onClick={(e) => { if (!(e.target as Element).closest('button')) navigate('team/' + m.id) }}>
                <span role="cell" className="cName"><span className="avatar" aria-hidden="true">{(m.name || m.email)[0]}</span><button type="button" className="rowMain" aria-current={m.id === id || undefined} onClick={() => navigate('team/' + m.id)}><b>{m.name || <bdi dir="ltr">{m.email}</bdi>}{m.id === mine?.id && <em> אני</em>}</b>{m.name && <small><bdi dir="ltr">{m.email}</bdi></small>}</button></span>
                <span role="cell" className="cRole">{roleText(m)}</span><span role="cell" className="cStatus"><Second m={m} /></span><span role="cell" className="cDate">{m.seen ? ops.when(m.seen, true) : 'עוד לא'}</span>
              </div>))}
          </div>
          {team.members.length === 1 && !waiting.length && <p className="quiet crewLead">אפשר להזמין את מי שעובדים איתך, ולבחור מה כל אחד יכול לעשות.</p>}
          {waiting.length > 0 && <Fold label="הזמנות שמחכות" count={waiting.length} open={folds.waiting} onToggle={() => { folds.waiting = !folds.waiting; redraw((n) => n + 1) }}><ul className="setList">{waiting.map((i) => <Waiting key={i.id} i={i} />)}</ul></Fold>}
        </>}
      </div>
    </ListFrame>
  )
}
const Second = ({ m }: { m: Member }) => (m.second ? <Status tone="live">מוגן</Status> : needsSecond(m) ? <Status tone="wait">בכניסה הבאה</Status> : <Status tone="off">לא נדרש</Status>)
const Waiting = ({ i }: { i: Invitation }) => {
  const over = Date.parse(i.until) < Date.now()
  return <li><div className="grow"><b><bdi dir="ltr">{i.email}</bdi></b><small>{roleText(i)} · {over ? 'פג התוקף' : `עד ${ops.when(i.until)}`}</small></div>{over && <Status tone="off">פגה</Status>}
    <IconButton icon="dots" cls="dots" label={`אפשרויות להזמנה של ${i.email}`} aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget, [{ icon: 'repeat', label: 'שליחה חוזרת', run: () => void run({ do: 'resend', id: i.id }, 'ההזמנה נשלחה שוב') }, { icon: 'x', label: 'ביטול ההזמנה', danger: true, run: () => void run({ do: 'cancel', id: i.id }, 'ההזמנה בוטלה', { do: 'invite', emails: [i.email], role: i.role, can: i.can }) }])} /></li>
}

function Detail({ m, team, mine }: { m: Member; team: Data; mine: boolean }) {
  const [next, setNext] = useState<Rights>({ role: m.role, can: m.can }), changed = next.role !== m.role || String(abilities(next)) !== String(abilities(m)), name = m.name || m.email
  const save = () => void run({ do: 'role', user: m.id, role: next.role, can: next.can }, 'ההרשאות עודכנו', { do: 'role', user: m.id, role: m.role, can: m.can })
  return (
    <section className="art detail" aria-label="פרטי איש הצוות">
      <PanelHead title="פרטים" onClose={() => navigate('team')}>{!mine && <IconButton icon="dots" label="אפשרויות" aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget, [
        ...(m.second ? [{ icon: 'key' as const, label: 'איפוס האימות הנוסף', run: () => confirmDialog({ title: `לאפס את האימות של ${name}?`, text: 'החיבורים הפתוחים ינותקו, ובכניסה הבאה בוחרים דרך חדשה. עושים את זה רק אחרי שמדברים איתם.', action: 'איפוס', run: () => void run({ do: 'reset', user: m.id }, 'האימות אופס') }) }] : []),
        { icon: 'trash', label: 'הסרה מהצוות', danger: true, run: () => confirmDialog({ title: `להסיר את ${name} מהצוות?`, text: 'הגישה נסגרת מיד. מה שכבר נעשה נשאר.', action: 'הסרה מהצוות', run: () => void run({ do: 'remove', user: m.id }, 'הוסרו מהצוות').then((ok) => ok && navigate('team')) }) }])} />}</PanelHead>
      <div className="detailBody" data-scroll="">
        <div className="who"><div className="avatar" aria-hidden="true">{name[0]}</div><b className="bigName">{name}</b>{m.name && <bdi dir="ltr">{m.email}</bdi>}<Second m={m} /></div>
        <section>{mine ? <><h3>תפקיד</h3><p><b>{ROLES[m.role].label}</b> · {ROLES[m.role].text}</p><p className="quiet">את התפקיד שלך משנה מישהו אחר שבניהול מלא. <Button cls="link" onClick={() => navigate('account')}>לחשבון שלי</Button></p></> : <Choose name={'role' + m.id} value={next} onChange={setNext} />}</section>
        <section><dl className="facts"><dt>בצוות מאז</dt><dd>{ops.when(m.since)}</dd><dt>נראו לאחרונה</dt><dd>{m.seen ? ops.when(m.seen, true) : 'עוד לא'}</dd><dt>הודעות העסק</dt><dd>{team.notices === m.email ? 'מגיעות לכאן' : <Button cls="link" onClick={() => void run({ do: 'notices', user: m.id }, 'הודעות העסק יגיעו מעכשיו אל ' + name)}>שיגיעו לכאן</Button>}</dd></dl></section>
      </div>
      {changed && <div className="bar"><Button onClick={() => setNext({ role: m.role, can: m.can })}>ביטול</Button><Button cls="dark" onClick={save}>שמירת ההרשאות</Button></div>}
    </section>
  )
}
