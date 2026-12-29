import { createHash, timingSafeEqual } from 'node:crypto'
export const sha = (s: string) => createHash('sha256').update(s).digest('hex')
/** Compares without telling, by the time it takes, how much was right. */
export const same = (a: string, b: string) => { const x = Buffer.from(sha(a)), y = Buffer.from(sha(b)); return timingSafeEqual(x, y) }
