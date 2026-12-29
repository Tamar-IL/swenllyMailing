/** The picture of a person on the list, or their initials when there is none. */
import { useRef, useState } from 'react'
import { api, connected } from '../data/api'
import { act } from '../data/db'
import * as ops from '../data/ops'
import { asText, square } from '../data/pictures'
import type { Subscriber } from '../data/types'
import { Icon, openMenu, toast } from '../ui'

export function Face({ s }: { s: Subscriber }) {
  const [bad, setBad] = useState<string>(), src = s.face && s.face !== bad ? (s.face.startsWith('data:') ? s.face : api.faceUrl(s.face)) : undefined
  return <span className="avatar" aria-hidden="true">{src ? <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBad(s.face)} /> : s.name ? ops.initials(s.name) : s.email[0].toUpperCase()}</span>
}

/** In the side panel the picture is also the button that changes it. */
export function FaceEdit({ s }: { s: Subscriber }) {
  const input = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false), choose = () => input.current!.click(), what = s.face ? 'עריכת התמונה' : 'הוספת תמונה'
  const take = async (f?: File) => {
    if (!f || busy) return
    setBusy(true)
    try { const small = await square(f), face = connected ? await api.face(s.id, small) : await asText(small), bad = act({ do: 'face', id: s.id, face }, 'התמונה נשמרה', true); if (bad) toast(bad) } catch (e) { toast((e as Error).message) } finally { setBusy(false) }
  }
  const menu = (el: HTMLElement) => openMenu(el, [{ icon: 'image', label: 'החלפת התמונה', run: choose }, { icon: 'trash', label: 'הסרת התמונה', danger: true, run: () => { act({ do: 'face', id: s.id, face: '' }, 'התמונה הוסרה', true) } }])
  return (
    <span className="faceEdit">
      <button type="button" aria-label={what} data-tip={what} aria-busy={busy} disabled={busy} aria-haspopup={s.face ? 'menu' : undefined} onClick={(e) => (s.face ? menu(e.currentTarget) : choose())}><Face s={s} /><i aria-hidden="true"><Icon name="image" /></i></button>
      <input ref={input} type="file" hidden accept="image/*" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void take(f) }} />
    </span>
  )
}
