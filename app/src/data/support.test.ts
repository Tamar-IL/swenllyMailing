import { describe, expect, it } from 'vitest'
import { topicOf } from './ask'
import { SUPPORT_MAX, supportError, write, type Draft } from './support'

describe('a message to support', () => {
  it('a second try keeps the id; new words get a new one', () => {
    let n = 0; const d: Draft = { id: '', text: '' }, id = () => 'm' + ++n
    write(d, 'שלום', id); expect(d.id).toBe('m1'); write(d, 'שלום ', id); expect(d.id).toBe('m1'); write(d, 'שלום רב', id); expect(d.id).toBe('m2')
  })
  it('refuses an empty and a too long message', () => { expect(supportError('  ')).toBeTruthy(); expect(supportError('א'.repeat(SUPPORT_MAX + 1))).toBeTruthy(); expect(supportError('א'.repeat(SUPPORT_MAX))).toBeUndefined() })
  it('Laiby knows when a person wants a person', () => { for (const t of ['איך פונים לתמיכה?', 'אני רוצה לדבר עם נציג', 'יש תקלה באתר']) expect(topicOf(t)).toBe('support'); expect(topicOf('כתבי מייל על תמיכה בקהילה')).toBeUndefined() })
})
