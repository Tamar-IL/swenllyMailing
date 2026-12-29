import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEMO_ME } from './roles'
import { STUDIO } from './seed'

/** Answers wait here until the test lets them through. */
let states: ((ok?: boolean) => void)[], acts: (() => void)[]
const lets = () => new Promise((r) => setTimeout(r, 5)), body = () => ({ studio: STUDIO, held: [], subscribers: [], groups: [], campaigns: [], files: [], requests: [], owner: 'o@x.example', me: DEMO_ME, business: 'b' })
beforeEach(() => {
  states = []; acts = []; vi.resetModules()
  vi.doMock('./api', async (real) => ({ ...(await real<object>()), connected: true, api: { state: () => new Promise((yes, no) => { states.push((ok = true) => (ok ? yes(body()) : no(new Error('x')))) }), act: () => new Promise((yes) => { acts.push(() => yes({ ok: true })) }) } }))
  vi.doMock('./space', () => ({ enterSpace: () => false, spaced: (s: string) => s }))
})
afterEach(() => { vi.doUnmock('./api'); vi.doUnmock('./space') })

it.each([true, false])('a load overtaken by an action waits for the one after the action, never for itself (first answer good: %s)', async (good) => {
  const { load, send } = await import('./db'); let done = ''
  const first = load(true).then(() => { done = 'in' }, (e: Error) => { done = e.message }), acted = send({ do: 'x' } as never)
  await lets(); states[0](good); await lets(); expect(done).toBe('')
  acts[0](); await acted; await lets(); expect(states.length).toBe(2); expect(done).toBe('')
  states[1](); await first; expect(done).toBe('in')
})
