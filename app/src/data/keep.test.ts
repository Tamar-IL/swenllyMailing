import { describe, expect, it } from 'vitest'
import { apply, inverse, type Action } from './actions'
import { actionsOf, kindOf, known, mayRead, noteOf, titleOf } from './activity'
import { change, forClaude, type Correction } from './corrections'
import { entryOf, readJournal } from './journal'
import { stamped } from './made'
import { NEEDS } from './roles'
import { seed } from './seed'
import { bin, daysLeft, freeName, removals } from './trash'
import type { Db } from './types'
import { revert } from './undo'

const run = (db: Db, a: Action) => { const r = apply(db, a); if ('error' in r) throw new Error(r.error); return r }

describe('the activity log', () => {
  it('has words and a tab for every action a person can take', () => {
    for (const a of Object.keys(NEEDS)) for (const name of a === 'group' || a === 'archive' ? [a + '.on', a + '.off'] : [a]) { expect(known, name).toContain(name); expect(titleOf(name)).toMatch(/[א-ת]/) }
    expect(titleOf('constructor')).toBe('פעולה אחרת'); expect(actionsOf('people')).toContain('group'); expect(kindOf('second.wrong')).toBe('team')
  })
  it('is for managers, and sign-ins only for full ones', () => { expect([mayRead('admin', 'team'), mayRead('manager'), mayRead('manager', 'team'), mayRead('staff'), mayRead(undefined)]).toEqual([true, true, false, false, false]) })
  it('says what changed and from what', () => {
    expect(noteOf({ do: 'rename', facts: { was: '', now: 'דבורה' } })).toBe('ללא שם ← דבורה'); expect(noteOf({ do: 'member.role', facts: { from: { role: 'staff' }, to: { role: 'manager' } } })).toMatch(/ ← /); expect(noteOf({ do: 'add', facts: {} })).toBe('')
  })
  it('the demo log reads like the real one', () => {
    const db = seed(), next = run(db, { do: 'renameGroup', id: 'g2', name: 'קורסים' }), e = entryOf(db, next, { do: 'renameGroup', id: 'g2', name: 'קורסים' }, '2026-12-29T10:00:00Z', 'u1')
    expect([e.do, e.on, e.to, e.facts.now]).toEqual(['renameGroup', 'קורסים', 'groups/g2', 'קורסים'])
    const all = readJournal(db, { team: true }).items; expect(all.every((x) => titleOf(x.do) !== 'פעולה אחרת')).toBe(true); expect(readJournal(db, { team: false }).items.some((x) => kindOf(x.do) === 'team')).toBe(false); expect(readJournal(db, { team: true, by: 'u2' }).items.every((x) => x.by === 'u2')).toBe(true)
  })
})

describe('the trash', () => {
  it('everything deleted comes back as it was', () => {
    const db = seed()
    for (const a of [{ do: 'deleteGroup', id: 'g1' }, { do: 'deleteFile', id: 'f1' }, { do: 'dismiss', id: 'h1' }] as Action[]) {
      const gone = run(db, a), [back] = inverse(db, a), again = run(gone, back)
      expect(gone.trash!.length).toBe(db.trash!.length + 1); expect(again.trash).toEqual(db.trash)
      expect(again.groups.map((g) => g.id).sort()).toEqual(db.groups.map((g) => g.id).sort()); expect(again.files.length).toBe(db.files.length); expect(again.held).toEqual(db.held); expect(again.subscribers.filter((s) => s.groups.includes('g1')).length).toBe(db.subscribers.filter((s) => s.groups.includes('g1')).length)
    }
  })
  it('undo empties the trash again', () => { const db = seed(), next = run(db, { do: 'deleteFile', id: 'f1' }), back = revert(next, db, next); expect(back.files.length).toBe(db.files.length); expect(back.trash!.length).toBe(db.trash!.length) })
  it('a taken name gets a number, inside the limit', () => { expect(freeName('א', ['א', 'א 2'])).toBe('א 3'); expect(freeName('א', [])).toBe('א'); expect(freeName('א'.repeat(40), ['א'.repeat(40)])).toHaveLength(40) })
  it('only people the studio removed can return, and only for thirty days', () => {
    const db = seed(), [a, b] = db.subscribers.filter((s) => s.status === 'active'), left = db.subscribers.find((s) => s.status === 'removed' && !s.ended!.mine)!
    const next = run(db, { do: 'remove', ids: [a.id, b.id] }); expect(removals(next)[0].people).toHaveLength(2); expect(removals(next).flatMap((r) => r.people)).not.toContain(left)
    const back = run(next, { do: 'restore', ids: [a.id, left.id] }); expect(back.subscribers.find((s) => s.id === a.id)).toMatchObject({ status: 'active' }); expect(back.subscribers.find((s) => s.id === a.id)!.ended).toBeUndefined(); expect(back.subscribers.find((s) => s.id === left.id)!.status).toBe('removed')
    const old = { ...next, subscribers: next.subscribers.map((s) => (s.id === a.id ? { ...s, ended: { ...s.ended!, at: new Date(Date.now() - 31 * 864e5).toISOString() } } : s)) }; expect(run(old, { do: 'restore', ids: [a.id] }).subscribers.find((s) => s.id === a.id)!.status).toBe('removed')
  })
  it('counts whole days', () => { const now = Date.now(); expect(daysLeft(new Date(now).toISOString(), now)).toBe(30); expect(daysLeft(new Date(now - 31 * 864e5).toISOString(), now)).toBe(0) })
  it('holds one entry for one thing', () => { const db = seed(); expect(bin(bin(db, { kind: 'file', id: 'x', title: 'א' }), { kind: 'file', id: 'x', title: 'א' }).trash!.length).toBe(db.trash!.length + 1) })
})

describe('who changed it', () => {
  it('marks only what was touched', () => {
    const db = seed(), next = stamped(db, run(db, { do: 'rename', id: db.subscribers[0].id, name: 'חדש' }), 'u3')
    expect(next.subscribers[0].edited!.by).toBe('u3'); expect(next.subscribers[1]).toBe(db.subscribers[1]); expect(next.groups).toBe(db.groups)
    const added = stamped(db, run(db, { do: 'add', id: 'n1', email: 'new@example.com', name: '', groups: [] }), 'u3').subscribers.find((s) => s.id === 'n1')!; expect([added.by, added.edited]).toEqual(['u3', undefined])
  })
})

describe('corrections', () => {
  const c: Correction = { id: 'c1', at: '2026-12-29T10:00:00Z', page: 'groups/g1', place: { path: 'section.art > button.dark', label: 'שמירה', kind: 'button', size: '1440×900' }, note: 'קרוב מדי\nלשוליים' }
  it('open, close and delete', () => {
    const list = change([], { do: 'add', id: 'c1', page: 'x', place: {}, note: ' א ' }); expect(list[0].note).toBe('א'); expect(change(list, { do: 'add', id: 'c1', page: 'x', place: {}, note: 'ב' })).toBe(list)
    const done = change(list, { do: 'done', id: 'c1', on: true }); expect(done[0].done).toBeTruthy(); expect(change(done, { do: 'done', id: 'c1', on: false })[0].done).toBeUndefined(); expect(change(done, { do: 'delete', id: 'c1' })).toEqual([])
  })
  it('give Claude the note and the exact place', () => {
    const t = forClaude([c, { ...c, id: 'c2', place: {}, page: '' }], (p) => (p ? 'קבוצות' : 'לייבי')); expect(t).toContain('> קרוב מדי\n> לשוליים'); expect(t).toContain('- Page: `#/groups/g1`'); expect(t).toContain('- Selector: `section.art > button.dark`'); expect(t).toContain('- Seen in: window 1440×900'); expect(t).toContain('## 2. לייבי'); expect(t).not.toMatch(/undefined|false/)
  })
})
