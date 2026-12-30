/** The packages: what each one allows, and what it never touches. */
import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import type { Action } from '../../app/src/data/actions.ts'
import { startDue } from '../src/campaigns.ts'
import { flush } from '../src/mail.ts'
import { perform, state } from '../src/people.ts'
import { changeBusiness } from '../src/opening.ts'
import { allowance } from '../src/plans.ts'
import { changeTeam } from '../src/team.ts'
import { DOMAIN, setup, userOf } from './kit.ts'

const OWNER = 'owner@studio.example', WED = new Date('2026-12-30T10:00:00+02:00'), DAY = 864e5, MAIL = [{ type: 'subject', text: 'חדשות' }, { type: 'text', text: 'שלום לכולם' }]
let k: Awaited<ReturnType<typeof setup>>
beforeEach(async () => { k = await setup() }); after(() => k.db.close())
const act = (a: object, now = WED) => k.db.tenant(k.tenant, (q) => perform(q, { tenant: k.tenant, domain: DOMAIN, now, base: 'https://x.example' }, a as Action))
const put = (plan: string | null, tier = 0, trial?: Date) => k.db.system((q) => q('update tenants set plan = $2, tier = $3, trial_until = $4 where id = $1', [k.tenant, plan, tier, trial ?? null]))
const some = (n: number, from = 0, now = WED) => act({ do: 'import', people: Array.from({ length: n }, (_, i) => ({ id: 's' + (i + from), email: `p${i + from}@post.example`, name: '' })), group: '', source: 'מחברת', at: '' }, now)
const send = (id = 'c1', now = WED) => act({ do: 'send', id, title: id, audience: 'all', content: MAIL }, now)
const stands = (now = WED) => k.db.tenant(k.tenant, (q) => allowance(q, k.tenant, now)), one = async (sql: string) => (await k.db.system((q) => q(sql)))[0]

describe('packages', () => {
  it('a business the operator opened has no limit', async () => { await some(600); await send(); assert.equal(await stands(), undefined); assert.equal((await k.db.tenant(k.tenant, (q) => state(q, k.tenant, DOMAIN, WED))).studio.plan, undefined) })
  it('free: 250 people by hand and from a file, all or nothing; those already here do not count again', async () => {
    await put('free'); await some(249); await assert.rejects(some(2, 249), /עד 250 מנויים/); assert.equal((await one('select count(*)::int as n from subscribers')).n, 249); await some(250); await assert.rejects(act({ do: 'add', id: 'x', email: 'x@post.example', name: '', groups: [] }), /עד 250/); await some(250)
    assert.deepEqual((({ people, mostPeople, mostMails }) => ({ people, mostPeople, mostMails }))((await stands())!), { people: 250, mostPeople: 250, mostMails: 2500 })
  })
  it('a list that grew over the package waits, and goes out after the package grew', async () => {
    await some(260); await put('free'); await assert.rejects(send(), /צריך מסלול גדול יותר/); assert.equal((await one('select count(*)::int as n from campaigns')).n, 0, 'nothing is left half way'); await put('business', 500); await send(); assert.equal((await stands())!.mails, 260)
  })
  it('the mails of a month are counted, also those that still wait, and start again with the month in Israel', async () => {
    await put('free'); await some(200); await send(); await k.db.system((q) => q("update deliveries set status = 'sent', sent_at = $1", [new Date('2026-12-31T21:00:00Z')])); for (let i = 1; i < 12; i++) await k.db.system((q) => q("insert into campaigns (tenant_id, id, title, subject, content, status, audience, updated_at, at, audience_name, results) select tenant_id, $1, title, subject, content, 'sent', audience, updated_at, at, audience_name, results from campaigns where id = 'c1'", ['o' + i]))
    await k.db.system((q) => q("insert into deliveries (tenant_id, campaign_id, subscriber_id, email, next_at, status, sent_at) select d.tenant_id, c.id, d.subscriber_id, d.email, d.next_at, 'delivered', d.sent_at from deliveries d, campaigns c where c.id like 'o%'"))
    const late = new Date('2026-12-31T21:30:00Z'), next = new Date('2026-12-31T22:30:00Z'); assert.equal((await stands(late))!.mails, 2400); assert.equal((await stands(late))!.renews, '2026-12-31T22:00:00.000Z'); assert.equal((await stands(next))!.mails, 0)
    await assert.rejects(send('c2', new Date('2026-12-31T09:00:00+02:00')), /נשארו החודש 100/)
  })
  it('planning looks at the package of that day; a planned mail that no longer fits returns to the drafts and says why', async () => {
    await put('free', 0, new Date(WED.getTime() + 2 * DAY)); await some(300); const plan = (at: string, id: string) => act({ do: 'plan', id, title: id, audience: 'all', content: MAIL, at }); await plan('2026-12-31T10:00:00+02:00', 'in'); await assert.rejects(plan('2027-01-05T10:00:00+02:00', 'after'), /עד 250/)
    await put('free'); const at = new Date('2026-12-31T10:01:00+02:00'); await startDue(k.db, DOMAIN, at); assert.equal((await one("select status from campaigns where id = 'in'")).status, 'draft'); await flush(k.db, k.provider, at); assert.match(k.sent.at(-1)!.text, /כדי לשלוח צריך מסלול גדול יותר/)
  })
  it('the team: two on free, and an invitation already waiting is not counted twice', async () => {
    await put('free'); const site = { db: k.db, domain: DOMAIN, base: 'https://x.example' } as any, w = { id: await userOf(k), email: OWNER, name: '', tenant: k.tenant, role: 'admin', second: WED, stage: 'ready', secondAt: WED, has: true } as any, invite = (...emails: string[]) => changeTeam(site, w, { do: 'invite', emails, role: 'viewer' } as any, WED)
    await assert.rejects(invite('a@post.example', 'b@post.example'), /עד 2 אנשים/); await invite('a@post.example'); await invite('a@post.example'); await assert.rejects(invite('b@post.example'), /עד 2/); await put('pro', 500); await invite('b@post.example')
  })
  it('only the founder sets a package, only a real one, and it ends the trial', async () => {
    const w = { id: await userOf(k), email: OWNER, tenant: k.tenant, role: 'admin', second: WED, stage: 'ready', secondAt: WED, has: true } as any, set = (o: object, who = w) => changeBusiness(k.db, who, OWNER, DOMAIN, { do: 'plan', id: k.tenant, ...o } as any, WED)
    await put('free', 0, new Date(WED.getTime() + DAY)); await assert.rejects(set({ plan: 'pro', tier: 500 }, { ...w, email: 'dina@post.example' })); for (const bad of [{ plan: 'gold' }, { plan: 'pro' }, { plan: 'business', tier: 7 }, { plan: 'constructor', tier: 500 }]) await assert.rejects(set(bad), /לא תקין/)
    await set({ plan: 'business', tier: 1000 }); const a = (await stands())!; assert.deepEqual([a.plan, a.tier, a.trial, a.mostMails], ['business', 1000, undefined, 10_000]); await set({}); assert.equal(await stands(), undefined)
  })
})
