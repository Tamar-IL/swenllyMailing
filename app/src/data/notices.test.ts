import { describe, expect, it } from 'vitest'
import type { Entry } from './activity'
import { known } from './activity'
import { actionsFor, gather, SORTS, sortsFor, unread } from './notices'

const e = (id: string, what: string, at: string, more: Partial<Entry> = {}): Entry => ({ id, at, by: 'mail', do: what, facts: {}, ...more }), day = (iso: string) => iso.slice(0, 10)
describe('the bell', () => {
  it('names only actions that the log knows', () => { for (const s of Object.values(SORTS)) for (const a of s.do) expect(known, a).toContain(a) })
  it('gathers what is alike on one day, and keeps the rest apart', () => {
    const v = { seen: '2026-12-29T08:00', off: [], items: [e('5', 'joined', '2026-12-29T09:00', { to: 'subscribers/a' }), e('4', 'missed', '2026-12-29T07:00', { to: 'campaigns/c' }), e('3', 'joined', '2026-12-29T06:00'), e('2', 'joined', '2026-12-28T06:00', { to: 'subscribers/b' }), e('1', 'missed', '2026-12-28T05:00')] }, l = gather(v, day)
    expect(l.map((x) => [x.title, x.n, x.fresh, x.to])).toEqual([['2 הצטרפויות במייל', 2, true, 'subscribers'], ['דיוור שלא יצא בזמן', 1, false, 'campaigns/c'], ['הצטרפות במייל', 1, false, 'subscribers/b'], ['דיוור שלא יצא בזמן', 1, false, 'campaigns']]); expect(unread(l)).toBe(1)
  })
  it('a day counted by the server is one line', () => { const [x] = gather({ seen: '', off: [], items: [{ ...e('9', 'joined', '2026-12-29T09:00', { to: 'subscribers/a' }), n: 500 }] }, day); expect([x.title, x.to]).toEqual(['500 הצטרפויות במייל', 'subscribers']) })
  it('a role never hears what it may not read', () => {
    expect(sortsFor('viewer')).not.toContain('changes'); expect(sortsFor('manager')).toContain('changes'); expect(sortsFor('manager')).not.toContain('team'); expect(sortsFor('admin')).toHaveLength(Object.keys(SORTS).length)
    expect(actionsFor('admin', ['joined'])).not.toContain('joined')
  })
})
