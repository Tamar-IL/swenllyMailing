import { describe, expect, it } from 'vitest'
import { check } from '../scripts/check-design.mjs'
describe('design lint', () => {
  it('catches each rule', () => {
    expect(check('src/screens/a.css', '.a { color: #123456; }')[0]).toContain('raw colour')
    expect(check('src/screens/a.css', '.a { margin-left: 3px; }')[0]).toContain('physical')
    expect(check('src/screens/a.css', '.a { font-weight: 600; }')[0]).toContain('weight')
    expect(check('src/screens/a.css', '.a { font-size: 13px; }')[0]).toContain('font size')
    expect(check('src/screens/a.tsx', 'x = <select />')[0]).toContain('native control')
    expect(check('src/screens/a.tsx', 'if (confirm("?")) {}')[0]).toContain('native dialog')
  })
  it('accepts tokens and logical properties', () => { expect(check('src/screens/a.css', '.a { color: var(--text); margin-inline-start: 3px; font-weight: 700; }')).toEqual([]) })
})
