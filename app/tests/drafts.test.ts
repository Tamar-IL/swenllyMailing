import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Doc } from '../src/workspace/model'

vi.hoisted(() => { const g = globalThis as Record<string, unknown>; g.location ??= { hash: '' }; g.matchMedia ??= () => ({ matches: true }); g.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }; g.document ??= { querySelector: () => null, addEventListener: () => {} } })
const { merge, trimmed } = await import('../src/data/drafts')
const { versionBlocks, ws } = await import('../src/workspace/store')
const text = (t: string) => [{ type: 'subject' as const, text: 'נושא', slot: 0 }, { type: 'text' as const, text: t, slot: 2 }]
const v = (t: string) => ['נושא', '', t, '']

describe('two people in one draft', () => {
  let d: Doc
  const kept = () => ({ id: 'd1', title: 'השם של אסתר', rev: 7, blocks: text('של אסתר'), updated: '', edited: { at: '', by: 'u2' }, history: { versions: [v('א'), v('של אסתר')], designHistory: { 2: text('א') }, notes: {} } })
  beforeEach(() => { d = { id: 1, key: 'd1', rev: 5, day: 'היום', title: 'השם שלי', msgs: [], versions: [v('א')], blocks: text('שלי') }; ws.data = [d]; ws.current = d })
  const at = (n: number) => versionBlocks(n).find((b) => b.type === 'text')!.text
  it('going on with mine keeps theirs as the version before', () => {
    merge(d, kept(), true, { mine: 'שלך', other: 'של אסתר' })
    expect([d.title, d.rev, d.blocks![1].text, d.versions.length]).toEqual(['השם שלי', 7, 'שלי', 3]); expect([at(1), at(2), at(3)]).toEqual(['א', 'של אסתר', 'שלי'])
  })
  it('going on with theirs keeps mine as a version', () => {
    merge(d, kept(), false, { mine: 'שלך', other: 'של אסתר' })
    expect([d.title, d.blocks![1].text, d.versions.length]).toEqual(['השם של אסתר', 'של אסתר', 4]); expect([at(1), at(2), at(3), at(4)]).toEqual(['א', 'של אסתר', 'שלי', 'של אסתר'])
  })
  it('what the other person had before they began to edit stays too', () => {
    const k = kept(); merge(d, { ...k, history: { versions: [v('א')], designHistory: {} as never, notes: {}, pending: text('לפני העריכה') } as never }, true, { mine: 'שלך', other: 'ש' })
    expect(d.pending).toBeUndefined(); expect([at(1), at(2), at(3)]).toEqual(['לפני העריכה', 'של אסתר', 'שלי'])
  })
})
describe('many versions', () => {
  it('the oldest make room, and each one that stays still shows its own words', () => {
    const n = 40, all: Doc = { id: 1, day: '', title: '', msgs: [], versions: Array.from({ length: n }, (_, i) => v('v' + (i + 1))), designHistory: Object.fromEntries(Array.from({ length: n - 1 }, (_, i) => [i + 2, text('v' + (i + 1) + ' ' + 'א'.repeat(500))])), notes: Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, { title: 'n' + (i + 1), at: 1 }])), blocks: text('v' + n) }
    const cut = trimmed(all, 25_000), left = cut.versions.length; expect(left).toBeLessThan(n); expect(left).toBeGreaterThan(5)
    Object.assign(all, cut); ws.current = all
    for (let i = 1; i <= left; i++) { const was = n - left + i; expect(versionBlocks(i).find((b) => b.type === 'text')!.text.split(' ')[0]).toBe('v' + was); expect(all.notes![i].title).toBe('n' + was) }
    expect(trimmed(all, 1e9).versions).toBe(all.versions)
  })
})
