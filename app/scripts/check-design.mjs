/** Design lint: fails when a file breaks a rule from DESIGN_SYSTEM.md that a machine can check. */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export function check(name, text) {
  const out = [], css = name.endsWith('.css'), tokens = name.endsWith('design/tokens.css')
  const canvas = name.includes('workspace/') // the mail being edited keeps the author's own colours and physical alignment
  const rule = (re, why, on = true) => { if (on) text.split('\n').forEach((line, i) => { const m = line.replace(/url\([^)]*\)/g, '').replace(/\/\*.*?\*\//g, '').match(re); if (m && !line.includes('design-ok')) out.push(`${name}:${i + 1}  ${why}  (${m[0].trim()})`) }) }
  rule(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, 'raw colour: use a token', css && !tokens)
  rule(/(margin|padding|border)-(left|right)\b|text-align:\s*(left|right)|(?<![\w-])(left|right):/, 'physical direction: use a logical property', css && !tokens && name.includes('screens/'))
  rule(/font-weight:\s*(?!400|700|inherit|var)\w+|font:\s*(500|600|800)/, 'weight must be 400 or 700', css && !canvas && !name.endsWith('overlays.css'))
  rule(/font-size:\s*[\d.]+(px|rem|em)/, 'raw font size: use a --text token', css && !tokens && name.includes('screens/'))
  rule(/<select\b|<input[^>]*type="(date|time|color)"/, 'native control: use the shared component', !css && !canvas)
  rule(/\btitle="[^"]*"(?=[^>]*\/?>)/, 'native tooltip: use data-tip', !css && /<(button|span|a|div)\b[^>]*\stitle="/.test(text))
  rule(/window\.(alert|confirm|prompt)\(|(?<![\w.])(alert|confirm)\(/, 'native dialog: use openDialog or confirmDialog', !css)
  rule(/style=\{\{[^}]*(color|background):\s*'#/, 'inline colour: use a token', !css)
  return out
}
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.(css|tsx?)$/.test(e.name) ? [join(d, e.name)] : []))
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(import.meta.url), '../..'), files = walk(join(root, 'src')), bad = files.flatMap((f) => check(relative(root, f), readFileSync(f, 'utf8')))
  if (bad.length) { console.error(bad.join('\n') + `\n\n${bad.length} design rule violations`); process.exit(1) }
  console.log(`Design lint: ${files.length} files, no violations`)
}
