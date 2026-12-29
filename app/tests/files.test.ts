import { describe, expect, it } from 'vitest'
import { askLink, askSubject, cleanName, fileAddress, fileError, titleOf } from '../src/data/files'
import { topicOf } from '../src/data/ask'
import { seed } from '../src/data/seed'
import { revert } from '../src/data/undo'
import { contentError } from '../src/data/campaign'

describe('files by mail', () => {
  it('a new name can be undone', () => { const a = seed(), b = { ...a, files: a.files.map((f, i) => (i ? f : { ...f, title: 'אחר' })) }; expect(revert(b, a, b).files[0].title).toBe(a.files[0].title); expect(revert(b, a, b)).not.toBe(b) })
  it('tells a question from a request to write', () => { expect(topicOf('קניתי דומיין, איך מחברים?')).toBe('domain'); expect(topicOf('כתבי מייל על הדומיין החדש')).toBeUndefined(); expect(topicOf('תוסיפי משפט שאפשר לבקש קובץ')).toBeUndefined() })

  it('writes the request so it survives any mail program', () => {
    const u = new URL(askLink(fileAddress({ handle: 'egoz', domain: 'laiby.app' }, 'abcdefghijklmnop'), 'מחירון & תנאים?'))
    expect(u.pathname).toBe('egoz+abcdefghijklmnop@laiby.app'); expect(u.searchParams.get('subject')).toBe(askSubject('מחירון & תנאים?')); expect(u.search).not.toMatch(/\+|"/)
  })
  it('cleans names and explains what cannot be sent', () => {
    expect(cleanName('..\\a/b\r\nc.pdf')).toBe('.. a b c.pdf'); expect(titleOf('price_list_2027.v2.pdf')).toBe('price list 2027.v2'); expect(titleOf('.pdf')).toBe('קובץ')
    expect(fileError('a.exe', 5)).toBeTruthy(); expect(fileError('a.pdf', 0)).toBeTruthy(); expect(fileError('a.pdf', 4e6)).toMatch(/4MB/); expect(fileError('א.PDF', 5)).toBeUndefined()
  })
  it('a file button needs a file', () => { const mail = (file?: string) => [{ type: 'subject' as const, text: 'א' }, { type: 'file' as const, text: 'שלחו לי', file }]; expect(contentError(mail())).toMatch(/קובץ/); expect(contentError(mail('f1'))).toBeUndefined() })
})
