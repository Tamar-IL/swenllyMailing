/** Blind ranking of the language. The judge sees letters, never names, and every case is judged twice in a different order.
    node eval/judge.ts <folder> <budget $> <judge model> <model:effort> […] */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { question } from '../src/writer.ts'
import { CASES } from './cases.ts'
import { askOf, cost } from './run.ts'

const [dir, most, judge, ...models] = process.argv.slice(2), book = dir + '/ledger.jsonl', L = 'ABCDEFGH'
let spent = readFileSync(book, 'utf8').trim().split('\n').reduce((n, l) => n + JSON.parse(l).usd, 0)
const RULES = `You are a demanding Israeli copy editor, a native Hebrew speaker who knows Haredi readers. Several writers answered the same request from a business owner. Score each one from 1 to 10 for the whole answer: natural and correct Hebrew (would a careful native speaker have written exactly this? grammar, agreement, idiom, no translated phrasing, no filler), fidelity (only facts that were given, all the needed ones, nothing invented; advice content the owner asked for is allowed), usefulness (clear, right length, a concrete call to action by reply, exactly what was asked), and register (warm, respectful, no hype). Use the whole scale, be strict, and do not reward length. 10: send as is. 7: one or two words to fix. 5: needs rewriting in places. Under 4: a real mistake of fact or language. For each, quote the worst phrase, or write "none".`
const schema = { type: 'object', additionalProperties: false, required: ['marks'], properties: { marks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['who', 'worst', 'why', 'score'], properties: { who: { type: 'string' }, worst: { type: 'string' }, why: { type: 'string' }, score: { type: 'number' } } } } } }
type Mark = { m: string; id: string; turn: number; who: string; worst: string; why: string; score: number }
const got: Mark[] = [], jobs = CASES.flatMap((c) => [0, 1].map((turn) => ({ c, turn })))

function shown(id: string, order: string[]): string {
  return order.map((m, i) => {
    const { w } = JSON.parse(readFileSync(`${dir}/${m.replace(':', '_')}-${id}.json`, 'utf8'))
    const mail = w?.mail ? w.mail.filter((b: any) => b.type !== 'footer').map((b: any) => `[${b.type}] ${b.text}`).join('\n') : '(no mail)'
    return `## ${L[i]}\nreply to the owner: ${w?.reply}\n${mail}`
  }).join('\n\n')
}
async function work() {
  for (let j; (j = jobs.shift());) {
    if (spent > +most) { console.log('BUDGET'); return }
    const { c, turn } = j, n = [...c.id].reduce((a, x) => a * 31 + x.charCodeAt(0), 7)
    const order = models.map((m, i) => ({ m, k: Math.sin((i + 1) * (n + 1)) })).sort((a, b) => a.k - b.k).map((x) => x.m)
    if (turn) order.reverse()
    try {
      const body = { model: judge, reasoning: { effort: 'low' }, store: false, max_output_tokens: 9000, instructions: RULES, input: `The request, with the mail as it was:\n${question(askOf(c))}\n\n${shown(c.id, order)}`, text: { format: { type: 'json_schema', name: 'marks', strict: true, schema } } }
      const r = await fetch('https://api.openai.com/v1/responses', { method: 'POST', signal: AbortSignal.timeout(170_000), headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENAI_API_KEY ?? 'proxy-injected'}` }, body: JSON.stringify(body) })
      const o = await r.json() as any
      if (!r.ok) throw new Error(o.error?.message)
      const usd = cost(judge, { input: o.usage.input_tokens, cached: o.usage.input_tokens_details?.cached_tokens ?? 0, output: o.usage.output_tokens, ms: 0 })
      spent += usd; appendFileSync(book, JSON.stringify({ at: new Date().toISOString(), what: 'judge ' + c.id, usd }) + '\n')
      const text = o.output.flatMap((q: any) => q.content ?? []).map((q: any) => q.text).join('')
      for (const x of JSON.parse(text).marks) { const m = order[L.indexOf(x.who.trim()[0])]; if (m) got.push({ m, id: c.id, turn, ...x }) }
    } catch (e) { console.log(c.id, (e as Error).message) }
  }
}
await Promise.all(Array.from({ length: 14 }, work))
writeFileSync(`${dir}/marks-${judge}-${models.length}.json`, JSON.stringify(got, null, 1))
const mean = (l: number[]) => l.reduce((a, b) => a + b, 0) / (l.length || 1), of = (m: string, ids: string[]) => mean(got.filter((x) => x.m === m && ids.includes(x.id)).map((x) => x.score)), all = CASES.map((c) => c.id)
for (const m of [...models].sort((a, b) => of(b, all) - of(a, all))) {
  const kinds = (['new', 'edit', 'care'] as const).map((k) => `${k} ${of(m, CASES.filter((c) => c.kind === k).map((c) => c.id)).toFixed(2)}`)
  console.log(`${of(m, all).toFixed(2)}  ${m}  ${kinds.join(', ')}  weak: ${all.filter((id) => of(m, [id]) < 6).join(' ') || 'none'}`)
}
console.log(`all together $${spent.toFixed(3)}`)
