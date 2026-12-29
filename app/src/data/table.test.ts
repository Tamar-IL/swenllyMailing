import { describe, expect, it } from 'vitest'
import { apply, inverse, type Action } from './actions'
import { fits, guess, importBatch, review } from './importer'
import { mayDo } from './roles'
import { seed } from './seed'
import { arrange, cleanValue, meets, pick, PLAIN, readDay, readSpec, sameSpec, toCsv, type OwnField, type Rule, type Spec } from './table'
import type { Db, Subscriber } from './types'
import { revert } from './undo'

const fields: OwnField[] = [{ id: 'n', name: 'גיל', type: 'number' }, { id: 'd', name: 'חידוש', type: 'date' }, { id: 'c', name: 'עיר', type: 'choice', options: ['ירושלים', 'אלעד'] }, { id: 'k', name: 'לקוח', type: 'check' }]
const person = (id: string, extra?: Record<string, string>, more: Partial<Subscriber> = {}): Subscriber => ({ id, email: id + '@post.example', name: id, status: 'active', groups: [], source: 'mail', joined: '2026-12-01T10:00:00Z', consent: { request: { at: '', text: '' } }, ...(extra ? { extra } : {}), ...more })
const people = [person('a', { n: '9', d: '2027-01-05', c: 'אלעד', k: '1' }), person('b', { n: '10', d: '2026-02-01', c: 'ירושלים' }, { groups: ['g1'] }), person('c')], now = new Date('2026-12-29T10:00:00Z')
const ids = (l: Subscriber[]) => l.map((s) => s.id).join(''), by = (rules: Rule[], all = true) => ids(pick(people, { ...PLAIN, rules, all }, fields, '', now)), r = (key: string, op: Rule['op'], value = ''): Rule => ({ key, op, value })
describe('the table of people', () => {
  it('reads a value as it was typed, by the type of the field', () => {
    const v = (type: OwnField['type'], raw: string) => { const x = cleanValue({ type, options: ['אלעד'] }, raw); return 'value' in x ? x.value : null }
    expect([v('number', '1,250.50'), v('number', '12a'), v('date', '5.3.2027'), v('date', '31/2/2027'), v('check', 'כן'), v('check', 'לא'), v('check', 'אולי'), v('choice', 'אלעד'), v('choice', 'צפת'), v('text', '  א   ב ')]).toEqual(['1250.5', null, '2027-03-05', null, '1', '', null, 'אלעד', null, 'א ב'])
    expect([readDay('2027-02-29'), readDay('2028-02-29'), readDay('29-02-2028')]).toEqual([undefined, '2028-02-29', '2028-02-29'])
  })
  it('conditions: every one or any one, and an unfinished one holds nobody back', () => {
    expect([by([r('n', 'gt', '9')]), by([r('n', 'lt', '10')]), by([r('d', 'after', '1.1.2027')]), by([r('c', 'isnt', 'אלעד')]), by([r('k', 'no')]), by([r('groups', 'in', 'g1')]), by([r('groups', 'out', 'g1')]), by([r('n', 'empty')])]).toEqual(['b', 'a', 'a', 'bc', 'bc', 'b', 'ac', 'c'])
    const two = [r('c', 'is', 'אלעד'), r('n', 'eq', '10')]; expect([by(two), by(two, false)]).toEqual(['', 'ab']); expect([by([r('n', 'gt', '')]), by([r('gone', 'is', 'x')]), by([r('d', 'after', 'מחר')]), by([r('n', 'has', '1')])]).toEqual(['abc', 'abc', 'abc', 'abc'])
  })
  it('stays quick with fifty thousand people, and reads numbers with commas', () => {
    const crowd = Array.from({ length: 5e4 }, (_, i) => person('p' + i, { n: String(i) }, { joined: new Date(Date.parse('2024-02-20') + i * 18e5).toISOString() })), t = performance.now(), n = pick(crowd, { ...PLAIN, rules: [r('joined', 'recent', '30')] }, fields, '', now).length
    expect(n).toBeGreaterThan(1000); expect(performance.now() - t).toBeLessThan(1500); expect(pick(crowd, { ...PLAIN, rules: [r('n', 'lt', '1,000')] }, fields)).toHaveLength(1000)
  })
  it('days are counted in Israel', () => { const late = person('x', undefined, { joined: '2026-12-28T22:30:00Z' }); expect(meets(late, r('joined', 'after', '28.12.2026'), now)).toBe(true); expect(meets(late, r('joined', 'recent', '0'), now)).toBe(true); expect(meets(people[0], r('d', 'recent', '30'), now)).toBe(false) })
  it('sorts by up to three levels, numbers as numbers, and empty always last', () => {
    const go = (sort: Spec['sort']) => ids(arrange(people, { ...PLAIN, sort }, fields, () => '')); expect([go([{ key: 'n', up: true }]), go([{ key: 'n', up: false }]), go([{ key: 'joined', up: true }, { key: 'name', up: false }]), go([{ key: 'gone', up: true }])]).toEqual(['abc', 'bac', 'cba', 'abc'])
  })
  it('a view from outside is read with care', () => {
    expect(readSpec(null)).toEqual({ ...PLAIN, cols: [] }); const s = readSpec({ view: 'x', rules: [{ key: 'n', op: 'constructor', value: '1' }, { key: 'n', op: 'gt', value: 5 }, null], sort: Array(9).fill({ key: 'n', up: 'yes' }), cols: [1, 'n'], all: false }); expect([s.view, s.rules, s.sort.length, s.sort[0].up, s.cols, s.all]).toEqual(['active', [{ key: 'n', op: 'gt', value: '' }], 3, false, ['n'], false])
    expect(sameSpec(PLAIN, { ...PLAIN, cols: [...PLAIN.cols].reverse(), all: false })).toBe(true); expect(sameSpec(PLAIN, { ...PLAIN, group: 'g' })).toBe(false)
  })
  it('a file to take away cannot run a formula', () => { expect(toCsv(['שם'], [['=1+1'], ['-5'], ['+972'], ['a"b'], ['@x']])).toBe('\ufeff"שם"\r\n"\'=1+1"\r\n"-5"\r\n"\'+972"\r\n"a""b"\r\n"\'@x"\r\n') })
})
describe('fields and views', () => {
  const db = () => seed(Date.parse('2026-12-29T10:00:00Z')), go = (d: Db, a: Parameters<typeof apply>[1]) => { const n = apply(d, a); if ('error' in n) throw new Error(n.error); return n }
  it('every change has a way back', () => {
    const d = db(), id = d.subscribers[0].id
    for (const a of [{ do: 'setField', id, field: 'fcity', value: 'אלעד' }, { do: 'editField', id: 'fcity', name: 'מקום', options: ['אלעד'] }, { do: 'deleteView', id: 'v1' }, { do: 'saveView', id: 'v2', name: 'חדשה', spec: PLAIN }] as Action[]) { const n = go(d, a), back = inverse(d, a).reduce(go, n); expect(back.fields, a.do).toEqual(d.fields); expect(back.views, a.do).toEqual(d.views); expect(back.subscribers[0].extra, a.do).toEqual(d.subscribers[0].extra); expect(revert(n, d, n).views).toEqual(d.views) }
    const less = go(d, { do: 'editField', id: 'fcity', name: 'עיר', options: ['אלעד'] }), other = d.subscribers.find((s) => s.extra?.fcity && s.extra.fcity !== 'אלעד')!, change = { do: 'setField', id: other.id, field: 'fcity', value: 'אלעד' } as const; expect(inverse(less, change).reduce(go, go(less, change)).subscribers.find((s) => s.id === other.id)!.extra).toEqual(other.extra)
    const gone = go(d, { do: 'deleteField', id: 'fcity' }), had = d.subscribers.find((s) => s.extra?.fcity)!; expect(gone.fields!.map((f) => f.id)).toEqual(['fphone']); expect(go(gone, { do: 'restoreField', id: 'fcity' }).fields!.map((f) => f.id).sort()).toEqual(['fcity', 'fphone'])
    expect(go(gone, { do: 'purgeField', id: 'fcity' }).subscribers.find((s) => s.id === had.id)!.extra).not.toHaveProperty('fcity')
  })
  it('names are not taken twice, and only managers take the list away', () => {
    for (const a of [{ do: 'addField', id: 'x', name: 'עיר', type: 'text' }, { do: 'addField', id: 'x', name: 'קבוצות', type: 'text' }, { do: 'addField', id: 'x', name: 'רשימה', type: 'choice', options: [' '] }, { do: 'saveView', id: 'x', name: 'פעילים', spec: PLAIN }, { do: 'setField', id: 's1', field: 'nope', value: '' }] as Action[]) expect(apply(db(), a), JSON.stringify(a)).toHaveProperty('error')
    expect([mayDo({ role: 'staff' }, 'exportList'), mayDo({ role: 'manager' }, 'exportList'), mayDo({ role: 'viewer' }, 'saveView')]).toEqual([false, true, false])
  })
  it('an import fills the fields, and brings new choices', () => {
    const d = { ...db(), subscribers: [] }, sheet = [['מייל', 'שם', 'עיר', 'טלפון'], ['z@post.example', 'זאב', 'צפת', '02-5']], g = guess(sheet, d.fields); expect(g.roles).toEqual(['email', 'name', 'f:fcity', 'f:fphone'])
    const n = importBatch(d, review(sheet, true, g.roles, {}, d), '', 'x'); expect(n.subscribers[0].extra).toEqual({ fcity: 'צפת', fphone: '02-5' }); expect(n.fields![0].options).toContain('צפת'); expect(fits({ id: 'n', name: '', type: 'number' }, 'abc')).toBeUndefined()
  })
})
