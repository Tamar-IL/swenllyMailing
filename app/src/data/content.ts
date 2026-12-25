/** Where a campaign's content lives: the workspace conversation while it is editable, a frozen copy once sent. */
import { initBlocks, makeDoc, type Block, type Doc } from '../workspace/model'
import { emit, save, ws } from '../workspace/store'
import type { Campaign } from './types'

export const docOf = (c: Campaign): Doc | undefined => (c.docId == null ? undefined : ws.data.find((d) => d.id === c.docId))
export function contentOf(c: Campaign): Block[] {
  if (c.content) return c.content
  const d = docOf(c)
  return d ? d.blocks ?? initBlocks(undefined, d.versions.at(-1)!) : []
}
export const subjectOf = (c: Campaign) => contentOf(c).find((b) => b.type === 'subject')?.text ?? ''
/** A copy becomes a new conversation, so it can be edited with Laiby like any other draft. */
export function copyToDraft(c: Campaign): Doc {
  const list = structuredClone(contentOf(c)), text = (t: Block['type']) => list.find((b) => b.type === t)?.text ?? ''
  const doc: Doc = { ...makeDoc([`${c.title} (עותק)`, `שכפול הדיוור ״${c.title}״`, text('subject'), text('cover'), text('text'), text('cta')], ws.seq++, 'היום'), pin: false, blocks: list }
  doc.msgs[1] = 'הכנתי עותק של הדיוור כטיוטה חדשה. הדיוור המקורי לא השתנה.'
  ws.data.unshift(doc); save(); emit()
  return doc
}
