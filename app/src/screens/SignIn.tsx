/** Sign-in with a code sent by mail: no password to remember, and it works on an email-only connection. */
import { useState } from 'react'
import { api } from '../data/api'
import { addressError } from '../data/email'
import { load, useData } from '../data/db'
import { Button, Field, Logo } from '../ui'

export function SignIn() {
  const { status } = useData(), [email, setEmail] = useState(''), [code, setCode] = useState(''), [sent, setSent] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string>()
  if (status !== 'signedOut') return <main className="signIn" aria-busy="true" />
  const attempt = async (f: () => Promise<unknown>) => { setBusy(true); setError(undefined); try { await f() } catch (e) { setError((e as Error).message) } setBusy(false) }
  const go = () => {
    if (sent) return void attempt(async () => { await api.verify(email, code.replace(/\D/g, '')); await load() })
    const bad = addressError(email)
    if (bad) return setError(bad)
    void attempt(async () => { await api.start(email); setSent(true) })
  }
  return (
    <main className="signIn">
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) go() }}>
        <Logo />
        <div><h1>{sent ? 'שלחנו לך קוד' : 'כניסה'}</h1><p>{sent ? <>הקוד נשלח אל <bdi dir="ltr">{email}</bdi>, ותקף לעשר דקות.</> : 'נשלח קוד כניסה למייל. אין צורך בסיסמה.'}</p></div>
        {sent
          ? <Field key="c" label="קוד בן 8 ספרות" error={error}>{(id, d) => <input id={id} autoFocus className="codeInput" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={9} value={code} aria-invalid={!!error} aria-describedby={d} onChange={(e) => { setCode(e.target.value); setError(undefined) }} />}</Field>
          : <Field key="e" label="כתובת מייל" error={error}>{(id, d) => <input id={id} autoFocus dir="ltr" type="text" inputMode="email" autoComplete="email" value={email} aria-invalid={!!error} aria-describedby={d} onChange={(e) => { setEmail(e.target.value); setError(undefined) }} />}</Field>}
        <div className="row"><Button type="submit" cls="dark" disabled={busy}>{sent ? 'כניסה' : 'שליחת קוד'}</Button>{sent && <Button onClick={() => { setSent(false); setCode(''); setError(undefined) }}>כתובת אחרת</Button>}</div>
      </form>
      <div className="signArt" aria-hidden="true" />
    </main>
  )
}
