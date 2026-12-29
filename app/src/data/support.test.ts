import { describe, expect, it } from 'vitest'
import { topicOf } from './ask'
import { add, drop, idsOf, waitsFor, withVideo, type Box } from './attach'
import { loomLink, pieces } from './tickets'
import { SUPPORT_MAX, supportError, write, type Draft } from './support'

describe('a message to support', () => {
  it('a second try keeps the id; new words get a new one', () => {
    let n = 0; const d: Draft = { id: '', text: '' }, id = () => 'm' + ++n
    write(d, 'שלום', id); expect(d.id).toBe('m1'); write(d, 'שלום ', id); expect(d.id).toBe('m1'); write(d, 'שלום רב', id); expect(d.id).toBe('m2')
  })
  it('refuses an empty and a too long message', () => { expect(supportError('  ')).toBeTruthy(); expect(supportError('א'.repeat(SUPPORT_MAX + 1))).toBeTruthy(); expect(supportError('א'.repeat(SUPPORT_MAX))).toBeUndefined() })
  it('Laiby knows when a person wants a person', () => { for (const t of ['איך פונים לתמיכה?', 'אני רוצה לדבר עם נציג', 'יש תקלה באתר']) expect(topicOf(t)).toBe('support'); expect(topicOf('כתבי מייל על תמיכה בקהילה')).toBeUndefined() })
})

describe('what goes along with a message', () => {
  const LINK = 'https://www.loom.com/share/0123456789abcdef0123456789abcdef'
  it('knows a Loom video, and nothing that only looks like one', () => {
    expect(loomLink(` ${LINK}?sid=1 `)).toBe(LINK + '?sid=1'); expect(loomLink(LINK.slice(8))).toBe(LINK)
    for (const x of ['https://loom.com.evil.example/share/0123456789abcdef0123456789abcdef', 'javascript:void(1)', 'https://www.loom.com/', 'https://evil.example/www.loom.com/share/0123456789abcdef0123456789abcdef']) expect(loomLink(x)).toBeUndefined()
  })
  it('finds links in words without the end of the sentence', () => { expect(pieces('ראו https://a.example/x. תודה')).toEqual([{ text: 'ראו ' }, { text: 'https://a.example/x', url: 'https://a.example/x' }, { text: '.' }, { text: ' תודה' }]); expect(pieces('javascript:void(1)')).toEqual([{ text: 'javascript:void(1)' }]) })
  it('waits for a file that is still going up, and says why one did not', async () => {
    const b: Box = { files: [] }; let done!: (r: { id: string }) => void
    add(b, [{ name: 'a.png', size: 5 }], 'ask', () => new Promise((r) => { done = r })); expect(waitsFor(b)).toMatch(/עולים/); done({ id: 'f1' }); await Promise.resolve(); expect(waitsFor(b)).toBeUndefined(); expect(idsOf(b)).toEqual(['f1'])
    add(b, [{ name: 'a.exe', size: 5 }], 'ask', async () => ({ id: 'x' })); expect(waitsFor(b)).toMatch(/לא צורף/); drop(b, b.files[1].key); b.video = 'abc'; expect(waitsFor(b)).toMatch(/Loom/); b.video = LINK; expect(waitsFor(b)).toBeUndefined(); expect(withVideo('א', b)).toBe(`א\n\nסרטון: ${LINK}`)
  })
  it('an answer carries only what a mail can', async () => { const b: Box = { files: [] }, up = async () => ({ id: 'f' }); add(b, [{ name: 'a.mp4', size: 5 }, { name: 'a.pdf', size: 6e6 }, { name: 'b.pdf', size: 3e6 }], 'answer', up); expect(b.files.map((f) => !!f.error)).toEqual([true, false, true]) })
})
