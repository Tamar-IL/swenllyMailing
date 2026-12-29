/** Coming in: with Google, or with a code sent by mail, which works on an email-only connection too. Then the second step, for whoever needs one. */
import { useEffect, useState } from 'react'
import { api, type Entry } from '../data/api'
import { addressError } from '../data/email'
import { load, useData } from '../data/db'
import { GoogleButton } from '../shell/Google'
import { Prove, Setup, useAttempt } from '../shell/Second'
import { LegalLinks } from './Legal'
import { Button, Field, Logo } from '../ui'
import { Opening } from './Opening'
import { OverlayHost } from '../ui/overlay'

export function SignIn() {
  const { status } = useData(), [at, setAt] = useState<Entry>()
  /** Where this browser stands: outside, before the second step, or in. */
  const look = async () => { const e = await api.me().catch(() => ({ stage: 'out' }) as Entry); if (e.stage === 'ready') await load(); else setAt(e) }
  useEffect(() => { if (status === 'signedOut') void look() }, [status])
  if (status !== 'signedOut' || !at) return <main className="signIn" aria-busy="true" />
  return (
    <main className="signIn">
      <div className="door">
        <Logo />
        {at.stage === 'out' ? <Enter at={at} done={look} /> : at.stage === 'open' ? <Opening at={at} done={look} /> : <>
          <div><h1>{at.stage === 'second' ? 'עוד צעד אחד' : 'הגנה על החשבון'}</h1><p>{at.stage === 'second' ? <>נכנסים בתור <bdi dir="ltr">{at.email}</bdi></> : 'מי שמנהלים או שולחים לנמענים מאשרים כל כניסה בדרך נוספת. בוחרים פעם אחת.'}</p></div>
          {at.stage === 'second' ? <Prove ways={at.ways ?? { app: true, passkey: false }} done={look} /> : <Setup done={look} />}
          <Button cls="link start" onClick={() => void api.leave().finally(look)}>כניסה עם חשבון אחר</Button>
        </>}
        <LegalLinks />
      </div>
      <div className="signArt" aria-hidden="true" />
      <OverlayHost />
    </main>
  )
}

function Enter({ at, done }: { at: Entry; done: () => Promise<void> }) {
  const [email, setEmail] = useState(''), [code, setCode] = useState(''), [sent, setSent] = useState(false), a = useAttempt()
  const go = () => {
    if (sent) return void a.run(async () => { await api.verify(email, code.replace(/\D/g, '')); await done() })
    const bad = addressError(email)
    if (bad) return a.fail(bad)
    void a.run(async () => { await api.start(email); setSent(true) })
  }
  return <>
    <div><h1>{sent ? 'שלחנו לך קוד' : 'כניסה'}</h1><p>{sent ? <>הקוד נשלח אל <bdi dir="ltr">{email}</bdi>, ותקף לעשר דקות.</> : at.signup ? 'בלי סיסמה לזכור. גם עסק חדש פותחים כאן, באותה דרך.' : 'בלי סיסמה לזכור.'}</p></div>
    {!sent && at.google && <GoogleButton client={at.google} nonce={at.nonce!} tap done={() => void done()} fail={a.fail} />}
    <form onSubmit={(e) => { e.preventDefault(); if (!a.busy) go() }}>
      {sent
        ? <Field key="c" label="קוד בן 8 ספרות" error={a.error}>{(id, d) => <input id={id} autoFocus className="codeInput" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={9} value={code} aria-invalid={!!a.error} aria-describedby={d} onChange={(e) => { setCode(e.target.value); a.clear() }} />}</Field>
        : <Field key="e" label="כתובת מייל" error={a.error}>{(id, d) => <input id={id} autoFocus dir="ltr" type="text" inputMode="email" autoComplete="email" value={email} aria-invalid={!!a.error} aria-describedby={d} onChange={(e) => { setEmail(e.target.value); a.clear() }} />}</Field>}
      <Button type="submit" cls="dark wide1" disabled={a.busy}>{sent ? 'כניסה' : 'שליחת קוד למייל'}</Button>
      {sent && <Button cls="link start" onClick={() => { setSent(false); setCode(''); a.clear() }}>כתובת אחרת</Button>}
    </form>
  </>
}
