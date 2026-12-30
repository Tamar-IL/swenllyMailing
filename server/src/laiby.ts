/** Who may ask Laiby to write, how much, and what leaves the server. The writing itself is in writer.ts. */
import type { Block } from '../../app/src/workspace/block.ts'
import { WRITES_HOUSE, WRITES_TRIAL, writesOf, type Writes } from '../../app/src/data/plans.ts'
import type { PlanId } from '../../app/src/data/plans.ts'
import { hebrewDate } from '../../app/src/data/calendar.ts'
import type { Database, Q } from './db.ts'
import { Problem } from './studio.ts'
import { call, NoAnswer, question, read, type Ask, type Model, type Spent } from './writer.ts'

export type Writer = { key: string; model: Model; /** Dollars in a day for all businesses together. */ daily: number; /** Tests put their own here. */ call?: typeof call }
/** Dollars for a million tokens: input, cached input, output. developers.openai.com/api/docs/pricing, 2026-12-30. */
export const PRICE: Record<string, readonly [number, number, number]> = { 'gpt-6.3-astra': [8, .4, 40], 'gpt-6.2-sol': [2, .1, 10], 'gpt-6.1-terra': [1, .05, 5], 'gpt-6-luna': [.1, .01, .5] }
export const cost = (model: string, s: Spent) => { const [i, c, o] = PRICE[model]; return ((s.input - s.cached) * i + s.cached * c + s.output * o) / 1e6 }
/** Taken for a request until its real price is known: the most one answer can cost, so many at once cannot pass the ceiling together. */
const HOLD = 0.5, WAIT = 75_000
/** Counted for a call that was cut off, since its price is never told. One business may use half of the day's ceiling. */
const CUT = 0.25, SHARE = 0.5

const MONTH = "date_trunc('month', $2::timestamptz at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem'"
/** How many requests are left this month. */
export async function writesLeft(q: Q, tenant: string, now: Date): Promise<Writes> {
  const [t] = await q('select plan, trial_until from tenants where id = $1', [tenant]), [n] = await q(`select count(*)::int as n from writings where tenant_id = $1 and at >= ${MONTH} and state <> 'failed'`, [tenant, now])
  const most = !t?.plan ? WRITES_HOUSE : t.plan === 'free' && t.trial_until > now ? WRITES_TRIAL : writesOf(t.plan as PlanId)
  return { most, left: Math.max(0, most - n.n) }
}

/* What never leaves: addresses and long numbers. A mark goes in their place, and comes back as the words themselves. */
const MAIL = /[^\s@<>"'(),:;]+@[^\s@<>"'(),:;]+\.[^\s@<>"'(),:;]*[\p{L}\d]/gu, BY = '[ ./()\\-–—]{0,3}'
const PHONE = new RegExp(`(?<!\\d)(?<!\\d[.,:])(?!\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}(?!\\d))(?:(?:\\+|00)?972${BY}\\(?0?|\\(?0)(?:${BY}\\d){8,9}(?!\\d)|(?<!\\d)1${BY}[578]${BY}00(?:${BY}\\d){6}(?!\\d)|\\+\\d(?:${BY}\\d){7,14}(?!\\d)|(?<!\\d)\\d{8,}`, 'g')
const LINK = /(?:https?:\/\/|www\.)[^\s<>"'()]+|(?<![\w@.-])[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|net|org|co|il|app|info|io|me|biz|online|site|shop|store|link|xyz|ly)(?:\/[^\s<>"'()]*)?(?![\w-])/gi
export function mask() {
  const kept: string[] = [], put = (s: string) => { let i = kept.indexOf(s); if (i < 0) i = kept.push(s) - 1; return `⟦${i + 1}⟧` }
  return { out: (s: string) => s.replace(/[⟦⟧]/g, '').replace(MAIL, put).replace(PHONE, put), back: (s: string) => s.replace(/⟦(\d+)⟧/g, (_, n) => kept[+n - 1] ?? '[להשלמה]') }
}
/** The model saw marks in place of addresses and numbers, so one it writes out is invented, and so is a link that nobody gave. Each becomes a gap, and a mail with a gap is not sent. */
export const honest = (s: string, given: string) => s.replace(MAIL, '[כתובת מייל]').replace(LINK, (l) => (given.toLowerCase().includes(l.replace(/[.,!?:;]+$/, '').toLowerCase()) ? l : '[קישור]')).replace(PHONE, '[טלפון]')
const text = (v: unknown, max: number, what: string) => { if (typeof v !== 'string') throw new Problem(`${what} לא תקין`, 400); if (v.length > max) throw new Problem(`${what} ארוך מדי`, 400); return v.replace(/\u0000/g, '') }
const TYPES = ['subject', 'cover', 'heading', 'text', 'cta', 'button', 'file', 'picture', 'rule', 'gap', 'footer', 'html']
export type Request = { request: string; mail: { type: string; text: string }[]; /** The place of the one block that may change. */ only?: number; talk?: Ask['talk'] }
export function shape(raw: any): Request {
  const request = text(raw?.request, 3000, 'הבקשה').trim(); if (!request) throw new Problem('הבקשה ריקה', 400)
  if ((request.match(MAIL) ?? []).length > 3) throw new Problem('כאן כותבים דיוורים. רשימה של כתובות מוסיפים במסך ״ייבוא רשימה״', 400)
  if (!Array.isArray(raw.mail) || raw.mail.length > 60) throw new Problem('הדיוור ארוך מדי בשביל לייבי', 400)
  const mail = raw.mail.map((b: any) => { if (!TYPES.includes(b?.type)) throw new Problem('יש בדיוור חלק שלייבי לא מכירה', 400); return { type: b.type, text: b.type === 'html' ? '' : text(b.text ?? '', 20_000, 'הטקסט') } })
  if (mail.reduce((n: number, b: { text: string }) => n + b.text.length, 0) > 30_000) throw new Problem('הדיוור ארוך מדי בשביל לייבי', 400)
  const only = raw.only === undefined ? undefined : Number(raw.only); if (only !== undefined && !(Number.isInteger(only) && mail[only])) throw new Problem('החלק שנבחר כבר לא נמצא במייל', 400)
  const talk = (Array.isArray(raw.talk) ? raw.talk.slice(-8) : []).map((l: any) => ({ who: l?.who === 'laiby' ? 'laiby' as const : 'owner' as const, text: String(l?.text ?? '').slice(0, 1500) }))
  return { request, mail, talk, ...(only === undefined ? {} : { only }) }
}

export type Answer = { reply: string; title?: string; /** `from`: the place of the block it was. Without one, it is new. */ mail?: { type: string; text: string; from?: number }[]; writes: Writes }
export async function write(db: Database, w: Writer, d: { tenant: string; by: string; now: () => Date }, raw: unknown): Promise<Answer> {
  const r = shape(raw), at = d.now()
  const id = await db.system(async (q) => {
    await q("select pg_advisory_xact_lock(hashtext('laiby writes'))")
    const left = await writesLeft(q, d.tenant, at); if (!left.left) throw new Problem('הבקשות ללייבי לחודש הזה הסתיימו. אפשר להמשיך לכתוב לבד, או לעבור למסלול גדול יותר', 402)
    const [busy] = await q("select count(*)::int as n from writings where tenant_id = $1 and state = 'open' and at > $2", [d.tenant, new Date(at.getTime() - WAIT)]); if (busy.n >= 3) throw new Problem('לייבי עוד כותבת את הבקשות הקודמות', 429)
    const [day] = await q('select coalesce(sum(usd), 0)::float8 as usd, coalesce(sum(usd) filter (where tenant_id = $2), 0)::float8 as mine from writings where at > $1', [new Date(at.getTime() - 864e5), d.tenant]); if (day.mine + HOLD > w.daily * SHARE) throw new Problem('ביקשתם מלייבי הרבה היום. אפשר לכתוב לבד, או לנסות שוב מחר', 429)
    if (day.usd + HOLD > w.daily) { console.error('laiby: the daily ceiling was reached'); throw new Problem('לייבי עמוסה היום. אפשר לכתוב לבד, או לנסות שוב מחר', 503) }
    return (await q("insert into writings (tenant_id, user_id, at, state, model, usd) values ($1, $2, $3, 'open', $4, $5) returning id", [d.tenant, d.by, at, w.model.name, HOLD]))[0].id
  })
  const [t] = await db.system((q) => q('select name from tenants where id = $1', [d.tenant])), m = mask(), safe: Block[] = r.mail.map((b) => ({ type: b.type as Block['type'], text: m.out(b.text) }))
  // The number the model sees counts only the parts it is shown, which leaves out the subject.
  const n = r.only === undefined ? 0 : safe.slice(0, r.only + 1).filter((b) => b.type !== 'subject' && b.type !== 'footer').length, subject = r.only !== undefined && safe[r.only].type === 'subject'
  const ask: Ask = { business: t.name, mail: safe, talk: (r.talk ?? []).map((l) => ({ ...l, text: m.out(l.text) })), today: `${new Intl.DateTimeFormat('he-IL', { dateStyle: 'full', timeZone: 'Asia/Jerusalem' }).format(at)}, ${hebrewDate(at)}`, request: (r.only === undefined ? '' : subject ? '(רק בשורת הנושא) ' : `(רק בבלוק ${n}) `) + m.out(r.request) }
  const given = question(ask), clean = (s: string) => m.back(honest(s, given))
  let cut = 0
  const end = (state: string, s?: Spent) => db.system((q) => q('update writings set state = $2, usd = $3, input = $4, cached = $5, output = $6, ms = $7 where id = $1', [id, state, (s ? cost(w.model.name, s) : 0) + cut, s?.input ?? 0, s?.cached ?? 0, s?.output ?? 0, s?.ms ?? 0]))
  let spent: Spent | undefined; const paid = (s: Spent) => { spent = spent ? { input: spent.input + s.input, cached: spent.cached + s.cached, output: spent.output + s.output, ms: spent.ms + s.ms } : s }
  for (let turn = 0; ; turn++) try {
    const got = await (w.call ?? call)(w.key, w.model, ask, AbortSignal.timeout(60_000)); paid(got.spent)
    const out = read(got.raw, ask)
    let mail = out.mail?.map((b) => ({ type: b.type, text: clean(b.text), ...(b.from === undefined ? {} : { from: b.from }) }))
    // One part was chosen: whatever else came back changed is put back as it was.
    if (mail && r.only !== undefined) { const one = mail.find((b) => b.from === r.only); mail = r.mail.map((b, i) => ({ type: b.type as Block['type'], text: i === r.only && one ? one.text : b.text, from: i })) }
    await end('done', spent); return { reply: clean(out.reply), ...(mail ? { mail, title: clean(out.title!) } : {}), writes: await db.system((q) => writesLeft(q, d.tenant, d.now())) }
  } catch (e) {
    const why = (e as Error).message; if (e instanceof NoAnswer) paid(e.spent); else if (!(e instanceof SyntaxError) && !/^\d{3} |^no reply|^an empty mail/.test(why)) cut += CUT
    if (turn === 0 && (/^(429|5\d\d) /.test(why) && !/quota|credit/i.test(why) || e instanceof SyntaxError)) { await new Promise((ok) => setTimeout(ok, w.call ? 0 : 1500)); continue }
    await end('failed', spent); console.error('laiby did not answer:', why.slice(0, 200)); throw new Problem('לייבי לא הצליחה לענות עכשיו. הטיוטה נשארה כפי שהייתה, ואפשר לנסות שוב', 503)
  }
}
