/** Where a campaign's content lives: the workspace conversation while it is editable, a frozen copy once scheduled or sent. */
import { useEffect, useState } from 'react'
import { initBlocks, makeDoc, type Block, type Doc } from '../workspace/model'
import { emit, save, ws } from '../workspace/store'
import { api, connected } from './api'
import { settled, turnOf } from './drafts'
import { hosted } from './pictures'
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

/** Before a mail is approved: with a server its pictures are stored there and the draft is saved, so what goes out is what everyone sees. `then` gets the content and the save it belongs to.
    Without a server, or with nothing to wait for, `then` runs at once. */
/** Someone may save the same draft while the dialog that sends it is open. What is approved is what was looked at, so the button waits until the new words were seen. */
export function useLooked(c?: Campaign) {
  const turn = turnOf(c && docOf(c)), [seen, set] = useState(turn)
  return { turn: seen, changed: turn !== seen, look: () => set(turn) }
}
export function withPictures(content: Block[], c: Campaign | undefined, then: (content: Block[], rev?: number) => void, failed: (why: string) => void, turn = turnOf(c && docOf(c))) {
  if (!connected) return then(content)
  const doc = c && docOf(c), oops = (e: Error) => failed(e.message || 'התמונה לא הועלתה. אפשר לנסות שוב')
  if (!doc) { const copy = structuredClone(content); return void hosted(copy).then(() => then(copy, c?.stored ? c.rev : undefined), oops) }
  void settled(doc).then(async (bad) => {
    if (bad) return failed(bad)
    if (turnOf(doc) !== turn) return failed('הטיוטה השתנתה בינתיים. כדאי לעבור עליה שוב')
    const copy = liveContent(c); await hosted(copy); then(copy, doc.rev)
  }).catch(oops)
}
