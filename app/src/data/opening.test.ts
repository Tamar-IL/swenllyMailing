import { describe, expect, it } from 'vitest'
import { businessError, daysFor, dayRoom, firstHandle, handleError, unhealthy } from './opening'

describe('opening a business', () => {
  it('suggests an address from an English name, and otherwise from the mail address', () => {
    expect(firstHandle('Dina Art & Co.', 'x@a.example')).toBe('dina-art-co'); expect(firstHandle('חוגי דינה', 'Dina.Levi+x@a.example')).toBe('dina-levi'); expect(firstHandle('', 'info@a.example')).toBe(''); expect(firstHandle('Laiby', 'a@a.example')).toBe('')
  })
  it('keeps names that belong to us', () => { for (const h of ['support', 'no-reply', 'laiby-help', 'a', '-a', 'a_b', '']) expect(handleError(h)).toBeTruthy(); expect(handleError(' Dina ')).toBeUndefined(); for (const n of ['', 'צוות לייבי', 'www.bank.example', 'x'.repeat(61)]) expect(businessError(n)).toBeTruthy(); for (const n of ['סטודיו אגוז', 'ליבי עיצובים', 'Gal Albi Ltd.', 'א.ב. הדפסות', 'Café 77']) expect(businessError(n), n).toBeUndefined(); for (const n of ['L\u200Baiby', 'Ｌａｉｂｙ', 'bit.ly/x', 'Lаiby', 'La1by', 'תמיכת לייבי']) expect(businessError(n), n).toBeTruthy(); for (const h of ['1aiby', 'l-aiby', 'lalby', 'leumi', 'dmarc']) expect(handleError(h), h).toBeTruthy() })
  it('grows with every good day, up to a ceiling', () => { expect([0, 150, 200, 9000, 50_000].map(dayRoom)).toEqual([200, 300, 400, 18_000, 20_000]); expect(daysFor(200, 200, 200)).toBe(1); expect(daysFor(700, 200, 200)).toBe(3); expect(daysFor(601, 200, 200)).toBe(3); expect(daysFor(50, 200, 0)).toBe(2) })
  it('is stopped for returned mail and for spam, not for a small accident', () => { expect(unhealthy(49, 20, 0)).toBeUndefined(); expect(unhealthy(50, 6, 0)).toBe('bounce'); expect(unhealthy(100, 0, 3)).toBe('spam'); expect(unhealthy(5000, 10, 3)).toBeUndefined(); expect(unhealthy(0, 0, 0)).toBeUndefined() })
})
