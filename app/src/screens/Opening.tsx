/** Opening a business, right after a new person proved their address: its name, its address, and a domain they may already have. */
import { useEffect, useState } from 'react'
import { api, type Entry } from '../data/api'
import { besideOf, cleanDomain, domainError } from '../data/domain'
import { businessError, firstHandle, handleError, NAME_MAX } from '../data/opening'
import { useAttempt } from '../shell/Second'
import { Button, Checkbox, Field, Radio } from '../ui'

/** The domain a new owner said they have. It waits, filled in, on the domain screen when they are inside. */
const OWN = 'laiby.owndomain'
export const ownDomain = () => { try { return sessionStorage.getItem(OWN) ?? '' } catch { return '' } }
const keepOwn = (d: string) => { try { if (d) sessionStorage.setItem(OWN, d); else sessionStorage.removeItem(OWN) } catch { /* they can type it again */ } }

export function Opening({ at, done }: { at: Entry; done: () => Promise<void> }) {
  const home = at.domain ?? '', [name, setName] = useState(''), [typed, setTyped] = useState<string>(), [idea, setIdea] = useState(''), [seen, setSeen] = useState<{ of: string; error?: string }>(), [has, setHas] = useState(false), [own, setOwn] = useState(''), [agreed, setAgreed] = useState(false), [tried, setTried] = useState(false), a = useAttempt()
  const handle = (typed ?? idea).trim().toLowerCase(), site = cleanDomain(own), first = firstHandle(name, at.email ?? ''), shape = handleError(handle), known = seen?.of === handle ? seen : undefined
  /** Asks the server a moment after the last letter. An answer to older letters is dropped. */
  const ask = (h: string, near: boolean, then: (o: { handle: string; free: boolean; error?: string }) => void) => { let on = true; const t = setTimeout(() => { api.handle(h, near).then((o) => { if (on) then(o) }, () => {}) }, 350); return () => { on = false; clearTimeout(t) } }
  // Until an address is typed, the name suggests one that is free.
  useEffect(() => (typed === undefined && first ? ask(first, true, (o) => { if (o.free) { setIdea(o.handle); setSeen({ of: o.handle }) } }) : undefined), [first, typed])
  useEffect(() => (typed !== undefined && !handleError(handle) ? ask(handle, false, (o) => setSeen({ of: handle, error: o.error })) : undefined), [handle, typed])
  const badName = tried ? businessError(name) : undefined, badHandle = typed || tried ? shape ?? known?.error : undefined, noSite = domainError(site, home), badOwn = has && tried ? noSite : undefined
  const go = () => {
    setTried(true); if (businessError(name) || shape || known?.error || (has && noSite)) return
    if (!agreed) return a.fail('כדי להמשיך צריך לאשר את השורה הזאת')
    void a.run(async () => { await api.open({ name, handle, agreed }); keepOwn(has ? site : ''); location.hash = has ? '#/domain' : '#/home'; await done() })
  }
  return <>
    <div><h1>פתיחת עסק</h1><p>נכנסים בתור <bdi dir="ltr">{at.email}</bdi></p></div>
    {!!at.invites?.length && <div className="offers"><p>הוזמנת לצוות של עסק קיים. אפשר להצטרף אליו, או לפתוח עסק משלך.</p>{at.invites.map((i) => <Button key={i.id} cls="line" disabled={a.busy} onClick={() => void a.run(async () => { await api.open({ join: i.id }); location.hash = '#/home'; await done() })}>הצטרפות אל <bdi>{i.name}</bdi></Button>)}</div>}
    <form onSubmit={(e) => { e.preventDefault(); if (!a.busy) go() }}>
      <Field label="שם העסק" error={badName} hint="כך הוא יופיע אצל מי שמקבלים ממך מייל">{(id, d) => <input id={id} autoFocus autoComplete="organization" maxLength={NAME_MAX} value={name} aria-invalid={!!badName} aria-describedby={d} onChange={(e) => { setName(e.target.value); a.clear() }} />}</Field>
      <Field label="הכתובת באנגלית" error={badHandle} hint={handle && !shape ? <>מי ששולחים מייל אל <bdi dir="ltr">{handle}@{home}</bdi> מצטרפים לרשימה{known && ' · פנויה'}</> : 'למשל שם העסק באותיות באנגלית. קצר, וקל להכתיב בטלפון'}>{(id, d) => <input id={id} dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={30} value={typed ?? idea} aria-invalid={!!badHandle} aria-describedby={d} onChange={(e) => { setTyped(e.target.value); a.clear() }} />}</Field>
      <fieldset className="ownPick"><legend>דומיין משלך</legend>
        <Radio name="own" checked={!has} onChange={() => setHas(false)}>להתחיל עם הכתובת הזאת. אפשר לחבר דומיין מתי שרוצים</Radio>
        <Radio name="own" checked={has} onChange={() => setHas(true)}>יש לי דומיין, ואני רוצה לחבר אותו</Radio>
        {has && <Field label="הדומיין" error={badOwn} hint={!noSite ? <>הכתובת תהיה <bdi dir="ltr">{handle || 'studio'}@{site}</bdi>. אם כבר יש בו תיבות מייל, מחברים את <bdi dir="ltr">{besideOf(site)}</bdi>, והן ממשיכות לעבוד</> : 'גם דומיין שכבר יש בו אתר או תיבות מייל'}>{(id, d) => <input id={id} dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="studio.com" value={own} aria-invalid={!!badOwn} aria-describedby={d} onChange={(e) => setOwn(e.target.value)} />}</Field>}
      </fieldset>
      <div className="promise"><Checkbox checked={agreed} onChange={(v) => { setAgreed(v); a.clear() }}>אשלח דיוורים רק למי שביקשו לקבל אותם ממני</Checkbox>{a.error && <small className="error" role="alert">{a.error}</small>}</div>
      <Button type="submit" cls="dark wide1" disabled={a.busy}>{a.busy ? 'פותחים…' : 'פתיחת העסק'}</Button>
    </form>
    <Button cls="link start" onClick={() => void api.leave().finally(done)}>כניסה עם כתובת אחרת</Button>
  </>
}
