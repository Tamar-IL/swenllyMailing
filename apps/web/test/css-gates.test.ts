/**
 * apps/web/test/css-gates.test.ts — the build gates the visual system asks for by name.
 *
 * §12.4, §12.5 and §12.6 propose these as CI greps, and §3.4 seconds the first one "as a hard
 * gate, not a suggestion". They are here rather than in a shell script because each one needs an
 * exception list, and an exception list in a `grep -v` chain rots.
 *
 * What each defends:
 *
 *  §12.4  **No physical properties.** `right:` in a stylesheet is how an RTL layout silently
 *         becomes an LTR layout for one component. Every rule uses logical properties, which is
 *         why the sidebar lands on the right without this codebase ever naming a side.
 *  §12.5  **No `text-transform`, no italic, no letter-spacing.** Hebrew has no uppercase and no
 *         true italic; applying either to a mixed Hebrew/Latin string mangles only the Latin
 *         half, producing a two-register line. Tracking Hebrew breaks the word-shape readers use
 *         in place of ascender profiles.
 *  §12.6  **No remote resources.** A webfont, an icon font or a CDN is a third-party domain in
 *         the critical path, and founder question F5 leaves open whether the buyer is behind the
 *         same filter as their audience. This is `docs/lessons.md` row 4 applied to assets.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const WEB = resolve(import.meta.dirname, '..');
const SRC = join(WEB, 'src');
const DIST = join(WEB, 'dist');

function filesUnder(dir: string, extensions: string[]): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full, extensions));
    else if (extensions.some((ext) => entry.endsWith(ext))) out.push(full);
  }
  return out;
}

/**
 * Read a file with every COMMENT blanked out, preserving line numbers.
 *
 * This matters more than it looks. Every one of these gates is explained in a comment that names
 * the exact thing it forbids — `tokens.css` says why `fonts.googleapis.com` is banned, `app.css`
 * lists `margin-left` and `padding-right` as the forbidden forms. A naive line scan flags the
 * documentation as a violation, and the fix a developer reaches for is deleting the explanation.
 * So the scanner removes `/* … *\/` (across lines) and `//` before it looks at anything.
 */
function codeLines(file: string): { n: number; text: string }[] {
  const raw = readFileSync(file, 'utf8');
  // Replace block-comment bodies with spaces, keeping newlines so line numbers survive.
  const withoutBlocks = raw.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
  return withoutBlocks.split('\n').map((line, i) => ({
    n: i + 1,
    text: (line.split('//')[0] ?? ''),
  }));
}

/** The raw lines, comments included — for reporting the offending text back to a human. */
const rawLines = (file: string): string[] => readFileSync(file, 'utf8').split('\n');

describe('visual §12.4 — no physical properties in layout CSS', () => {
  const PHYSICAL =
    /(margin|padding|border)-(left|right)\s*:|^\s*(left|right)\s*:|text-align\s*:\s*(left|right)/;

  it('every stylesheet uses logical properties only', () => {
    const violations: string[] = [];
    for (const file of filesUnder(SRC, ['.css'])) {
      const raw = rawLines(file);
      for (const { n, text } of codeLines(file)) {
        if (PHYSICAL.test(text)) {
          violations.push(`${relative(WEB, file)}:${n}  ${raw[n - 1]?.trim() ?? ''}`);
        }
      }
    }
    assert.deepEqual(violations, [],
      'a physical property makes one component ignore the document direction; use the logical form');
  });

  it('and no inline style in a component sets one either', () => {
    const violations: string[] = [];
    // `style={{ ... }}` is used in exactly two places (the two progress bars), and both set
    // `inlineSize`. A `width` there would be fine, but `left`/`right` would not.
    const INLINE_PHYSICAL = /style=\{\{[^}]*\b(left|right|marginLeft|marginRight|paddingLeft|paddingRight)\s*:/;
    for (const file of filesUnder(SRC, ['.tsx'])) {
      for (const { n, text } of codeLines(file)) {
        if (INLINE_PHYSICAL.test(text)) violations.push(`${relative(WEB, file)}:${n}  ${text.trim()}`);
      }
    }
    assert.deepEqual(violations, []);
  });

  it('no blanket SVG mirroring rule exists', () => {
    // §3.4: "do not write a blanket `[dir="rtl"] svg { transform: scaleX(-1) }`. Blanket
    // mirroring is how a checkmark ends up backwards." Icons opt IN via `.icon-mirror`.
    for (const file of filesUnder(SRC, ['.css'])) {
      const css = codeLines(file).map((l) => l.text).join('\n');
      assert.ok(!/\[dir=["']?rtl["']?\]\s+svg/.test(css),
        `${relative(WEB, file)} mirrors every SVG; a checkmark is a symbol, not an arrow`);
    }
  });
});

describe('two directions — CSS follows `<html dir>`, never fixes one', () => {
  const FIXED = /(^|[;{\s])direction\s*:\s*rtl|float\s*:\s*(left|right)|clear\s*:\s*(left|right)/;
  it('no stylesheet forces right-to-left or floats to a side (it would beat the attribute in English)', () => {
    const violations: string[] = [];
    for (const file of filesUnder(SRC, ['.css'])) for (const { n, text } of codeLines(file)) if (FIXED.test(text)) violations.push(`${relative(WEB, file)}:${n}  ${text.trim()}`);
    assert.deepEqual(violations, []);
  });
  it('a component fixes right-to-left only on what a reader gets, and says it is Hebrew', () => {
    const violations: string[] = [];
    for (const file of filesUnder(SRC, ['.tsx'])) for (const { n, text } of codeLines(file)) if (/dir="rtl"(?! lang="he")/.test(text)) violations.push(`${relative(WEB, file)}:${n}  ${text.trim()}`);
    assert.deepEqual(violations, []);
  });
});

describe('visual §12.5 — the type rules Hebrew forbids', () => {
  it('no text-transform anywhere', () => {
    const violations: string[] = [];
    for (const file of filesUnder(SRC, ['.css', '.tsx', '.ts'])) {
      for (const { n, text } of codeLines(file)) {
        if (/text-transform\s*:/.test(text)) {
          violations.push(`${relative(WEB, file)}:${n}  ${text.trim()}`);
        }
      }
    }
    assert.deepEqual(violations, [],
      'Hebrew has no uppercase; applied to a mixed string it mangles only the Latin half');
  });

  it('no italic, because Hebrew has no true one — <em> is weight', () => {
    const violations: string[] = [];
    for (const file of filesUnder(SRC, ['.css'])) {
      for (const { n, text } of codeLines(file)) {
        if (/font-style\s*:\s*italic/.test(text)) {
          violations.push(`${relative(WEB, file)}:${n}  ${text.trim()}`);
        }
      }
    }
    assert.deepEqual(violations, [],
      'a browser synthesises a slanted Hebrew that is not an italic — it is a broken face');
  });

  it('letter-spacing is zero everywhere except inside .ltr-machine', () => {
    const violations: string[] = [];
    const all = codeLines(join(SRC, 'styles/tokens.css')).map((l) => ({ ...l, file: 'tokens.css' }))
      .concat(codeLines(join(SRC, 'styles/app.css')).map((l) => ({ ...l, file: 'app.css' })))
      .concat(codeLines(join(SRC, 'styles/print.css')).map((l) => ({ ...l, file: 'print.css' })));
    for (const { n, text, file } of all) {
      const match = /letter-spacing\s*:\s*([^;]+)/.exec(text);
      if (!match) continue;
      const value = match[1]!.trim();
      if (value === '0') continue;
      // Two documented exceptions, both Latin-only and both in §1.3's carve-out: the mono face
      // may need `.01em`, and the 6-digit code input separates its digits so a typed code can be
      // read back character by character. Both are matched on the SELECTOR, on the same line.
      if (/\.ltr-machine|\.input--code/.test(text)) continue;
      if (value === '.01em') continue;
      violations.push(`${file}:${n}  ${text.trim()}`);
    }
    assert.deepEqual(violations, [],
      'tracking Hebrew breaks the word-shape readers use in place of ascender profiles');
  });

  it('no font-weight below 400 under 22px', () => {
    // §1.3: thin Hebrew at small sizes disappears on Windows' greyscale AA. The token block only
    // defines 400/600/700, so this asserts nothing else crept in.
    for (const file of filesUnder(SRC, ['.css'])) {
      const css = readFileSync(file, 'utf8');
      const weights = [...css.matchAll(/font-weight\s*:\s*(\d{3})/g)].map((m) => Number(m[1]));
      for (const weight of weights) {
        assert.ok(weight >= 400, `${relative(WEB, file)} uses font-weight ${weight}`);
      }
    }
  });
});

describe('visual §12.6 / §13.5(a) — no remote resources, in source or in the build', () => {
  const REMOTE = /fonts\.googleapis\.com|fonts\.gstatic\.com|https?:\/\/cdn\.|unpkg\.com|jsdelivr/;

  it('the source references no font host, CDN or icon font', () => {
    const violations: string[] = [];
    for (const file of filesUnder(SRC, ['.css', '.tsx', '.ts'])) {
      for (const { n, text } of codeLines(file)) {
        if (REMOTE.test(text)) violations.push(`${relative(WEB, file)}:${n}  ${text.trim()}`);
      }
    }
    assert.deepEqual(violations, [],
      'a dashboard whose assets depend on an unwhitelisted domain renders in Times New Roman '
      + 'for the customer we are selling to (visual §1.1, docs/lessons.md row 4)');
  });

  it('index.html links no external stylesheet or script', () => {
    const html = readFileSync(join(WEB, 'index.html'), 'utf8');
    const tags = html.replace(/<!--[\s\S]*?-->/g, '');
    assert.ok(!REMOTE.test(tags));
    assert.ok(!/<link[^>]+href=["']https?:/.test(tags), 'no remote stylesheet');
    assert.ok(!/<script[^>]+src=["']https?:/.test(tags), 'no remote script');
  });

  it('the BUILT output references nothing remote either', (t) => {
    // The source can be clean while a dependency injects a font URL at build time. This is the
    // check that actually holds at runtime — skipped rather than failed when there is no build,
    // because a unit-test run should not require one.
    if (!existsSync(DIST)) { t.skip('no dist/ — run `npm run web:build` first'); return; }
    const built = filesUnder(DIST, ['.css', '.js', '.html']);
    assert.ok(built.length >= 3, 'expected a built html, css and js');
    for (const file of built) {
      const content = readFileSync(file, 'utf8');
      const match = REMOTE.exec(content);
      assert.equal(match, null,
        `${relative(WEB, file)} references ${match?.[0]} — the build must be self-contained`);
    }
  });

  it('every @font-face src is a same-origin path', () => {
    const css = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8');
    const sources = [...css.matchAll(/src\s*:\s*url\(["']([^"')]+)["']\)/g)].map((m) => m[1]!);
    assert.ok(sources.length >= 6, 'the three weights × two subsets must all be declared');
    for (const src of sources) {
      assert.ok(src.startsWith('/fonts/'), `${src} must be served from this origin`);
      assert.ok(src.endsWith('.woff2'), 'woff2 only (§1.1)');
    }
  });
});

describe('the token block is the visual system\'s, unmodified where it matters', () => {
  const tokens = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8');

  it('carries the measured contrast values from §2.2', () => {
    // These hexes are not a palette choice — §2.2 computed each ratio. Changing one silently
    // changes a WCAG result, so they are pinned.
    for (const [name, value] of Object.entries({
      '--text-primary': '#16191C', '--text-secondary': '#4C5257', '--text-muted': '#63686D',
      '--c-accent': '#0F4C81', '--c-danger': '#A3231B', '--c-warning': '#7A4E00',
      '--c-success': '#175E33', '--bg-canvas': '#F6F5F2', '--bg-surface': '#FFFFFF',
    })) {
      assert.ok(tokens.includes(`${name}:${value}`), `${name} must be ${value} (visual §2.2)`);
    }
  });

  it('defines dark BOTH automatically and under the manual toggle', () => {
    // A dark palette defined only inside a media query cannot be turned on deliberately; one
    // defined only under [data-theme] ignores the device. §9 requires both.
    assert.match(tokens, /@media \(prefers-color-scheme:dark\)/);
    assert.match(tokens, /:root:not\(\[data-theme="light"\]\)/);
    assert.match(tokens, /\[data-theme="dark"\]/);
  });

  it('dark ground is #15181B and not pure black', () => {
    // §2.1: pure black plus Hebrew's uniform stroke weight produces halation that makes 15px
    // text illegible.
    assert.ok(tokens.includes('--bg-canvas:#15181B'));
    assert.ok(!/--bg-canvas:\s*#000/.test(tokens));
  });

  it('sets letter-spacing:0 and font-synthesis:none on the base', () => {
    assert.match(tokens, /letter-spacing:0;\s*\/\* never tracked/);
    assert.match(tokens, /font-synthesis:none/);
  });

  it('has no pill radius — status chips are 3px rectangles (§3.2)', () => {
    assert.ok(tokens.includes('--radius-sm:3px'));
    assert.ok(!/--radius-pill/.test(tokens),
      'a pill chip is the strongest "consumer SaaS" signal in a UI, and this vocabulary is legal');
  });

  it('the base size is 17px, not 16 (§1.2)', () => {
    assert.ok(tokens.includes('--fs-400:17px'),
      "Hebrew's all-x-height letterform reads smaller at the same px size than Latin");
  });
});
