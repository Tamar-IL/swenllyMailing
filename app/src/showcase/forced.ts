/** Lets the showcase pin hover, focus and active without a pointer. It copies the real rules, so a pinned state
    can never drift from the shipped one. */
export function installForcedStates() {
  if (document.getElementById('forced')) return
  const out: string[] = [], swap = (s: string) => s.replace(/:hover/g, '.f-hover').replace(/:focus-visible/g, '.f-focus').replace(/:focus-within/g, '.f-within').replace(/:focus(?![-\w])/g, '.f-focus').replace(/:active/g, '.f-active')
  const walk = (rules: CSSRuleList) => { for (const r of rules) if (r instanceof CSSStyleRule && /:(hover|focus|active)/.test(r.selectorText)) out.push(`${swap(r.selectorText)}{${r.style.cssText}}`) }
  for (const s of document.styleSheets) try { walk(s.cssRules) } catch { /* another origin */ }
  document.head.append(Object.assign(document.createElement('style'), { id: 'forced', textContent: out.join('\n') }))
}
