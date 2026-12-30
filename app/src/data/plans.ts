/** The packages: what each one holds and costs. Pure, and shared with the server, which enforces the limits. Change a price here and nowhere else.
    Built like MailerLite's (checked 2026-12-30): the price follows the size of the list, and every package has every feature. Prices are its own, in dollars
    and before VAT. */
export type PlanId = 'free' | 'business' | 'pro'
export const TIERS = [500, 1000, 2500, 5000, 10_000, 15_000, 20_000, 30_000, 40_000, 50_000] as const
/** Dollars a month, before VAT, one for each size. */
const PRICES: Record<'business' | 'pro', readonly number[]> = { business: [12, 19, 33, 49, 89, 129, 159, 229, 269, 319], pro: [25, 39, 49, 69, 129, 179, 219, 279, 329, 389] }
export const FREE = { people: 250, mails: 2500 }, TRIAL = { days: 14, people: 1000 }, YEARLY_OFF = 10, VAT = 18
export const PLANS: Record<PlanId, { name: string; text: string; seats?: number }> = {
  pro: { name: 'מקצועי', text: 'למי ששולחים הרבה, ולצוותים' },
  business: { name: 'עסקי', text: 'לעדכונים קבועים לרשימה' },
  free: { name: 'חינם', text: 'להתחיל, ולהכיר', seats: 2 },
}
PLANS.business.seats = 3
export const isTier = (n: unknown): n is number => TIERS.includes(n as never)
/** The smallest size that holds so many people. Undefined: more than the packages hold. */
export const tierFor = (people: number) => TIERS.find((t) => t >= people)
/** In cents, so nothing is lost on the way. `month` is what one month costs, `total` what is paid at once, `paid` the same with VAT. */
export function price(plan: 'business' | 'pro', tier: number, yearly: boolean): { month: number; total: number; full: number; paid: number } {
  const full = PRICES[plan][TIERS.indexOf(tier as never)] * 100, month = yearly ? Math.round(full * (100 - YEARLY_OFF) / 100) : full
  const total = yearly ? month * 12 : month; return { month, full, total, paid: Math.round(total * (100 + VAT) / 100) }
}
export const dollars = (cents: number) => { const [a, b] = (cents / 100).toFixed(2).split('.'), n = Number(a).toLocaleString('en-US'); return '$' + (b === '00' ? n : `${n}.${b}`) }
/** Undefined: as many as they like, in fair use. */
export const mailsOf = (plan: PlanId, tier: number) => (plan === 'free' ? FREE.mails : plan === 'business' ? tier * 10 : undefined)

/** Requests to Laiby in a month. Each one costs us about two cents. */
export type Writes = { most: number; left: number }
export const WRITES_TRIAL = 50, WRITES_HOUSE = 2000
export const writesOf = (plan: PlanId) => ({ free: 10, business: 100, pro: 500 })[plan]

/** Where a business stands. Without one, nothing is limited: whoever runs Laiby, and businesses it opened itself. */
export type Allowance = { plan: PlanId; tier: number; /** Until then everything is open, for a list of up to a thousand. */ trial?: string; people: number; mostPeople: number; mails: number; mostMails?: number; mostSeats?: number; /** When the count of mails starts again. */ renews: string }
export type Kept = { plan: PlanId; tier: number; trialUntil?: Date }
export function limitsOf(k: Kept, now: Date): Pick<Allowance, 'plan' | 'tier' | 'trial' | 'mostPeople' | 'mostMails' | 'mostSeats'> {
  if (k.plan === 'free' && k.trialUntil && k.trialUntil > now) return { plan: 'free', tier: TRIAL.people, trial: k.trialUntil.toISOString(), mostPeople: TRIAL.people }
  return { plan: k.plan, tier: k.tier, mostPeople: k.plan === 'free' ? FREE.people : k.tier, mostMails: mailsOf(k.plan, k.tier), mostSeats: PLANS[k.plan].seats }
}
const n = (x: number) => x.toLocaleString('en-US')
/** Why this mail cannot go out now. Nothing is ever sent to a part of the list. */
export function overLimit(a: Allowance | undefined, audience: number): string | undefined {
  if (!a) return
  if (a.people > a.mostPeople) return `ברשימה ${n(a.people)} מנויים, והמסלול כולל עד ${n(a.mostPeople)}. כדי לשלוח צריך מסלול גדול יותר`
  if (a.mostMails !== undefined && a.mails + audience > a.mostMails) return `נשארו החודש ${n(Math.max(0, a.mostMails - a.mails))} מיילים, והדיוור הזה הוא ל־${n(audience)}. אפשר להגדיל את המסלול, או לשלוח בחודש הבא`
}
