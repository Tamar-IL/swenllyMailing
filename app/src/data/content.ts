/** Where a campaign's content lives: the workspace conversation while it is editable, a frozen copy once scheduled or sent. */
import { useEffect, useState } from 'react'
import { initBlocks, makeDoc, type Block, type Doc } from '../workspace/model'
import { emit, save, ws } from '../workspace/store'
import { api, connected } from './api'
import { subjectIn, withExit } from './campaign'
import { db } from './db'
import type { Campaign } from './types'
import { same } from './undo'

export const docOf = (c: Campaign): Doc | undefined => (c.docId == null ? undefined : ws.data.find((d) => d.id === c.docId))
/** The conversation as it is now, which can be ahead of a scheduled mail. */
export function liveContent(c: Campaign): Block[] {
  const d = docOf(c)
  return d ? withExit(d.blocks ?? initBlocks(undefined, d.versions.at(-1)!), db().studio.name) : []
}
/** Sent mail never changes, so what was read once is kept. */
const read = new Map<string, Block[]>(), past = (c: Campaign) => c.status === 'sent' || c.status === 'sending'
export const contentOf = (c: Campaign): Block[] => (c.status === 'draft' && docOf(c) ? liveContent(c) : c.content ?? read.get(c.id) ?? (past(c) ? [] : liveContent(c)))
export async function wholeContent(c: Campaign): Promise<Block[]> {
  if (connected && past(c) && !c.content && !read.has(c.id)) read.set(c.id, await api.content(c.id))
  return contentOf(c)
}
/** Content for the screen, read from the server when needed. */
export function useContent(c: Campaign): { list: Block[]; state: 'ready' | 'loading' | 'error'; retry: () => void } {
  const missing = connected && past(c) && !c.content && !read.has(c.id), [failed, setFailed] = useState(false), [, seen] = useState(0)
  useEffect(() => { if (!missing || failed) return; let on = true; wholeContent(c).then(() => on && seen((n) => n + 1), () => on && setFailed(true)); return () => { on = false } }, [missing, failed, c.id])
  return { list: contentOf(c), state: missing ? (failed ? 'error' : 'loading') : 'ready', retry: () => setFailed(false) }
}
export const hasEdits = (c: Campaign) => c.status === 'scheduled' && !!c.content && !!docOf(c) && !same(liveContent(c), c.content)
export const subjectOf = (c: Campaign) => (past(c) && c.subject) || subjectIn(contentOf(c)) || (docOf(c) ? '' : c.subject ?? '')

function toDoc(title: string, asked: string, answer: string, content: Block[], claim?: (docId: number) => void): Doc {
  const list = structuredClone(content), text = (t: Block['type']) => list.find((b) => b.type === t)?.text ?? ''
  const doc: Doc = { ...makeDoc([title, asked, text('subject'), text('cover'), text('text'), text('cta')], ws.seq++, 'היום'), pin: false, blocks: list }
  doc.msgs[1] = answer
  ws.data.unshift(doc); save(); claim?.(doc.id); emit() // claimed first: the list redraws inside emit, and would take it for a new draft
  return doc
}
/** A copy becomes a new conversation, so it can be edited with Laiby like any other draft. */
export const copyToDraft = (c: Campaign, content = contentOf(c)): Doc => toDoc(`${c.title} (עותק)`, `שכפול הדיוור ״${c.title}״`, 'הכנתי עותק של הדיוור כטיוטה חדשה. הדיוור המקורי לא השתנה.', content)
/** A mail that was written in another browser gets a conversation here, so it can be edited. */
export const reopen = (c: Campaign, claim: (docId: number) => void): Doc => toDoc(c.title, `עריכת הדיוור ״${c.title}״`, 'הבאתי את הדיוור לכאן. אפשר להמשיך לערוך אותו.', contentOf(c), claim)

const DATA = /data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+/gi
const heavy = (list: Block[]) => list.some((b) => b.src?.startsWith('data:') || (b.type === 'html' && /data:image\//i.test(b.text)))
/** Mail cannot carry pictures inside it, so with a server they are made lighter and stored there. The conversation then points to the stored picture too.
    Without pictures `then` runs at once. */
export function withPictures(content: Block[], c: Campaign | undefined, then: (content: Block[]) => void, failed: (why: string) => void) {
  if (!connected || !heavy(content)) return then(content)
  const done = new Map<string, Promise<string>>(), host = (src: string) => { let p = done.get(src); if (!p) done.set(src, p = lighter(src).then(api.picture)); return p }
  const move = async (list: Block[]) => { for (const b of list) { if (b.src?.startsWith('data:')) b.src = await host(b.src); if (b.type === 'html') for (const src of new Set(b.text.match(DATA) ?? [])) { const to = await host(src); b.text = b.text.split(src).join(to) } } }
  const copy = structuredClone(content), doc = c && docOf(c)
  void move(copy).then(async () => { if (doc?.blocks) { await move(doc.blocks); save(); emit() } }).then(() => then(copy), (e: Error) => failed(e.message || 'התמונה לא הועלתה. אפשר לנסות שוב'))
}
const WIDTH = 1200
async function lighter(src: string): Promise<Blob> {
  const img = new Image(); img.src = src; await img.decode()
  const k = Math.min(1, WIDTH / img.naturalWidth), box = document.createElement('canvas'), pen = box.getContext('2d')!
  box.width = Math.max(1, Math.round(img.naturalWidth * k)); box.height = Math.max(1, Math.round(img.naturalHeight * k))
  pen.drawImage(img, 0, 0, box.width, box.height)
  const data = pen.getImageData(0, 0, box.width, box.height).data
  let clear = false
  for (let i = 3; i < data.length && !clear; i += 4) clear = data[i] < 250
  const blob = await new Promise<Blob | null>((ok) => box.toBlob(ok, clear ? 'image/png' : 'image/jpeg', .84))
  if (!blob || blob.size > 2_000_000) throw new Error('התמונה כבדה מדי. אפשר לבחור תמונה קטנה יותר')
  return blob
}
