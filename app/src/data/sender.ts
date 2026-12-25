/** MOCK delivery. Moves "sending" campaigns forward and starts scheduled ones when their time comes. Sends nothing. */
import { commit, db } from './db'
import { advanceSend, runDue } from './ops'

let timer = 0
export function runSender() {
  if (timer) return
  timer = window.setInterval(() => {
    let next = db()
    for (const c of next.campaigns) {
      if (c.status === 'scheduled') next = runDue(next, c.id)
      else if (c.status === 'sending') next = advanceSend(next, c.id)
    }
    if (next !== db()) commit(next)
  }, 700)
}
