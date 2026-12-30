import { describe, expect, it } from 'vitest'
import type { Block } from '../workspace/block'
import { contentError } from './campaign'

describe('a mail with a gap that was left to fill', () => {
  const mail = (text: string, subject = 'סדנה'): Block[] => [{ type: 'subject', text: subject }, { type: 'text', text }]
  it('is not sent, and says which one', () => { expect(contentError(mail('יום שני, [תאריך], בשעה 20:00'))).toBe('נשאר להשלים [תאריך]'); expect(contentError(mail('שלום', 'סדנה ב[עיר]'))).toBe('נשאר להשלים [עיר]') })
  it('other brackets are fine', () => { for (const t of ['שלום {שם}', 'סעיף [1]', '(בערך) שעה', 'סוגר ] לבד [']) expect(contentError(mail(t))).toBeUndefined() })
})
