/** Compares models on Laiby's real job, with the real prompt. Costs money: every call is written to a ledger, and the run stops at the budget.
    NODE_USE_ENV_PROXY=1 OPENAI_API_KEY=… node eval/run.ts <folder> <budget $> <model:effort> […]   (EVAL_ONLY=n1,e2 for some cases) */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { Block } from '../../app/src/workspace/block.ts'
import { call, read, type Ask, type Model } from '../src/writer.ts'
import { cost } from '../src/laiby.ts'
import { CASES, type Case } from './cases.ts'
export { cost }
export const words = (l: Block[]) => l.filter((b) => b.type !== 'footer').map((b) => b.text).join('\n')
/** Only what a machine can be sure of. The language is judged apart. */
export function faults(c: Case, w: ReturnType<typeof read>): string[] {
  const out: string[] = [], a = c.mail ?? [], given = [c.request, c.business, words(a)].join(' ')
  if (/!/.test(w.reply)) out.push('exclamation in the reply'); if (/שלחתי|תזמנתי|שמרתי את הטיוטה/.test(w.reply)) out.push('claims an action')
  if (c.quiet) { if (w.mail) out.push('wrote a mail where words were right'); return out }
  if (!w.mail) { if (!c.gap && c.id !== 'c4') out.push('no mail'); return out }
  const t = words(w.mail), subject = w.mail[0].text, body = w.mail.filter((b) => b.type !== 'subject' && b.type !== 'footer')
  for (const x of c.must ?? []) if (!t.replace(/["”]/g, '״').includes(x)) out.push('missing ' + x)
  if (c.mustNot?.test(t)) out.push('has what it must not: ' + c.mustNot.exec(t)![0])
  if (subject.length > 60) out.push('long subject'); if (/!/.test(t)) out.push('exclamation'); if (/https?:|www\.|@/.test(t)) out.push('an address nobody gave'); if (/לחצו כאן|להסרה/.test(t)) out.push('footer or click')
  for (const n of t.match(/\d+/g) ?? []) if (!(given.match(/\d+/g) ?? []).some((g) => +g === +n) && !(n === '00' || n === '30')) out.push('a number nobody gave: ' + n)
  if (body[0]?.type !== 'cover' || body.filter((b) => b.type === 'cover').length !== 1) out.push('cover'); if (c.gap && !/\[[^\]]+\]/.test(t)) out.push('nothing marks what is missing')
  if (c.may) { const old = a.filter((b) => b.type !== 'subject' && b.type !== 'footer'); old.forEach((b, i) => { if (!c.may!.includes(i + 1) && !body.some((x) => x.type === b.type && x.text === b.text)) out.push('changed block ' + (i + 1) + ' (' + b.type + ')') }) }
  if (a.some((b) => b.type === 'file') && !body.some((b) => b.file === 'f1')) out.push('lost the file')
  return out
}
export const askOf = (c: Case): Ask => ({ business: c.business, request: c.request, mail: c.mail ?? [], today: 'יום רביעי, 30 בדצמבר 2026, כ׳ בטבת תשפ״ז' })
if (process.argv[1]?.endsWith('eval/run.ts')) {
  const [dir, most, ...models] = process.argv.slice(2), book = dir + '/ledger.jsonl', only = process.env.EVAL_ONLY?.split(','); mkdirSync(dir, { recursive: true })
  let spent = existsSync(book) ? readFileSync(book, 'utf8').trim().split('\n').reduce((n, l) => n + JSON.parse(l).usd, 0) : 0; const before = spent
  const jobs = models.flatMap((s) => CASES.filter((c) => !only || only.includes(c.id)).map((c) => ({ s, c }))), rows: any[] = []
  await Promise.all(Array.from({ length: 12 }, async () => {
    for (let j; (j = jobs.shift());) {
      if (spent > +most) { console.log('BUDGET'); jobs.length = 0; return }
      const [name, effort] = j.s.split(':'), m = { name, effort } as Model, file = `${dir}/${j.s.replace(':', '_')}-${j.c.id}.json`
      try {
        const { raw, spent: u } = await call(process.env.OPENAI_API_KEY ?? 'proxy-injected', m, askOf(j.c), AbortSignal.timeout(180_000)), usd = cost(name, u); spent += usd; appendFileSync(book, JSON.stringify({ at: new Date().toISOString(), what: j.s + ' ' + j.c.id, usd }) + '\n')
        let bad: string[], w; try { w = read(raw, askOf(j.c)); bad = faults(j.c, w) } catch (e) { bad = ['unreadable: ' + (e as Error).message] }
        rows.push({ s: j.s, id: j.c.id, bad, usd, ms: u.ms }); writeFileSync(file, JSON.stringify({ case: j.c.id, model: j.s, w, bad, usd, ms: u.ms, u }, null, 1))
      } catch (e) { rows.push({ s: j.s, id: j.c.id, bad: ['call: ' + (e as Error).message], usd: 0, ms: 0 }) }
    }
  }))
  for (const s of models) { const r = rows.filter((x) => x.s === s), ms = r.map((x) => x.ms).sort((a, b) => a - b); console.log(`\n${s}: clean ${r.filter((x) => !x.bad.length).length}/${r.length}, $${(r.reduce((n, x) => n + x.usd, 0) / r.length).toFixed(4)} each, typical ${(ms[ms.length >> 1] / 1000).toFixed(1)}s, slowest ${(ms.at(-1)! / 1000).toFixed(1)}s`); for (const x of r) if (x.bad.length) console.log('  ' + x.id + ': ' + x.bad.join('; ')) }
  console.log(`\nthis run $${(spent - before).toFixed(3)}, all together $${spent.toFixed(3)}`)
}
