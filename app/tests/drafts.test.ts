import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Doc } from '../src/workspace/model'

vi.hoisted(() => { const g = globalThis as Record<string, unknown>; g.location ??= { hash: '' }; g.matchMedia ??= () => ({ matches: true }); g.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }; g.document ??= { querySelector: () => null, addEventListener: () => {} } })
const { merge, trimmed } = await import('../src/data/drafts')
const { adopt, versionBlocks, ws } = await import('../src/workspace/store')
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
describe('versions made here since the two parted', () => {
  it('stay in the history, in their order', () => {
    const d: Doc = { id: 1, key: 'd1', rev: 5, day: '', title: 'ש', msgs: [], versions: [v('א'), v('ב'), v('ג')], designHistory: { 2: text('א'), 3: text('ב') }, notes: { 2: { title: 'קיצור', at: 1 } }, blocks: text('ג') }; ws.data = [d]; ws.current = d
    merge(d, { id: 'd1', title: 'ש', rev: 7, blocks: text('ת'), updated: '', history: { versions: [v('א'), v('ת')], designHistory: { 2: text('א') }, notes: {} } }, true, { mine: 'שלך', other: 'ש' })
    expect([1, 2, 3, 4].map((n) => versionBlocks(n).find((b) => b.type === 'text')!.text)).toEqual(['א', 'ת', 'ב', 'ג']); expect([d.versions.length, d.notes![3].title]).toEqual([4, 'קיצור'])
  })
})
describe('what this browser kept', () => {
  const doc = (id: number, key: string, more: Partial<Doc> = {}): Doc => ({ id, key, day: '', title: key, msgs: [], versions: [], ...more }), full = (id: number, key: string, t: string, more: Partial<Doc> = {}) => doc(id, key, { blocks: text(t), rev: 3, tab: 'x', ...more }), name = () => 'new'
  it('words that another page did not save win over a mere mark, in either order', () => {
    for (const list of [[doc(1, 'a', { partial: true }), full(1, 'a', 'שלי')], [full(1, 'a', 'שלי'), doc(1, 'a', { partial: true })]]) { const out = adopt(list, name); expect(out.length).toBe(1); expect([out[0].partial, out[0].blocks![1].text, out[0].tab]).toEqual([undefined, 'שלי', undefined]) }
  })
  it('two pages with different words of one draft leave two drafts, and the same words leave one', () => {
    const out = adopt([full(1, 'a', 'אחד'), full(1, 'a', 'שני'), full(1, 'a', 'אחד')], name); expect(out.map((d) => [d.id, d.key, d.rev, d.blocks![1].text])).toEqual([[1, 'a', 3, 'אחד'], [2, 'new', undefined, 'שני']])
  })
  it('two new drafts that got the same number in two pages are both kept', () => { expect(adopt([full(4, 'a', 'א'), full(4, 'b', 'ב')], name).map((d) => [d.id, d.key])).toEqual([[4, 'a'], [5, 'b']]) })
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
