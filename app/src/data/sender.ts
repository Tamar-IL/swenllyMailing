/** MOCK delivery. Moves "sending" campaigns forward and starts scheduled ones when their time comes. Sends nothing. */
import { contentOf } from './content'
import { commit, db } from './db'
import { advanceSend, beginSend } from './ops'

let timer = 0
export function runSender() {
  if (timer) return
  timer = window.setInterval(() => {
    const now = new Date().toISOString()
    let next = db()
    for (const c of next.campaigns) {
      if (c.status === 'scheduled' && c.at! <= now) next = beginSend(next, c.id, contentOf(c), c.title)
      else if (c.status === 'sending') next = advanceSend(next, c.id)
    }
    if (next !== db()) commit(next)
  }, 700)
}
