/** Where a campaign's content lives: the workspace conversation while it is editable, a frozen copy once scheduled or sent. */
import { initBlocks, makeDoc, type Block, type Doc } from '../workspace/model'
import { emit, save, ws } from '../workspace/store'
import { withExit } from './ops'
import type { Campaign } from './types'

export const docOf = (c: Campaign): Doc | undefined => (c.docId == null ? undefined : ws.data.find((d) => d.id === c.docId))
export function contentOf(c: Campaign): Block[] {
  return c.content ?? liveContent(c)
}
/** The conversation as it is now, which can be ahead of a scheduled mail. */
export function liveContent(c: Campaign): Block[] {
  const d = docOf(c)
  return d ? withExit(d.blocks ?? initBlocks(undefined, d.versions.at(-1)!)) : []
}
export const hasEdits = (c: Campaign) => c.status === 'scheduled' && !!c.content && !!docOf(c) && JSON.stringify(liveContent(c)) !== JSON.stringify(c.content)
export const subjectOf = (c: Campaign) => contentOf(c).find((b) => b.type === 'subject')?.text ?? ''
/** A copy becomes a new conversation, so it can be edited with Laiby like any other draft. */
export function copyToDraft(c: Campaign): Doc {
  const list = structuredClone(contentOf(c)), text = (t: Block['type']) => list.find((b) => b.type === t)?.text ?? ''
  const doc: Doc = { ...makeDoc([`${c.title} (עותק)`, `שכפול הדיוור ״${c.title}״`, text('subject'), text('cover'), text('text'), text('cta')], ws.seq++, 'היום'), pin: false, blocks: list }
  doc.msgs[1] = 'הכנתי עותק של הדיוור כטיוטה חדשה. הדיוור המקורי לא השתנה.'
  ws.data.unshift(doc); save(); emit()
  return doc
}
