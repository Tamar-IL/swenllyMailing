# Visual System — Swenlly System 1

**Gate:** Step 2 — Design · **Owner:** ui-visual-designer · **Date:** 2026-09-07
**Reads from:** `docs/design/11-ux-flows.md` (the flows and screens — authoritative, not
redesigned here), `docs/design/13-orchestrator-decisions.md`, `docs/01-prd-email-marketing.md`
§2/§10, `docs/lessons.md`.
**Hands to:** `frontend-engineer` (this document is intended to be implementable with **zero**
aesthetic decisions left over), `qa-engineer` (§12 is a visual test list).

Where this document and `11-ux-flows.md` disagree, the disagreements are listed explicitly in
§13 — I have not silently overridden anything.

---

## 0. Direction

> **A bank statement, not a marketing SaaS.** The product's job is to be *believed*
> (PRD §10 risk 3). The visual system therefore buys credibility and legibility, and spends
> nothing on delight.

Three consequences, and every rule below descends from one of them:

1. **Evidence over decoration.** Hierarchy is built from type size, weight, colour and
   **hairlines** — not from shadows, gradients, rounded cards, coloured headers, or
   illustration. An element only gets a border and a fill when it is *a distinct object the
   owner may need to hand to someone else* (the consent certificate, the paste-ready block, a
   modal). Everything else is text on paper separated by 1px rules.
2. **Nothing means anything by colour alone.** Consent state carries ₪1,000-per-message legal
   weight, some owners will print these screens in greyscale, and a meaningful share of any
   male-heavy audience has a red–green deficiency. Every status is **word + shape + colour**,
   in that order of importance. Remove the colour and the screen still works. That is the test.
3. **No figurative imagery.** No illustrations of people, no mascots, no stock photography, no
   decorative spot art anywhere in the product — including empty states, which are the usual
   place it creeps in. This is partly taste (illustration reads as "marketing", which is what
   we are trying not to look like) and partly audience: figurative depiction of people is not
   a neutral choice for a conservative Haredi audience. Empty states are **sentences**.
   *Judgment call — a designer optimising for warmth would disagree. I am optimising for
   "this is a serious instrument".*

**The one place we spend design energy:** the consent certificate (§4.7), the two-button block
(§5), and the self-test narration (§4.13). Those three are the product's evidence surfaces.
Everything else should be quiet enough that they stand out.

---

## 1. Typography

### 1.1 Font stack

Hebrew is the entire product. A `system-ui` stack is **not acceptable** — on Windows it
resolves through fonts whose Hebrew is either absent or a 1990s-era face, and the result looks
untrustworthy in exactly the market where trust is the product.

```css
--font-ui:
  "Assistant",                 /* self-hosted, primary */
  "Segoe UI", "Arial",         /* Windows: real Hebrew coverage */
  "Arial Hebrew", "Helvetica Neue",  /* macOS / iOS */
  "Noto Sans Hebrew", "Noto Sans",   /* Android / Linux / ChromeOS */
  "Tahoma",                    /* older Windows, wide Hebrew coverage */
  sans-serif;

--font-mono:
  ui-monospace, "SF Mono", "Menlo", "Consolas",
  "Liberation Mono", "DejaVu Sans Mono", monospace;
```

**Primary face: Assistant** (Ben Nathan, OFL, weights 200–800). Chosen over Rubik and Heebo
because its Hebrew is the most neutral and the most legible at 13–15px — Rubik's rounder
terminals and larger apertures read friendlier, which is the opposite of what we want, and
Heebo's Latin (Roboto-derived) sets email addresses noticeably narrower than its Hebrew. Assistant's
Latin descends from Source Sans, so an email address set inside a Hebrew sentence keeps the same
colour and weight as the sentence around it. That matters here more than usual: **half the
load-bearing strings in this UI are Latin machine strings inside Hebrew prose.**

**Loading rules (non-negotiable):**

- **Self-host.** Serve `woff2` from the app origin. **Never** `fonts.googleapis.com` /
  `fonts.gstatic.com`. Founder question **F5** is open — the buyer may themselves be behind
  NetFree/Rimon — and a dashboard whose typography depends on a third-party domain that may not
  be whitelisted is a dashboard that renders in Times New Roman for the customer we are selling
  to. This is the same lesson as `docs/lessons.md` row 4 (the white-label embed page), applied
  to fonts.
- Ship **three weights only**: 400, 600, 700. Subset to `U+0590–05FF` (Hebrew) + `U+0020–007E`
  (Latin/ASCII) + `U+2000–206F` (punctuation, incl. U+200E/U+200F marks) + `U+20AA` (₪) +
  `U+2013/2014/2018/2019/201C/201D/2022/2500/25CF`. Two files: `hebrew` and `latin` unicode-ranges.
- `font-display: swap`, and give the fallback a `size-adjust` so the swap does not reflow tables:

```css
@font-face{font-family:"Assistant Fallback";src:local("Arial");size-adjust:97%;ascent-override:95%;descent-override:26%;line-gap-override:0%;}
```
  *(Measure these three overrides against the shipped Assistant metrics and tune once; the
  values above are a starting point, not a measurement.)*
- `font-synthesis: none;` globally. Browsers synthesise a slanted Hebrew that is not an italic —
  it is a broken face. See §1.5.

### 1.2 Type scale

Hebrew has no capitals and no ascender/descender rhythm; the letter body is essentially all
x-height. A Hebrew line at 16px carries **less** visual presence than a Latin line at 16px, so
the base is **17px**, not 16.

| Token | px | Use |
|---|---|---|
| `--fs-100` | 12 | Absolute floor. Table meta, chip counts, print meta. Never body copy. |
| `--fs-200` | 13 | Captions, helper lines, timestamps, the stat-tile meaning line, lint detail. |
| `--fs-300` | 15 | Dense body: table cells, feed sentences, form values, the paste block. |
| `--fs-400` | **17** | **Base.** Prose, modal body, email previews, settings copy. |
| `--fs-500` | 19 | Lead paragraph, card title, section subhead, empty-state title. |
| `--fs-600` | 22 | `h3` / panel title / modal title. |
| `--fs-700` | 27 | `h2` / screen title (`נרשמים`, `דיוורים`). |
| `--fs-800` | 34 | `h1` — used **only** on the login screen and the printed certificate title. |
| `--fs-stat` | 40 | The four counter tiles' numeral, and only there. |

Steps are ~1.13–1.25; it is deliberately a **9-step scale with 4 sizes doing 90% of the work**
(200/300/400/700). If a screen needs a tenth size, the screen is wrong.

### 1.3 Weight, and the ban on the usual hierarchy tools

Hebrew has **no uppercase and no true italic**. Every hierarchy device must come from
**size, weight, and colour**.

| Token | Value | Use |
|---|---|---|
| `--fw-regular` | 400 | All body, all values. |
| `--fw-semibold` | 600 | Labels, table headers, tab labels, chip text, emphasis (`<em>`). |
| `--fw-bold` | 700 | Headings, the stat numeral, the primary button, day headers. |

**Forbidden, and a CI grep should enforce it:**
- `text-transform: uppercase` / `capitalize` — meaningless in Hebrew, and applied to a mixed
  string it mangles the Latin half only, producing a two-register line.
- `font-style: italic` / `<i>` as a style hook. `<em>` renders as `font-weight: 600; color: var(--text-primary)`.
- `letter-spacing` ≠ 0 on any element containing Hebrew. Hebrew is not tracked; tracking it
  breaks the visual word-shape that Hebrew readers use in place of ascender profiles. Set
  `letter-spacing: 0` on `:root` and never override it. (Latin-only tokens in `--font-mono` may
  use `letter-spacing: 0.01em` if the mono face needs it — that is the one exception.)
- `font-weight: 200/300` for anything under 22px. Thin Hebrew at small sizes disappears on
  Windows' greyscale AA.

### 1.4 Line-height and measure

| Context | line-height | Rationale |
|---|---|---|
| Body / prose (`--fs-400`) | **1.65** | Hebrew needs more leading than Latin at the same size; the flows doc §6.2 asks for ~1.6, this is at the generous end of it. |
| Dense body (`--fs-300`, feed rows, table cells) | **1.5** | |
| Micro (`--fs-100/200`) | **1.45** | |
| Headings (`--fs-600`+) | **1.25** | |
| The stat numeral (`--fs-stat`) | **1.0** | |
| Plain-text/quoted blocks (`<pre>`) | **1.7** | Quoted mail is read carefully; give it air. |

**Measure.** Hebrew words are shorter than English (no written vowels), so the same character
count is a shorter line. Targets:

| Token | Value | Use |
|---|---|---|
| `--measure-prose` | `62ch` (≈ 640px at 17px) | Settings copy, explanation cards, email previews. |
| `--measure-notice` | `52ch` | Single-sentence cards: action strip, empty states, error bars. |
| `--measure-cert` | `76ch` | The consent certificate — label+value pairs, wider is correct. |

A paragraph of Hebrew must **never** run the full 1280px content width. Any prose block without
a `max-width` is a bug.

### 1.5 Mixed LTR runs inside RTL text — the visual half

`11-ux-flows.md` §6.4 owns the *correctness* rules (`<bdi>`, `dir="auto"`, `unicode-bidi: plaintext`,
U+200F in plain text). Those are load-bearing and are restated in the token block. This section
owns what a correctly-isolated LTR run should **look like**.

**Two classes, and only two:**

```css
/* Machine strings: addresses, tokens, IDs, URLs, filenames-with-Latin. */
.ltr-machine{
  direction:ltr; unicode-bidi:isolate;
  font-family:var(--font-mono);
  font-size:0.92em;                 /* mono x-height runs large; 0.92em matches Assistant */
  font-variant-numeric:tabular-nums;
  letter-spacing:0.01em;
  word-break:normal;
  overflow-wrap:anywhere;           /* wrap only when it must, never mid-token by preference */
}
/* Machine strings that are the primary content of a line (the tenant address in the
   header, the URL in the paste block). Same isolation, product face, no size drop. */
.ltr-prominent{
  direction:ltr; unicode-bidi:isolate;
  font-variant-numeric:tabular-nums;
}
```

Rules:

1. **`0.92em`, not `1em`.** A monospace face at the same px size as Assistant sets visibly
   larger and darker; an unadjusted `<code>` inside a Hebrew sentence reads as a shout. Tune the
   multiplier once against the shipped mono, then freeze it as a token.
2. **Never a background tint or a border on an inline machine string.** Chip-styled inline code
   creates a ragged, striped Hebrew paragraph. Machine strings are distinguished by *face*, not
   by a box.
3. **Never truncate a machine string without a copy button next to it.** In a table cell:
   `white-space:nowrap; overflow:hidden; text-overflow:ellipsis`, full value in `title`, and the
   copy button is part of the cell — not a hover-only affordance (hover does not exist on the
   phone half of this audience).
4. **Copy buttons are mandatory** wherever an address, token, URL or ID appears (flows §6.4 r5).
   Visually: a 28×28 ghost icon button at the **inline-end** of the string's line, `--text-muted`,
   → `--text-primary` on hover. It never moves the text when it appears; reserve its space.
5. **Selection styling:** `::selection{background:var(--c-accent-tint);color:var(--text-primary)}`
   — a low-chroma selection so a partially-selected bidi run does not look like an error state.
6. **Never underline an address that is not a link.** In this product the tenant address is
   copy-to-clipboard, not navigation.
7. Digits inside Hebrew prose need **no** treatment — the bidi algorithm handles them. Do not
   wrap numbers in `<bdi>`; it is noise. (Flows §6.3.)
8. **`tabular-nums` is mandatory** on: the four stat tiles, every timestamp, every count in a
   tab label, every column of a table that contains a number, the cancel-window countdown, and
   the paced-send progress numbers. A counter that changes width as it ticks reads as unstable.

### 1.6 Hebrew punctuation and text-processing rules

- **Do not run a smart-quote transform.** Hebrew uses geresh `׳` and gershayim `״`, and real
  filenames in this product contain a straight `"` (`מערכת שעות תשפ"ז.pdf`). A typographic-quote
  filter would corrupt a filename we then print as evidence.
- `hyphens: none` — Hebrew does not hyphenate.
- `text-wrap: pretty` on headings and single-sentence cards (avoids a one-word last line);
  `text-wrap: balance` on stat-tile labels and chip text.
- Do not `text-transform` or `trim` a user-supplied display name; §4.0 r10 of the flows doc
  already forbids *using* inferred names — the visual rule is that `—` (em dash) is the
  rendering of "no name", set in `--text-muted`, never an empty cell.

---

## 2. Colour

### 2.1 Ground

Light mode is **paper**: a warm off-white canvas with pure-white "documents" on it. This is the
single strongest carrier of the bank-statement thesis and it costs nothing.

Dark mode exists because owners work at night and because the alternative — a white slab at 23:00 —
is where people turn a product off. Dark ground is `#15181B`, **not** `#000`: pure black plus
Hebrew's uniform stroke weight produces halation that makes 15px text illegible.

### 2.2 Contrast — measured, not asserted

Every ratio below is computed (WCAG 2.1 relative luminance). **AA floor: 4.5:1 for text under
19px, 3:1 for ≥19px bold and for the boundary of any control.**

**Light (surface `#FFFFFF` / canvas `#F6F5F2` / sunken `#EDEBE6`):**

| Token | Hex | vs surface | vs canvas | vs sunken |
|---|---|---|---|---|
| `--text-primary` | `#16191C` | **17.65** | 16.19 | 14.81 |
| `--text-secondary` | `#4C5257` | **7.92** | 7.26 | 6.65 |
| `--text-muted` | `#63686D` | **5.63** | 5.16 | 4.72 |
| `--c-accent` | `#0F4C81` | **8.86** | 8.12 | 7.43 |
| `--c-accent-hover` | `#0B3A63` | 11.67 | — | — |
| white on `--c-accent` | `#FFFFFF` | **8.86** | — | — |
| `--c-danger` | `#A3231B` | **7.46** | 6.85 | — |
| `--border-control` | `#8A8579` | 3.68 | 3.37 | — |

**Dark (surface `#1D2125` / canvas `#15181B` / sunken `#24282D`):**

| Token | Hex | vs surface | vs canvas | vs sunken |
|---|---|---|---|---|
| `--text-primary` | `#E7E5E0` | **12.87** | 14.16 | 11.78 |
| `--text-secondary` | `#B0B5BA` | **7.84** | 8.63 | 7.18 |
| `--text-muted` | `#949A9F` | **5.69** | 6.26 | 5.21 |
| `--c-accent-text` | `#7FB3E8` | **7.34** | 8.08 | — |
| white on `--c-accent-solid` `#2A6BA8` | `#FFFFFF` | **5.57** | — | — |
| `--c-danger` | `#F08A80` | **6.67** | — | — |
| `--border-control` | `#6B737B` | 3.37 | 3.70 | — |

`--text-muted` at 4.72:1 on sunken is the tightest pair in the system and it passes. It is
still the pair most likely to be broken by a future tint, so: **`--text-muted` is not permitted
on any surface other than canvas, surface, and sunken.** Inside a status tint, secondary text
uses `--text-secondary`.

### 2.3 Accent

One accent, `#0F4C81` — a deep institutional blue. Not indigo, not violet, no gradient, no
second accent. It is used for exactly four things: the primary button, links and text-buttons,
the focus ring, and the active-tab underline. It is **never** used to fill a header bar, a
sidebar, or a card. A product with a coloured chrome bar reads as an app; a product with black
text on white paper and one blue verb reads as a record.

### 2.4 Status colour — the consent vocabulary

This is the part of the system that carries legal weight. **Five statuses, five silhouettes,
five words. The word is always present. The glyph is always present. Colour is the third
signal, never the first.**

| Status | Hebrew (locked, flows §2.2) | Glyph (12px) | Fill | Light text/glyph | Light border | Dark text/glyph | Dark border |
|---|---|---|---|---|---|---|---|
| **ACTIVE** | `פעיל` | **● filled disc** | solid tint | `#175E33` (7.82:1) | `#4F8A69` (4.06:1) | `#6FD19A` (8.69:1) | `#4E8B66` (4.02:1) |
| **PENDING** | `ממתין לאישור` | **○ hollow ring, 2px** | tint | `#7A4E00` (7.20:1) | `#A8813A` (3.58:1) | `#E3B45A` (8.44:1) | `#96763A` (3.82:1) |
| **UNSUBSCRIBED** | `הוסר לבקשתו` | **⊖ minus-in-circle** | tint | `#4C5257` (7.92:1) | `#8C887F` (3.53:1) | `#B0B5BA` (7.84:1) | `#767D85` (3.89:1) |
| **BOUNCED / SUPPRESSED** | `לא ניתן להשיג` | **△ triangle, hollow** | tint | `#8C3218` (8.13:1) | `#B06A55` (4.17:1) | `#E89078` (6.70:1) | `#B0644B` (3.68:1) |
| **QUARANTINED** | `נחסם` | **⬟ shield** | tint | `#4A3B8C` (9.15:1) | `#7E71B8` (4.25:1) | `#A99BE0` (6.52:1) | `#7A6BC4` (3.65:1) |

Tints — light: active `#E4F1E9`, pending `#FBF0DC`, removed `#EDEBE6`, bounced `#F9E9E4`,
quarantined `#EDEAF8`. Dark: `#16281E`, `#2A2113`, `#23272B`, `#2C1A15`, `#211D33`.

**The semantics, which are design decisions, not palette decisions:**

- **UNSUBSCRIBED is neutral grey, deliberately not red.** An unsubscribe is a *lawful,
  correct, successful* outcome — the system did exactly what it should. Colouring it as an
  error tells the owner they have a problem to fix and nudges them toward the one behaviour
  (re-adding a person who opted out) that costs ₪1,000 a message. This is the most consequential
  colour decision in the document.
- **QUARANTINED is violet, not red.** The flows doc frames quarantine as good news
  (`לא נחסמה שום הודעה. זה המצב הרצוי` / `לא בוצעה שום פעולה בעקבותיהן`). Red would read as
  "something broke". Violet reads as "a distinct machine state", separates cleanly from both
  the green and the brick under deutan/protan simulation, and leaves red free for the only
  thing red should mean here: **a destructive action the owner is about to take.**
- **BOUNCED is a muted brick, not a saturated red,** for the same reason: it is a fact about
  the world, not the owner's mistake. Its copy already says `הוסרו אוטומטית`.
- **Red (`--c-danger`) is reserved for two things only:** a destructive control (delete,
  remove, cancel-send) and a **blocking** lint item (`חסימה`). Nothing else in the product is
  ever red. This is what makes the red mean something.
- Green appears **only** on ACTIVE, on a completed self-test/upload step, and on `עבר ✔`
  (identity verification). It is never a decorative "success" wash.

**Colourblind and greyscale conformance:**
- The five glyph silhouettes (disc / ring / minus-circle / triangle / shield) are distinct at
  12px with no colour at all. Render them as inline SVG with `currentColor`, sharing the chip's
  text colour — so the glyph inherits the AA-passing text ratio and never the (decorative)
  border ratio.
- Chip borders are **decorative** under WCAG 1.4.11 — the chip is not a control and its meaning
  is carried by AA-contrast text and a shape. They still hit ≥3:1 everywhere, which is what
  makes them survive a greyscale laser printer.
- **Greyscale test (QA):** screenshot Subscribers with all five statuses present, convert to
  8-bit greyscale, and confirm the five rows are still distinguishable. If they are not, the
  glyph is wrong, not the colour.

### 2.5 Semantic colour roles (non-status)

| Role | Light | Dark | Used for |
|---|---|---|---|
| `--c-danger` | `#A3231B` | `#F08A80` | Destructive buttons, blocking lint, inline validation errors. |
| `--c-warning` | `#7A4E00` | `#E3B45A` | Lint warnings (`אזהרה`), the stale heartbeat, unverified reply-to. |
| `--c-success` | `#175E33` | `#6FD19A` | Completed step, `עבר ✔`, the live heartbeat. |
| `--c-info` | `#0F4C81` | `#7FB3E8` | Neutral informational strips (the quarantine explainer, the "no opens/clicks" note). |

---

## 3. Space, grid, and RTL

### 3.1 Spacing scale

Base unit **4px**. `--sp-0:0 · --sp-1:4 · --sp-2:8 · --sp-3:12 · --sp-4:16 · --sp-5:20 ·
--sp-6:24 · --sp-8:32 · --sp-10:40 · --sp-12:48 · --sp-16:64 · --sp-20:80`.

Vertical rhythm rules:
- Between a label and its value: `--sp-1`.
- Between rows in a list/table: a 1px hairline, no gap.
- Between a heading and its first content: `--sp-3`.
- Between sections on a screen: `--sp-8`.
- Screen padding: `--sp-6` desktop, `--sp-4` under 768px.
- A card's internal padding: `--sp-5` (20px). The consent certificate is the exception at `--sp-8`.

### 3.2 Radius, border, elevation

| Token | Value | Use |
|---|---|---|
| `--radius-sm` | 3px | Chips, inputs, buttons, tiles, code blocks. |
| `--radius-md` | 6px | Cards, panels, the certificate. |
| `--radius-lg` | 10px | Modals only. |
| `--radius-round` | 50% | Avatar-less: only the heartbeat disc and the status glyph. |

There is **no pill radius in this product.** Status chips are 3px rectangles. A pill chip is
the single strongest "consumer SaaS" signal in a UI and this vocabulary is legal, not social.
*Judgment call — most designers would make status chips pills. I would not, here.*

**Elevation.** Two shadows exist. Everything else uses a 1px border plus a background step.

```
--shadow-pop:  0 2px 8px rgba(20,25,30,.10), 0 0 0 1px rgba(20,25,30,.06);   /* menus, popovers, toasts */
--shadow-modal:0 12px 32px rgba(20,25,30,.22), 0 0 0 1px rgba(20,25,30,.08); /* modals only */
```
Dark mode raises the surface (`--bg-surface` is lighter than `--bg-canvas`) and *reduces* shadow
opacity to `.45`/`.55` — shadows do not read on dark, borders do.

### 3.3 Layout grid

- Content max width **1280px**, centred, with `--sp-6` inline padding.
- Sidebar **264px** fixed, at `inset-inline-start` (which is the **right** edge in RTL — this is
  the flows doc's "right-hand sidebar", achieved without ever writing `right:`).
- Main column: 12 columns, `--sp-6` (24px) gutter.
- The flows doc's width language maps as: `full` = 12 cols · `2/3` = 8 cols · `1/2` = 6 cols ·
  `1/3` = 4 cols.
- Breakpoints: `--bp-sm: 480px · --bp-md: 768px · --bp-lg: 1024px · --bp-xl: 1280px`.
  - `< 1024px`: composer three-pane → stacked; lint bar stays pinned to the block-end.
  - `< 768px`: sidebar → bottom tab bar (6 items, 56px tall, icon + 11px label, safe-area inset);
    tables → stacked definition rows (see §4.9).
- Minimum touch target **44×44** below 768px, 32px minimum on pointer devices.

### 3.4 RTL — the rules the frontend must honour

Direction is a document property: `<html dir="rtl" lang="he">`. Nothing below is a
per-component flag.

**Absolute rule: no physical properties in layout CSS.** Use `margin-inline-*`, `padding-inline-*`,
`inset-inline-*`, `border-inline-*`, `text-align: start|end`, `justify-content: flex-start|flex-end`,
`border-start-start-radius` etc. A CI grep for
`(margin|padding|border)-(left|right)|^\s*(left|right):|text-align:\s*(left|right)` in
`*.css`/`*.scss` is a legitimate build gate (the flows doc proposes it; I am seconding it as a
hard gate, not a suggestion).

**Mirrors** (these are direction-carrying): sidebar side · bottom-tab order · chevrons and
carets on the inline axis · back/forward/next/previous arrows · the reply arrow (`↩`, it means
"back to the sender") · breadcrumb separators · drawer entry direction · table column order ·
**progress fills** (a paced-send bar fills from the inline-start, i.e. right → left) · the
cancel-window countdown bar · sort-direction indicators when horizontal · the "expand" caret on
a disclosure.

**Never mirrors:**
- The **checkmark ✔** and the **✖**. They are symbols, not arrows.
- The **clock** icon, the **shield**, the **envelope**, the **paperclip**, the **printer**, the
  **trash**, the **magnifier**. *(Judgment call: some systems mirror the magnifier. I do not —
  its handle carries no meaning and mirroring it buys nothing while costing an asset.)*
- **Media transport controls** (play/pause/skip) — universally left-to-right time, in every
  locale. This product only has them if an audio file is previewed, but the rule is stated so
  nobody flips them later.
- Any **numeral**, any **LTR string**, any **logo** or external brand mark (Google, Zoho).
- **`text-align` inside a `.ltr-machine` block** — it is LTR content in an RTL page and stays LTR.

**Implementation:** do **not** write a blanket `[dir="rtl"] svg { transform: scaleX(-1) }`. Add a
single opt-in class `.icon-mirror { transform: scaleX(-1) }` applied to the mirroring icons
listed above, and nothing else. Blanket mirroring is how a checkmark ends up backwards.

**Focus.** One focus style, everywhere:
```css
:focus-visible{outline:2px solid var(--c-focus);outline-offset:2px;border-radius:inherit;}
```
`--c-focus` = `--c-accent` (light) / `--c-accent-text` (dark). It is never removed, never
replaced by a background change, and it must remain visible on `--bg-sunken` and inside every
tint (all pairs ≥3:1). Keyboard order follows DOM order, which in RTL is right → left; do not
reorder with `order:` in a way that breaks it.

---

## 4. Components

Every component below is specified as: geometry · type · colour · states. Where a value is not
stated, it inherits from the tokens.

### 4.1 Buttons

| Variant | Fill | Border | Text | Use |
|---|---|---|---|---|
| **Primary** | `--c-accent` | none | `#FFF` 600 | One per screen region. `שליחה`, `כתיבת דיוור`, `העלאת קובץ`. |
| **Secondary** | `--bg-surface` | 1px `--border-control` | `--text-primary` 600 | `ביטול`, `העתקה`, most actions. |
| **Quiet** | transparent | none | `--text-secondary` 600 | Table row actions, kebab, dismiss. |
| **Destructive** | `--bg-surface` | 1px `--c-danger` | `--c-danger` 600 | `מחיקה`, `ביטול שליחה`, `הסרה מהרשימה`. Never a solid red fill — a solid red button invites the mis-click it is guarding. |
| **Text/link** | — | — | `--c-accent` 600, underline on hover only | `[הצגת המייל שנשלח]`, `[העתקת הקטע]`, inline. |

Geometry: heights **32 / 40 / 48** (`sm`/`md`/`lg`), `md` is default; padding-inline `--sp-4`
(`--sp-3` for `sm`); radius `--radius-sm`; font `--fs-300` at `sm`, `--fs-400` at `md`/`lg`;
`gap: --sp-2` between icon and label; icon 18px at `md`.

Icon placement in RTL: a **leading** icon sits at the inline-start (right), a **trailing**
affordance (external-link, chevron, the copy tick) at the inline-end (left).

States: `hover` → `--c-accent-hover` / `--bg-sunken`; `active` → same + `transform: none`
(no press-scale; it reads as playful); `focus-visible` → §3.4 ring; `disabled` →
`opacity: .45; cursor: not-allowed`, **and the reason must be visible in text next to it** —
never a bare disabled button. The composer's `שליחה` is the canonical case: disabled + the lint
bar says `1 חסימה` right beside it.
`loading` → label is replaced by the label + a 14px indeterminate spinner at the inline-start,
and the button **keeps its width** (`min-width` frozen at click time).

### 4.2 Copy button (used ~20 times in this product — spec it once)

28×28, quiet, radius `--radius-sm`, 16px "duplicate" icon in `--text-muted`. On success: icon
swaps to a `--c-success` checkmark for **1600ms**, *and* a toast fires
(`הכתובת הועתקה` / `הקטע הועתק`) — the icon swap alone is not sufficient feedback for the
audience, and it is invisible to a screen reader without an `aria-live` announcement. Never
hover-only: always rendered, always in the layout.

### 4.3 Status chip

```
height 22px · padding-inline 8px · gap 5px · radius 3px
border 1px solid <status border> · background <status tint>
font --fs-200 (13px) / --fw-semibold / line-height 1
glyph 12px inline SVG, fill/stroke currentColor, colour = <status text>
text colour = <status text> · white-space nowrap
```
- **The Hebrew word is never omitted.** There is no icon-only chip variant, no abbreviation, no
  tooltip-only state, at any breakpoint. If the column is too narrow, the column is too narrow.
- A chip is never a button and never carries a click target of its own.
- The consent-mode chip (`מצב הרשמה: אישור כפול (מומלץ)`) is a **different** component: a
  neutral 26px chip with `--bg-sunken`, `--border-default`, `--text-secondary`, and a trailing
  chevron because it *does* link to Settings. It must not look like a status chip — it is a
  setting, not a state.
- **Print:** background removed, border `1px solid #000`, text and glyph `#000`. See §7.

### 4.4 Counter / stat tile

```
surface --bg-surface · 1px --border-subtle · radius --radius-md · padding 20px
min-height 116px · display grid; gap: 4px
numeral   --fs-stat (40) / 700 / lh 1 / tabular-nums / --text-primary
label     --fs-300 (15) / 600 / --text-primary
meaning   --fs-200 (13) / 400 / --text-secondary / max-width 34ch
```
- **The meaning line is a required prop.** A tile without one must fail to render in dev
  (throw), because the flows doc's `ממתינים לאישור` subtitle is doing legal work (AC-S4) and a
  future contributor will otherwise "clean up" the tiles into bare metrics.
- The whole tile is one link. Hover: `border-color: --border-control`; the *label* underlines,
  the number does not.
- Numbers **never animate from zero** (§8). A count-up displays false values.
- Four tiles: `grid-template-columns: repeat(4,1fr)` → 2×2 under 1024px → 1 column under 480px.

### 4.5 Activity-feed row

```
grid-template-columns: 20px 1fr auto;  column-gap: --sp-3
padding-block: 10px · border-block-end: 1px solid --border-subtle · no card, no shadow
icon      20px, --text-muted (or the status colour when the event has one)
sentence  --fs-300 (15) / 400 / lh 1.5 / --text-primary
time      --fs-200 (13) / 400 / tabular-nums / --text-muted / nowrap / title=absolute
disclosure  text-button --fs-200, --c-accent, on its own line under the sentence
```
- Day headers (`היום`, `אתמול`, `יום שלישי, 2 בספטמבר`): `position: sticky; top: 0`,
  `--fs-200`/700/`--text-secondary`, `--bg-canvas` background, `padding-block: --sp-2`,
  `border-block-end: 1px solid --border-default`. **Not uppercase** (§1.3).
- The disclosure expands the **verbatim sent email** into a quote frame (§4.8) inline, animated
  by height only, `--dur-base`. Collapsed by default, one open at a time is *not* enforced —
  the owner comparing two sends is a real use.
- Row hover: `background: --bg-canvas` (on a white surface) — a 1-step tint, no border change.
- Filter chips above the feed (`הכול · הרשמות · דיוורים · קבצים · חסימות`) use the **tab**
  component (§4.6) in its "chip" size, not a separate control.

### 4.6 Tabs (status tabs with counts)

Underline tabs, inline-axis scrollable, never a segmented-control pill.
```
tab: padding 10px 14px · --fs-300 / 600 · --text-secondary
     border-block-end: 2px solid transparent
active: --text-primary / 700 · border-block-end-color: --c-accent
hover:  --text-primary
strip:  border-block-end: 1px solid --border-default  (the active tab's 2px sits on top)
count:  --fs-100 (12) / 600 / tabular-nums, in a 18px-tall --bg-sunken box, radius 3px,
        margin-inline-start: 6px, --text-secondary (--text-primary when active)
```
The count is part of the tab label, not a badge floating above it (`פעילים (128)` reads as one
thing). An **action-needed** badge (the `יומן נכנס` nav item) is different: a 18px
`--c-warning`-bordered box with `--c-warning` text — still not a red dot, because a red dot with
no number tells the owner nothing.

### 4.7 The consent certificate — `תעודת הסכמה`

This is the product's evidence object and the only component that gets extra visual weight.

```
container: --bg-surface · 1px solid --border-strong · radius --radius-md
           padding --sp-8 (32px) · max-width --measure-cert (76ch)
title:     --fs-600 (22) / 700, followed by a 2px solid --border-strong rule, margin-block 12px 24px
pairs:     display grid; grid-template-columns: max-content 1fr; column-gap --sp-6; row-gap --sp-3
label:     --fs-200 (13) / 600 / --text-muted / align-self start / text-align start
value:     --fs-300 (15) / 400 / --text-primary
group:     a nested indent of --sp-5 on the inline-start for הבקשה / האישור sub-blocks,
           with a 1px --border-subtle rule on the inline-start edge
verify:    `עבר` + 14px --c-success checkmark; the [?] is a 16px --text-muted circle-question
           opening the DMARC tooltip. The word "DMARC" appears nowhere else in the UI.
timestamps: always absolute, always followed by `(שעון ישראל)` at --fs-200 --text-muted
footer:    a 1px --border-subtle rule, then the internal id in .ltr-machine + copy button,
           then the two actions
```

**The quoted raw-message block** (`נוסח הבקשה כפי שהתקבל`) — this is where the flows doc's
"monospace LTR-safe block" is wrong and I am changing it (§13.1):

```css
.quote-verbatim{
  font-family:var(--font-ui);       /* NOT mono — the content is Hebrew */
  font-size:var(--fs-300); line-height:1.7;
  white-space:pre-wrap;
  unicode-bidi:plaintext;           /* every line resolves its own direction */
  background:var(--bg-sunken);
  border-inline-start:3px solid var(--border-strong);
  border-block:1px solid var(--border-subtle);
  border-inline-end:1px solid var(--border-subtle);
  padding:var(--sp-3) var(--sp-4);
  border-radius:var(--radius-sm);
  overflow-x:auto;                  /* an English header block must scroll, never wrap-mangle */
}
```
Rationale: the quoted body is a Hebrew sentence (`אשמח להצטרף לרשימת התפוצה. תודה!`) and no
common monospace face has usable Hebrew — Consolas and Menlo have none at all, so the block
would silently fall back to a *different* face than the rest of the UI, at a mismatched size.
`unicode-bidi: plaintext` is what actually makes it "LTR-safe", not the monospace face. Machine
strings *inside* the quote (a `Message-ID`, an address in a header line) still get `.ltr-machine`.

Sub-region **`מזהה פנימי`** and any address use `.ltr-machine` + copy button.

### 4.8 Quote frame (the verbatim-echo disclosure, L3)

Same `.quote-verbatim` styling as above, at `--fs-300`, plus a header strip:
`נשלח ב-03/09/2026, 14:35 · אל david@gmail.com` at `--fs-200 --text-muted`, and a
`[שליחת עותק אליי]` text button. Max-height 420px with `overflow-y:auto` and a 24px fade at the
block-end — **and a `[הצגה מלאה]`** control, because a fade that hides evidence is a trust bug.

### 4.9 Tables and lists

```
header row: --fs-200 (13) / 600 / --text-muted / padding-block 10px /
            border-block-end: 1px solid --border-default / sticky
body row:   min-height 48px · --fs-300 (15) · border-block-end: 1px solid --border-subtle
hover:      background --bg-canvas
padding-inline of first/last cell: --sp-4 ; between cells: --sp-4 gap
```
- **No zebra striping.** It fights the hairline rhythm, it prints as grey bands that eat toner,
  and with Hebrew's even colour it makes rows harder to track, not easier.
- **No vertical rules.** Column separation is whitespace.
- Alignment: all cells `text-align: start`, **including numeric columns**, with
  `tabular-nums` doing the digit alignment. *Judgment call, and a real one:* the Latin-web habit
  is to right-align numbers, which in RTL means `end` — visually the left edge, detached from
  the Hebrew columns. Israeli financial documents align numbers to the start. Start-aligned +
  tabular keeps every column's edge on the same side and still lines the digits up.
- **Under 768px** a table becomes a stacked list: each row is a `--sp-4` block with the primary
  cell (the address) at `--fs-300`/600 on its own line, the status chip beneath it, and the
  remaining fields as `label · value` pairs at `--fs-200`. Column headers disappear; the labels
  come with the values. Do not horizontally scroll a table on a phone in this product — the
  primary column is an LTR address and horizontal scrolling an RTL page with an LTR cell is
  where bidi bugs become user-visible.
- Row actions: a 32px quiet kebab at the inline-end of the row, always rendered (not hover-only).
- **`סמן כמוסר` is promoted:** per flows §2.2 it must be one click from the list. It is
  therefore a **visible quiet button in the row**, not inside the kebab, on `פעילים` rows only.

### 4.10 Modals

```
width: 520px (confirm) / 640px (send confirmation) · max-width: calc(100vw - 32px)
radius --radius-lg · 1px solid --border-subtle · --shadow-modal · padding --sp-8
backdrop: rgba(20,24,28,.50) — light; rgba(0,0,0,.62) — dark
title  --fs-600 / 700 · body --fs-400 / 1.65 · max-width --measure-notice
footer: display flex; justify-content: flex-end; gap --sp-3; margin-block-start --sp-8
        DOM order [secondary, primary] → primary lands at the inline-end
```
- The **send-confirmation** modal (flows §2.4) renders its five facts as the certificate's
  `label / value` grid at `--fs-300`, not as prose, with `בדיקת סינון ✔ עברה` on its own line in
  `--c-success` above the footer.
- The **high-friction** dialogs (switch to single opt-in; delete) put the acknowledgement
  checkbox in a `--bg-sunken` block at `--sp-4` padding directly above the footer, and the
  primary action stays `disabled` until it is ticked. The ₪1,000 sentence renders at
  `--fs-400`/600 — it is the point of the dialog, not fine print.
- Modals trap focus, close on Esc, restore focus to the invoker, and are `aria-modal`.
- Do **not** animate a modal in from an edge (RTL mirroring bugs); fade + 4px block-axis rise only.

### 4.11 Inline validation

```
field error: border-color --c-danger; box-shadow: inset 0 0 0 1px var(--c-danger)
message:     --fs-200 / --c-danger / margin-block-start 6px / display flex; gap 6px
             leading 14px triangle glyph (currentColor) — never colour alone
             linked with aria-describedby; the field gets aria-invalid="true"
```
Validation fires on blur, not on keystroke (a Hebrew keyboard user typing an LTR address should
not be shouted at mid-string). The email field is `dir="ltr"`, `text-align: start`,
`inputmode="email"`, `autocapitalize=off autocorrect=off spellcheck=false` (flows §6.5).

Input geometry: height 40px, padding-inline `--sp-3`, 1px `--border-control`, radius
`--radius-sm`, `--fs-400`; label above at `--fs-200`/600/`--text-secondary`; helper text below
at `--fs-200`/`--text-muted`. Placeholder text is `--text-muted` and is **never** the only label.

### 4.12 The composer lint bar

**Two severities, and the visual system must make a third impossible.**

```
bar: position sticky; inset-block-end 0; height 48px; background --bg-sunken;
     border-block-start 1px solid --border-default; padding-inline --sp-5;
     display flex; align-items center; gap --sp-4
summary: --fs-300
  "1 חסימה"  → --c-danger,  600, preceded by a 14px octagon glyph
  "2 אזהרות" → --c-warning, 600, preceded by a 14px triangle glyph
  separator "·" in --text-muted
  clean state: "בדיקת התאמה לסינון ✔ עברה" in --c-success, 600
[הצגה] → secondary sm button at the inline-end
```
Expanded panel (max-height 320px, scrolls, `--bg-surface`, 1px block-start border):
each item is a 3-line block, `padding --sp-4`, hairline between items, glyph + severity word at
the inline-start of line 1:
```
line 1  what   --fs-300 / 600 / --text-primary   (+ severity glyph in the severity colour)
line 2  why    --fs-200 / 400 / --text-secondary
line 3  fix    --fs-200 / 600 / --c-accent       (+ optional [הצגה בהודעה] text button)
```
- **Blocking items always sort above warnings**, and the panel opens scrolled to the first
  blocking item.
- `[הצגה בהודעה]` scrolls the editor to the offending node and outlines it
  `2px solid --c-warning` (or `--c-danger`) for 2s — the outline is `outline`, not `border`, so
  it does not reflow the composed text.
- The **warning acknowledgement** is a single checkbox in the panel footer:
  `אני מודע/ת ל-2 האזהרות ורוצה לשלוח בכל זאת.` at `--fs-300`, in a `--bg-sunken` strip. One
  checkbox for all warnings — one per item is friction theatre, and the flows doc specifies a
  single acknowledgement.
- The bar is **always visible**, including in the clean state. A validation surface that
  appears only on failure teaches the owner that its absence means "not checked yet".

### 4.13 The self-test narration (L2 — the highest-value screen in the product)

```
container: --bg-surface · 1px --border-default · radius --radius-md · padding --sp-5
line grid: [time 68px] [glyph 16px] [sentence 1fr]
time:     --fs-200 / tabular-nums / --text-muted   (HH:MM:SS — seconds are the point)
glyph:    16px; --c-success check for a completed step; a 2px --border-control ring for pending
sentence: --fs-300 / 1.5 / --text-primary; the last line's guidance in --text-secondary
row gap:  --sp-3 ; a 1px --border-subtle hairline connects the glyphs vertically (a 1px
          --border-subtle line running through the glyph column at 50% inline offset)
```
- Waiting state: `מחכים למייל שלכם…` at `--fs-400`, plus a **3-dot** ellipsis animating opacity
  (see §8). After 90s the help line appears at `--fs-200 --text-secondary` — appended below,
  not replacing.
- Each new line appends with a 160ms fade + 2px block-axis rise. **No typewriter effect, no
  staged pacing.** Lines appear when the backend actually reports them; faking the rhythm of a
  pipeline the owner is being asked to trust is the one thing this screen must not do.
- `[הצגת המייל שנשלח]` on the send line opens the quote frame (§4.8) inline.

### 4.14 Heartbeat indicator (L7)

Global header, and repeated in the quiet-state card.

| State | Disc | Text |
|---|---|---|
| Listening (< 10 min) | 8px filled `--c-success` disc | `● המערכת מאזינה · בדיקה אחרונה לפני 2 דקות` |
| Stale (10–60 min) | 8px `--c-warning` **ring** (2px, hollow) | `בדיקה אחרונה לפני 23 דקות` |
| Unknown / no response | 8px `--text-muted` ring | `לא הצלחנו לבדוק כרגע. אנחנו מנסים שוב.` |

Text at `--fs-200`, `--text-secondary`; the relative time updates every 30s and carries the
absolute time in `title`. The disc is `--radius-round` and is **not** mirrored.

Motion: the listening disc breathes `opacity 1 → 0.55` over **3s**, `ease-in-out`, infinite.
*Judgment call, and it is a real tension with "motion should be minimal":* this is the one
signal whose entire job is to say "we are alive right now", and the failure mode it defends
against (L7: silence read as failure) is precisely stillness. I am keeping it, capped at one
element on the page, and it is fully removed under `prefers-reduced-motion` — where the text
alone carries the state.

### 4.15 Empty states

```
start-aligned (not centred) · max-width --measure-notice (52ch) · padding-block --sp-10
title    --fs-500 (19) / 600 / --text-primary
body     --fs-300 (15) / 1.6 / --text-secondary
action   one primary button (or one secondary + one text button)
```
No illustration, no icon larger than 24px, no dashed-border "drop zone" aesthetic except on the
actual file uploader. A *positive* empty state (`לא נחסמה שום הודעה. זה המצב הרצוי.`) gets a
16px `--c-success` check before the title; a *neutral* one gets nothing. A negative empty state
does not exist in this product — every empty state in flows §5.1 is a fact plus a move.

### 4.16 Toasts, action strip, error bars

- **Toast:** inline-start-anchored (right in RTL), block-end 24px, `--bg-surface`, 1px
  `--border-default`, `--shadow-pop`, radius `--radius-md`, padding `--sp-3 --sp-4`,
  `--fs-300`, auto-dismiss 4s, `role="status"`. Max one at a time; a second replaces the first.
- **Action strip card** (Home region 2): `--bg-surface`, 1px `--border-default`, radius
  `--radius-md`, padding `--sp-4`, with a **4px inline-start bar** in the severity colour
  (`--c-warning` for quarantine/approval/bounces, `--c-danger` for a failed send). Sentence at
  `--fs-400`, action as a secondary `sm` button at the inline-end. One sentence, one action —
  a second action means it should be two cards.
- **Sticky offline bar:** full-width at the block-start of the content area, `--bg-sunken`, 1px
  block-end border, `--fs-200`, `--text-secondary`. Never red — offline is not an error.

### 4.17 Paced-send progress and the cancel window

**Cancel window (L9)** — 60 seconds, on the broadcast page:
```
--bg-sunken · 1px --c-warning-border · radius --radius-md · padding --sp-4
countdown numeral: --fs-600 (22) / 700 / tabular-nums / --text-primary
sentence:          --fs-400  "הדיוור יישלח בעוד 47 שניות."
bar:               4px tall, --bg-inset track, --c-warning fill, fills from the inline-start,
                   width transitions linearly in 1s steps (not per-frame)
action:            destructive secondary  [ביטול שליחה]  — the visually dominant control here
```
The countdown is a **number**, not a sweeping ring. A ring implies sub-second precision we do
not have and cannot be read at a glance in a panic.

**Paced send (F6 — a 1,000-person broadcast is a four-day operation on the free tier):**
```
line 1  --fs-400  "נשלחו 300 מתוך 1,000."
line 2  --fs-200 --text-secondary  "השליחה נמשכת מחר ב-08:00 ותסתיים בערך ב-11/09."
bar     6px, --bg-inset track, --c-accent fill, radius 3px, fills from the inline-start
```
The bar is **determinate and honest**; it never animates ahead of the reported number, and it
never becomes indeterminate. A multi-day operation shown as a spinner is the exact failure this
product exists to avoid.

### 4.18 Upload narration (three steps)

Same line geometry as §4.13. Step glyphs: pending = 16px `--border-control` ring; running =
16px indeterminate arc (1.5s rotation); done = `--c-success` check; failed = `--c-warning`
triangle. **Partial success is rendered as a mixed list** — two green checks and one warning
triangle, with the warning's own sentence and its `[נסו שוב עכשיו]` — never as a single
red-or-green summary (flows §2.6).

---

## 5. The two-button block — both renderings

This is the product's signature artifact. It exists in two places and they must be recognisably
the same object: **in the app** (a specimen the owner reads and copies) and **in the mail**
(the real thing, after a filter has stripped everything strippable).

### 5.1 In-app rendering (file detail §2.6, composer preview §2.4)

```css
.paste-block{
  font-family:var(--font-ui);        /* the *email* face is different — see 5.2 */
  font-size:var(--fs-300);            /* 15px */
  line-height:1.7;
  white-space:pre-wrap;
  unicode-bidi:plaintext;
  direction:rtl;
  background:var(--bg-sunken);
  border:1px solid var(--border-default);
  border-radius:var(--radius-sm);
  padding:var(--sp-5);
  max-width:var(--measure-prose);
  overflow-x:auto;
}
.paste-block .rule{ color:var(--text-muted); }      /* the ── divider line */
.paste-block .label{ font-weight:600; }             /* ▪ audience labels */
.paste-block .url,
.paste-block .addr{                                  /* .ltr-prominent, product face, 1em */
  direction:ltr; unicode-bidi:isolate; font-variant-numeric:tabular-nums;
  overflow-wrap:anywhere;
}
```
Chrome around the block:
- Header row above it: `הקטע להוספה לדיוור` at `--fs-500`/600, with
  `[ הוספה לדיוור חדש ]` (primary sm) and `[ העתקת הקטע ]` (secondary sm) at the inline-end.
- Caption below it at `--fs-200 --text-muted`:
  `זה בדיוק מה שהנמענים יראו — גם אם תוכנת הסינון תסיר הכול חוץ מהטקסט.`
- Under that, the two component copy buttons: `[העתקת הקישור]` · `[העתקת כתובת הבקשה]`.

**Visual rules, all five descending from flows §3.1:**
1. The Zoho URL is rendered **as text at the same weight as its surroundings** — no accent
   colour, no underline, no button. Colouring it blue would teach the recipient it is a
   clickable thing, which for half the audience it is not. It is a **string to read or type**.
2. `▪` markers are U+25AA at `--text-secondary`, not a list-style bullet — the block is
   pre-formatted text, and a `<ul>` would not survive the copy-to-clipboard round trip as the
   same characters.
3. The divider is a run of 30 × U+2500 in `--text-muted`. See §13.3 — in the **email** rendering
   it becomes hyphens.
4. The two audience labels are `--fw-semibold`. That is the only weight change in the block.
5. **Nothing in this block is ever styled as a button, in either rendering.** The word "button"
   is internal vocabulary only.

**Copy behaviour:** `[העתקת הקטע]` puts the **plain-text** form on the clipboard (`text/plain`
flavour only — do **not** also write `text/html`, or pasting into the composer's rich-text
editor injects markup we then have to strip and the lint has to catch).

### 5.2 In-mail rendering

Two parts, and **the `text/plain` part is the real message** (flows §4.0 r1).

**`text/plain`** — exactly the canonical block, wrapped at ≤72 chars, with U+200F (RLM)
prefixing every line that begins with an LTR token (the URL line, the address line). No other
processing. This is the artifact that must work.

**`text/html`** — the same content, with the smallest possible amount of markup:

```html
<div dir="rtl" lang="he" style="max-width:640px;font-family:Arial,'Segoe UI',Tahoma,sans-serif;font-size:16px;line-height:1.7;">
  <hr style="border:0;border-top:1px solid #cccccc;margin:16px 0;">
  <p style="margin:0 0 12px;"><strong>הקובץ:</strong> מערכת שעות תשפ&quot;ז.pdf (2.4 MB)</p>
  <p style="margin:0 0 4px;"><strong>▪ למי שיש אינטרנט מסונן (נטפרי / רימון / נטספארק):</strong></p>
  <p style="margin:0 0 12px;">
    <span dir="ltr">&#x200F;<a href="https://workdrive.zoho.com/external/9a3f7c21e8"
       style="text-decoration:underline;">https://workdrive.zoho.com/external/9a3f7c21e8</a></span>
  </p>
  <p style="margin:0 0 4px;"><strong>▪ למי שיש מייל בלבד:</strong></p>
  <p style="margin:0 0 4px;">השיבו להודעה הזו — והקובץ יישלח אליכם למייל.</p>
  <p style="margin:0 0 4px;">אפשר גם לשלוח מייל ריק לכתובת:</p>
  <p style="margin:0 0 12px;">
    <span dir="ltr">&#x200F;<a href="mailto:cust-42+file-a7f3k9@swenlly.com"
       style="text-decoration:underline;">cust-42+file-a7f3k9@swenlly.com</a></span>
  </p>
  <hr style="border:0;border-top:1px solid #cccccc;margin:16px 0;">
</div>
```

Note what is **not** there: no `color`, no `background`, no font stack from a CDN, no table
layout, no class, no `<style>` block, no width in `%`, no image, no button. And note that the
anchor's **visible text is the URL itself** — so if the client strips the `href`, the string
survives (flows §3.1 r1, lint L-04).

---

## 6. Email visual rules

These govern all eleven templates in flows §4 and the broadcast body.

### 6.1 The permit list

**Allowed HTML:** `<div> <p> <br> <hr> <strong> <ul> <li> <a> <span dir="ltr">`.
**Allowed inline CSS, and only these properties:**
`font-family · font-size · font-weight · line-height · margin · padding · max-width ·
text-decoration · border-top` (on `<hr>` only) · `direction · unicode-bidi`.

**Forbidden, without exception:** `<img>`, `<table>` for layout, `<style>`, `<link>`,
`background`/`background-color`, `color`, `width` in `%`, web fonts, media queries, CSS classes,
`position`, `float`, `display:flex/grid`, buttons, rounded corners, shadows, any tracking pixel,
any `<a>` whose visible text is not its own URL (lint L-04), and any HTML-only content — every
sentence must exist in the plain part.

### 6.2 Why `color` and `background-color` are both forbidden

Gmail, Outlook and Apple Mail apply **automatic dark-mode inversion** with different and
changing heuristics. A message that sets `color:#111` but no background gets inverted to
near-black text on a near-black ground in at least one major client. A message that sets
**neither** always renders in the client's own safe defaults, in both themes, forever. So:
**the mail has no palette.** The one visual accent permitted is `<strong>`, and one `<hr>` with
a `#cccccc` top border (a mid-grey that is legible after inversion in both directions).

This also means the status vocabulary **never appears in mail as a chip** — in an email a status
is a Hebrew sentence. There is no chip component in mail.

### 6.3 Mail typography

```
font-family: Arial, "Segoe UI", Tahoma, sans-serif      /* NOT Assistant, NOT a webfont */
font-size:   16px           /* not 17 — mail clients scale, and 16 is the safest base */
line-height: 1.7
max-width:   640px on the outer div; no min-width, no fixed width
```
**Assistant is never referenced in an email.** A `@font-face` or a `fonts.googleapis.com` link
in mail is a remote resource — stripped by the filter, blocked by the client, and a fingerprinting
vector. The mail face is whatever the recipient's device already has with Hebrew coverage.

### 6.4 Plain-text rules (the real message)

- Wrap at **72 characters** (flows §4.0 r2). Hebrew at 72 chars is a comfortable measure in a
  monospace mail view.
- **Blank line between every paragraph** — the only "styling" plain text has.
- The action word (`כן`, `הסר`, `שוב`, `הצטרפות`) sits **alone on its own line, with a blank
  line above and below.** That isolation is the plain-text equivalent of a button, and it is
  the single most important typographic act in the entire product.
- **No ASCII art, no box drawing around content, no leading indentation** other than the two
  spaces already used for the URL/address lines under a `▪` label. An owner's mail client may
  proportional-font the plain part, and any alignment built from spaces collapses.
- Dividers: **30 × `-` (U+002D)**, not U+2500. See §13.3.
- Every line beginning with an LTR token is prefixed with **U+200F**.
- Dates `DD/MM/YYYY, HH:MM`, Asia/Jerusalem, never ISO (flows §6.3).

### 6.5 The in-app email preview

The composer's three preview tabs (flows §2.4 pane B) must render in **the mail typography above**
— Arial at 16px/1.7 on a plain white panel with a 1px `--border-default` frame — **not** in the
product's UI face. If the preview uses Assistant, the owner is being shown a message that does
not exist. Add a `--fs-200 --text-muted` caption over each preview:
`כך זה ייראה בתוכנת הדואר של הנמען. התמונות מוסרות והקישורים אינם מעוצבים.`
The `טקסט בלבד` tab renders in `--font-mono` at 14px/1.7 with `unicode-bidi: plaintext` and a
visible 72-char guide (a 1px `--border-subtle` vertical rule at the 72nd character) — this is the
one place a monospace face is correct, because monospace is what a hardened client will use.

---

## 7. Print — the consent certificate and the audit trail

Printing is a **requirement** (flows §2.3): this is legal proof handed to a third party.

```css
@media print{
  @page{ size:A4; margin:18mm 16mm; }

  html{ font-size:11pt; }
  body{ background:#fff; color:#000; direction:rtl; }

  /* 1. Remove the application. */
  .app-sidebar,.app-header,.tabbar,.toast,.action-strip,
  .row-actions,.copy-button,.filter-chips,.pagination,
  button,[role="button"],nav{ display:none !important; }

  /* 2. Everything is black on white. No tints, no shadows, no rounded chrome. */
  *{ box-shadow:none !important; background:transparent !important; color:#000 !important; }
  .card,.certificate{ border:1pt solid #000 !important; border-radius:0 !important; }

  /* 3. Status chips: outline + glyph + word. */
  .chip{ border:1pt solid #000 !important; background:transparent !important;
         padding:1pt 4pt; border-radius:0; }

  /* 4. Evidence must not be split. */
  .certificate,.quote-verbatim,.cert-pair{ break-inside:avoid; }
  h1,h2,h3{ break-after:avoid; }
  p,li{ orphans:3; widows:3; }
  .quote-verbatim{ border:1pt solid #000 !important; overflow:visible !important;
                   white-space:pre-wrap !important; }

  /* 5. Truncation is forbidden in print. */
  td,th,.ltr-machine{ white-space:normal !important; overflow:visible !important;
                      text-overflow:clip !important; max-width:none !important; }

  /* 6. Repeating header and footer (Chrome repeats fixed elements per page). */
  .print-header{ display:block !important; position:fixed; inset-block-start:0;
                 inset-inline:0; font-size:9pt; border-block-end:0.5pt solid #000;
                 padding-block-end:2mm; }
  .print-footer{ display:block !important; position:fixed; inset-block-end:0;
                 inset-inline:0; font-size:9pt; border-block-start:0.5pt solid #000;
                 padding-block-start:2mm; }
  .print-only{ display:block !important; }
}
.print-header,.print-footer,.print-only{ display:none; }
```

**Content rules for the printed certificate** (these are content, not CSS, and the frontend must
render them into `.print-header` / `.print-footer` / `.print-only`):
- Header: the tenant's business name + `תעודת הסכמה` + the subscriber's address.
- Footer: `הופק מ-Swenlly ב-{DD/MM/YYYY, HH:MM} (שעון ישראל) · מזהה: cr_01J9X8…` and a page
  number. *(Chrome repeats `position:fixed` blocks on every page; Firefox and Safari do not,
  reliably. Accept a single-page-accurate footer as the baseline — the certificate is a
  one-to-two-page document — and do not build a JS pagination hack.)*
- Body font stays at **11pt**, meta at **9pt**. Below 9pt Hebrew loses stroke definition on a
  600dpi laser printer.
- **Never print a URL the reader cannot use**, and never print a QR code — this audience cannot
  necessarily open either. The addresses already print as text, which is the point.
- The `אימות זהות השולח: עבר ✔` line prints with the checkmark as a real glyph, not an icon
  font. Use an inline SVG (which prints) or the character U+2713 in the UI face — **not** a
  webfont icon, which may not be embedded in the PDF.
- The audit trail (§2.7) prints under the same rules with `thead{ display:table-header-group }`
  so the column headers repeat on every page.

---

## 8. Motion

**Default: none.** Motion appears in exactly seven places, each because a *state change over
real time* is the information.

| # | Where | Spec | Under `prefers-reduced-motion` |
|---|---|---|---|
| 1 | Self-test line append (§4.13) | fade `0→1` + `translateY(2px→0)`, **160ms**, `--ease-out`. Fires when the event actually arrives. | Appears instantly, no transform. |
| 2 | Self-test waiting ellipsis | three 4px discs, opacity `0.3→1`, 1.2s loop, 200ms stagger | Static `…`; the sentence carries the state. |
| 3 | Upload / self-test step completion | check glyph `scale(.8→1)` + fade, **120ms** | Instant swap. |
| 4 | Paced-send + cancel-window bars (§4.17) | `width` transition **1000ms linear**, stepped to the reported number | No transition; width jumps on data change. |
| 5 | Heartbeat disc (§4.14) | `opacity 1→.55→1`, **3s**, `ease-in-out`, infinite, one element only | Static disc. Text still updates. |
| 6 | Toast in/out | fade + `translateY(8px)` on the **block** axis, **140ms** | Fade only, 100ms. |
| 7 | Modal + disclosure expand | modal: fade + `translateY(4px)`, 140ms; disclosure: `height` 180ms `--ease-out` | Instant. |

**Explicitly forbidden:**
- **Count-up number animations.** A tile animating `0 → 128` displays 127 numbers that are
  false. In a product whose thesis is "the numbers are true", this is not a stylistic objection.
- **Skeleton shimmer.** Loading renders as a static `--bg-sunken` block plus the word `טוען…`.
  A shimmering placeholder simulates content that does not exist yet.
- Page transitions, parallax, hover-scale, press-scale, confetti, animated illustrations,
  spinners on anything that completes in under 300ms, and any animation on the **inline** axis
  (it is the axis that mirrors, and it is where RTL motion bugs live).

```css
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{
    animation-duration:.001ms !important; animation-iteration-count:1 !important;
    transition-duration:.001ms !important; scroll-behavior:auto !important;
  }
}
```
The blanket reset above is the floor; components 1–7 additionally have the specific fallbacks in
the table (e.g. the ellipsis becomes a literal `…`), because "the animation runs in 0.001ms" is
not the same as "the component still communicates".

---

## 9. The token block

Paste this as `tokens.css`. Nothing below is negotiable at implementation time; if a value is
wrong, change it here and it changes everywhere.

```css
/* ============================================================
   Swenlly System 1 — design tokens
   Light is the default. Dark is opt-in via [data-theme="dark"]
   AND automatic via prefers-color-scheme.
   ============================================================ */
:root{
  color-scheme: light dark;

  /* ---- type ---- */
  --font-ui:"Assistant","Assistant Fallback","Segoe UI","Arial","Arial Hebrew",
            "Helvetica Neue","Noto Sans Hebrew","Noto Sans","Tahoma",sans-serif;
  --font-mono:ui-monospace,"SF Mono","Menlo","Consolas","Liberation Mono",
              "DejaVu Sans Mono",monospace;

  --fs-100:12px; --fs-200:13px; --fs-300:15px; --fs-400:17px;
  --fs-500:19px; --fs-600:22px; --fs-700:27px; --fs-800:34px; --fs-stat:40px;

  --fw-regular:400; --fw-semibold:600; --fw-bold:700;

  --lh-tight:1.25; --lh-dense:1.5; --lh-body:1.65; --lh-quote:1.7; --lh-micro:1.45;

  --measure-prose:62ch; --measure-notice:52ch; --measure-cert:76ch;

  /* ---- space ---- */
  --sp-0:0; --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:20px;
  --sp-6:24px; --sp-8:32px; --sp-10:40px; --sp-12:48px; --sp-16:64px; --sp-20:80px;

  --radius-sm:3px; --radius-md:6px; --radius-lg:10px; --radius-round:50%;

  --layout-max:1280px; --layout-sidebar:264px; --layout-gutter:var(--sp-6);
  --bp-sm:480px; --bp-md:768px; --bp-lg:1024px; --bp-xl:1280px;

  /* ---- motion ---- */
  --dur-fast:120ms; --dur-base:160ms; --dur-slow:280ms; --dur-bar:1000ms;
  --ease-out:cubic-bezier(.2,.8,.3,1);
  --ease-in-out:cubic-bezier(.4,0,.2,1);

  /* ---- ground (light) ---- */
  --bg-canvas:#F6F5F2;
  --bg-surface:#FFFFFF;
  --bg-sunken:#EDEBE6;
  --bg-inset:#E4E1DA;

  --border-subtle:#E0DDD6;
  --border-default:#CFCBC2;
  --border-control:#8A8579;   /* 3.68:1 on surface — control boundaries */
  --border-strong:#A9A499;

  --text-primary:#16191C;     /* 17.65:1 */
  --text-secondary:#4C5257;   /*  7.92:1 */
  --text-muted:#63686D;       /*  5.63:1 */
  --text-on-accent:#FFFFFF;

  /* ---- accent (light) ---- */
  --c-accent:#0F4C81;         /* 8.86:1 */
  --c-accent-hover:#0B3A63;
  --c-accent-text:#0F4C81;
  --c-accent-tint:#E7EEF6;
  --c-focus:var(--c-accent);

  /* ---- semantic roles (light) ---- */
  --c-danger:#A3231B;   --c-danger-tint:#F8E7E5;
  --c-warning:#7A4E00;  --c-warning-tint:#FBF0DC;  --c-warning-border:#A8813A;
  --c-success:#175E33;  --c-success-tint:#E4F1E9;
  --c-info:#0F4C81;     --c-info-tint:#E7EEF6;

  /* ---- consent / status vocabulary (light) ----
     Every one of these is paired with a glyph and a Hebrew word. Colour is never alone. */
  --st-active-text:#175E33;       --st-active-bg:#E4F1E9;  --st-active-border:#4F8A69;
  --st-pending-text:#7A4E00;      --st-pending-bg:#FBF0DC; --st-pending-border:#A8813A;
  --st-removed-text:#4C5257;      --st-removed-bg:#EDEBE6; --st-removed-border:#8C887F;
  --st-bounced-text:#8C3218;      --st-bounced-bg:#F9E9E4; --st-bounced-border:#B06A55;
  --st-quarantined-text:#4A3B8C;  --st-quarantined-bg:#EDEAF8; --st-quarantined-border:#7E71B8;

  /* ---- elevation (light) ---- */
  --shadow-pop:0 2px 8px rgba(20,25,30,.10), 0 0 0 1px rgba(20,25,30,.06);
  --shadow-modal:0 12px 32px rgba(20,25,30,.22), 0 0 0 1px rgba(20,25,30,.08);
  --backdrop:rgba(20,24,28,.50);
}

/* ============ dark ============ */
@media (prefers-color-scheme:dark){
  :root:not([data-theme="light"]){
    --bg-canvas:#15181B;
    --bg-surface:#1D2125;
    --bg-sunken:#24282D;
    --bg-inset:#2B3036;

    --border-subtle:#2E3338;
    --border-default:#3D444B;
    --border-control:#6B737B;   /* 3.37:1 on surface */
    --border-strong:#5A626A;

    --text-primary:#E7E5E0;     /* 12.87:1 */
    --text-secondary:#B0B5BA;   /*  7.84:1 */
    --text-muted:#949A9F;       /*  5.69:1 */
    --text-on-accent:#FFFFFF;

    --c-accent:#2A6BA8;         /* solid button fill; white on it = 5.57:1 */
    --c-accent-hover:#3A7CBB;
    --c-accent-text:#7FB3E8;    /* 7.34:1 — links, focus ring, active tab */
    --c-accent-tint:#182634;
    --c-focus:var(--c-accent-text);

    --c-danger:#F08A80;   --c-danger-tint:#2C1A18;
    --c-warning:#E3B45A;  --c-warning-tint:#2A2113;  --c-warning-border:#96763A;
    --c-success:#6FD19A;  --c-success-tint:#16281E;
    --c-info:#7FB3E8;     --c-info-tint:#182634;

    --st-active-text:#6FD19A;       --st-active-bg:#16281E;  --st-active-border:#4E8B66;
    --st-pending-text:#E3B45A;      --st-pending-bg:#2A2113; --st-pending-border:#96763A;
    --st-removed-text:#B0B5BA;      --st-removed-bg:#23272B; --st-removed-border:#767D85;
    --st-bounced-text:#E89078;      --st-bounced-bg:#2C1A15; --st-bounced-border:#B0644B;
    --st-quarantined-text:#A99BE0;  --st-quarantined-bg:#211D33; --st-quarantined-border:#7A6BC4;

    --shadow-pop:0 2px 8px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.06);
    --shadow-modal:0 12px 32px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.08);
    --backdrop:rgba(0,0,0,.62);
  }
}
/* explicit override — same block, duplicated for the manual toggle */
[data-theme="dark"]{
  --bg-canvas:#15181B; --bg-surface:#1D2125; --bg-sunken:#24282D; --bg-inset:#2B3036;
  --border-subtle:#2E3338; --border-default:#3D444B; --border-control:#6B737B; --border-strong:#5A626A;
  --text-primary:#E7E5E0; --text-secondary:#B0B5BA; --text-muted:#949A9F; --text-on-accent:#FFFFFF;
  --c-accent:#2A6BA8; --c-accent-hover:#3A7CBB; --c-accent-text:#7FB3E8; --c-accent-tint:#182634;
  --c-focus:var(--c-accent-text);
  --c-danger:#F08A80; --c-danger-tint:#2C1A18;
  --c-warning:#E3B45A; --c-warning-tint:#2A2113; --c-warning-border:#96763A;
  --c-success:#6FD19A; --c-success-tint:#16281E;
  --c-info:#7FB3E8; --c-info-tint:#182634;
  --st-active-text:#6FD19A; --st-active-bg:#16281E; --st-active-border:#4E8B66;
  --st-pending-text:#E3B45A; --st-pending-bg:#2A2113; --st-pending-border:#96763A;
  --st-removed-text:#B0B5BA; --st-removed-bg:#23272B; --st-removed-border:#767D85;
  --st-bounced-text:#E89078; --st-bounced-bg:#2C1A15; --st-bounced-border:#B0644B;
  --st-quarantined-text:#A99BE0; --st-quarantined-bg:#211D33; --st-quarantined-border:#7A6BC4;
  --shadow-pop:0 2px 8px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.06);
  --shadow-modal:0 12px 32px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.08);
  --backdrop:rgba(0,0,0,.62);
}

/* ============ base ============ */
*,*::before,*::after{ box-sizing:border-box; }

html{ font-size:100%; }

body{
  margin:0;
  direction:rtl;                       /* also set dir="rtl" lang="he" on <html> */
  background:var(--bg-canvas);
  color:var(--text-primary);
  font-family:var(--font-ui);
  font-size:var(--fs-400);
  font-weight:var(--fw-regular);
  line-height:var(--lh-body);
  letter-spacing:0;                    /* never tracked — Hebrew */
  font-synthesis:none;                 /* no fake bold, no fake italic */
  hyphens:none;
  -webkit-font-smoothing:antialiased;
  text-size-adjust:100%;
}

h1,h2,h3,h4{ line-height:var(--lh-tight); font-weight:var(--fw-bold); margin:0;
             text-wrap:pretty; }
h1{ font-size:var(--fs-800); } h2{ font-size:var(--fs-700); }
h3{ font-size:var(--fs-600); } h4{ font-size:var(--fs-500); }

p{ margin:0 0 var(--sp-3); max-width:var(--measure-prose); }

/* Hebrew has no italic. <em> is weight, not slant. */
em,i{ font-style:normal; font-weight:var(--fw-semibold); color:var(--text-primary); }
strong,b{ font-weight:var(--fw-semibold); }

a{ color:var(--c-accent-text); text-decoration:none; }
a:hover{ text-decoration:underline; }

:focus-visible{ outline:2px solid var(--c-focus); outline-offset:2px; border-radius:inherit; }
::selection{ background:var(--c-accent-tint); color:var(--text-primary); }

/* ---- bidi helpers (see §1.5; correctness rules in 11-ux-flows §6.4) ---- */
.ltr-machine{
  direction:ltr; unicode-bidi:isolate;
  font-family:var(--font-mono); font-size:0.92em;
  font-variant-numeric:tabular-nums; letter-spacing:.01em;
  word-break:normal; overflow-wrap:anywhere;
}
.ltr-prominent{ direction:ltr; unicode-bidi:isolate; font-variant-numeric:tabular-nums; }
.num{ font-variant-numeric:tabular-nums; }
.quote-verbatim,.paste-block{ unicode-bidi:plaintext; white-space:pre-wrap; }

/* directional icons opt IN to mirroring — never a blanket [dir=rtl] svg rule */
.icon-mirror{ transform:scaleX(-1); }

@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{
    animation-duration:.001ms !important; animation-iteration-count:1 !important;
    transition-duration:.001ms !important; scroll-behavior:auto !important;
  }
}
```

---

## 10. Iconography

- **One family: Lucide** (ISC licence, self-hosted as inline SVG — never an icon font, never a
  CDN, for the same F5 reason as the typeface, and because icon fonts do not embed in a printed
  PDF). 20px render, `stroke-width: 1.75`, `stroke: currentColor`, no fill.
- **Line only.** No filled, duotone, or two-tone icons. No coloured icons except where the icon
  *is* a status glyph.
- **The five status glyphs are not Lucide.** They are custom 12px filled/stroked shapes tuned to
  read at 12px and in greyscale: disc, ring, minus-circle, triangle, shield. Ship them as a
  single inline `<symbol>` sprite.
- Every icon that conveys meaning has a text label beside it. **No icon-only controls** except
  the copy button and the kebab, both of which carry `aria-label`.
- Icons are `--text-muted` by default, `--text-secondary` inside a row, and inherit the status
  colour only when they are a status glyph.

---

## 11. Component inventory — what the frontend must build

| # | Component | Spec |
|---|---|---|
| 1 | Button (5 variants × 3 sizes) | §4.1 |
| 2 | CopyButton | §4.2 |
| 3 | StatusChip (5 states, closed set) | §4.3 |
| 4 | ConsentModeChip | §4.3 |
| 5 | StatTile | §4.4 |
| 6 | FeedRow + DayHeader + QuoteDisclosure | §4.5, §4.8 |
| 7 | Tabs (with counts) + FilterChips | §4.6 |
| 8 | ConsentCertificate | §4.7, §7 |
| 9 | QuoteVerbatim | §4.7, §4.8 |
| 10 | DataTable + StackedRow (mobile) | §4.9 |
| 11 | Modal + ConfirmModal + FrictionModal | §4.10 |
| 12 | TextField / EmailField / InlineError | §4.11 |
| 13 | LintBar + LintPanel + LintItem | §4.12 |
| 14 | SelfTestNarration | §4.13 |
| 15 | Heartbeat | §4.14 |
| 16 | EmptyState | §4.15 |
| 17 | Toast + ActionStripCard + OfflineBar | §4.16 |
| 18 | CancelWindow + PacedProgress | §4.17 |
| 19 | UploadNarration | §4.18 |
| 20 | PasteBlock (the two-button block) | §5.1 |
| 21 | MailPreview (3 tabs) | §6.5 |

Twenty-one components. If the build needs a twenty-second, it should be raised, not invented.

---

## 12. Visual QA checklist (for `qa-engineer`)

1. **Greyscale**: Subscribers with all five statuses → convert to greyscale → all five still
   distinguishable.
2. **Colourblind**: same screen under deutan + protan + tritan simulation.
3. **Contrast**: automated axe/Lighthouse pass at AA on every screen, in **both** themes.
4. **No physical properties**: CI grep for `margin-left|margin-right|padding-left|padding-right|border-left|border-right|^\s*left:|^\s*right:|text-align:\s*(left|right)` in app CSS → zero hits.
5. **No forbidden type**: CI grep for `text-transform|font-style:\s*italic|letter-spacing` → zero hits outside `.ltr-machine`.
6. **No remote resources**: CI grep the built CSS/HTML for `fonts.googleapis.com|fonts.gstatic.com|cdn\.` → zero hits. Same grep over every rendered email template.
7. **Font fallback**: load a screen with the webfont blocked → nothing reflows more than 2px, no Hebrew renders in a serif.
8. **Bidi corpus** (flows §6.4 r7): the address with `+` and digits, `תשפ"ז` in a filename, a mixed Hebrew/Latin filename, a subject ending in an LTR token, an all-English inbound body — rendered in a table cell, in a feed sentence, in the certificate quote block, and in the paste block.
9. **Print**: print the consent certificate to PDF at A4 → no chrome, no colour, no truncated address, no split quote block, footer present.
10. **Reduced motion**: OS setting on → the heartbeat is static, the ellipsis is `…`, no bar transitions, and every state is still readable.
11. **Zoom**: 200% browser zoom and 320px viewport width → no horizontal scroll on any screen except an explicit `overflow-x` region.
12. **Email**: each of the eleven templates rendered (a) as `text/plain` only, (b) with images blocked, (c) in Gmail dark mode — no invisible text, no empty box, fully actionable in all three.

---

## 13. Where I am changing or disagreeing with `11-ux-flows.md`

These are the only places I have departed from the flows document. Everything else I have
implemented as written.

**13.1 — The consent certificate's quoted block must not be monospace.**
Flows §2.3 says the raw inbound text is quoted "in a monospace LTR-safe block". The quoted
material is Hebrew (`אשמח להצטרף לרשימת התפוצה. תודה!`), and no widely-installed monospace face
has Hebrew glyphs — Consolas, Menlo and SF Mono have none. The block would silently fall back to
a different face at a mismatched size, on the one screen that must look authoritative. Replaced
with `.quote-verbatim`: the product face, `unicode-bidi: plaintext` (which is what actually
makes it direction-safe), on a sunken ground with a 3px inline-start rule. Machine strings
*inside* the quote still get the mono treatment. §4.7.

**13.2 — The composer's email preview must not use the product typeface.**
Flows §2.4 says the previews render "in the actual mail-client-ish typography". Making that
concrete and binding: **Arial/Tahoma at 16px/1.7, never Assistant**, because the mail can never
reference a webfont (§6.3). A preview in the product face shows the owner a message that does
not exist. §6.5.

**13.3 — The `──────` dividers should be hyphens in the plain-text part.**
The templates in flows §3.1 and §4 draw dividers with U+2500 (BOX DRAWINGS LIGHT HORIZONTAL).
Box-drawing characters are not in the Hebrew subset of every mail-client fallback chain, and a
missing glyph renders as tofu — a row of `□□□□□` at the top of the product's signature artifact.
Recommend **30 × `-`** in `text/plain`, and `<hr>` in the HTML part. Keep U+2500 in the *in-app*
rendering, where we control the font. §5.1 r3, §6.4.

**13.4 — Status colour semantics that the flows doc left open, now decided.**
`הוסר לבקשתו` is **neutral grey, not red** (an unsubscribe is a correct outcome, and colouring
it as failure nudges the owner toward the ₪1,000 mistake). `נחסם` is **violet, not red**
(quarantine is framed as good news throughout §2.8 and §5.1). Red is reserved exclusively for a
destructive control and a blocking lint item. §2.4.

**13.5 — Two additions the flows doc implies but does not state.**
(a) **No webfont, no icon font, no CDN, anywhere** — because founder question F5 leaves open
whether the buyer is behind the same filter. This is `docs/lessons.md` row 4 applied to assets.
(b) **No figurative illustration anywhere**, including empty states. §0.

**13.6 — One flows-doc rule I am softening, deliberately.**
Flows §1.1 shows the heartbeat as static text. I am giving the "listening" disc a 3s breathing
opacity, because L7's whole job is to defeat "silence read as failure" and stillness is the
symptom it is treating. It is one animated element on the page, and it is removed entirely under
`prefers-reduced-motion` where the timestamp text carries the state alone. A designer optimising
purely for restraint would leave it static. §4.14, §8.

---

## 14. Open judgment calls (a reasonable designer would differ)

1. **Status chips are 3px rectangles, not pills.** Pills are the industry default and would look
   more modern. They would also look more like a consumer app, which is the wrong signal for a
   legal-evidence vocabulary. §3.2.
2. **Numeric table columns align to `start` (right in RTL), not `end`.** The Latin-web habit is
   to right-align numbers; mirrored into RTL that detaches them from every other column. Israeli
   financial documents align to the start. `tabular-nums` does the digit alignment. §4.9.
3. **The search magnifier does not mirror.** Some systems mirror it; its handle carries no
   meaning and mirroring costs an asset for no gain. §3.4.
4. **The heartbeat breathes.** §13.6.
5. **Empty states are start-aligned, not centred, and carry no art.** Centred + illustrated is
   friendlier; start-aligned + textual is more serious. §4.15.
6. **`--fs-400` is 17px, not 16px.** Hebrew's all-x-height letterform reads smaller at the same
   px size than Latin. If the frontend finds 17px breaks a third-party component's assumptions,
   raise it rather than quietly reverting to 16 — the whole scale is built off it. §1.2.
