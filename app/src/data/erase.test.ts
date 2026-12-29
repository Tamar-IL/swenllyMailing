import { describe, expect, it } from 'vitest'
import { apply } from './actions'
import { importBatch, review } from './importer'
import { mayDo } from './roles'
import { seed } from './seed'
import { BUSINESS, ready, STATEMENTS } from './legal'

describe('erasing a person', () => {
  it('takes them off every list, and an old file does not bring them back', () => {
    const db = seed(), p = db.subscribers[0], next = apply(db, { do: 'erase', id: p.id }) as typeof db
    expect(JSON.stringify(next)).not.toContain(p.email); expect(next.subscribers).toHaveLength(db.subscribers.length - 1)
    expect(apply(next, { do: 'add', id: 'x', email: p.email, name: '', groups: [] })).toHaveProperty('error'); expect(apply(next, { do: 'address', id: next.subscribers[0].id, email: p.email })).toHaveProperty('error')
    expect(importBatch(next, [{ line: 1, email: p.email, name: '', verdict: 'new' }], '', 'x').subscribers).toHaveLength(next.subscribers.length)
    expect(review([[p.email]], false, ['email'], {}, next)[0].verdict).toBe('left'); expect(apply({ ...next, held: [{ id: 'h', email: p.email, name: '', group: 'all', at: '', text: '', reason: '' }] }, { do: 'admit', id: 'h' })).toHaveProperty('error')
  })
  it('is for full managers alone', () => { expect([mayDo({ role: 'admin' }, 'erase'), mayDo({ role: 'manager' }, 'erase'), mayDo({ role: 'manager' }, 'remove'), mayDo({ role: 'admin' }, 'constructor')]).toEqual([true, false, true, false]) })
})
describe('the public statements', () => {
  it('say what is missing instead of making it up', () => { expect(ready()).toBe(Object.values(BUSINESS).every(Boolean)); if (!ready()) expect(JSON.stringify(STATEMENTS)).toContain('[להשלמה: ') })
})
