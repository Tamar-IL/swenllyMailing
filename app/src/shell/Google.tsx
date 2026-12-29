/** "Sign in with Google" and One Tap. Where a filter blocks Google nothing appears, and the mailed code is still there. */
import { useEffect, useRef, useState } from 'react'
import { api } from '../data/api'

type Gsi = { initialize(o: object): void; renderButton(el: HTMLElement, o: object): void; prompt(): void; cancel(): void }
const gsi = () => (window as { google?: { accounts?: { id?: Gsi } } }).google?.accounts?.id
let script: Promise<Gsi | undefined> | undefined
const load = () => (script ??= new Promise((ok) => {
  const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true
  s.onload = () => ok(gsi()); s.onerror = () => { s.remove(); script = undefined; ok(undefined) }
  document.head.append(s)
}))
/** `tap` also offers the small One Tap window. It never signs anyone in by itself. */
export function GoogleButton({ client, nonce, link, tap, done, fail }: { client: string; nonce: string; link?: boolean; tap?: boolean; done: () => void; fail: (why: string) => void }) {
  const box = useRef<HTMLDivElement>(null), [there, setThere] = useState(false), after = useRef({ done, fail }); after.current = { done, fail }
  useEffect(() => {
    let off = false, id: Gsi | undefined
    void load().then((g) => {
      if (off || !g || !box.current) return
      id = g
      g.initialize({ client_id: client, nonce, auto_select: false, itp_support: true, use_fedcm_for_prompt: true, use_fedcm_for_button: true, context: 'signin', callback: (r: { credential?: string }) => { if (r.credential) api.google(r.credential, link).then(() => after.current.done(), (e: Error) => after.current.fail(e.message)) } })
      g.renderButton(box.current, { type: 'standard', theme: 'outline', size: 'large', shape: 'rectangular', text: 'continue_with', logo_alignment: 'center', locale: 'he', width: Math.min(400, box.current.parentElement!.clientWidth) })
      setThere(true); if (tap) g.prompt()
    })
    return () => { off = true; id?.cancel() }
  }, [client, nonce, link, tap])
  return <div className="googleWay" data-there={there || undefined}><div ref={box} />{there && !link && <span className="orLine">או</span>}</div>
}
