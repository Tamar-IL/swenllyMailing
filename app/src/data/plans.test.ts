import { describe, expect, it } from 'vitest'
import { limitsOf, mailsOf, overLimit, price, dollars, tierFor, TIERS, type Allowance } from './plans'

const NOW = new Date('2026-12-30T10:00:00Z'), base: Allowance = { plan: 'free', tier: 0, people: 100, mostPeople: 250, mails: 2400, mostMails: 2500, renews: '' }
describe('packages', () => {
  it('a price for every size, growing, and the larger package always costs more', () => {
    let was = 0
    for (const t of TIERS) { const b = price('business', t, false), p = price('pro', t, false); expect(b.month).toBeGreaterThan(was); expect(p.month).toBeGreaterThan(b.month); was = b.month }
  })
  it('a year is twelve months less a tenth, to the cent', () => { expect(price('business', 500, true)).toEqual({ month: 1080, full: 1200, total: 12_960, paid: 15_293 }); expect(dollars(1080)).toBe('$10.80'); expect(dollars(12_960)).toBe('$129.60'); expect(dollars(124_900)).toBe('$1,249') })
  it('the size that holds a list', () => { expect([tierFor(0), tierFor(500), tierFor(501), tierFor(50_000), tierFor(50_001)]).toEqual([500, 500, 1000, 50_000, undefined]) })
  it('a trial opens everything, and then it is free by itself', () => {
    const k = { plan: 'free' as const, tier: 0, trialUntil: new Date(NOW.getTime() + 1) }; expect(limitsOf(k, NOW)).toMatchObject({ mostPeople: 1000 }); expect(limitsOf(k, NOW).mostMails).toBeUndefined()
    expect(limitsOf(k, k.trialUntil)).toMatchObject({ mostPeople: 250, mostMails: 2500, mostSeats: 2 }); expect(mailsOf('business', 2500)).toBe(25_000); expect(mailsOf('pro', 500)).toBeUndefined()
  })
  it('a send that does not fit is refused as a whole, with the numbers', () => { expect(overLimit(base, 100)).toBeUndefined(); expect(overLimit(base, 101)).toContain('נשארו החודש 100'); expect(overLimit({ ...base, people: 251 }, 1)).toContain('עד 250'); expect(overLimit(undefined, 1e6)).toBeUndefined() })
})
