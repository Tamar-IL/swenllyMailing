import { describe, expect, it } from 'vitest'
import { addressError, distance, suggestion } from '../src/data/email'
import { assign, guess, importBatch, leftoverCsv, review, tally } from '../src/data/importer'
import * as ops from '../src/data/ops'
import { check, decode, parsePaste, parseText, readFile } from '../src/data/parse'
import { COUNTS, seed } from '../src/data/seed'
import { groupBy, openAtFirst } from '../src/ui/lists'
import { apply, inverse } from '../src/data/actions'
import { contentError, withExit } from '../src/data/campaign'
import { fill, freeSlug, safeName, wantsOut } from '../src/data/join'
import type { Db } from '../src/data/types'
import { answer, QUESTIONS, topicOf } from '../src/data/ask'
import { blank, TEMPLATES } from '../src/data/templates'
import { revert } from '../src/data/undo'
import type { Block } from '../src/workspace/model'

const NOW = new Date('2026-12-23T10:00:00+02:00').getTime(), db = seed(NOW)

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
    expect(ops.suspicious(db)).toHaveLength(2)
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
  it('imports as active, with the stated source, and never revives people who left', () => {
    const next = importBatch(db, rows, 'g1', 'טופס בכנס')
    expect(next.subscribers).toHaveLength(db.subscribers.length + 1)
    expect(next.subscribers[0]).toMatchObject({ email: 'new@example.com', status: 'active', groups: ['g1'], name: 'שרה לוי', consent: { request: { text: 'טופס בכנס' } } })
    expect(next.subscribers.find((s) => s.id === active.id)!.groups).toContain('g1')
    expect(next.subscribers.find((s) => s.id === removed.id)).toEqual(removed)
    expect(ops.recipients(next, 'all')).toHaveLength(COUNTS.active + 1)
    expect(tally(rows)).toEqual({ new: 1, known: 1, invalid: 1, repeat: 1, left: 2 })
  })
  it('neutralises spreadsheet formulas in the leftover file', () => { expect(leftoverCsv([{ line: 1, email: '=1+1', name: '', verdict: 'invalid', reason: 'x' }])).toContain(`"'=1+1"`) })
})

const MAIL = [{ type: 'subject', text: 'נושא' }, { type: 'text', text: 'שלום' }] as Block[], OPEN = new Date('2026-12-23T10:00:00+02:00'), SHABBAT = new Date('2026-12-26T11:00:00+02:00')
const camp = (d: Db, id: string) => d.campaigns.find((c) => c.id === id)!
describe('sending', () => {
  it('never starts twice and never leaves the sending state backwards', () => {
    const d = ops.beginSend(db, 'd2', 'all', MAIL, OPEN)
    expect(camp(d, 'd2')).toMatchObject({ status: 'sending' }); expect(camp(d, 'd2').to).toHaveLength(COUNTS.active)
    expect(ops.beginSend(d, 'd2', 'all', MAIL, OPEN)).toBe(d); expect(ops.unschedule(d, 'd2')).toBe(d)
    expect(ops.schedule(d, 'd2', new Date('2027-01-05T10:00:00+02:00'), 'all', MAIL, OPEN)).toBe(d); expect(camp(ops.removeCampaign(d, 'd2'), 'd2').status).toBe('sending')
  })
  it('refuses closed days, a missing audience and an empty mail', () => {
    expect(ops.beginSend(db, 'd2', 'all', MAIL, SHABBAT)).toBe(db); expect(ops.beginSend(db, 'd2', '', MAIL, OPEN)).toBe(db); expect(ops.beginSend(db, 'd2', 'all', [], OPEN)).toBe(db)
  })
  it('always carries the way out', () => { expect(camp(ops.beginSend(db, 'd2', 'all', MAIL, OPEN), 'd2').content!.at(-1)!.text).toContain('הסרה'); expect(withExit(withExit(MAIL, 'א'), 'א')).toHaveLength(3) })
  it('holds mail whose time passed while sending was closed', () => {
    const due = (at: string) => ({ ...db, campaigns: db.campaigns.map((c) => (c.id === 'd2' ? { ...c, at: new Date(at).toISOString(), content: MAIL } : c)) })
    expect(camp(ops.runDue(due('2026-12-23T10:00:00+02:00'), 'd2', new Date('2026-12-23T10:00:05+02:00')), 'd2').status).toBe('sending')
    for (const now of [SHABBAT, new Date('2026-12-24T10:00:00+02:00')]) expect(camp(ops.runDue(due('2026-12-23T10:00:00+02:00'), 'd2', now), 'd2')).toMatchObject({ status: 'draft', missed: expect.any(String) })
  })
  it('keeps a sent conversation from becoming a new draft', () => {
    let d = ops.beginSend(db, 'd2', 'all', MAIL, OPEN); while (camp(d, 'd2').status === 'sending') d = ops.advanceSend(d, 'd2')
    expect(ops.syncDrafts(d, [{ id: 2, title: 'שם חדש' }]).campaigns.filter((c) => c.docId === 2)).toHaveLength(1)
  })
  it('records recipients, so later group changes do not rewrite history', () => {
    const s = db.subscribers.find((x) => x.status === 'active' && !x.groups.length)!, n = ops.deliveries(db, s).length
    let d = db; for (const g of db.groups) d = ops.setGroup(d, [s.id], g.id, true)
    expect(ops.deliveries(d, d.subscribers.find((x) => x.id === s.id)!)).toHaveLength(n)
  })
})
describe('joining by mail', () => {
  const mail = (email: string, group = 'all') => ({ email, name: 'מרים', group, text: 'שלום, אשמח להצטרף' })
  const by = (d: Db, status: string) => d.subscribers.find((s) => s.status === status)!
  it('one mail is enough, and the words are kept as proof', () => {
    const r = ops.joinByMail(db, mail('New@Example.com', 'g2'))
    expect(r.outcome).toBe('joined'); expect(r.db.subscribers[0]).toMatchObject({ email: 'new@example.com', status: 'active', groups: ['g2'], source: 'mail', consent: { request: { text: 'שלום, אשמח להצטרף' } } })
    expect(ops.joinByMail(r.db, mail('new@example.com', 'g2'))).toMatchObject({ outcome: 'known', db: r.db })
    expect(ops.joinByMail(r.db, mail('new@example.com', 'g3'))).toMatchObject({ outcome: 'grouped' })
  })
  it('brings back only a person who writes again, and keeps the earlier record', () => {
    const gone = by(db, 'removed'), r = ops.joinByMail(db, mail(gone.email)), s = r.db.subscribers.find((x) => x.id === gone.id)!
    expect(r.outcome).toBe('returned'); expect(s.status).toBe('active'); expect(s.ended).toBeUndefined(); expect(s.consent.past!.at(-1)!.request).toEqual(gone.consent.request)
  })
  it('adds an unverified sender only when the owner agrees', () => {
    expect(db.subscribers.some((s) => s.email === db.held[0].email)).toBe(false)
    const yes = ops.admit(db, 'h1'); expect(yes.held).toHaveLength(0); expect(yes.subscribers[0]).toMatchObject({ email: db.held[0].email, status: 'active', groups: ['g2'] })
    expect(ops.dismissHeld(db, 'h1').subscribers).toBe(db.subscribers)
  })
  it('gives each group an address nobody else uses', () => {
    const g = ops.createGroup(db, 'חדשה', 'gx').db; expect(ops.joinOf(g, 'gx')!.slug).toBe('1'); expect(freeSlug(['1', '2', '4'])).toBe('3')
    expect(ops.joinSlugError(db, 'g1', 'sadna')).toContain('בשימוש'); expect(ops.joinSlugError(db, 'g2', 'sadna')).toBeUndefined(); for (const bad of ['', 'סדנה', 'a.b', 'a b', '-a']) expect(ops.joinSlugError(db, 'g1', bad)).toBeTruthy()
  })
  it('fills the name, or closes the gap', () => { expect(fill('שלום {שם},\nא', 'מרים')).toBe('שלום מרים,\nא'); expect(fill('שלום {שם},\nא', '')).toBe('שלום,\nא'); expect(fill('{שם}, שלום', '')).toBe('שלום') })
  it('drops names that carry links or tricks', () => { expect(safeName(' "שרה לוי" ')).toBe('שרה לוי'); for (const bad of ['לחצו www.a.com', 'a@b.com', 'evil.co.il', '<b>x</b>', 'x'.repeat(61)]) expect(safeName(bad)).toBe('') })
  it('recognises a request to leave, and nothing else', () => {
    for (const t of ['הסרה', 'הסר', 'נא הסירו אותי', '״הסרה״', 'Unsubscribe', 'שלום, תורידו אותי בבקשה מהרשימה', 'הסרה תודה', 'הסרה בבקשה, תודה', 'שלום,\nהסרה', 'שלום רב\nנא להסיר אותי מרשימת התפוצה. תודה, שרה', 'לא מעוניין לקבל יותר מיילים', 'אני לא מעוניינת לקבל דיוורים', 'תפסיקו לשלוח לי', 'אל תשלחו לי יותר', 'תסירו אותי!', 'אבקש להסיר את המייל שלי מהרשימה', 'Please remove me from this list', 'הסרה\n\nבתאריך יום ה׳, 24 בדצמ׳ 2026 ב-10:00 מאת סטודיו <a@b.co>:\n> שלום']) expect(wantsOut('Re: עדכון', t), t).toBe(true)
    expect(wantsOut('הסרה', '')).toBe(true)
    for (const t of ['אשמח להצטרף', 'בבקשה אל תסירו אותי מהרשימה!', 'איך להסיר אותי מהתמונה?', 'אפשר להוריד את המייל עם הקובץ?', 'תוכלו להוריד את הכתובת הישנה ולעדכן?', 'למה הסרתם אותי? אשמח לחזור', 'לא רוצה את התמונה הזאת, אפשר אחרת?', 'שלום רב, אשמח לפרטים', 'תוכלו להוריד אותי בתחנה?', 'כמה עולה הסרה של כתם בצילום?', 'תודה!\n\nOn Thu, Dec 24 Studio wrote:\n> להסרה מהרשימה השיבו הסרה', '']) expect(wantsOut('Re: עדכון', t), t).toBe(false)
  })
})
describe('actions', () => {
  it('undo asks the server for exactly what changed', () => {
    const [a, b] = db.subscribers.filter((s) => s.status === 'active' && !s.groups.includes('g4')), left = by('removed')
    const on = apply(db, { do: 'group', ids: [a.id], group: 'g4', on: true }) as Db
    expect(inverse(on, { do: 'group', ids: [a.id, b.id], group: 'g4', on: true })).toEqual([{ do: 'group', ids: [b.id], group: 'g4', on: false }])
    expect(inverse(db, { do: 'remove', ids: [a.id, left.id] })).toEqual([{ do: 'restore', ids: [a.id] }])
    expect(inverse(db, { do: 'join', group: 'g2', set: { subject: 'x' } })).toEqual([{ do: 'join', group: 'g2', set: { subject: db.groups[1].join.subject } }])
    expect(apply(db, { do: 'renameGroup', id: 'g1', name: 'סדנת צילום' })).toHaveProperty('error')
  })
  const by = (status: string) => db.subscribers.find((s) => s.status === status)!
})
describe('undo', () => {
  it('works after a refresh from the server replaced every object and stamped its own time', () => {
    const p = db.subscribers.find((s) => s.status === 'active')!, refreshed = (d: Db) => { const c = JSON.parse(JSON.stringify(d)) as Db; c.subscribers.forEach((s) => { if (s.ended) s.ended.at = '2026-12-25T10:00:00.000Z'; s.groups.reverse() }); return c }
    const gone = ops.removeSubscribers(db, [p.id]), back = revert(refreshed(gone), db, gone).subscribers.find((s) => s.id === p.id)!; expect(back.status).toBe('active'); expect(back.ended).toBeUndefined()
    for (const g of ['g2', 'all']) { const set = ops.setJoin(db, g, { subject: 'חדש' }); expect(ops.joinOf(revert(refreshed(set), db, set), g)!.subject).toBe(ops.joinOf(db, g)!.subject) }
    const left = refreshed(gone); left.subscribers.find((s) => s.id === p.id)!.ended!.reason = 'ביקשו הסרה במייל'; expect(revert(left, db, gone)).toBe(left)
  })
  it('reverses only its own change', () => {
    const [a, b] = db.subscribers.filter((s) => s.status === 'active'), removed = ops.removeSubscribers(db, [a.id]), later = importBatch(ops.renameSubscriber(removed, b.id, 'אחר'), [{ line: 1, email: 'late@example.com', name: '', verdict: 'new' }], '', 'x')
    const back = revert(later, db, removed), get = (id: string) => back.subscribers.find((s) => s.id === id)!
    expect(get(a.id)).toMatchObject({ status: 'active' }); expect(get(b.id).name).toBe('אחר'); expect(back.subscribers).toHaveLength(db.subscribers.length + 1)
  })
  it('never pulls back a send that started', () => {
    const at = new Date(ops.instant(new Date(2027, 0, 5, 10))), planned = ops.schedule(db, 'd0', at, 'all', MAIL, OPEN), started = ops.beginSend(planned, 'd0', 'all', MAIL, OPEN)
    expect(camp(planned, 'd0').status).toBe('scheduled'); expect(revert(started, db, planned)).toBe(started)
    const archived = ops.archive(db, 'c1', true), sending = ops.beginSend(archived, 'd2', 'all', MAIL, OPEN), back = revert(sending, db, archived)
    expect(camp(back, 'd2').status).toBe('sending'); expect(camp(back, 'c1').archived).toBeFalsy()
  })
  it('restores a deleted group with its people and its scheduled mail', () => { const gone = ops.deleteGroup(db, 'g2'), back = revert(gone, db, gone); expect(back.groups).toEqual(db.groups); expect(back.subscribers).toEqual(db.subscribers); expect(camp(back, 'd3')).toEqual(camp(db, 'd3')) })
})
describe('list groups', () => {
  it('keeps order, merges repeats and opens enough to fill a screen', () => {
    const g = groupBy(['ב1', 'א1', 'ב2'], (x) => ({ key: x[0], label: x[0] })); expect(g.map((x) => [x.key, x.rows.length])).toEqual([['ב', 2], ['א', 1]])
    const rows = (key: string, n: number) => ({ key, rows: Array(n).fill(0) })
    expect([...openAtFirst([rows('a', 2), rows('b', 40), rows('c', 5)])]).toEqual(['a', 'b']); expect(ops.month('2026-12-31T23:30:00Z')).toBe('ינואר 2027')
  })
})
describe('messy lists', () => {
  const read = (rows: string[][]) => { const s = check({ rows, name: 'x' }), g = guess(s.rows); return review(s.rows, g.header, g.roles, {}, { ...db, subscribers: [], groups: [], campaigns: [] }, [], s.top).map((r) => [r.line, r.email, r.name, r.verdict]) }
  it('reads Outlook recipients and copied CSV', () => {
    expect(read(parsePaste('"Levi, Dana" <dana@example.com>; "Cohen, Sara" <sara@example.com>'))).toEqual([[1, 'dana@example.com', 'Levi, Dana', 'new'], [2, 'sara@example.com', 'Cohen, Sara', 'new']])
    expect(read(parsePaste('שם,מייל,עיר\nדנה,dana@example.com,אלעד\nשרה,sara@example.com,צפת'))).toEqual([[2, 'dana@example.com', 'דנה', 'new'], [3, 'sara@example.com', 'שרה', 'new']])
  })
  it('extracts addresses from Name <address> and mailto', () => { expect(read(parseText('מייל,עיר\nDana <dana@example.com>,א\nmailto:sara@example.com,ב'))).toEqual([[2, 'dana@example.com', 'Dana', 'new'], [3, 'sara@example.com', '', 'new']]) })
  it('skips a title line above the table', () => { expect(read(parseText('רשימת לקוחות, דצמבר\nשם;מייל\nדנה;dana@example.com\nשרה;sara@example.com'))).toEqual([[3, 'dana@example.com', 'דנה', 'new'], [4, 'sara@example.com', 'שרה', 'new']]) })
  it('does not let a stray quote swallow people', () => { expect(read(parseText('שם,מייל\n"דנה,a@example.com\nשרה,b@example.com\n"לאה, כהן",c@example.com')).map((r) => r[1])).toEqual(['a@example.com', 'b@example.com', 'c@example.com']); expect(parseText('"a ""b"" c","x\ny"')).toEqual([['a "b" c', 'x\ny']]) })
  it('does not mistake a person without an address for a header', () => { expect(read([['דנה לוי', ''], ['שרה כהן', 'sara@example.com']])[0]).toEqual([1, '', 'דנה לוי', 'invalid']) })
  it('holds a suspected typo until the owner decides', () => { const rows = [['a@example.con']], e = { ...db, subscribers: [], groups: [], campaigns: [] }; expect(review(rows, false, ['email'], {}, e)[0]).toMatchObject({ verdict: 'invalid', soft: true }); expect(review(rows, false, ['email'], {}, e, [1])[0].verdict).toBe('new') })
})

describe('rules', () => {
  it('sends only to active subscribers', () => { expect(ops.recipients(db, 'g2').every((s) => s.status === 'active' && s.groups.includes('g2'))).toBe(true) })
  it('adds at once and refuses known addresses', () => {
    const r = ops.addSubscriber(db, { email: 'Fresh@example.com', name: ' א ', groups: [] })
    expect('id' in r && r.db.subscribers[0]).toMatchObject({ email: 'fresh@example.com', status: 'active', name: 'א' })
    for (const s of ['active', 'removed', 'blocked']) expect(ops.addSubscriber(db, { email: db.subscribers.find((x) => x.status === s)!.email, name: '', groups: [] })).toHaveProperty('error')
  })
  it('keeps the proof of the old address when it changes', () => {
    const old = db.subscribers.find((s) => s.status === 'active')!, r = ops.changeAddress(db, old.id, 'moved@example.com'), s = 'db' in r && r.db.subscribers.find((x) => x.id === old.id)!
    expect(s).toMatchObject({ status: 'active', email: 'moved@example.com', consent: { past: [{ email: old.email, request: old.consent.request }] } })
    expect(ops.changeAddress(db, old.id, old.email.toUpperCase())).toEqual({ db })
  })
  it('returns a scheduled campaign to draft when its group is deleted', () => {
    const next = ops.deleteGroup(db, 'g2')
    expect(next.campaigns.find((c) => c.id === 'd3')).toMatchObject({ status: 'draft', at: undefined, audience: '' })
    expect(next.subscribers.some((s) => s.groups.includes('g2'))).toBe(false)
  })
  it('completes a send with consistent numbers', () => {
    let d = ops.beginSend(db, 'd2', 'all', MAIL, OPEN), n = 0
    while (d.campaigns.find((c) => c.id === 'd2')!.status === 'sending' && n++ < 50) d = ops.advanceSend(d, 'd2')
    const c = d.campaigns.find((x) => x.id === 'd2')!
    expect(c).toMatchObject({ status: 'sent', docId: 2 }); expect(c.results!.delivered + c.results!.bounced).toBe(COUNTS.active)
  })
  it('keeps drafts in step with the workspace', () => {
    const docs = [{ id: 2, title: 'ב' }, { id: 0, title: 'א' }, { id: 9, title: 'ט', kind: 'form' }], next = ops.syncDrafts(db, docs)
    expect(next.campaigns.filter((c) => c.docId != null).map((c) => [c.docId, c.title, c.status])).toEqual([[3, '', 'scheduled'], [2, 'ב', 'scheduled'], [0, 'א', 'draft']]) // scheduled mail outlives its conversation
    expect(ops.syncDrafts(next, docs)).toBe(next)
    expect(ops.syncDrafts(next, [...docs, { id: 11, title: 'חדש' }]).campaigns[0]).toMatchObject({ docId: 11, status: 'draft', audience: 'all' })
  })
  it('closes sending on Shabbat, festivals and their eves from 14:00', () => {
    const now = new Date('2026-12-23T10:00:00+02:00')
    expect(ops.slotError(new Date('2026-12-25T13:00:00+02:00'), now)).toBeUndefined()
    expect(ops.slotError(new Date('2026-12-25T14:00:00+02:00'), now)).toContain('ערב שבת')
    expect(ops.slotError(new Date('2026-12-26T21:00:00+02:00'), now)).toContain('שבת')
    for (const [d, name] of [['2026-09-12', 'שבת'], ['2026-09-13', 'ראש השנה'], ['2026-09-21', 'יום כיפור'], ['2027-04-22', 'פסח'], ['2027-04-28', 'שביעי של פסח'], ['2027-06-11', 'שבועות'], ['2027-10-23', 'שבת'], ['2028-10-12', 'שמחת תורה']]) expect(ops.dayClosed(new Date(d + 'T12:00:00')), d).toBe('אין שליחה ב' + name)
    expect(ops.slotError(new Date('2027-04-21T15:00:00+03:00'), now)).toContain('ערב')
    expect(ops.slotError(new Date('2026-12-22T10:00:00+02:00'), now)).toContain('עברה')
  })
  it('names the days of the Hebrew calendar, as Hebcal does for Israel', () => {
    const name = (d: string) => ops.holiday(new Date(d + 'T12:00:00'))?.name
    // A fast on Shabbat moves: Gedaliah and Av to Sunday, Esther back to Thursday. In a leap year Purim is in the second Adar.
    for (const [d, n] of [['2027-10-04', 'צום גדליה'], ['2026-09-14', 'צום גדליה'], ['2029-07-22', 'תשעה באב'], ['2029-07-21', undefined], ['2028-03-09', 'תענית אסתר'], ['2027-03-23', 'פורים'], ['2027-02-21', undefined], ['2026-12-05', 'חנוכה'], ['2026-12-12', 'חנוכה'], ['2026-12-13', undefined], ['2027-04-25', 'חול המועד פסח'], ['2027-10-22', 'הושענא רבה'], ['2026-09-20', 'ערב יום כיפור'], ['2026-12-29', undefined], ['2026-12-10', 'חנוכה']] as const) expect(name(d), d).toBe(n)
    expect(ops.holiday(new Date('2027-04-25T12:00:00'))?.closed).toBeUndefined()
  })
  it('says a date by the Hebrew calendar', () => {
    const now = new Date('2026-12-29T10:00:00+02:00')
    expect([ops.whenHebrew('2026-12-29T08:00:00Z', false, now), ops.whenHebrew('2026-12-13T08:00:00Z', true, now), ops.whenHebrew('2026-09-01T08:00:00Z', false, now)]).toEqual(['היום, 10:00', 'ג׳ בטבת, 10:00', 'י״ט באלול תשפ״ו'])
    expect([ops.hebrewMonths(2026, 11), ops.hebrewMonths(2026, 8), ops.hebrewYear(5787), ops.hebrewYear(5800), ops.hebrewYear(5776), ops.hebrewYear(5790)]).toEqual(['כסלו–טבת תשפ״ז', 'אלול תשפ״ו–תשרי תשפ״ז', 'תשפ״ז', 'ת״ת', 'תשע״ו', 'תש״צ'])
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

describe('campaigns with a server', () => {
  const at = (s: string) => new Date(s)
  it('the exit line is always ours, last, and quick to find', () => {
    const out = withExit([...MAIL, { type: 'footer', text: 'להסרה השיבו ״הסרה״', fg: '#ffffff', size: 8, rich: '<i></i>', plain: 'x' }], 'א')
    expect(out).toHaveLength(3); expect(out[2]).toEqual({ type: 'footer', text: 'א　·　להסרה השיבו ״הסרה״' })
    expect(withExit([{ type: 'footer', text: 'רחוב 5 · להסרה השיבו ״הסרה״' }, MAIL[1]], 'א').map((b) => b.text)).toEqual(['רחוב 5', 'שלום', 'א　·　להסרה השיבו ״הסרה״'])
    expect(withExit([{ type: 'footer', text: 'לעולם אל תשיבו הסרה' }], 'א')).toHaveLength(2)
    const t = performance.now(); for (const s of ['השיבו' + ' '.repeat(19_990), ' '.repeat(19_990) + 'x', '·'.repeat(19_990)]) withExit([{ type: 'footer', text: s }], 'א'); expect(performance.now() - t).toBeLessThan(50)
    expect(withExit([{ type: 'html', text: '<!-- השיבו הסרה -->' }], 'א')).toHaveLength(2)
  })
  it('refuses empty mail and a button that leads nowhere', () => {
    expect(contentError([MAIL[0], { type: 'text', text: ' ' }])).toBe('הדיוור ריק')
    expect(contentError([...MAIL, { type: 'button', text: 'לחצו' }])).toBeTruthy(); expect(contentError([...MAIL, { type: 'button', text: 'לחצו', url: 'javascript:alert(1)' }])).toBeTruthy()
    expect(contentError([...MAIL, { type: 'button', text: 'לחצו', url: 'https://a.example/b' }])).toBeUndefined()
  })
  it('a send stopped by a closed day goes on in the morning after it', () => {
    expect(ops.resumesAt(at('2026-12-25T13:59:00+02:00'))).toBeUndefined()
    for (const t of ['2026-12-25T14:00:00+02:00', '2026-12-26T21:00:00+02:00', '2026-12-27T03:00:00+02:00']) expect(ops.resumesAt(at(t))?.toISOString()).toBe('2026-12-27T06:00:00.000Z')
    expect(ops.resumesAt(at('2026-12-28T03:00:00+02:00'))).toBeUndefined()
    // Rosh Hashana on Shabbat and Sunday: closed from Friday 14:00 until Monday.
    expect(ops.resumesAt(at('2026-09-11T15:00:00+03:00'))?.toISOString()).toBe('2026-09-14T05:00:00.000Z')
  })
  it('joins the drafts of this page to the list of the server, and never drops what is stored', () => {
    const row = (id: string, more = {}) => ({ id, title: id, status: 'draft' as const, audience: 'all', updated: '', stored: true as const, ...more }), base = { ...seed(), campaigns: [row('a', { status: 'sent' as const }), row('b'), row('c')] }
    const docs = [{ id: 4, key: 'a', title: 'שם אחר' }, { id: 5, key: 'b', title: 'שם חדש' }, { id: 6, key: 'new', title: 'חדשה' }, { id: 7, key: 'form', title: 'טופס', kind: 'form' }, { id: 8, key: 'late', title: 'בדרך', partial: true }]
    const out = ops.joinDocs(base, docs, () => 'g1')
    expect(out.campaigns.map((c) => [c.id, c.docId, c.title, c.stored])).toEqual([['new', 6, 'חדשה', undefined], ['a', 4, 'a', true], ['b', 5, 'שם חדש', true], ['c', undefined, 'c', true]])
    expect(out.campaigns[0].audience).toBe('g1'); expect(ops.joinDocs(out, docs)).toBe(out)
    expect(ops.joinDocs(out, []).campaigns.map((c) => c.id)).toEqual(['a', 'b', 'c'])
  })
  it('undo asks the server for the plan that was there before', () => {
    const planned = ops.schedule(db, 'd2', at('2026-12-28T10:00:00+02:00'), 'g2', MAIL, OPEN)
    expect(inverse(ops.unschedule(db, 'd2'), { do: 'plan', id: 'd2', title: '', audience: 'all', at: '', content: MAIL })).toEqual([{ do: 'unplan', id: 'd2' }])
    expect(inverse(planned, { do: 'unplan', id: 'd2' })).toMatchObject([{ do: 'plan', audience: 'g2', at: '2026-12-28T08:00:00.000Z' }])
    expect(inverse(planned, { do: 'deleteGroup', id: 'g2' }).map((a) => a.do)).toContain('plan')
  })
})

describe('what the lists show', () => {
  const now = new Date('2026-12-25T10:00:00Z'), d = seed(now.getTime())
  it('growth ends with the people who are active today, and counts those who left only until they left', () => {
    const g = ops.growth(d, 12, now); expect(g).toHaveLength(12); expect(g[11].n).toBe(ops.recipients(d, 'all').length)
    const s = { ...d.subscribers[0], joined: '2026-10-05T10:00:00Z', status: 'removed' as const, ended: { at: '2026-11-20T10:00:00Z', reason: '' } }
    expect(ops.growth({ ...d, subscribers: [s] }, 4, now).map((x) => x.n)).toEqual([0, 1, 0, 0])
  })
  it('a mail is compared only with earlier mail to the same audience', () => {
    const c = d.campaigns.find((x) => x.title === 'ניוזלטר אוקטובר')!, h = ops.replyHistory(d, c); expect(h.at(-1)).toBe(c); expect(h.every((x) => x.audience === 'all' && x.at! <= c.at!)).toBe(true)
  })
  it('days are counted on the calendar in Israel', () => { expect(ops.until('2026-12-25T21:00:00Z', now)).toBe('היום'); expect(ops.until('2026-12-25T23:00:00Z', now)).toBe('מחר'); expect(ops.until('2026-12-27T16:00:00Z', now)).toBe('בעוד יומיים') })
})

describe('writing alone', () => {
  it('every template is a complete mail', () => {
    for (const t of TEMPLATES) { expect(contentError(t.blocks()), t.id).toBeUndefined(); expect(t.blocks().at(-1)!.text).toContain('הסרה') }
    expect(contentError(blank())).toBe('חסרה שורת נושא')
  })
  it('a question is understood, and a request to write is not one', () => {
    expect(topicOf('מתי הדיוור הבא?')).toBe('next'); expect(topicOf('כמה הצטרפו החודש?')).toBe('month'); expect(topicOf('כתבי הזמנה לערב עיון')).toBeUndefined()
    for (const [k, q] of Object.entries(QUESTIONS)) expect(topicOf(q)).toBe(k)
    expect(topicOf('אני רוצה לחבר דומיין למייל')).toBe('domain'); expect(topicOf('כמה עולה דומיין?')).toBe('buy'); expect(topicOf('אפשר לשלוח קובץ PDF?')).toBe('file'); expect(answer(db, 'buy').text).toMatch(/Cloudflare[\s\S]*co\.il/)
  })
  it('answers are counted from the data, and say so when there is none', () => {
    const now = new Date(NOW), a = answer(db, 'next', now)
    expect(a.to).toMatch(/^campaigns\//); expect(answer(db, 'last', now).text).toMatch(/\d/); expect(answer(db, 'typos', now).text).toContain('2')
    const none = { ...db, campaigns: [], subscribers: [], groups: [] }
    expect(answer(none, 'next', now).text).toContain('אין כרגע'); expect(answer(none, 'last', now).to).toBeUndefined(); expect(answer(none, 'biggest', now).text).toContain('עוד אין')
  })
})
describe('a picture of a person', () => {
  const base = seed(), id = base.subscribers[0].id, on = (db: Db, face: string) => apply(db, { do: 'face', id, face }) as Db, face = (db: Db) => db.subscribers.find((s) => s.id === id)
  it('is added, replaced and taken off, and undo goes one step back', () => {
    const one = on(base, 'a'), two = on(one, 'b'), none = on(two, '')
    expect([face(one)?.face, face(two)?.face, 'face' in face(none)!]).toEqual(['a', 'b', false])
    expect([inverse(base, { do: 'face', id, face: 'a' }), inverse(one, { do: 'face', id, face: 'b' }), inverse(two, { do: 'face', id, face: '' })]).toEqual([[{ do: 'face', id, face: '' }], [{ do: 'face', id, face: 'a' }], [{ do: 'face', id, face: 'b' }]])
    expect(face(revert(none, two, none))?.face).toBe('b'); expect(face(revert(one, base, one))?.face).toBeUndefined()
  })
  it('undo does not take away a picture that someone set since', () => { const mine = on(base, 'a'), theirs = on(mine, 'c'); expect(face(revert(theirs, base, mine))?.face).toBe('c') })
})
