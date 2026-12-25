import { describe, expect, it } from 'vitest'
import { addressError, distance, suggestion } from '../src/data/email'
import { assign, guess, importBatch, leftoverCsv, review, tally } from '../src/data/importer'
import * as ops from '../src/data/ops'
import { decode, parsePaste, parseText, readFile } from '../src/data/parse'
import { COUNTS, seed } from '../src/data/seed'

const NOW = new Date('2026-12-23T10:00:00').getTime(), db = seed(NOW)

describe('addresses', () => {
  it('accepts normal addresses and explains bad ones', () => {
    for (const ok of ['a@example.com', 'a.b+c@mail.example.co.il', ' <A@Example.com> ', '\u200ea@example.com']) expect(addressError(ok)).toBeUndefined()
    for (const bad of ['', 'a', 'a@b', 'a@@example.com', 'a b@example.com', 'שרה@example.com', '.a@example.com', 'a@-x.com', 'a@example.c']) expect(addressError(bad), bad).toBeTruthy()
  })
  it('suggests only near misses', () => {
    expect(suggestion('dana@example.con')).toBe('dana@example.com')
    expect(suggestion('dana@gmial.com')).toBe('dana@gmail.com')
    expect(suggestion('dana@example.com')).toBeUndefined()
    expect(suggestion('dana@studio-egoz.co.il')).toBeUndefined()
    expect(distance('gmial', 'gmail')).toBe(1)
  })
})

describe('seed', () => {
  it('is deterministic, unique and on reserved domains', () => {
    expect(seed(NOW)).toEqual(db)
    expect(new Set(db.subscribers.map((s) => s.email)).size).toBe(db.subscribers.length)
    for (const [k, n] of Object.entries(COUNTS)) expect(db.subscribers.filter((s) => s.status === k)).toHaveLength(n)
    for (const s of db.subscribers) expect(s.email).toMatch(/@(example\.(com|org|net)|example\.con|exmaple\.con)$/)
    expect(db.subscribers.filter((s) => s.status === 'pending').every((s) => !s.consent.confirm)).toBe(true)
  })
  it('never schedules or sends on Friday or Saturday', () => { for (const c of db.campaigns) if (c.at) expect(new Date(c.at!).getDay()).toBeLessThan(5) })
})

describe('parsing', () => {
  it('reads quoted CSV, tabs and semicolons', () => {
    expect(parseText('\ufeffשם,מייל\r\n"כהן, שרה","a@example.com"\r\n"א ""ב""",b@example.com\n')).toEqual([['שם', 'מייל'], ['כהן, שרה', 'a@example.com'], ['א "ב"', 'b@example.com']])
    expect(parseText('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']])
    expect(parseText('"a\nb",c\n\n')).toEqual([['a\nb', 'c']])
  })
  it('falls back to windows-1255 for old Hebrew files', () => { expect(decode(new Uint8Array([0xf9, 0xec, 0xe5, 0xed]).buffer)).toBe('שלום') })
  it('reads pasted lists in the usual shapes', () => {
    expect(parsePaste('שרה לוי <a@example.com>, דוד <b@example.com>')).toEqual([['שרה לוי', 'a@example.com'], ['דוד', 'b@example.com']])
    expect(parsePaste('a@example.com, b@example.com; c@example.com')).toHaveLength(3)
    expect(parsePaste('a@example.com, שרה לוי')).toEqual([['שרה לוי', 'a@example.com']])
    expect(parsePaste('שרה לוי a@example.com')).toEqual([['שרה לוי', 'a@example.com']])
    expect(parsePaste('a@example.com b@example.com')).toEqual([['', 'a@example.com'], ['', 'b@example.com']])
  })
  it('rejects unsuitable files with a reason', async () => {
    const f = (name: string, body: BlobPart) => readFile(new File([body], name))
    await expect(f('a.csv', '')).rejects.toThrow('ריק')
    await expect(f('a.pdf', 'x')).rejects.toThrow('אינו נתמך')
    await expect(f('a.xls', 'x')).rejects.toThrow('ישן')
    await expect(f('a.xlsx', 'not a zip')).rejects.toThrow('פגום')
    await expect(f('a.csv', 'שם,טלפון\nא,1')).rejects.toThrow('לא נמצאו כתובות')
  })
  it('reads the first sheet of a compressed XLSX', async () => {
    const file = new File([await xlsx({
      'xl/sharedStrings.xml': '<sst><si><t>שם</t></si><si><t>מייל</t></si><si><r><t>שרה </t></r><r><t>&amp; בנימין</t></r></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"/><row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"/><c r="C3" t="inlineStr"><is><t>a@example.com</t></is></c></row></sheetData></worksheet>',
      'xl/worksheets/sheet2.xml': '<worksheet/>',
    })], 'list.xlsx')
    expect((await readFile(file)).rows).toEqual([['שם', '', 'מייל'], ['שרה & בנימין', '', 'a@example.com']])
  })
})

describe('import', () => {
  const active = db.subscribers.find((s) => s.status === 'active')!, removed = db.subscribers.find((s) => s.status === 'removed')!, blocked = db.subscribers.find((s) => s.status === 'blocked')!
  const sheet = [['שם פרטי', 'משפחה', 'דוא"ל'], ['שרה', 'לוי', 'New@example.com'], ['א', 'ב', active.email], ['ג', 'ד', removed.email], ['ה', 'ו', blocked.email], ['ז', 'ח', 'new@example.com'], ['ט', 'י', 'x@example,com']]
  const { header, roles } = guess(sheet)
  it('maps columns by content and title', () => {
    expect({ header, roles }).toEqual({ header: true, roles: ['first', 'last', 'email'] })
    expect(guess([['a@example.com', 'שרה לוי'], ['b@example.com', 'דוד']])).toEqual({ header: false, roles: ['email', 'name'] })
    expect(assign(['first', 'last', 'email'], 0, 'name')).toEqual(['name', 'skip', 'email'])
    expect(assign(['name', 'email'], 0, 'email')).toEqual(['email', 'skip'])
  })
  const rows = review(sheet, header, roles, {}, db)
  it('gives every row one verdict', () => {
    expect(rows.map((r) => r.verdict)).toEqual(['new', 'known', 'left', 'left', 'repeat', 'invalid'])
    expect(rows[5].hint).toBe('x@example.com')
    expect(review(sheet, header, roles, { 7: 'x@example.com' }, db)[5].verdict).toBe('new')
    expect(review(sheet, header, roles, { 7: null }, db)).toHaveLength(5)
    // Correcting an address to one that left the list must not bring that person back.
    expect(review(sheet, header, roles, { 7: removed.email }, db)[5].verdict).not.toBe('new')
  })
  it('imports as pending and never revives people who left', () => {
    const next = importBatch(db, rows, 'g1', 'טופס בכנס')
    expect(next.subscribers).toHaveLength(db.subscribers.length + 1)
    expect(next.subscribers[0]).toMatchObject({ email: 'new@example.com', status: 'pending', groups: ['g1'], name: 'שרה לוי', consent: { request: { text: 'טופס בכנס' } } })
    expect(next.subscribers.find((s) => s.id === active.id)!.groups).toContain('g1')
    expect(next.subscribers.find((s) => s.id === removed.id)).toEqual(removed)
    expect(ops.recipients(next, 'all')).toHaveLength(COUNTS.active)
    expect(tally(rows)).toEqual({ new: 1, known: 1, invalid: 1, repeat: 1, left: 2 })
  })
  it('neutralises spreadsheet formulas in the leftover file', () => { expect(leftoverCsv([{ line: 1, email: '=1+1', name: '', verdict: 'invalid', reason: 'x' }])).toContain(`"'=1+1"`) })
})

describe('rules', () => {
  it('sends only to confirmed subscribers', () => { expect(ops.recipients(db, 'g2').every((s) => s.status === 'active' && s.groups.includes('g2'))).toBe(true) })
  it('adds as pending and refuses known addresses', () => {
    const r = ops.addSubscriber(db, { email: 'Fresh@example.com', name: ' א ', groups: [] })
    expect('id' in r && r.db.subscribers[0]).toMatchObject({ email: 'fresh@example.com', status: 'pending', name: 'א' })
    for (const s of ['active', 'pending', 'removed', 'blocked']) expect(ops.addSubscriber(db, { email: db.subscribers.find((x) => x.status === s)!.email, name: '', groups: [] })).toHaveProperty('error')
  })
  it('asks for a new confirmation when an address changes', () => {
    const id = db.subscribers.find((s) => s.status === 'active')!.id, r = ops.changeAddress(db, id, 'moved@example.com')
    const s = 'db' in r && r.db.subscribers.find((x) => x.id === id)!
    expect(s).toMatchObject({ status: 'pending' }); expect(s && s.consent.confirm).toBeUndefined()
  })
  it('returns a scheduled campaign to draft when its group is deleted', () => {
    const next = ops.deleteGroup(db, 'g2')
    expect(next.campaigns.find((c) => c.id === 'd3')).toMatchObject({ status: 'draft', at: undefined })
    expect(next.subscribers.some((s) => s.groups.includes('g2'))).toBe(false)
  })
  it('completes a send with consistent numbers', () => {
    let d = ops.beginSend(db, 'd2', [], 'x'), n = 0
    while (d.campaigns.find((c) => c.id === 'd2')!.status === 'sending' && n++ < 50) d = ops.advanceSend(d, 'd2')
    const c = d.campaigns.find((x) => x.id === 'd2')!
    expect(c).toMatchObject({ status: 'sent', title: 'x' }); expect(c.results!.delivered + c.results!.bounced).toBe(COUNTS.active)
  })
  it('keeps drafts in step with the workspace', () => {
    const docs = [{ id: 2, title: 'ב' }, { id: 0, title: 'א' }, { id: 9, title: 'ט', kind: 'form' }], next = ops.syncDrafts(db, docs)
    expect(next.campaigns.filter((c) => c.docId != null).map((c) => [c.docId, c.title, c.status])).toEqual([[2, 'ב', 'scheduled'], [0, 'א', 'draft']])
    expect(ops.syncDrafts(next, docs)).toBe(next)
    expect(ops.syncDrafts(next, [...docs, { id: 11, title: 'חדש' }]).campaigns[0]).toMatchObject({ docId: 11, status: 'draft', audience: 'all' })
  })
  it('closes sending on Shabbat, festivals and their eves from 14:00', () => {
    const now = new Date('2026-12-23T10:00:00')
    expect(ops.slotError(new Date('2026-12-25T13:00:00'), now)).toBeUndefined()
    expect(ops.slotError(new Date('2026-12-25T14:00:00'), now)).toContain('ערב שבת')
    expect(ops.slotError(new Date('2026-12-26T21:00:00'), now)).toContain('שבת')
    for (const d of ['2026-09-13', '2026-09-21', '2027-04-22', '2027-04-28', '2027-06-11']) expect(ops.dayClosed(new Date(d + 'T12:00:00')), d).toContain('חג')
    expect(ops.slotError(new Date('2027-04-21T15:00:00'), now)).toContain('ערב')
    expect(ops.slotError(new Date('2026-12-22T10:00:00'), now)).toContain('עברה')
  })
  it('flags links, HTML and heavy images', () => {
    expect(ops.filterCheck([{ type: 'text', text: 'שלום' }])).toEqual([])
    expect(ops.filterCheck([{ type: 'button', text: 'לאתר', url: 'https://example.com' }, { type: 'html', text: '<img src="https://example.com/a.png">' }, { type: 'picture', text: '', src: 'x'.repeat(400_001) }]).map((w) => w.kind)).toEqual(['link', 'html', 'image'])
  })
})

async function xlsx(files: Record<string, string>) {
  const enc = new TextEncoder(), local: Uint8Array[] = [], central: Uint8Array[] = []
  let at = 0
  for (const [name, body] of Object.entries(files)) {
    const data = new Uint8Array(await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()), n = enc.encode(name)
    const l = new Uint8Array(30 + n.length), lv = new DataView(l.buffer); lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(18, data.length, true); lv.setUint16(26, n.length, true); l.set(n, 30)
    const c = new Uint8Array(46 + n.length), cv = new DataView(c.buffer); cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, data.length, true); cv.setUint16(28, n.length, true); cv.setUint32(42, at, true); c.set(n, 46)
    local.push(l, data); central.push(c); at += l.length + data.length
  }
  const e = new Uint8Array(22), ev = new DataView(e.buffer); ev.setUint32(0, 0x06054b50, true); ev.setUint16(10, central.length, true); ev.setUint32(16, at, true)
  return new Blob([...local, ...central, e] as BlobPart[])
}
