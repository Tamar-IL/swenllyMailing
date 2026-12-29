/** Mail cannot carry pictures inside it, so with a server they are made lighter and stored there. */
import type { Block } from '../workspace/block'
import { api } from './api'

const DATA = /data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+/gi
export const holdsPictures = (list: Block[]) => list.some((b) => b.src?.startsWith('data:') || (b.type === 'html' && /data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(b.text)))
/** A picture goes up once, also when it stands in many versions of one mail. */
const done = new Map<string, Promise<string>>()
const host = (src: string) => { let p = done.get(src); if (!p) { p = lighter(src).then(api.picture); done.set(src, p); p.catch(() => done.delete(src)) } return p }
/** Puts stored pictures in place of the ones written into the blocks. */
export async function hosted(list: Block[]) {
  for (const b of list) {
    const src = b.src; if (src?.startsWith('data:')) { const to = await host(src); if (b.src === src) b.src = to }
    if (b.type === 'html') for (const src of new Set(b.text.match(DATA) ?? [])) { const to = await host(src); b.text = b.text.split(src).join(to) }
  }
}
/** As small as it can be without looking worse. One that is still heavy is made smaller. */
export async function lighter(src: string, widths = [1200, 900, 600], max = 2_000_000): Promise<Blob> {
  const img = new Image(); img.src = src; await img.decode().catch(() => { throw new Error('התמונה לא נקראת. אפשר לבחור תמונה אחרת') })
  for (const width of widths) {
    const k = Math.min(1, width / img.naturalWidth), box = document.createElement('canvas'), pen = box.getContext('2d')!
    box.width = Math.max(1, Math.round(img.naturalWidth * k)); box.height = Math.max(1, Math.round(img.naturalHeight * k))
    pen.drawImage(img, 0, 0, box.width, box.height)
    const data = pen.getImageData(0, 0, box.width, box.height).data
    let clear = false
    for (let i = 3; i < data.length && !clear; i += 4) clear = data[i] < 250
    const blob = await new Promise<Blob | null>((ok) => box.toBlob(ok, clear ? 'image/png' : 'image/jpeg', .84))
    if (blob && blob.size <= max) return blob
  }
  throw new Error('התמונה כבדה מדי. אפשר לבחור תמונה קטנה יותר')
}

/** A small square for the picture of a person. Drawing it again also leaves out whatever the camera wrote into the file, like the place. */
export async function square(file: Blob, side = 256): Promise<Blob> {
  const bad = () => new Error('התמונה לא נקראת. אפשר לבחור תמונה אחרת'), src = URL.createObjectURL(file), img = new Image()
  if (file.size > 30 * 2 ** 20) throw new Error('הקובץ גדול מדי. אפשר לבחור תמונה קטנה יותר')
  try {
    img.src = src; await img.decode().catch(() => { throw bad() })
    const w = img.naturalWidth, h = img.naturalHeight, cut = Math.min(w, h), to = Math.min(side, cut), box = document.createElement('canvas'), pen = box.getContext('2d')!
    if (!to) throw bad()
    box.width = box.height = to; pen.fillStyle = 'white'; pen.fillRect(0, 0, to, to); pen.imageSmoothingQuality = 'high'
    pen.drawImage(img, (w - cut) / 2, (h - cut) * .3, cut, cut, 0, 0, to, to) // in a tall picture the face is above the middle
    const blob = await new Promise<Blob | null>((ok) => box.toBlob(ok, 'image/jpeg', .86)); if (!blob) throw bad()
    return blob
  } finally { URL.revokeObjectURL(src) }
}
export const asText = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => no(r.error); r.readAsDataURL(b) })
