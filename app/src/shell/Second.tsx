/** The second step: proving it at sign-in and before something sensitive, and choosing a way for the first time. */
import { useEffect, useState } from 'react'
import { renderSVG } from 'uqr'
import { api, connected, proof, type Ways } from '../data/api'
import { Button, closeDialog, copyString, Field, IconButton, openDialog, toast } from '../ui'

export function useAttempt() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>()
  return { busy, error, clear: () => setError(undefined), fail: setError, run: async (f: () => Promise<unknown>) => { setBusy(true); setError(undefined); try { await f(); setBusy(false); return true } catch (e) { setError((e as Error).message); setBusy(false); return false } } }
}
/** Passkeys need a browser that has them and a real address: https, or this very computer. */
export const passkeys = () => typeof PublicKeyCredential === 'function' && isSecureContext
const Code = ({ value, onChange, error, label = 'קוד בן 6 ספרות', long }: { value: string; onChange: (v: string) => void; error?: string; label?: string; long?: boolean }) => (
  <Field label={label} error={error}>{(id, d) => <input id={id} key={String(long)} autoFocus data-autofocus="" className="codeInput" dir="ltr" inputMode={long ? 'text' : 'numeric'} autoComplete={long ? 'off' : 'one-time-code'} spellCheck={false} maxLength={long ? 12 : 7} value={value} aria-invalid={!!error} aria-describedby={d} onChange={(e) => onChange(e.target.value)} />}</Field>
)

/** Asks for one of the ways this person has. */
export function Prove({ ways, done }: { ways: Ways; done: () => void }) {
  const key = ways.passkey && passkeys(), [how, setHow] = useState<'key' | 'app' | 'paper'>(key ? 'key' : ways.app ? 'app' : 'paper'), [code, setCode] = useState(''), a = useAttempt()
  const go = async () => { if (await a.run(() => (how === 'key' ? api.second.passkey() : api.second.code(code)))) done(); else setCode('') }
  const turn = (to: typeof how) => { setHow(to); setCode(''); a.clear() }
  return (
    <form className="proof" onSubmit={(e) => { e.preventDefault(); if (!a.busy) void go() }}>
      {how === 'key' ? <>{a.error && <p className="error" role="alert">{a.error}</p>}</> : <Code long={how === 'paper'} label={how === 'paper' ? 'אחד מקודי השחזור ששמרת' : undefined} value={code} error={a.error} onChange={(v) => { setCode(v); a.clear() }} />}
      <Button type="submit" cls="dark wide1" icon={how === 'key' ? 'key' : undefined} disabled={a.busy || (how !== 'key' && !code.trim())} data-autofocus={how === 'key' ? '' : undefined}>{how === 'key' ? (a.busy ? 'ממתינים לאישור…' : 'אישור עם מפתח גישה') : 'אישור'}</Button>
      <div className="otherWays">
        {how !== 'key' && key && <Button cls="link" onClick={() => turn('key')}>מפתח גישה</Button>}
        {how !== 'app' && ways.app && <Button cls="link" onClick={() => turn('app')}>קוד מהאפליקציה</Button>}
        {how !== 'paper' && <Button cls="link" onClick={() => turn('paper')}>קוד שחזור</Button>}
      </div>
    </form>
  )
}

/** Once more, before something sensitive. What was asked for goes on by itself afterwards. */
if (connected) proof.ask = async () => {
  const x = await api.account(), ways = { app: x.app, passkey: x.passkeys.length > 0 }
  return new Promise<boolean>((done) => {
    let ok = false
    openDialog({ title: 'רק לוודא שזה אצלך', body: <><p>הפעולה הזאת נוגעת לאבטחה, ולכן מאמתים שוב.</p><Prove ways={ways} done={() => { ok = true; closeDialog() }} /></>, gone: () => done(ok) })
  })
}

export const QR = ({ text }: { text: string }) => <div className="qr" role="img" aria-label="קוד לסריקה באפליקציית האימות" dangerouslySetInnerHTML={{ __html: renderSVG(text, { border: 0 }) }} />
/** Setting up an authenticator app: scan, then type the code it shows. */
type Box = { key: string; uri: string }
export function AddApp({ done, from }: { done: (codes?: string[]) => void; from?: Box }) {
  const [box, setBox] = useState(from), [code, setCode] = useState(''), a = useAttempt()
  useEffect(() => { if (from) return; if (connected) void a.run(async () => setBox(await api.second.startApp())); else setBox({ key: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/Laiby:demo?secret=JBSWY3DPEHPK3PXP&issuer=Laiby' }) }, []) // eslint-disable-line
  const go = async () => { if (!connected) return done(); let codes: string[] | undefined; if (await a.run(async () => { codes = (await api.second.addApp(code)).codes })) done(codes) }
  if (!box) return <p role={a.error ? 'alert' : 'status'} className={a.error ? 'error' : 'quiet'}>{a.error ?? 'מכינים קוד…'}</p>
  return (
    <form className="proof" onSubmit={(e) => { e.preventDefault(); if (!a.busy) void go() }}>
      <div className="scan"><QR text={box.uri} /><div><p>סורקים עם אפליקציית אימות, למשל Google Authenticator או Aegis.</p><small>אפשר גם להקליד:</small><div className="secretKey"><bdi dir="ltr">{box.key.match(/.{1,4}/g)!.join(' ')}</bdi><IconButton icon="copy" label="העתקת המפתח" onClick={() => void copyString(box.key)} /></div></div></div>
      <Code label="הקוד שמופיע באפליקציה" value={code} error={a.error} onChange={(v) => { setCode(v); a.clear() }} />
      <Button type="submit" cls="dark wide1" disabled={a.busy || code.replace(/\D/g, '').length < 6}>אישור</Button>
    </form>
  )
}
/** Shown one time. Whoever loses the device comes back with one of these. */
export function RecoveryCodes({ codes, done, action = 'שמרתי, אפשר להמשיך' }: { codes: string[]; done: () => void; action?: string }) {
  const text = codes.join('\n'), file = () => { const a = document.createElement('a'), url = URL.createObjectURL(new Blob([`קודי שחזור ל־Laiby\nכל קוד טוב לכניסה אחת.\n\n${text}\n`], { type: 'text/plain' })); a.href = url; a.download = 'laiby-codes.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000) }
  return <div className="proof">
    <p>אם המכשיר יאבד, קוד כזה יחזיר אותך פנימה. כל קוד טוב לפעם אחת, והם לא יוצגו שוב.</p>
    <ul className="codes" dir="ltr">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
    <div className="row"><Button cls="line" icon="copy" onClick={() => void copyString(text)}>העתקה</Button><Button cls="line" icon="import" onClick={file}>הורדה</Button></div>
    <Button cls="dark wide1" onClick={done}>{action}</Button>
  </div>
}
/** The first second step, for whoever the business asks one of. */
export function Setup({ done }: { done: () => void }) {
  const [app, setApp] = useState(!passkeys()), [codes, setCodes] = useState<string[]>(), a = useAttempt()
  const have = (c?: string[]) => (c ? setCodes(c) : done())
  if (codes) return <RecoveryCodes codes={codes} done={done} />
  if (app) return <><AddApp done={have} />{passkeys() && <Button cls="link start" onClick={() => setApp(false)}>דרך אחרת</Button>}</>
  return <div className="proof">
    {a.error && <p className="error" role="alert">{a.error}</p>}
    <div className="pickWay">
      <button type="button" disabled={a.busy} onClick={() => void a.run(async () => have((await api.second.addPasskey()).codes))}><b>המחשב הזה</b><small>טביעת אצבע, פנים או הקוד של המחשב. בלי טלפון.</small></button>
      <button type="button" disabled={a.busy} onClick={() => setApp(true)}><b>אפליקציית אימות</b><small>קוד בן 6 ספרות מהטלפון או מתוכנה במחשב.</small></button>
    </div>
  </div>
}
export const addWay = (what: 'app' | 'passkey', after: () => void) => {
  const finish = (codes?: string[]) => { after(); if (codes) openDialog({ title: 'קודי השחזור שלך', body: <RecoveryCodes codes={codes} done={closeDialog} /> }); else { closeDialog(); toast('דרך האימות נוספה') } }
  const open = (from?: Box) => openDialog({ title: 'אפליקציית אימות', body: <AddApp done={finish} from={from} /> })
  // The key comes first: getting it may ask who this is, in a dialog of its own.
  if (what === 'app') return connected ? void api.second.startApp().then(open, (e: Error) => toast(e.message)) : open()
  if (!connected) return toast('זו הדגמה, ולכן לא נשמר מפתח')
  void api.second.addPasskey().then((r) => finish(r.codes), (e: Error) => toast(e.message))
}
