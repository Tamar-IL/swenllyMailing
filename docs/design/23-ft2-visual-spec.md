# Visual Spec — FT-2: the Assistant, Import, Groups, Templates

**Gate:** Phase 0 (design) of `docs/product/43-ft2-build-plan.md` · **Owner:** ui-visual-designer · **Date:** 2026-12-13
**Extends (never forks):** `docs/design/15-visual-system.md` (tokens, components, motion), `apps/web/src/styles/tokens.css` + `app.css` (the shipped implementation).
**Binding input:** `docs/design/21-ft2-ux-flows.md` (flows, copy, states). **Hands to:** `frontend-engineer`, `qa-engineer` (§12).
**Where this spec and 21 or 15 disagree:** §13 lists every case. Nothing is overridden silently.

All Hebrew strings are quoted from doc 21. Strings marked **[new copy]** are proposed here and need product-designer sign-off.
All CSS uses logical properties only (15 §3.4 CI grep applies).

---

## 0. Direction, in one line

> **The assistant is paper. The system is a form.** Anything the model said is plain unboxed text on the page. Anything the system knows is a bordered, header-labelled object. If you squint (or print in greyscale) you can still tell which is which.

Inherited unchanged from 15 §0: bank-statement credibility, evidence over decoration, nothing by colour alone, no figurative imagery. This feature adds **zero new colours** and **one new family of components** (a chat log). Everything else is existing tokens recombined.

---

## 1. Tokens

### 1.1 Existing tokens used (no change)

Colour: `--bg-canvas/surface/sunken/inset`, `--border-subtle/default/control/strong`, `--text-primary/secondary/muted`, `--c-accent`, `--c-accent-hover`, `--c-accent-text`, `--c-accent-tint`, `--c-focus`, `--c-warning(-tint/-border)`, `--c-danger(-tint)`, `--c-success(-tint)`, `--c-info(-tint)`, `--shadow-pop`, `--backdrop`.
Type: `--fs-100…600`, `--fw-*`, `--lh-*`, `--measure-notice` (52ch), `--measure-prose`, `--font-mail` (template preview only).
Space/shape: `--sp-*`, `--radius-sm/md/lg`. Motion: `--dur-fast/base/slow/bar`, `--ease-out`.

The five consent-status tokens (`--st-*`) are **not** used by any new surface. Import categories, group counts and checklist states are *not* consent states and must not borrow that vocabulary's colours (a violet or amber chip on an import row would be read as a subscriber status).

### 1.2 NEW tokens (all aliases or non-colour; no new hex values)

```css
:root{
  /* identity of "this came from the system" — an alias, deliberately NOT --c-accent directly,
     so the bar can be retuned without touching buttons */
  --sys-bar: var(--c-accent);               /* light #0F4C81 */

  /* assistant geometry */
  --assistant-pill-h: 48px;
  --assistant-panel-w: 400px;
  --assistant-inset: 24px;                  /* desktop; 16px < 768px */
  --assistant-offset-block: 0px;            /* layout sets: +60px over composer lint bar, +56px+safe-area over mobile tab bar */
  --card-w-max: 640px;                      /* widest a card gets on /start */
  --start-rail-w: 340px;

  /* stacking — existing: sticky 1/5, tab bar 20, modal-backdrop 50, toast 60 */
  --z-assistant-pill: 40;
  --z-assistant-panel: 45;
  --z-assistant-sheet: 55;                  /* modal on mobile: above the backdrop, below toasts */

  --dur-sheet: var(--dur-slow);             /* 280ms */
}
[data-theme="dark"]{ --sys-bar: var(--c-accent-text); }                    /* #7FB3E8 */
@media (prefers-color-scheme:dark){ :root:not([data-theme="light"]){ --sys-bar: var(--c-accent-text); } }
```

Why the dark bar is `--c-accent-text`, not `--c-accent`: `#2A6BA8` on canvas `#15181B` is 3.20:1 (passes non-text 3:1 but only barely); `#7FB3E8` is 8.08:1. The bar is the one pixel-wide cue that must survive a sun-glared phone.

### 1.3 Contrast of the new pairings (computed, WCAG 2.1 relative luminance)

| Pairing | Light | Dark | Floor |
|---|---|---|---|
| `--sys-bar` vs `--bg-surface` (card edge) | 8.86 | 7.34 | 3 (non-text) |
| `--sys-bar` vs `--bg-canvas` (log ground) | 8.12 | 8.08 | 3 |
| `--text-secondary` on `--bg-sunken` (card header label, chips) | 6.65 | 7.18 | 4.5 |
| `--text-muted` on `--bg-canvas` (timestamps, helper) | 5.16 | 6.26 | 4.5 |
| `--text-muted` on `--bg-sunken` | 4.72 | 5.21 | 4.5 (tightest; only fs-200 helper in notes, never smaller) |
| `--text-primary` on `--c-warning-tint` (error row) | 15.63 | 12.59 | 4.5 |
| `--text-primary` on `--c-accent-tint` (current checklist row) | 15.09 | 12.22 | 4.5 |
| `--c-focus` ring vs `--bg-sunken` | 7.43 | 6.72 | 3 |
| `--c-focus` ring vs `--c-accent-tint` | 7.57 | 6.97 | 3 |
| `--border-control` (pill, inputs) vs `--bg-canvas` | 3.37 | 3.70 | 3 |
| `--c-success` on `--c-success-tint` / `--c-warning` on `--c-warning-tint` / `--c-danger` on `--c-danger-tint` | 6.72 / 6.38 / 6.24 | 8.30 / 8.26 / 6.82 | 4.5 |

**Known weak edge (by design, not for meaning):** `--border-default` between a white card and canvas is 1.48:1 in light. That is decorative — card identity is carried by the 4px `--sys-bar`, the header band and the word `מהמערכת`, not by the hairline. Do not rely on the hairline alone anywhere. Interactive control boundaries always use `--border-control`.

**Existing defect found while computing (not mine to fix silently, §13 D1):** dark primary button hover, white on `--c-accent-hover #3A7CBB`, is **4.39:1** — below AA at 17px/600. Recommend dark `--c-accent-hover: #245F96` (6.66:1, and it darkens on hover like light mode does). The new surfaces use primary buttons heavily, so this should be fixed before FT-2 ships.

### 1.4 New icons (Lucide line, 20px / stroke 1.75, per 15 §10; inline SVG)

`IconAssistant` (Lucide `message-square-text` — a speech rectangle with text lines; no face, no figure) · `IconRows` (Lucide `rows-3`, 14px, system-card header) · `IconArrow` (Lucide `arrow-right`, always with `.icon-mirror`, so it points inline-end-to-start = "forward" in RTL) · `IconLock` (Lucide `lock`, 14px, locked footer). Custom 16px step glyphs for the checklist (§3.4). No other new icons.

---

## 2. The two voices — the core visual decision

Three message kinds plus one inline line. Each differs from the others in **four independent cues** (container, label, surface, edge), so removing colour, or any single cue, still leaves them distinguishable.

| | **העוזר** (assistant text) | **מהמערכת** (card) | **אתם** (owner message) | System line |
|---|---|---|---|---|
| Container | **None.** Text sits directly on the log ground | Bordered object, `--radius-md` | Filled block, `--radius-md` | None, centred, hairlines either side |
| Label | `העוזר` above, fs-200/600/`--text-secondary` | Header band with `מהמערכת` fs-200/700 | `אתם` above, fs-200/600/`--text-secondary` | None |
| Surface | Log ground (`--bg-canvas`) | `--bg-surface` (white / `#1D2125`), header band `--bg-sunken` | `--bg-sunken` | Log ground |
| Edge | none | 1px `--border-default` + **4px inline-start `--sys-bar`** | none | 1px `--border-subtle` rules |
| Type | fs-400 / lh 1.65 / `--text-primary`, max `--measure-notice` | Body fs-300; title fs-500/600 | fs-300 / lh 1.65 | fs-200 `--text-muted`, centred |
| Width | text column, max 52ch | full log width, max `--card-w-max` | fit-content, max 85% | full width |

```css
.msg{ display:flex; flex-direction:column; gap:var(--sp-1); }
.msg__label{ font-size:var(--fs-200); font-weight:var(--fw-semibold); color:var(--text-secondary);
  display:flex; align-items:center; gap:var(--sp-1); }
.msg__label svg{ inline-size:14px; block-size:14px; color:var(--text-muted); }   /* IconAssistant */

.msg--assistant .msg__text{
  font-size:var(--fs-400); line-height:var(--lh-body); color:var(--text-primary);
  max-inline-size:var(--measure-notice); margin:0; text-wrap:pretty;
  /* hairline above, per doc 21 §5.1: separates consecutive assistant turns */
}
.msg--assistant{ border-block-start:1px solid var(--border-subtle); padding-block-start:var(--sp-3); }
.msg--assistant:first-child{ border-block-start:none; padding-block-start:0; }

.msg--owner{ align-self:flex-start; max-inline-size:85%; }          /* flex-start = inline-start = right in RTL */
.msg--owner .msg__text{ background:var(--bg-sunken); border-radius:var(--radius-md);
  padding:var(--sp-3) var(--sp-4); font-size:var(--fs-300); line-height:var(--lh-body);
  margin:0; unicode-bidi:plaintext; white-space:pre-wrap; overflow-wrap:anywhere; }

.msg__time{ font-size:var(--fs-100); color:var(--text-muted); font-variant-numeric:tabular-nums; }  /* relative; absolute in title + on focus */
```

Rules that keep the voices unmistakable:

1. **The assistant never gets a box, a fill, a tail, a shadow, or a coloured label.** The moment assistant text is boxed it looks like a card, and the whole premise (INV-AI-2 made visible) is gone. Do not "improve" it.
2. **A card never contains assistant prose.** The only model-authored text allowed inside a card is a draft, and it lives in the labelled draft frame (§5 card F), never in the card body.
3. **The `מהמערכת` label is real text** (not an icon, not `aria-hidden`), always the first thing in the card, at the inline-start of the header band.
4. Assistant and owner blocks are **both start-aligned** (doc 21 §5.1); they differ by surface, not by side.
5. No avatars, no initials, no "typing" bubble shape. The thinking state is a text row (§4.4).
6. System line (kind K): `role="status"` entries are rendered as
   `<div class="sysline"><span>זיהינו 3 כתובות …</span></div>` with `.sysline{display:flex;align-items:center;gap:var(--sp-3);font-size:var(--fs-200);color:var(--text-muted)}` and `::before/::after{content:"";flex:1;border-block-start:1px solid var(--border-subtle)}`. A system line longer than two lines drops the rules and becomes a plain start-aligned fs-300 `--text-secondary` paragraph.

Screen-reader prefixes (visually hidden, first child): `העוזר אמר:` / `אתם כתבתם:` / `כרטיס מהמערכת:` (doc 21 §5.1).

---

## 3. `/start` — onboarding layout

### 3.1 Shell

No sidebar, no tab bar, **no floating pill** (doc 21 §4.1). Page ground `--bg-canvas`.

**Top bar** — `block-size:56px`, `--bg-surface`, `border-block-end:1px solid var(--border-default)`, `padding-inline:var(--sp-6)` (`--sp-4` < 768px), flex, `justify-content:space-between`.
- Inline-start: wordmark `Swenlly` (`lang="en"`), fs-500/700, `--text-primary`. Text only; no logo art.
- Inline-end: `הגדרה ידנית` (**secondary button, `md` = 40px, min-width 44, text label always**) then `יציאה` (quiet button). `gap:var(--sp-3)`. On < 480px, `יציאה` moves into a `⋯` kebab (allowed icon-only control, 15 §10); `הגדרה ידנית` never collapses into it. The import shell's top bar (no sidebar) carries the same button at inline-end, opposite the back link (`justify-content:space-between`).

**Body grid** (desktop ≥ 1024px):

```css
.start{ max-inline-size:1120px; margin-inline:auto; padding:var(--sp-8) var(--sp-6) 0;
  display:grid; grid-template-columns:minmax(0,1fr) var(--start-rail-w); column-gap:var(--sp-10);
  align-items:start; }
```
DOM order `[conversation, rail]`, so in RTL the conversation is on the right, the checklist rail on the left (doc 21 §2.2).

- **Conversation column** (`.start__log`): scrolls with the *page* (not an inner scroll box — better on mobile and for browser find/zoom). `max-inline-size:calc(var(--measure-notice) + 120px)` ≈ 680px; messages `display:flex;flex-direction:column;gap:var(--sp-5)`; `padding-block-end:var(--sp-6)`. Cards: `inline-size:100%; max-inline-size:var(--card-w-max)`.
- **Input dock** (`.start__dock`): `position:sticky; inset-block-end:0; background:var(--bg-canvas); border-block-start:1px solid var(--border-default); padding:var(--sp-3) 0 calc(var(--sp-3) + env(safe-area-inset-bottom))`. Input is the large variant (textarea min 48px, send `lg` 48px). Helper line beneath (fs-200, `--text-muted`): `אל תכתבו כאן כתובות או פרטים של נרשמים — להוספת אנשים יש כפתור.`
- **Rail** (`.start__rail`): `position:sticky; inset-block-start:var(--sp-6)`; contains the checklist (§3.3) and a full-width secondary `הגדרה ידנית` at its end.

**First minute** (doc 21 §15's "must feel great"): on load there is exactly one assistant block (fixed text, §3.2), one card (A, `הוספת נרשמים`) and nothing else competing. No animation on arrival: the intro renders instantly (it is app-rendered). The only focus move is none — focus stays at document start so a screen reader reads the page title first, then the log (`role=log` is not auto-read on load). The page `h1` is visually hidden (`התחלה`); the visible hierarchy begins at the checklist heading and the assistant label. *Judgment call:* no hero headline — the assistant's greeting is the headline.

### 3.2 First message styling

Standard `.msg--assistant`, rendered at once. Paragraph rhythm: each `\n\n` is a `<p>` with `margin-block:0 var(--sp-3)`. Last paragraph `מתחילים בנרשמים. מה יש לכם?` is `--fw-semibold` (it is the call to action; Hebrew has no italics). `Swenlly` wrapped `lang="en"`. Immediately below: card A, then the quick-reply row.

**Quick-reply chips** (`.qr`): `display:flex; flex-wrap:wrap; gap:var(--sp-2)`; chip = `min-block-size:44px; padding-inline:var(--sp-4); border:1px solid var(--border-control); border-radius:var(--radius-sm); background:var(--bg-surface); font:600 var(--fs-300)/1.3 var(--font-ui); color:var(--text-primary)`; hover `--bg-sunken`; they are `<button>`s. They disappear (are removed from the log, not greyed) once the owner has acted on the card above or sent any message — stale chips that do nothing are a lie.

### 3.3 The checklist (live view of setup state)

Reuses the existing `.checklist` shell (`--bg-surface`, 1px `--border-default`, `--radius-md`, `--sp-5`) and extends it.

```
┌───────────────────────────────────┐
│ התחלה — ארבעה צעדים               │ fs-500/600
│ 2 מתוך 4 הושלמו                   │ fs-300 --text-secondary, tabular
│ ▰▰▱▱   (4 segments)               │
│ ✔ הכתובת שלכם לקבלת הרשמות מוכנה  │ fs-300 --text-secondary, not counted
├───────────────────────────────────┤
│ ✔  1. נרשמים        הושלם          │ row min-block-size 56
│    197 נוספו · 31 כבר אישרו        │ fs-200 --text-secondary
│ ◐  2. קבוצות        בתהליך   ◂cur  │
│ ○  3. תבנית         עוד לא         │
│ ⤼  4. מייל בדיקה    דולג           │
└───────────────────────────────────┘
```

- **Segments:** 4 × `block-size:4px; flex:1; gap:4px; border-radius:2px`. Done `--c-accent`; skipped `--border-strong`; in-progress and pending `--bg-inset`. Instant, no transition.
- **Row** = one `<button>` (or `<a>` in manual mode), full-width, `min-block-size:56px; padding:var(--sp-3) var(--sp-4); text-align:start; border-block-start:1px solid var(--border-subtle); display:grid; grid-template-columns:20px 1fr auto; column-gap:var(--sp-3)`. Hover `--bg-sunken`.
- **Current row** (`aria-current="step"`): `background:var(--c-accent-tint)` plus an inline-start bar (logical pseudo-element, never a physical shadow offset): `::before{content:"";position:absolute;inset-block:0;inset-inline-start:0;inline-size:4px;background:var(--sys-bar)}`). The current step is the first not-done, not-skipped step in numeric order, unless the owner has explicitly opened another.
- **Title** `1. נרשמים` fs-400/600; **state word** at the inline-end, fs-200/600, `--text-secondary`: `הושלם` · `בתהליך` · `עוד לא` · `דולג`. The state word is always rendered, at every breakpoint.
- **Glyphs (16px, custom, one `<symbol>` sprite with the status glyphs):**

| State | Glyph | Colour |
|---|---|---|
| הושלם | check (existing `StepCheck`) | `--c-success` |
| בתהליך | half-filled disc (left half solid, 2px ring) — does **not** mirror | `--c-accent-text` |
| עוד לא | 2px ring (existing `StepRing`) | `--border-control` |
| דולג | 2px **dashed** ring | `--text-muted` |

  `⤼` from doc 21 is replaced by the dashed ring + the word `דולג` (a glyph that is an arrow reads as direction, mirrors unpredictably, and is not in the subset font). §13 C3.
- State change: glyph swaps with the 120ms scale+fade (15 §8 #3); the sub-line text changes without animation.
- Informational line above the rows (`✔ הכתובת שלכם לקבלת הרשמות מוכנה`): fs-300, `--text-secondary`, 16px check in `--c-success`, `padding-block-end:var(--sp-3); border-block-end:1px solid var(--border-subtle)`.
- Rail `הגדרה ידנית` button: secondary, `lg` 48px, full width, `margin-block-start:var(--sp-4)`.

### 3.4 Breakpoints

| | Desktop ≥ 1024 | Tablet 768–1023 | Mobile < 768 |
|---|---|---|---|
| Grid | 2-col, rail 340 | **1 col.** Checklist becomes a horizontal 4-cell strip sticky under the top bar | 1 col |
| Checklist | Full card (§3.3) | Strip: 4 equal cells, each `min-block-size:64px`: glyph + title (fs-300/600) + state word (fs-200); current cell has the accent-tint + 4px **block-end** bar; sub-lines hidden. Cell is a button → same action as the row | Sticky strip `צעד 2 מתוך 4: קבוצות ▾`, `min-block-size:48px`, `--bg-surface`, block-end hairline; tap opens a modal sheet listing the four full rows (§4.3 sheet spec, `aria-modal`) |
| Top bar | as above | as above | `padding-inline:var(--sp-4)`; `הגדרה ידנית` stays as text button, `sm` min 44 tall |
| Log | max ≈680 | full width, `padding-inline:var(--sp-6)` | `padding-inline:var(--sp-4)`; cards full width |
| Dock | sticky in column | sticky, full width | sticky, **above the on-screen keyboard** (§4.3); `Enter` = newline, explicit `שליחה` |

On mobile the sticky checklist strip + sticky dock leave ≥ 40% of the viewport for the log at 320×568; if the keyboard is open the strip collapses to a 40px one-liner (`2/4`) — it reappears when the keyboard closes. Test at 320px and 200% text zoom.

Setup progress strip (manual mode, doc 21 §1) — `.setup-strip`: `background:var(--bg-sunken); border-block-end:1px solid var(--border-default); padding:var(--sp-2) var(--sp-6); min-block-size:44px; display:flex; align-items:center; gap:var(--sp-4); font-size:var(--fs-300)`; text `--text-secondary` with the step name `--text-primary` 600; `המשך` = secondary `sm` (44 tall on touch), `הסתרה` = quiet. Not coloured, not sticky (it scrolls away; it is a pointer, not an alarm). < 768px: text wraps to two lines, buttons below, full width halves.

---

## 4. The floating assistant

### 4.1 The pill

```css
.assistant-pill{
  position:fixed; z-index:var(--z-assistant-pill);
  inset-inline-end:var(--assistant-inset);                        /* = physical left in RTL */
  inset-block-end:calc(var(--assistant-inset) + var(--assistant-offset-block));
  block-size:var(--assistant-pill-h); min-inline-size:44px; padding-inline:var(--sp-4);
  display:inline-flex; align-items:center; gap:var(--sp-2);
  background:var(--bg-surface); color:var(--text-primary);
  border:1px solid var(--border-control); border-radius:var(--radius-md);   /* 6px — no pill radius, 15 §3.2 */
  box-shadow:var(--shadow-pop);
  font:600 var(--fs-300)/1 var(--font-ui); cursor:pointer;
}
.assistant-pill svg{ inline-size:20px; block-size:20px; color:var(--c-accent-text); }
.assistant-pill:hover{ background:var(--bg-sunken); }
.assistant-pill[aria-expanded="true"]{ border-color:var(--c-accent-text); box-shadow:var(--shadow-pop), inset 0 0 0 1px var(--c-accent-text); }
```

- Label always `שאלו את העוזר`; never icon-only, at every breakpoint. Glyph at the inline-start (right), label follows.
- **Badge** (text, never a dot): `1 מחכה` in a 20px-tall box, `border:1px solid var(--c-warning-border); color:var(--c-warning); background:var(--bg-surface); padding-inline:6px; border-radius:var(--radius-sm); font:600 var(--fs-100)/1; tabular-nums`, `margin-inline-start:var(--sp-1)`. Counted (`2 מחכים`) — **[new copy]** plural form needs product-designer sign-off. No pulse, no bounce, no entrance animation (15 §8: "no motion by default").
- **Decision — a calm, secondary-style pill, not an accent fill.** A solid blue floating button is the loudest object on every screen and would pull the eye from `שליחה`. White + 3.37:1 border + shadow-pop is findable and says "available", not "act now". The accent glyph carries brand.
- **Placement offsets** (layout sets `--assistant-offset-block`): composer with pinned lint bar → `+60px` (48 bar + 12); mobile bottom tab bar → `calc(56px + env(safe-area-inset-bottom) + 8px)` and `--assistant-inset:16px`; offline bar is at block-start, no effect. Pill and toast never collide: toasts anchor to the opposite inline edge.
- **Hidden** (not `display:none` via CSS only — unmounted): `/start`, login, print/PDF, while any modal is open. Kill switch off at load → not rendered at all.

### 4.2 Desktop panel (non-modal)

```css
.assistant-panel{
  position:fixed; z-index:var(--z-assistant-panel);
  inset-inline-end:var(--assistant-inset);
  inset-block-end:calc(var(--assistant-inset) + var(--assistant-offset-block) + var(--assistant-pill-h) + var(--sp-2));
  inline-size:var(--assistant-panel-w);
  block-size:min(640px, calc(100dvh - 96px - var(--assistant-offset-block)));
  display:grid; grid-template-rows:auto auto minmax(0,1fr) auto;     /* header, note, log, footer */
  background:var(--bg-surface); border:1px solid var(--border-control);
  border-radius:var(--radius-md); box-shadow:var(--shadow-pop); overflow:hidden;
}
```
The pill stays visible beneath the panel as the toggle (`aria-expanded`); the panel sits 8px above it. The panel does **not** use `--shadow-modal` or `--radius-lg` — those belong to modals (15 §3.2), and this panel is non-modal. Page content behind stays interactive.

- **Header** (`block-size:56px`, `padding-inline:var(--sp-4)`, `border-block-end:1px solid var(--border-default)`): title `העוזר` fs-500/700; `מה העוזר רואה?` text button (fs-200/600, `--c-accent-text`, opens the privacy note — **replaces the `ⓘ` icon**, §13 C1); `⋯` kebab 44×44 (`התחלת שיחה חדשה`); `סגירה` quiet text button 44 tall. Order from inline-start: title · (space) · privacy link · kebab · סגירה.
- **Privacy note** (`ⓘ` content, §4.4 of doc 21): opens as an inline disclosure *inside the panel* directly under the header, `background:var(--bg-sunken)`, `padding:var(--sp-4)`, fs-300/`--lh-body`, first line fs-400/600; `[סגירה]` text button at its end; height-animated 180ms. Not a modal, not a tooltip (it is a notice the owner may need to re-read slowly).
- **Log** (`.assistant-log`, `role="log"`): `overflow-y:auto; overscroll-behavior:contain; background:var(--bg-canvas); padding:var(--sp-4); display:flex; flex-direction:column; gap:var(--sp-5); border-block:1px solid var(--border-default)`. Scroll anchored to the newest message on open and after each arrival; if the owner has scrolled up, do **not** yank them down — show a `הודעה חדשה ↓`-style text button **[new copy]** pinned to the log's block-end (`--bg-surface`, border-control, `sm`).
- **Footer** (`padding:var(--sp-3) var(--sp-4)`): textarea + send, helper line (§4.3). Border-block-start already from the log.
- Cards inside the 400px panel have inner width ≈ 334px; they are designed for ≥ 300px (§5).

### 4.3 Input, send, and the mobile sheet

```css
.assistant-input{ display:flex; align-items:flex-end; gap:var(--sp-2); }
.assistant-input textarea{                       /* extends .input .textarea */
  flex:1; min-block-size:44px; max-block-size:calc(5 * 1.65em + 2 * var(--sp-2) + 2px);
  padding:var(--sp-2) var(--sp-3); font:inherit; font-size:var(--fs-400); line-height:var(--lh-body);
  border:1px solid var(--border-control); border-radius:var(--radius-sm); resize:none; field-sizing:content; /* JS fallback grows rows to 5 */
  background:var(--bg-surface); color:var(--text-primary); unicode-bidi:plaintext;     /* dir="auto" */
}
.assistant-input .btn{ flex:none; }              /* DOM: [textarea, send] -> send at inline-end (left). md = 44 here */
.assistant-helper{ margin:var(--sp-2) 0 0; font-size:var(--fs-200); line-height:var(--lh-micro); color:var(--text-muted); }
.assistant-count{ color:var(--text-secondary); font-variant-numeric:tabular-nums; }   /* appears at 1,800 */
```
- Send = primary `md`, forced `min-block-size:44px` in the assistant (the system default 40 is raised here; §13 C4). Label `שליחה`; no icon (the word is the affordance). Disabled while thinking, and the reason is visible (the thinking row beside it) — 15 §4.1 "no bare disabled button".
- Placeholder `כתבו כאן מה צריך…` (`--text-muted`), visible `aria-label` `הודעה לעוזר`.
- Over-limit: textarea gets the existing `.field--error` treatment + the triangle-glyph message (15 §4.11): `ההודעה ארוכה מדי. קצרו אותה או חלקו לשתיים.`
- Disabled input (provider down / cap / kill): textarea `disabled`, `background:var(--bg-sunken)`, border `--border-default`, and the placeholder text **is** the reason (`העוזר לא זמין כרגע`) at `--text-secondary` 6.65:1 (override the muted placeholder colour for this state, since the placeholder is now content). Send button disabled.

**Mobile sheet (< 768px)** — modal:
```css
.assistant-sheet{ position:fixed; inset:0; z-index:var(--z-assistant-sheet);
  block-size:var(--vvh,100dvh);                     /* visualViewport.height, set by JS on resize */
  display:grid; grid-template-rows:auto auto minmax(0,1fr) auto; background:var(--bg-surface); }
.assistant-sheet__head{ padding:max(var(--sp-3),env(safe-area-inset-top)) var(--sp-4) var(--sp-3); }
.assistant-sheet__foot{ padding:var(--sp-3) var(--sp-4) calc(var(--sp-3) + env(safe-area-inset-bottom)); }
```
`aria-modal="true"`, focus trapped, page behind `inert`. Same header/log/footer as the panel; `סגירה` is a 44px text button at the inline-end of the header. No backdrop (it is full-screen). The sheet's log uses `--bg-canvas`; on iOS the footer must sit on the keyboard (visualViewport), never behind it. Entry/exit: §8.

### 4.4 States (visual spec for doc 21 §4.5)

Two reusable regions: **`.assistant-note`** (sticky, between header and log) and **`.assistant-row`** (in the log).

```css
.assistant-note{ background:var(--bg-sunken); border-block-end:1px solid var(--border-default);
  padding:var(--sp-3) var(--sp-4); font-size:var(--fs-300); line-height:var(--lh-dense);
  color:var(--text-secondary); display:flex; gap:var(--sp-3); align-items:flex-start; }
.assistant-note svg{ flex:none; inline-size:16px; margin-block-start:2px; color:var(--text-muted); }   /* IconInfo, never alert */
.assistant-note .btn{ margin-block-start:var(--sp-2); }

.assistant-row{ font-size:var(--fs-300); line-height:var(--lh-dense); color:var(--text-primary);
  display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2) var(--sp-3); }
.assistant-row--error{ background:var(--c-warning-tint); border-inline-start:3px solid var(--c-warning-border);
  border-radius:var(--radius-sm); padding:var(--sp-3) var(--sp-4); }       /* the action-strip pattern, 15 §4.16 */
```

| State | Region | Treatment |
|---|---|---|
| Thinking | `.assistant-row` at the log's end | `העוזר חושב…` fs-300 `--text-secondary` + existing `.ellipsis` (3 dots, 1.2s). `role="status"`. Reduced motion: dots hidden, a literal `…` after the text (use `::after`, as shipped for `.narration__waiting`). No label/avatar, no bubble. Row is removed when the reply (or error) arrives, not faded |
| Slow (> 15 s) | same row, appended | `זה לוקח יותר מהרגיל…` + quiet `sm` button `עצירה` (44 tall) |
| Stopped | `.assistant-row` | `עצרנו. {outcome}` plain text, `--text-secondary` (outcome line read from the turn's event log, doc 21 §4.5; while the server confirms: `עוצרים…`) |
| Error / validation fail | `.assistant-row--error` | glyph `LintWarnGlyph` (triangle, 14px, `--c-warning`) + sentence (names what did and did not happen, from the turn's event log, doc 21 §4.5) + secondary `sm` `נסו שוב`; second line `אפשר להמשיך במסכים הרגילים.` fs-200 `--text-secondary`. Warning tint, **never red** |
| Provider down | `.assistant-note` | exact copy of doc 21; `מעבר להגדרה ידנית` secondary `sm` inside the note (setup only). Input disabled (§4.3) |
| Cost cap | `.assistant-note` | one of the five variants of doc 21 §4.5 (tenant with a higher plan, trial, top plan, platform-wide, monthly). Variants with an upgrade path carry one secondary `sm` button `לצפייה בתוכניות` inside the note (`.assistant-note .btn`); top-plan and platform-wide variants have **no button**. Never red. Input disabled |
| Another tab running a turn | helper line | `העוזר עונה כרגע בחלון אחר…` in the helper slot; send disabled with that visible reason |
| Kill switch before load | — | Nothing renders. No empty slot, no placeholder |
| Kill switch while open | in-footer | footer replaced by a single row: sentence + quiet `סגירה`; after close the pill unmounts |
| Offline | existing `.offline-bar` | reuse; unsent text remains in the textarea; send disabled with visible reason in the bar |
| Session expired | `.assistant-row--error` | `הכניסה פגה.` + secondary `sm` `כניסה מחדש`; draft kept |
| Rate limited | helper line | helper text swaps to `אפשר לשלוח הודעה נוספת בעוד כמה שניות.` in `--text-secondary`; send disabled; auto-restores |
| Conversation failed to load | `.assistant-row--error` in log | doc 21 §11.2 copy + two buttons `נסו שוב` (secondary) `המשך בהגדרה ידנית` (text) |
| Never-used empty | log | doc 21 §11.1 sentence start-aligned (15 §4.15), then the three `.qr` chips; **no illustration** |

**Cards in every failure state keep working** (a frontend test per doc 21 §4.5): the note/disabled state touches only input and header; it never overlays or dims the log.

---

## 5. Card shell and the 11 card types (A–K)

### 5.1 Shell

```css
.sys-card{ container-type:inline-size; background:var(--bg-surface);
  border:1px solid var(--border-default); border-inline-start:4px solid var(--sys-bar);
  border-radius:var(--radius-md); inline-size:100%; max-inline-size:var(--card-w-max); }
.sys-card__head{ min-block-size:36px; padding:var(--sp-1) var(--sp-4);
  background:var(--bg-sunken); border-block-end:1px solid var(--border-default);
  border-start-start-radius:calc(var(--radius-md) - 1px); border-start-end-radius:calc(var(--radius-md) - 1px);
  display:flex; align-items:center; gap:var(--sp-2); }
.sys-card__source{ font-size:var(--fs-200); font-weight:var(--fw-bold); color:var(--text-secondary);
  display:inline-flex; align-items:center; gap:6px; }                          /* IconRows 14px + "מהמערכת" */
.sys-card__tags{ margin-inline-start:auto; display:flex; gap:var(--sp-2); }      /* provenance chips */
.sys-card__body{ padding:var(--sp-4) var(--sp-5) var(--sp-5); display:flex; flex-direction:column; gap:var(--sp-3); }
.sys-card__title{ font-size:var(--fs-500); font-weight:var(--fw-semibold); line-height:var(--lh-tight); margin:0; }  /* h3 */
.sys-card__meta{ font-size:var(--fs-200); color:var(--text-muted); margin:0; }
.sys-card__actions{ display:flex; flex-wrap:wrap; gap:var(--sp-2) var(--sp-3); align-items:center; margin-block-start:var(--sp-2); }
.sys-card__actions .btn--end{ margin-inline-start:auto; }                        /* destructive/secondary-of-secondary pushed to inline-end */
```
- No overflow clipping on `.sys-card` (it would eat focus rings); header radius is set explicitly (above).
- **Action order in cards:** DOM `[primary, secondary…, end-pushed]` — the primary is first read, at the inline-start edge (right), matching every mock-up in doc 21 §5.2. Page-level/terminal footers (import permission block, modals) keep the 15 §4.10 order `[secondary, primary]` with primary at inline-end. Deliberate: cards are read-flow, terminals are end-of-flow (§13 C5).
- **Button sizes in cards:** `md` (40) by default; **44 minimum on every touch** (`@media (pointer:coarse), (max-width:767px){.sys-card .btn{min-block-size:44px}}`). Container `<480px` wide → actions stack, buttons `inline-size:100%`, 48px tall.
- Provenance chips (`.chip-neutral`): the existing `.chip-setting` look without the chevron — `--bg-sunken`, 1px `--border-default`, `--text-secondary`, 22px tall, 3px radius, fs-200/600. Used for `טיוטה מהעוזר`, `בוצע על ידי העוזר`, `נוצר בעזרת העוזר`. **Never a status colour** (doc 21 §12: distinguished by words, not tint).
- Card kinds are distinguished by title + chips + content, not by bar colour — **every card has the same accent bar**; the bar means "system", not "kind".
- Card `<section role="group" aria-labelledby>`, `tabindex="-1"` on the root so it can receive programmatic focus after a morph.
- Stale card (`הפריט הזה כבר לא קיים.`): bar → `--border-strong`, body text `--text-secondary`, actions removed.
- Machine strings: `<bdi class="ltr-machine">` + a 28×28 copy button reserved at the inline-end (15 §1.5). File names: `<bdi dir="auto" class="fname">` — `unicode-bidi:plaintext; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-inline-size:100%; title=full`.

### 5.2 The eleven cards

**A · הוספת נרשמים (add recipients)**
Body: title `הוספת נרשמים`; existing `.tabs` (underline, three tabs `העלאת קובץ · הדבקת רשימה · כתובת אחת`, each ≥ 44 tall; arrow-key ARIA tabs). Tab panel padding-block `--sp-4`.
- *Upload tab:* existing `.dropzone` with `padding:var(--sp-6) var(--sp-4)`; `block-size` min 160 at desktop; primary `בחירת קובץ` (md) is the dominant control inside it, the sentence `גררו לכאן {fileKinds}, או` (`קובץ CSV` while the XLSX flag is off; doc 21 §5.2A) precedes it only when `(hover:hover) and (pointer:fine)` (touch devices show no "drag" prose — it is false for them). Limits line fs-200 `--text-muted`; security line fs-200 `--text-secondary`: `הקבצים נבדקים באבטחה. העוזר לא רואה את תוכנם.`
- *Paste tab:* `.textarea.input--ltr`, `font-family:var(--font-mono); font-size:var(--fs-300)`, `min-block-size:144px`, `inline-size:100%`, `resize:vertical`. Visible `[המשך]` primary below. A one-line fs-200 `--text-secondary` note beneath: `הרשימה הזו נשלחת לייבוא בלבד — לא לעוזר.` **[new copy]** (makes the data-gate visible at the exact field where pasting happens; product-designer to confirm).
- *Single tab:* the existing manual-add dialog is a **modal**, so this tab shows the sentence + primary `הוספת כתובת אחת` that opens it. No inline form (avoids a second consent-evidence UI).
- Single door, no paperclip, no attachment affordance elsewhere in chat.

**B · Upload narration** — reuses 15 §4.18/§4.13 line geometry with the time column removed: `grid-template-columns:16px 1fr; column-gap:var(--sp-3)`. Glyphs: done `StepCheck` (`--c-success`), running 16px indeterminate arc (existing `.spinner-arc`; reduced motion → static arc + the sentence ends in `…`), pending ring, failed triangle (`--c-warning`). Each line appends with the 160ms fade (15 §8 #1) as the backend reports it — no staged pacing. On success the **card body is replaced in place** (no animation) by Mapping (§6.2) and focus moves to the new `h3`. On failure the body becomes the error sentence from doc 21 §7.6 in an `.info-strip--warn` + buttons.

**C · Import summary (compact)**
- Header tag: none. Title `בדיקה לפני ייבוא`; file name line (`.fname`, fs-300 `--text-secondary`).
- Count pair: two stats side by side (`display:flex; gap:var(--sp-6)`), each = numeral `--fs-600/700` tabular + label fs-200 `--text-secondary` (`ייובאו` / `לא ייובאו`), separated by a 1px `--border-subtle` rule. Sentence `מתוך 233 שורות:` as fs-300 above them.
- Preview table (5 rows): **only when the card container ≥ 480px** (`@container (min-width:480px)`), i.e. on `/start` desktop/tablet; hidden in the 400px panel and on mobile (§13 C6). Compact table: header fs-100/600 `--text-muted`, rows `min-block-size:36px`, fs-200, address `.ltr-machine`, name `dir=auto`, hairlines only; `max-block-size:none`.
- Expiry line fs-200 `--text-muted`: `הרשימה תימחק בעוד {ttl} אם לא תאשרו.` (`{ttl}` from config, 72 h by default)
- Actions: primary `בדיקה ואישור` · `btn--end` destructive `מחיקת הקובץ`. **No checkbox, no import button, ever, in this card.**

**D · Import result (live)**
Title `הייבוא בוצע`. Body: `.pairs` list (label fs-200/600 `--text-muted` : value fs-400 tabular) for `נוספו כממתינים לאישור`, `לא נוספו`, `אישרו (השיבו "כן")`; then the existing `.paced` determinate bar (6px, `--bg-inset` track, `--c-accent` fill, fills from the inline-start, `1000ms linear` stepped) with line `נשלחו בקשות אישור: 40 מתוך 197`. Footer meta: `עודכן לפני {n} שניות` fs-200 `--text-muted` **[new copy]** (honest liveness; the card never claims more than the last poll). Numbers never animate or flash on change. Action: secondary `מעבר לנרשמים`. SR: bar `role="progressbar"` with `aria-valuenow/min/max` and `aria-live` throttled per doc 21 §12.

**E · Group**
Title row: group name (`dir=auto`, fs-500/600, `<bdi>`) at inline-start, quiet `sm` `שינוי שם` at inline-end. Counts line: `0 נרשמים · 0 פעילים · 0 ממתינים` fs-300, numerals semibold tabular, separators `·` `--text-muted` (never a three-chip row). Join method: label fs-200/600 `איך אנשים יצטרפו:` + **read-only text** `לפי עמודה בקובץ (נקבע בייבוא)` (no select; doc 21 §5.2E). Action: secondary `פתיחה`. Chip `נוצרה בעזרת העוזר` in header tags while provenance applies.

**F · Template preview**
Header tags: `טיוטה מהעוזר` chip. Title: `תבנית: ‎{name}‎` (`<bdi>`). Subject: `.pairs`-style row (`נושא` / value `dir=auto`).
**Draft frame** (the only model-authored text anywhere in a card):
```css
.draft-frame{ background:var(--bg-sunken); border:1px solid var(--border-default);
  border-inline-start:3px solid var(--border-strong); border-radius:var(--radius-sm);
  padding:var(--sp-3) var(--sp-4); max-block-size:240px; overflow:auto;
  font-family:var(--font-mail); font-size:var(--fs-300); line-height:1.7;   /* the real mail face, 15 §6.3 */
  white-space:pre-wrap; unicode-bidi:plaintext; }
```
Plus a `הצגה מלאה` text button below when scrolled content exists (a fade that hides text is a trust bug, 15 §4.8: no fade, visible scroll + the button). Then the **system verdict** row — outside the frame, on the card surface: existing lint-summary treatment — `בדיקת התאמה לסינון` + `✔ עברה` (`--c-success` 600, check glyph) / `אזהרה אחת` (`--c-warning`, triangle) / `חסימה` (`--c-danger`, octagon). So model text and system verdict are visibly in different zones. Actions: primary `שמירה` · secondary `עריכה` · secondary `שליחת בדיקה אליי`. If lint = blocking, `שמירה` is disabled and the verdict row is its visible reason.

**G · בוצע על ידי העוזר (with Undo)**
Shell with tag chip `בוצע על ידי העוזר`. Title `הכנתי: {thing}` (fs-400/600). Meta `בוצע ב-14:32` (`.num`, absolute, fs-200 `--text-muted`). The prepared object renders as **bare** E or F inside: `.sys-card--bare` = no border, no bar, no header, `border-block-start:1px solid var(--border-subtle); padding-block-start:var(--sp-3)` — **one shell per object, never a card inside a card.** Actions: secondary `ביטול הפעולה` · secondary `פתיחה` (neither is primary; undo must not be pushed, open must not be hidden).
*Reverted:* bar turns `--border-strong`, body becomes `בוטל — הקבוצה נמחקה.` fs-300 `--text-secondary` with a 16px neutral check-less glyph (none), actions removed, **root card receives focus** and `role="status"` announces. *Locked:* button replaced by `כבר בשימוש — אפשר למחוק אותה במסך הקבוצות.` fs-300 + text link.

**H · Hand-off**
Title (variant text from doc 21 §5.2H), body fs-300 `--text-secondary` (`max-inline-size:var(--measure-notice)`), one primary **`lg` (48px)** button with trailing `IconArrow.icon-mirror` (arrow follows the label, at the inline-end/left). The `lg` size is the one deliberate emphasis: this card is the moment the owner takes over, and it must be the easiest thing to press. Delete variant uses secondary (never primary) for `מעבר לנרשמים` — we do not make "go delete" the most prominent button.

**I · Test sent**
Sentence fs-400 with the address `<bdi class="ltr-machine">` + 28px copy button; `ב-14:32` tabular. Second line fs-300 `--text-secondary`. Question `הגיע?` fs-400/600, then **two secondary `md` buttons** `הגיע` · `לא הגיע`, equal width/weight (no primary — the owner's honest click is the evidence for step ④, so neither is nudged; §13 C7). After `הגיע`: body becomes check (`--c-success`, 16px) + `הגיע` confirmation sentence, buttons removed. After `לא הגיע`: `.info-strip` with doc 21 §9.5 guidance + secondary `שליחה שוב`. Sent-unconfirmed state keeps the buttons and shows the half-disc in the checklist.

**J · Paste notice**
Preceded by a system line (K). Title `ייבוא מהדבקה`; body `3 כתובות מחכות לבדיקה שלכם.` + `שום דבר לא נוסף לרשימה עד שתאשרו.` (fs-300, second sentence `--fw-semibold`). Actions: primary `בדיקה והמשך` · `btn--end` destructive `מחיקה`. The owner's own bubble shows the **placeholder chip** (§5.3).

**K · System line** — §2 rule 6 (not a card; no shell).

### 5.3 Placeholder chip (inside the owner's message)

```css
.ph-chip{ display:inline-flex; align-items:center; block-size:24px; padding-inline:var(--sp-2);
  background:var(--bg-surface); border:1px solid var(--border-control); border-radius:var(--radius-sm);
  font-size:var(--fs-200); font-weight:var(--fw-semibold); color:var(--text-secondary);
  vertical-align:middle; margin-inline:2px; white-space:nowrap; }
```
Text only, no glyph. Doc 21 writes the placeholder with literal brackets (`[התקבלו 3 כתובות]`); the bordered box *is* the bracket, so the characters are omitted visually (the accessible name is the words alone). Forms and plurals per doc 21 §5.5. Never contains any part of the original data.

---

## 6. Import

All three steps live in one **full-screen shell** (`.import-shell`): no sidebar, top bar 56px (`--bg-surface`, bottom hairline) containing `→ חזרה לנרשמים` (quiet button; this is a *back* arrow, which in RTL points right, so render `IconArrow` **without** `.icon-mirror` — the opposite of the forward arrows in card H and pagination), content `max-inline-size:960px; margin-inline:auto; padding:var(--sp-8) var(--sp-6)` (`--sp-4` < 768). The route for the upload step from `[ייבוא מקובץ]` is assumed `/subscribers/import` (doc 21 names only `:importId`) and renders card A's upload tab as a plain `.section`, not a card (§13 A1).

### 6.1 Upload step
Page `h2` `ייבוא מקובץ` (fs-700). Existing `.dropzone` (full measure, `min-block-size:200px`), primary `בחירת קובץ`, limits sentence fs-300 `--text-secondary`, B-style narration beneath once a file is chosen. Error copy from doc 21 §7.6 in `.info-strip--warn` with the retry button.

### 6.2 Column mapping

- Heading `מיפוי עמודות` (fs-600) + sentence fs-300 `--text-secondary`; checkbox row `השורה הראשונה היא כותרות` (44px tall label target).
- **Table** (`.table`, ≥ 768px): columns `עמודה` (fs-300/600, `<bdi dir=auto>`) · `דוגמה (מהקובץ)` (up to 3 stacked lines, fs-200 `--text-secondary`, each `<bdi>`; email-shaped samples `.ltr-machine`, `max-inline-size:28ch; text-overflow:ellipsis`, full in `title`; **a copy button is not required** because values are truncated for preview only, not as the primary content — exception to 15 §1.5 r3, noted) · `מה זה?` (native `<select class="input">`, `inline-size:220px`, 44px). Row `min-block-size:64px`, vertical-align top, hairlines only.
- **< 768px:** each column becomes a stacked block (`--sp-4` padding, hairline): header name fs-300/600 → samples → select `inline-size:100%` 48px.
- Auto-detected rows: fs-200 `--text-muted` `זוהה אוטומטית` under the select **[new copy]** (doc 21 says "nothing is silent" but not how it is shown). The email row is the only row whose select has `aria-required`; when none/two are chosen the select gets `.field--error` + inline message (doc 21 §7.2 copy) on blur and on `[המשך לבדיקה]`.
- Encoding: `הטקסט נראה משובש?` fs-300 with a native select `קידוד: …` beside it; the sample cells re-render in place.
- Footnote `עמודות שסימנתם "לא לייבא" לא נשמרות.` fs-200 `--text-secondary`. Primary `המשך לבדיקה` at the inline-end of a bottom action row.

### 6.3 Review screen (`/subscribers/import/:importId`)

**Top block:** `h2` `בדיקה לפני ייבוא` + `מחיקת הקובץ` (destructive `md`, inline-end). File line: `<bdi class="fname">` fs-300 + `·` + absolute timestamp fs-200 `--text-muted` `(שעון ישראל)`.
**Summary:** same count pair as card C, scaled up: numerals `--fs-stat` (40) / 700, label fs-300/600, meaning line fs-200 `--text-secondary` (stat tile rule: a count always has a meaning line: `ייובאו` → `יקבלו בקשת אישור`; `לא ייובאו` → `לא יקבלו כלום` **[new copy]**, both from doc 21 §7.3/7.4 meaning). Implemented with the existing `.tile.tile--static` ×2 side by side.

**Tabs:** `.tabs` `ייובאו (197)` · `לא ייובאו (36)` (counts in `.tab__count`). Search field at the inline-end (`.search`, `dir="ltr"` input, 44px, label `חיפוש`, placeholder `הדביקו כתובת`).

**Status categories — presentation.** Category identity is the *word*, not a colour or glyph (no `--st-*`, no glyph borrowed from the consent vocabulary). Sub-filter chips under the `לא ייובאו` tab: existing `.tabs--chips`/`.tab--chip` (44 tall touch, 32 pointer-fine), with counts; **chips with 0 are not rendered** (the row `לא ניתן להשיג (0)` in doc 21 §7.3 would be noise; §13 C8); first chip `הכול`. Row reason is a sentence in the `סיבה` column at fs-300 `--text-secondary`, **no icon**.

**Table** (`<table>` with `<caption class="visually-hidden">`; 50 rows/page):

| Tab | Columns (inline-start → end) | Widths |
|---|---|---|
| ייובאו | `שורה` · `כתובת` · `שם` · `קבוצה` · action | 64px · 1.4fr · 1fr · 1fr · 120px |
| לא ייובאו | `שורה` · `כתובת` · `סיבה` | 64px · 1.2fr · 1.6fr |

- Header fs-200/600 `--text-muted`, sticky at `inset-block-start:56px` (below the import bar? the import top bar is **not** sticky; header sticky at 0). Rows `min-block-size:48px`, fs-300, hairlines, hover `--bg-canvas`. Row number `.num` `--text-muted`. Address: `.ltr-machine` (mono 0.92em), `text-align:start` (**start = right edge** of the cell via an LTR isolate that is still start-aligned by `unicode-bidi:isolate` in an RTL cell — set the cell `text-align:start` and the span `display:inline-block`), truncated with `title`; a 28px copy button in-cell (15 §1.5 r3 requires it when truncating). Name: `dir=auto`; empty → `—` in `--text-muted`.
- **Per-row exclude:** quiet `sm` button `הוצאה מהייבוא` (visible text, 32 desktop / 44 mobile) with `aria-label="הוצאה מהייבוא — שורה 14"` (row number, not the address, doc 21 §12). Excluded-by-owner row: cells `--text-muted`, action becomes `החזרה`, and the name cell is prefixed by the word `הוצא מהייבוא` in `--text-secondary` 600 — **no strikethrough, no row move** until the next render; counts in the tabs and the primary button update immediately (and `aria-live="polite"` announces `נותרו {n} לייבוא`).
- **< 768px stacked rows** (15 §4.9): line 1 address (`.ltr-machine`, fs-300/600, may wrap with `overflow-wrap:anywhere`), line 2 `שורה 14` + name, line 3 group as `label · value` pairs fs-200, then the 44px exclude button; excluded-tab rows end with the reason sentence. No horizontal scroll.
- Pagination: `.table__actions`-style row `עמוד {k} מתוך {n}` fs-300 + `הקודם`/`הבא` secondary `sm` buttons (arrow glyphs mirrored, labels carry the meaning); no infinite scroll.
- Empty (`לא ייובאו`): `כל השורות בקובץ תקינות.` — positive empty state with the 16px success check (15 §4.15). Footnote under the tab (`.footnote`).

**Groups panel** (when a group column exists or ≥ 1 group): `.card` (existing, plain — this is the owner's own form, not a system-card), title `קבוצות` fs-500/600; each found group is a checkbox row `min-block-size:44px` with name (`<bdi>`) + count `(120)` tabular; below, `הוספת כולם גם לקבוצה:` + native select (+ `קבוצה חדשה` option). Reuse note `קבוצה בשם הזה כבר קיימת — הנרשמים יתווספו אליה.` as `.field__help`.

**Permission block** (15 §4.10 high-friction, inline):
```css
.permission{ background:var(--bg-sunken); border:1px solid var(--border-default);
  border-radius:var(--radius-sm); padding:var(--sp-5); display:flex; flex-direction:column; gap:var(--sp-4);
  scroll-margin-block:var(--sp-8); }
.permission__declare{ display:flex; gap:var(--sp-3); align-items:flex-start; min-block-size:44px;
  font-size:var(--fs-400); font-weight:var(--fw-semibold); line-height:var(--lh-dense); }   /* the declaration is the point — 15 §4.10 */
.permission__declare input{ inline-size:24px; block-size:24px; flex:none; accent-color:var(--c-accent); }
.permission__how{ max-inline-size:360px; }                 /* label + native select 44px; 'אחר' reveals a text input */
.permission__what{ font-size:var(--fs-300); line-height:var(--lh-body); color:var(--text-primary); }
.permission__what ul{ margin:var(--sp-2) 0 0; padding-inline-start:var(--sp-5); }
.permission__foot{ display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-3);
  justify-content:space-between; padding-block-start:var(--sp-4); border-block-start:1px solid var(--border-default); }
.permission__reason{ font-size:var(--fs-200); color:var(--text-secondary); }
```
- Order: declaration checkbox → `איך הם הסכימו?` select with the four closed options (`טופס הרשמה בכתב` · `לקוחות קיימים שקנו ממני` · `נרשמו באירוע, בדוכן או בטופס` · `אחר`; **no verbal option**, doc 21 §7.3) + the chosen option's helper text beneath (fs-200 `--text-secondary`, one at a time; `existing_customers` shows its three conditions as a short `ol`) → a note `.textarea` (3 rows, `max-inline-size:360px`, label `הערה`, the word `חובה` appears only when `אחר` is chosen; help line `ההערה נשמרת יחד עם ההצהרה… אל תכתבו בה שמות או כתובות.`) → the fixed line `הסכמה בעל פה, בלי תיעוד בכתב, לא מספיקה.` fs-300 `--fw-semibold` → select (required; `*` not used — the word `חובה` is shown in fs-200 `--text-secondary` after the label, **[new copy]**) → `מה יקרה אחרי הלחיצה:` list → `הצגת ההזמנה שתישלח` text button (disclosure → `.quote-frame` inline, height 180ms) → footer.
- Footer DOM `[reason, buttons]`: inline-start: the visible disabled-reason `סמנו את ההצהרה, בחרו איך הם הסכימו ואם בחרתם "אחר" — כתבו הערה.` (only while disabled; `aria-describedby` on the button); inline-end: `ביטול` (secondary) then **`ייבוא 197 נרשמים` primary `lg` 48px**. Primary label updates live with plural helper. Disabled = `opacity:.45` + reason (15 §4.1).
- Loading: label `מייבאים…` + 14px spinner, width frozen (15 §4.1), `aria-disabled`, inert.
- Failure: `.info-strip--warn` above the footer with the doc 21 §7.6 sentence + retry.
- **Jump bar** (`.import-jump`): fixed to block-end while the permission block is out of view (IntersectionObserver), `--bg-surface`, `border-block-start:1px solid var(--border-default)`, `padding:var(--sp-2) var(--sp-4)`, 48px tall, content: `197 ייובאו · 36 לא ייובאו` (tabular) + text link `מעבר להצהרה` (anchor to the block, moves focus to the checkbox). A 50-row page is ~2,400px tall; without this the primary action is never visible on arrival. No animation on show/hide. **[new copy for the link]**

### 6.4 Progress view (same route, after the click)

- `h2` `הייבוא בוצע`. **Timeline** = existing `.narration` lines (`68px time / 16px glyph / sentence`), lines append with the 160ms fade; `הצגה` on the "36 לא נוספו" line is a text button that opens the review's `לא ייובאו` tab in a read-only mode.
- **Stats block:** `.pairs` with label fs-300 `--text-secondary` / value fs-600/700 tabular: `נשלחו בקשות אישור` `40 מתוך 197`, `אישרו (השיבו "כן")`, `עדיין ממתינים`, `לא ניתן להשיג`. Then `.paced` bar. ETA line fs-200 `--text-secondary`, omitted if unknown.
- `מה קורה עכשיו:` paragraph in `.info-strip` (info, not warn): sets honest expectation (doc 21 F5).
- Actions: primary `מעבר לנרשמים`; secondary `לכתיבת דיוור` **disabled** with visible reason `ייפתח כשמישהו יאשר` fs-200 beside it.
- No confetti, no success art, no count-up (15 §8). Completion is a sentence.

---

## 7. Groups, templates, composer selector

### 7.1 Second-level toggles
`.subnav` under the `.screen-head` title row: `<nav aria-label="תצוגות">` with two links `נרשמים · קבוצות` / `דיוורים · תבניות` (**as written in doc 21**; render as two tabs, not with a literal middle dot). Style: reuse `.tab` but `font-size:var(--fs-400)`, `min-block-size:44px`, `padding:8px 4px`, `margin-inline-end:var(--sp-6)`; active (`aria-current="page"`) = `--text-primary`/700 + 2px `--c-accent-text` block-end border; **no full-width hairline strip** under the subnav (the page's status tabs below already own that strip; two stacked strips read as one broken control). Not segmented, not pills.

### 7.2 Groups list (`/subscribers/groups`)
Existing `.table` (15 §4.9). Columns `שם` (name `<bdi>` fs-300/600 + `נוצרה בעזרת העוזר` neutral chip inline) · `נרשמים` · `פעילים` · `ממתינים` · `נוצרה` — **all `text-align:start`, `tabular-nums`**. `ממתינים` numeral stays `--text-primary` (not amber): a pending *count* is a fact, and the status vocabulary colours belong to individual chips only. The whole row links to the detail (name is the link, `.cell-link`; row `is-clickable`). Standing sentence under the table: `.footnote` with `רק פעילים מקבלים דיוורים. ממתינים לאישור לא ייכללו.` Mobile → stacked rows, name headline, the three counts as `label · value` pairs on one wrapped line.
Create dialog: 15 §4.10, 520px; single `TextField`; primary `יצירה`, secondary `ביטול` (primary at inline-end per modal order); counter `{n}/40` fs-200 tabular `--text-muted` at the field's inline-end, hidden until 30 chars.
**Empty:** 15 §4.15 start-aligned sentence + primary `קבוצה חדשה`, no art. Includes the mental-model sentence (doc 21 §8.1) as body.

### 7.3 Group detail
Head: name `h2` (`dir=auto`) · quiet `שינוי שם` · destructive `מחיקת הקבוצה` (inline-end). Counts line fs-400, numerals `--fw-semibold` tabular: `84 נרשמים · 40 פעילים · 44 ממתינים`, then `.footnote` standing sentence. Body: the subscribers table scoped to the group; `הוצאה מהקבוצה` = quiet `sm` in the row (always visible, 15 §4.9). Delete confirm: `ConfirmModal` (520).
**Add by rule:** `הוספה לפי כלל ▾` = secondary button opening a menu (`--bg-surface`, `--shadow-pop`, 1px `--border-default`, `--radius-md`, items `min-block-size:44px`, `padding-inline:var(--sp-4)`, fs-300; arrow-key + type-ahead; closes on Esc and returns focus). After a rule is picked, an **inline preview strip** replaces the button row: `.info-strip` with `יתווספו 84 אנשים. 12 כבר בקבוצה.` + primary `הוספה` + quiet `ביטול` — nothing changes before the click.
**Manual add (subscribers table):** a leading checkbox column (44×44 target, `inline-size:48px`); when ≥ 1 selected a **selection bar** appears at the table's block-start: `--bg-sunken`, 1px `--border-default`, `padding:var(--sp-2) var(--sp-4)`, `min-block-size:48px`, `נבחרו 24 נרשמים` fs-300/600 tabular, secondary `הוספה לקבוצה ▾` (menu = group list + `+ קבוצה חדשה`); select-all label states `בחירת כל {n} המסוננים` so the scope is explicit. Result: existing toast + `ביטול` text button (§8, undo timing).

### 7.4 Templates list (`/broadcasts/templates`)
`.table`: `שם` (+ `טיוטה מהעוזר` chip) · `נושא` (`dir=auto`, truncate with `title`) · `בדיקת סינון` · `שימוש אחרון` (`.num`, `—` muted when none) · actions. **Lint column** is a text+glyph pair, not a status chip: `✔ עברה` (`--c-success`, check 14px), `אזהרה אחת` (`--c-warning`, triangle), `חסימה` (`--c-danger`, octagon) — the same three renderings as the lint bar summary (15 §4.12), fs-300/600. Actions: secondary `sm` **`שימוש`** (the primary intent, but only one per row so secondary is correct), quiet `sm` `עריכה`, and a `⋯` kebab containing `שליחת בדיקה אליי` and `מחיקה` (§13 C9). Mobile: stacked row, `שימוש` full-width 44px under the lint line, `עריכה` + kebab on the next line.
Empty: 15 §4.15 start-aligned; two buttons (secondary `כתיבת דיוור`, primary `תבנית חדשה`).

### 7.5 Template editor (template mode of the composer)
Reuse the composer panes. Differences: no recipients block, no `שליחה`; header buttons `שמירה` (primary) · `שליחת בדיקה אליי` (secondary) · `ביטול` (quiet). **Locked footer preview** below the editor:
```css
.locked-footer{ background:var(--bg-sunken); border:1px solid var(--border-default);
  border-inline-start:3px solid var(--border-strong); border-radius:var(--radius-sm);
  padding:var(--sp-3) var(--sp-4); color:var(--text-secondary); font-family:var(--font-mail);
  font-size:var(--fs-300); line-height:1.7; user-select:text; }
.locked-footer__label{ display:flex; align-items:center; gap:6px; font:600 var(--fs-200)/1.3 var(--font-ui);
  color:var(--text-secondary); margin-block-end:var(--sp-2); }       /* IconLock 14px + label */
```
Label **[new copy]**: `חתימה ושורת הסרה — מתווספות אוטומטית`; not focusable, not editable, `aria-readonly`. Side note (doc 21 §9.1) in `.info-strip`. Lint bar footer line `חסימה מונעת שמירה, לא שליחה.` fs-200 `--text-secondary`. Unsaved-leave guard = `ConfirmModal`. Save-as-template dialog = 520 modal, `TextField` + the two explanatory sentences fs-300 `--text-secondary`; name-conflict uses the `.info-strip--warn` with `להחליף` (destructive-styled secondary) / `לבחור שם אחר`.

### 7.6 "Send me a test" popover
When ≥ 2 verified addresses: a popover (`--shadow-pop`, `--radius-md`, `padding:var(--sp-4)`, `inline-size:min(360px, 100vw - 32px)`) with radio rows (44px, address `.ltr-machine` in `<bdi>`) + primary `sm`→44 `שליחה`. Disabled-unverified state: button disabled **and** the reason sentence + `שליחת קוד אימות` link shown immediately beside it (15 §4.1).

### 7.7 Composer group selector (recipients area)
- **No groups:** unchanged (`128 נרשמים פעילים` / `6 ממתינים לאישור לא ייכללו.`).
- **≥ 1 group:** `<fieldset class="audience">` replaces the line; legend `למי לשלוח?` fs-200/600 `--text-secondary`.
```css
.audience{ border:0; padding:0; margin:0; display:flex; flex-direction:column; gap:var(--sp-2); max-inline-size:var(--measure-prose); }
.audience__opt{ display:flex; align-items:center; gap:var(--sp-3); min-block-size:48px;
  padding:var(--sp-2) var(--sp-4); background:var(--bg-surface);
  border:1px solid var(--border-control); border-radius:var(--radius-sm); font-size:var(--fs-400); cursor:pointer; }
.audience__opt input{ inline-size:20px; block-size:20px; accent-color:var(--c-accent); flex:none; }
.audience__opt:has(input:checked){ background:var(--c-accent-tint); border-color:var(--c-accent-text);
  box-shadow:inset 0 0 0 1px var(--c-accent-text); }
.audience__count{ margin-inline-start:auto; font-size:var(--fs-300); color:var(--text-secondary);
  font-variant-numeric:tabular-nums; }
.audience__help{ font-size:var(--fs-200); color:var(--text-secondary); }
```
  Rows: `( ) כל הנרשמים הפעילים` + count `128`; `( ) קבוצה:` + native `<select class="input">` (44, `inline-size:min(100%,320px)`) with options `‎{name}‎ — {active} פעילים` (`disabled` + `אין פעילים` at 0). Choosing a group in the select auto-checks its radio. **Neither radio is pre-checked** unless launched from a group page. Selected state = native radio dot + tint + border (not colour alone). Unselected state is neutral — **not** an error (no red until the owner has no way to proceed, and there is no way to submit with nothing chosen); `.audience__help` `בחרו למי לשלוח.` stays visible and is also the visible reason beside the disabled `שליחה` (`btn-with-reason`).
- **Send confirmation modal — lock line (decision B4), only when the assistant is enabled for the account (Phase 4+; not rendered before):** directly above the modal footer, `.field__help`-style fs-200 `--text-secondary`: `הטיוטה נעולה בזמן הבדיקה. העוזר לא יכול לשנות אותה עד שתסגרו את המסך הזה.` On a digest mismatch the modal body is replaced by an `.info-strip--warn` (`התוכן השתנה מאז שפתחתם את המסך הזה. לא נשלח כלום.`) + secondary `חזרה לטיוטה`. Group `<option>`s read `קבוצה: ‎{name}‎ — {active} פעילים`.
- **Send confirmation modal:** first fact row `נמענים` → `קבוצת "‎{name}‎" — 80 נרשמים פעילים` (`<bdi>`), value fs-300/600; extra `לא ייכללו` line `{k} בקבוצה שעדיין ממתינים לאישור` fs-200 `--text-secondary`.
- Group deleted/0-active messages: `.info-strip--warn` under the fieldset.

### 7.8 Paused broadcast, locked draft, group gone (gate fixes S-1/S-2/S-3)
*Copy is in doc 21 §8.6, all `[new copy]`. No new tokens.*
- **Paused strip on `/broadcasts`:** one `.info-strip--warn`: title `דיוור הושהה` (600), generic body, then a `<ul>` with one `<li>` per paused row: `<bdi>` subject, ` — `, reason sentence, count sentence, then (only for a continuable pause) `.btn.btn--sm`: `בדיקה ושליחה מחדש`, or `המשך שליחה אל {n} הנותרים` for `owner_inactive`. A pause that cannot continue has no button and no greyed placeholder; an `owner_inactive` pause while the account is still off shows the sentence `אחרי שהחשבון יופעל אפשר להמשיך לשלוח אל {n} הנותרים…` in its place. The reason sentence names our team only for `operator`; a legacy or unknown pause gets the neutral sentence.
- **Composer, paused:** `.info-strip--warn` above the form: `<strong>` `הדיוור הזה הושהה.`, then the reason (`role="status"`), the count, and either the resume steps or `אי אפשר להמשיך…` (with the "do not write it again" sentence only when someone already received it). Subject and body use the existing read-only input look (`readonly`, same border, no hover affordance). For `owner_inactive` the audience `<fieldset>` is `disabled` (the list is fixed). `שליחה` disabled shows its reason through the standard `btn-with-reason`.
- **Locked draft:** `.info-strip--warn` (`role="status"`) with the lock sentence (`הטיוטה נעולה, ואי אפשר לערוך אותה. כדי לערוך שוב, לחצו "ביטול נעילה".`) and a `.btn--secondary.btn--sm` `ביטול נעילה`; button shows the loading state while the DELETE runs, then the strip disappears and the composer is editable again. While the strip shows, subject and body are read-only, the audience `<fieldset>` is `disabled` and `הוספת קובץ` is a disabled button with its reason (`btn-with-reason`).
- **Group gone:** `.info-strip--warn` (`role="status"`) above the `.audience` fieldset; the fieldset shows with neither radio checked and `.audience__help`.
- **Group delete dialog:** a second `<p>` under the standard confirm line carrying the drafts sentence (fs-300, `--text-secondary` not used: it is a consequence, so it stays at body colour).


---

## 8. Motion, focus, targets, bidi

### 8.1 Motion — additions to 15 §8 (everything else there stands)

| # | Where | Spec | Reduced motion |
|---|---|---|---|
| 8 | Desktop panel open/close | open: fade `0→1` + `translateY(8px→0)` **block axis**, `--dur-base` (160ms) `--ease-out`; close: fade only, `--dur-fast` (120ms) | Instant |
| 9 | Mobile sheet | open: `translateY(100%→0)` **block axis**, `--dur-sheet` 280ms `--ease-out`; close: `translateY(0→100%)` 160ms | Instant (no transform, no fade) |
| 10 | Assistant reply / card arrival | same as #1: fade + `translateY(2px→0)` 160ms. **The whole reply arrives at once** (doc 21: no streaming). Owner's own message: **no animation** (it is an echo of an action they just took) | Instant |
| 11 | Thinking row | `.ellipsis` (existing, #2) | Static `…` |
| 12 | Card morph (B→mapping, undo→reverted, test→confirmed) | **No transition.** Content swaps instantly; focus moves to the new heading (or the card root for undo). Animated height changes make a morphing card jump twice | n/a |
| 13 | Checklist state | glyph swap 120ms (#3); segments and sub-lines instant | Instant |
| 14 | Import/D progress bar | #4 (1000ms linear, stepped) | Jumps |
| 15 | Privacy-note disclosure, `הצגת ההזמנה שתישלח` | #7 (180ms height) | Instant |
| 16 | Toast with undo | #6 enter/exit as shipped, but auto-dismiss **10s** and **pauses on hover and focus-within**; keyboard users reach `ביטול` with Tab from the toast region | Fade only |

Forbidden here as everywhere: pulsing/bouncing pill, shimmer skeletons (loading = static `--bg-sunken` block + `טוען…`), count-up, typewriter/streaming text, confetti, any inline-axis motion. Under `prefers-reduced-motion` the blanket reset in `tokens.css` applies **and** components 8–16 carry the specific fallbacks above.

### 8.2 Focus

One style (15 §3.4): `:focus-visible{outline:2px solid var(--c-focus);outline-offset:2px}` — never replaced. Additions specific to this feature:
- **Pill:** ring visible over any page background (accent vs canvas 8.12:1 / 8.08:1 dark).
- **Textarea:** `:focus-visible` adds the ring **and** `border-color:var(--c-accent-text)` — the ring alone overlaps the 1px border at `outline-offset:2px` only visually; keep both so it reads at 200% zoom.
- **Inside scroll containers** (`.assistant-log`, draft frame, tables): rings would clip at the scrollport edge — containers keep `padding ≥ 4px` and the *first/last* focusables get `scroll-margin:8px`; never set `overflow:hidden` on `.sys-card` or `.permission`.
- **Roving/arrow groups:** tabs (ARIA tabs pattern), the checklist rows are plain tab stops (4 items — no roving), the menu uses arrow keys.
- **Programmatic focus targets** (`tabindex="-1"`, ring shown): the morphed card's `h3`; the card root after undo; the permission checkbox after `מעבר להצהרה`; the textarea on panel open.
- Order = DOM order = RTL visual order. Panel DOM position: after `<main>`, before the footer landmark; a skip link `מעבר לשיחה עם העוזר` follows the main skip link. Desktop panel is not a focus trap (`Tab` leaves it forward to the page); `Esc` closes and returns to the pill; mobile sheet traps.

### 8.3 Targets

Every interactive control on `/start`, in the pill/panel/sheet, in cards, and in the import permission/mapping UI is **≥ 44×44 CSS px** at all breakpoints (stricter than the 32px pointer-fine floor in 15 §3.3; justified by the audience and by the panel being used one-handed). Concretely: pill 48; send 44/48; quick-reply chips 44; card buttons 44 (touch) / 40 `md` (fine pointer — 40 ≥ WCAG 2.2's 24 and is the shipped default); checklist rows 56; tab/subnav 44; menu items 44; checkboxes have a 44px-tall label as the hit area; copy buttons stay 28×28 with a ≥ 8px clear margin (existing exception, 15 §4.2) and are **never the only way** to do anything. Dense import-table row actions: 32 on fine pointers, 44 on coarse/< 768. Adjacent targets ≥ 8px apart.

### 8.4 Bidi — email addresses inside Hebrew

1. **Inline in a sentence** (cards, system lines, assistant is never allowed to contain one): `<bdi class="ltr-machine">address</bdi>`. Face = `--font-mono` 0.92em, `direction:ltr; unicode-bidi:isolate` (shipped). **No background, border or underline** on the inline run (15 §1.5 r2, r6). Trailing punctuation belongs *outside* the `<bdi>` and is preceded by nothing — the isolate prevents `.`/`,` from jumping to the wrong side. Example, correct: `נשלח מייל בדיקה אל <bdi>you@gmail.com</bdi> ב-14:32.`
2. **Long addresses** wrap with `overflow-wrap:anywhere` (never mid-token by preference); in a table cell they truncate with `title`, and a copy button sits in the cell.
3. **Alone on a line** (review table, stacked row headline, group member row): `.ltr-machine` as a block, `text-align:start` (right edge in RTL, so it aligns with Hebrew neighbours); `display:inline-block; max-inline-size:100%`.
4. **Inputs for addresses and the paste textarea:** `dir="ltr"` + `text-align:start` (15 §4.11), `inputmode="email"` for single, `autocapitalize=off autocorrect=off spellcheck=false`. The **assistant textarea is `dir="auto"` / `unicode-bidi:plaintext`**, so a message that starts in English still renders sensibly.
5. **File names** (`<bdi dir="auto">` via `.fname`): a name mixing Hebrew and Latin (`רשימה 2026 final.xlsx`) is isolated so the extension does not jump left of the Hebrew words; truncation uses `text-overflow:ellipsis` on the *start* of an LTR-detected name only if it keeps the extension visible (fallback: truncate and rely on `title`).
6. **Counts/numerals inside Hebrew:** no `<bdi>` (15 §1.5 r7); `font-variant-numeric:tabular-nums` where they change. Plural helper forms (`שתי כתובות`) are text, not slots with digits.
7. **Placeholder chip, checklist titles, group/template names** from user text: always `<bdi dir="auto">` so a group named `VIP לקוחות` or `A/B 2026` does not scramble the surrounding sentence. In an `aria-label`, never put an address.
8. `Swenlly` → `<span lang="en">`; the privacy link `מה העוזר רואה?` and all UI strings are Hebrew-only.

---

## 9. Component inventory (adds to 15 §11; numbered 22+)

15 §11 closes at 21 with "a 22nd should be raised". This is the raise. All reuse existing tokens; the *new* ones are the chat set.

| # | Component | New / extended | Section |
|---|---|---|---|
| 22 | `AssistantPill` (+ badge) | new | 4.1 |
| 23 | `AssistantPanel` / `AssistantSheet` (header, note, log, footer) | new | 4.2–4.4 |
| 24 | `Msg` (assistant / owner / sysline) + `PlaceholderChip` | new | 2, 5.3 |
| 25 | `SysCard` shell + `ProvenanceChip` | new | 5.1 |
| 26 | Cards A–J (compose from 24–25 + existing) | new | 5.2 |
| 27 | `SetupChecklist` (rail/strip/sheet) + `SetupStrip` | extends `.checklist` | 3 |
| 28 | `QuickReply` chips | new (button) | 3.2 |
| 29 | `ImportShell`, `MappingTable`, `ReviewTable`, `PermissionBlock`, `JumpBar` | new (reuse `.table`, `.tabs`, `.paced`, `.narration`) | 6 |
| 30 | `SubNav`, `SelectionBar`, `AudienceFieldset`, `LockedFooter`, `Menu` | new | 7 |

Existing components reused unchanged: Button, CopyButton, TextField/TextArea/Checkbox, Tabs/FilterChips, DataTable/StackedRow, Modal/ConfirmModal, Toast, EmptyState, UploadNarration, PacedProgress, Quote frame, InfoStrip, Offline bar, lint summary.

Naming: BEM, kebab-case, `.sys-card`, `.msg`, `.assistant-*`, `.start*`, `.import-*`, `.permission*`, `.audience*`. Tokens only from §1. **No physical properties** (`left/right`, `margin-left`, `text-align:left|right`); the CI grep applies.

---

## 10. Per-screen hierarchy (what the eye hits 1st, 2nd, 3rd)

| Screen | 1st | 2nd | 3rd |
|---|---|---|---|
| `/start` first load | The assistant greeting paragraph (largest text, 17px, on the page ground) | Card A's dropzone `בחירת קובץ` primary | The checklist's current row (accent tint + bar); `הגדרה ידנית` is findable but quiet (secondary) |
| Panel | Last message / thinking row | Input + `שליחה` | Header title |
| Review table | The two counts (40px numerals) | The permission block (sunken, boxed — the only boxed region) | The table rows |
| Permission block | The declaration sentence (17px/600) | `ייבוא 197 נרשמים` primary 48px | The "what happens" list |
| Group/template lists | Row names | Count/lint columns | `שימוש` |
| Composer audience | The two radio rows | `שליחה` + visible reason | Counts |

---

## 11. Light / dark notes (both first-class)

- Log ground = canvas, cards = surface in both themes; the *difference* is carried by the bar + header band + words, because dark `--border-default` vs canvas is only 1.80:1.
- Dark `--sys-bar` is `--c-accent-text` (§1.2). Dark pill: `--bg-surface #1D2125` on canvas `#15181B`, border `--border-control` 3.70:1, `--shadow-pop` carries little in dark — the border does the work.
- Dark progress fills use `--c-accent` (`#2A6BA8`, only 2.39:1 against the `#2B3036` track) — **use `--c-accent-text` for bar fills in dark** (`.paced__fill`, checklist segments, D): it is 6.03:1 against `#2B3036`. Light unchanged (`--c-accent`). Implement as `.paced__fill{background:var(--sys-bar)}` — the new alias already resolves this. (Applies to the shipped `.paced__fill` too; §13 D2.)
- Accent-tint rows (current checklist, selected audience option): `#182634` dark, text 12.2:1, ring 6.97:1 — verified (§1.3).
- Never `color-scheme` flicker: the new components take every colour from tokens, so the `[data-theme]` toggle switches them with no component-level dark CSS.

---

## 12. Visual QA checklist (for `qa-engineer`)

1. **Greyscale + 2-second test:** screenshot `/start` mid-conversation in greyscale at 100%. Without reading, can you point to which blocks are assistant, system and owner? (Unboxed / boxed with header band / grey block.) Repeat in dark.
2. **No boxed assistant text** anywhere; no assistant text inside a card; `מהמערכת` present on every card with a real-text label (DOM check: no `aria-hidden` on it).
3. 320px width, 200% text zoom: panel/sheet, `/start`, review table (stacked), permission block — no horizontal scroll, no clipped focus ring, all controls ≥ 44px.
4. Keyboard-only: `/start` → upload → map → review → permission → import, and the same through the panel. Focus visible everywhere; `Esc` closes the panel and focus returns to the pill; sheet traps focus.
5. Assistant endpoint 503: every card button still works; input shows the disabled-with-reason state; no red anywhere.
6. Reduced motion: no transforms/fades remain; thinking shows `…`; bars jump.
7. Bidi: address inside a Hebrew sentence with trailing `.`; a Hebrew+Latin filename; a group named `VIP לקוחות`; the paste textarea is LTR, the chat textarea is `auto`.
8. Disabled-with-reason: import primary, `שליחה` with no audience chosen, send in thinking, `לכתיבת דיוור` after import — a reason is always visible in text.
9. Contrast spot-check in both themes against §1.3 (including `--text-muted` only on canvas/surface/sunken).
10. Grep gates: no `left|right` physical CSS; no `fonts.googleapis`; no `text-transform`; no `italic`; no `border-radius` ≥ 10px on non-modals; no `animation` outside §8; no count-up.
11. No imagery of any kind: no avatar, face, mascot, illustration, emoji in UI strings.

---

## 13. Conflicts, deviations and defects

> **Fix round 1:** C1–C12 below are all **accepted in doc 21 §13.3**; doc 21 now follows this spec on each. The Doc 21 column describes the pre-acceptance wording.

**Against doc 21 (all resolved in this spec; product-designer to confirm):**

| # | Doc 21 says | This spec | Why |
|---|---|---|---|
| C1 | `ⓘ` icon opens the privacy note | Text button `מה העוזר רואה?` (+ `⋯` kebab, which 15 §10 permits as icon-only) | 15 §10: no icon-only controls except copy and kebab; a lone `ⓘ` is a guess for this audience |
| C2 | "floating pill" | A 6px-radius labelled rectangle | 15 §3.2 forbids pill radius; word kept in the name only |
| C3 | Checklist glyph `⤼` for skipped | Dashed ring + the word `דולג` | A directional arrow mirrors unpredictably and is outside the font subset |
| C4 | Send button default size | 44px minimum inside the assistant | Targets rule §8.3 (system default `md` is 40) |
| C5 | Mock-ups show cards `[primary][secondary]` | Matches (primary first, inline-start) — **differs from the modal/terminal order** `[secondary][primary]` in 15 §4.10, which still governs modals and the import footer | Cards = read-flow, footers = end-of-flow; documented so nobody "fixes" one |
| C6 | Card C shows a 5-row preview on desktop `/start`, counts only on mobile | Container-query ≥ 480px: so also hidden in the 400px **desktop panel** | The panel is as narrow as a phone; a 4-column table at 334px is not legible (also doc 21 §4.2 rule) |
| C7 | Test card `הגיע` / `לא הגיע` (no styling stated) | Two equal secondary buttons | The click is evidence for step ④; a primary would nudge a false ✔ |
| C8 | Chip `לא ניתן להשיג (0)` shown with 0 | Zero-count chips are not rendered | A permanent empty filter is noise |
| C9 | Template row shows `שימוש`, `עריכה`, `שליחת בדיקה אליי`, `⋯` | Test + delete live in `⋯` on the list | Four controls at 44px in a ~300px action cell; test remains one click away in the editor, composer and assistant |
| C10 | Toast + Undo for 10s (§8.4) | Specified: 10s, pauses on hover/focus-within | 15 §4.16 toast is 4s; WCAG 2.2.1 timing — an undo that vanishes while the user reads is a failure for this audience |
| C11 | Placeholder shown as `[התקבלו 3 כתובות]` | Bordered chip with the words, no literal brackets | The chip border is the bracket; SR hears the words only |
| C12 | Panel "non-modal, 400 × min(640, 100vh − 96)" | Same; panel sits 8px *above* the still-visible pill (pill remains the toggle) | Keeps `aria-expanded` and a stable focus-return target |

**Against doc 15:**

| # | Issue |
|---|---|
| D1 | **Defect (existing, shipped):** dark `--c-accent-hover #3A7CBB` with white text = **4.39:1**, below AA for the primary button. Recommend `#245F96` (6.66:1). This spec's heavy use of primary buttons makes it urgent. |
| D2 | **Defect (existing):** dark `.paced__fill` uses `--c-accent #2A6BA8` on `--bg-inset #2B3036` (low). This spec switches fills to `--sys-bar` (`#7FB3E8` in dark); apply to the shipped `.paced__fill`/checklist ring. |
| D3 | 15 §8 forbids modal entry "from an edge" (§4.10) and lists no sheet motion, but doc 21 §4.2 cites "15 §8" for the sheet's block-axis slide. This spec **adds** it explicitly (§8.1 #9): block axis only, never inline. Needs founder/design-review nod as an amendment to 15 §8. |
| D4 | 15 §11 states "a 22nd component should be raised, not invented". §9 raises components 22–30 (all required by doc 21 §13.1 C5). |
| D5 | The assistant region introduces the only floating, fixed-position, non-modal surface in the product. It uses `--shadow-pop` (not `--shadow-modal`) and `--radius-md`; no change to 15 §3.2's two-shadow rule. |

**Assumptions (not verified):**
- A1: `[ייבוא מקובץ]` opens `/subscribers/import` (upload step) in the same shell; doc 21 lists only `:importId`.
- The `font-mail` face for draft/locked-footer is Arial/Tahoma (15 §6.3); real Assistant webfont files are a deployment asset and I have not rendered anything. **No pixel-level render was produced or checked**; contrast values are computed, layout values are specified, not measured on a screen.
- `field-sizing:content` is progressive enhancement (not in all browsers); the JS row-growth fallback is required.
- `:has()` on `.audience__opt` is used for the selected tint; fallback is a JS class (`is-checked`) for older WebViews.
- Proposed new copy ([new copy] tags: 7 strings) is Hebrew written by me, unreviewed by the Hebrew-register owner (carried F19).

---

## 14. Fix round 1 deltas (design-gate PASS-WITH-FIXES; decisions in doc 24, UX in doc 21 §16)

No new tokens, components or hex values. Everything below reuses the existing system.

1. **Held state (doc 21 §7.7)** — card D variant 2 and the progress route: title `הרשימה נשמרה` in the D title style; body `.pairs` for `כתובות מוכנות` / `לא נוספו` + a **`.info-strip` (info, not warn)** with `ההזמנות יישלחו אחרי אישור. עד אז אף אחד מהם לא יקבל מייל.` No `.paced` bar (nothing is being sent). The review footer's primary reads `שמירת הרשימה ({n})` (same `lg` 48px, same disabled-reason pattern). Subscribers banner = the existing action-strip pattern.
2. **Halted import (doc 21 §7.8)** — `.info-strip--warn` (warning tint, **never red**, 3px warning bar) on the progress view and card D variant 3, with the title as the first line `--fw-semibold`; the Home action strip uses the 15 §4.16 pattern. Actions: one secondary `מעבר לנרשמים`; no resume control. No per-person information anywhere.
3. **Progress stats** gain one row `ביקשו לא להיות ברשימה` (same `.pairs` row, tabular numeral).
4. **Plan-capacity disabled state** (doc 21 §7.7): primary disabled with the reason sentence beside it (`btn-with-reason`) and a secondary `sm` `לצפייה בתוכניות`.
5. **Settings → `העוזר`** (doc 21 §4.6): a standard settings section — heading, two native radios `פעיל` / `כבוי` (44px rows; the words carry the state), `.field__help` paragraph, a plain secondary `מחיקת השיחה עכשיו` (opens the 15 §4.10 confirm modal, `[ביטול][מחיקה]`). No toggle switch (state must be a word, not a position).
6. **Privacy note** (§4.2) gains the second block `מי מעבד את השיחה?` (heading fs-400/600, body fs-300); the first message gains three disclosure lines at fs-300 with no extra emphasis (repetition trains skipping, doc 21 §5.4).
7. **Outcome line** (doc 21 §4.5) renders in the same `.assistant-row` text style, kinds and counts only; the `הוכנו:` list uses `·` separators like card E's counts line.
8. **`import_invite` quote frame** (`הצגת ההזמנה שתישלח`) uses the existing `.quote-frame`, `font-mail`, `dir=rtl`; the displayName slot is shown as the tenant's real name, not a placeholder.
9. **Reserved-name error** (`השם הזה שמור למערכת.`) uses the standard `.field--error`.

### 14.1 Fix round 2 deltas (doc 21 §17)

10. **Purge notice** (doc 21 §7.7): Home action strip (15 §4.16 pattern) with one secondary `העלאת רשימה`; the same sentence as a system line in the panel. Checklist step ① shows the state word `פג תוקף` with the **dashed ring** (same glyph as `דולג`; the word differs) and re-opens.
11. **Held-list expiry line** `הרשימה שמורה עד {ready_expires_at}` is fs-200 `--text-muted` in card D variant 2 and under the review footer.
12. **Halt strip** copy follows the single rule; visuals unchanged (§14.2 above). **Card E** shows no group rename from the assistant.


---

## 15. Phase 5 deltas (as-built API states)

**Owner:** ui-visual-designer · **Date:** 2026-12-19 · **Input:** the Phase 4 API as built (`apps/api/src/http/routes/assistant.ts`, `domain/assistant/service.ts` `beginTurn`/`readTurn`, `loop.ts` `finish`, `prompt/fixedReplies.ts`, `errors.ts`, `routes/setup.ts`; doc 20 §6.11, §13). **Flow and product wording for the same states:** doc 21 §19. **Hands to:** `frontend-engineer`, `qa-engineer` (§15.8).

**Rules for the whole section.**
- **Zero new colours, zero new hex, zero new tokens.** Everything below is §1.1 tokens recombined, plus six new class names (§15.9). The warning tint is the loudest thing used; **nothing here is red** except the existing `.field--error` on the over-limit textarea (15 §4.11, unchanged).
- Logical properties only (15 §3.4 CI grep applies). Targets >= 44 (§8.3). No motion beyond §8.1 #10-#11 (arrival fade, thinking dots).
- **Closed vocabulary.** Every string is either quoted from doc 21 or listed in §15.10 tagged **[new copy - pending F-C register review]**. The frontend adds them to `apps/web/src/i18n/he.ts` under the proposed keys; **no string is hard-coded, and no server text is rendered for a code that has app copy** (the poll's `reply` is rendered only for a completed turn; for `egress_blocked` and every other failed code the UI shows its own `he.ts` copy).
- All state machines below assume the panel/sheet of §4. The same log component renders on `/start` (§3.1) without the pill.

### 15.1 Diverted owner message (PII gate)

**What the API gives.** `GET /api/assistant/conversation` returns `{ role:'owner', text:'', diverted:true, removedLines:N }` for a message the gate caught, followed (by `seq`) by the fixed reply as an ordinary `{ role:'assistant', text }` (from `PASTE_DIVERSION_REPLY` when an address was found, `PHONE_OR_ID_DIVERSION_REPLY` otherwise) and, only when an address was found, `{ role:'card', kind:'import_review', id }`. `POST /messages` answers `{ turnId, diverted:true }`; the turn is already `completed` and the model is never called. **`N` counts every non-blank line of what the owner sent, not only the lines that held a contact detail** (the stored key is still named `removed_lines`; `service.ts` comment). The marker must therefore say "these lines were not kept", never "these lines contained contact details".

**Design: the withheld-message marker (`.msg--withheld`).** It replaces the owner bubble's text. It keeps the owner's cues (label `אתם`, start alignment, `--bg-sunken` surface) so the owner still sees *their* message went through, but its edge is **dashed**, the same "this is absent on purpose" idiom as the skipped step's dashed ring (§3.3). It is not a card (no `--sys-bar`, no `מהמערכת` header) and not an error (no warning tint, no triangle).

```
אתם
┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐
  (i)  ההודעה לא מוצגת כאן, כי היו בה פרטים אישיים.
       3 שורות לא נשמרו.
└ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘
┌ מהמערכת ───────────────────────────┐        (only if an address was found)
│ ייבוא מהדבקה  ... [import_review]  │
└────────────────────────────────────┘
העוזר
קיבלתי את ההודעה. את הכתובות לא ראיתי — הן בכרטיס שמעל. ...
```

```css
.msg--withheld{ align-self:flex-start; max-inline-size:85%; }                 /* same slot as .msg--owner */
.msg--withheld .msg__text{
  display:flex; gap:var(--sp-2); align-items:flex-start;
  background:var(--bg-sunken); border:1px dashed var(--border-control); border-radius:var(--radius-md);
  padding:var(--sp-3) var(--sp-4); margin:0;
  font-size:var(--fs-300); line-height:var(--lh-body); color:var(--text-primary); }
.msg--withheld svg{ flex:none; inline-size:14px; block-size:14px; margin-block-start:4px; color:var(--text-muted); } /* IconInfo, aria-hidden */
.msg__withheld-count{ display:block; margin-block-start:var(--sp-1);
  font-size:var(--fs-200); color:var(--text-secondary); font-variant-numeric:tabular-nums; }
@media (max-width:479px){ .msg--withheld{ max-inline-size:100%; } }
```

- **Text:** line 1 `P5-01`; line 2 the count, plural helper (11 §6.3): 1 -> `P5-02a`, 2 -> `P5-02b`, 3+ -> `P5-02c` (digits for 3+, tabular). **`N` is 0, missing or not a number -> omit line 2 entirely** (never render "0 שורות").
- **Why the wording is "personal details", not "contact details":** the same marker serves a message that held only a phone, ID or card number (no import card). `פרטים אישיים` is true for all four.
- **Contrast:** `--text-primary` on `--bg-sunken` is >= 15:1 (the §1.3 `--text-primary` pairings are all >= 12); count line `--text-secondary` on `--bg-sunken` 6.65 light / 7.18 dark (§1.3). The dashed border is decorative: the *words* carry the meaning, so its contrast against the log ground is not relied on (`--border-control` is 3.37 on canvas; **not measured on `--bg-sunken`**).
- **Order inside the exchange (visual):** marker -> card (if any) -> the assistant's fixed reply. The fixed reply says the addresses are in the card "above" (`שמעל`); the API stores the card *after* the reply, so rendered as stored the sentence points the wrong way. Required rendering rule until the API order is fixed (conflict X1, §15.9): within one diverted exchange (from a `diverted:true` owner message up to the next owner message) render `import_review` **before** the assistant text.
- **Never an error:** no `role="alert"`, no retry button, no shake, no warning tint. The assistant's reply that follows is the explanation of what to do next; the marker only explains why the owner's own words are not shown.
- **Time:** the diverted reply arrives instantly. On `POST` -> `{diverted:true}` the UI **does not show the thinking row**; it clears the textarea (the text was discarded server-side and must not stay on screen or in session storage), fetches `GET /conversation` once, and renders the exchange. No arrival animation for the marker (owner echo, §8.1 #10); the reply and card use the #10 fade.
- **Screen reader:** the log (`role="log"`, polite, additions only) announces the three nodes in DOM order, each once: visually hidden prefix `אתם כתבתם:` (existing, §2) + marker sentences; then `כרטיס מהמערכת:` + card; then `העוזר אמר:` + reply. The count line is part of the marker's text node so it is read as one sentence. No extra live region.
- **Focus:** stays in the textarea. The card is not focused (focus never jumps, doc 21 §12).
- **Reload / resume:** the marker is rebuilt from the stored `{diverted, removedLines}` and looks identical, so a diverted exchange survives reload.
- **Mobile sheet:** same markup; below 480px the marker takes the full log width (rule above); cards are the count + `[בדיקה ואישור]` form already specified (doc 21 §4.2). **RTL:** the info glyph is non-directional (does not mirror); the count line is a Hebrew sentence with digits, no `<bdi>` (§8.4 r6).

### 15.2 Restarted conversation (`egress_blocked`)

**What the API gives.** A turn whose reply the egress tripwire blocked ends `status:'failed', code:'egress_blocked'`; in the same transaction the conversation is archived and a fixed notice (`CONVERSATION_RESTARTED_REPLY`) is stored. The poll's `reply` carries that sentence. The **next** `GET /conversation` returns `{messages:[], runningTurnId:null}` (no active conversation) and the next `POST` opens a clean one. So: **in the current page session the owner still holds the old log in memory; after any reload it is gone.**

**Current session (the poll saw `egress_blocked`).**
1. Do **not** clear or fade the log and do not refetch it (the refetch would return an empty list and erase what the owner is reading). Cards already on screen stay live: they are views on app records and do not depend on the conversation (doc 21 §4.5).
2. Append, in this order, at the log's end: (a) an `.assistant-row--error` (warning tint, **never red**) whose first line is the app copy `P5-03` (identical wording to the API constant; a frontend test pins `he.ts` to it) and whose second line (fs-200, `--text-secondary`) is `P5-04`. **No retry button**: the owner's message is in the archived conversation; retyping into the new one is the honest path, and the textarea is already enabled. (b) A system line (`.sysline`, §2 rule 6) `P5-05` as the **divider**.
3. Everything above the divider is visually unchanged (not dimmed: dimming the log is forbidden, §4.4). The divider and the second line are what tell the owner the assistant no longer remembers it.
4. The input is re-enabled; the next send starts the new conversation. Local state "conversation epoch" increments so the next `GET /conversation` (after the first new send) replaces the log with the server's list **but keeps the divider and the row above it pinned at the top as a header of the new conversation** until the owner reloads or opens `⋯` -> new conversation. (Replace-then-prepend, not replace.)
5. Panel closed when it happens: the pill gets the text badge `1 מחכה` (existing) and the announcement `P5-11`.

**After a reload within the same tab session** the server shows an empty conversation. The UI keeps one boolean in `sessionStorage` (`assistantRestarted=1`, **no text, no ids**) set at step 2 and cleared on the next successful send. While it is set, the empty log renders the divider `P5-05` + the second line `P5-04` as one start-aligned fs-300 `--text-secondary` paragraph (a long system line drops its rules, §2 rule 6) **instead of** the "never-used" empty state of doc 21 §11.1. After the flag is cleared (or a new tab) the owner sees the plain empty state: honest, because the old conversation really is not shown.

**Screen reader:** the error row is `role="status"` (polite) and is read as `P5-03` then `P5-04`; the divider is a separate `role="status"` node read as `P5-05`. Focus does not move (the owner may be typing in the textarea).

### 15.3 `409 turn_in_progress` with `turnId`

**Cause:** a second tab, or a double send. The body is `{ error:'turn_in_progress', turnId }`. It is **not an error state**: the UI adopts the running turn.

| Step | What the UI does |
|---|---|
| 1 | The textarea keeps its text **exactly as typed** (never cleared, never trimmed, never submitted later on its own). The `שולחים…` marker is removed. |
| 2 | Fetch `GET /conversation` once (so the other tab's owner message appears), then start the §15.5 poll on `turnId` with `after=0`. Cards already rendered from the conversation are not re-added by replayed events (dedupe key `kind:refId`, §15.5). |
| 3 | Show the thinking row (`העוזר חושב…`, `role="status"`) **with `עצירה` visible at once** (the turn may already be old; the 15 s timer cannot be known). |
| 4 | **Send is disabled** and the visible reason sits in the helper slot (`.assistant-helper`, `--text-secondary`): the existing doc 21 §4.5 sentence `העוזר עונה כרגע בחלון אחר. אפשר להמשיך כשהוא יסיים.` (this supersedes the shortened `…בחלון אחר…` of §4.4, conflict X6). The textarea stays enabled and typeable. |
| 5 | The turn goes terminal: remove the row, `GET /conversation` once, render the outcome per §15.5, **re-enable send**, and replace the helper with `P5-06` for the first 6 s (`role="status"`, polite): the typed message is still in the box and the owner decides whether to send it (it may now be redundant). Then the helper returns to its normal text. |

- A 409 from `DELETE /conversation` (the `⋯` -> new conversation confirm while a turn runs) closes the confirm and shows `P5-07` in the helper slot; nothing is deleted.
- If the poll for the adopted turn returns 404 (the conversation was cleared elsewhere), stop silently, refetch the conversation, re-enable send.
- Tokens: no new styling; helper + disabled send use the existing disabled-with-visible-reason pattern (15 §4.1). **Mobile:** identical; the helper wraps to two lines above the input row.

### 15.4 `400 message_too_long` and the character counter

**Limit.** The server counts **Unicode code points** (`[...text].length`) against `ASSISTANT_OWNER_MESSAGE_MAX_CHARS`, **default 2,000** (`apps/api/src/config.ts`). `GET /api/assistant/config` does not return it (conflict X3). Until it does, the frontend uses one exported constant `ASSISTANT_MESSAGE_MAX = 2000`; when the endpoint adds `ownerMessageMaxChars`, that value wins. **Count with `Array.from(text).length`, never `text.length`** (an emoji or a mathematical letter is one point on the server and two UTF-16 units in JS).

```
[ textarea ........................................ ] [ שליחה ]
אל תכתבו כאן כתובות או פרטים של נרשמים — ...                 נותרו 120 תווים
```

```css
.assistant-meta{ display:flex; gap:var(--sp-3); justify-content:space-between; align-items:flex-start; margin-block-start:var(--sp-2); }
.assistant-meta .assistant-helper{ flex:1; margin:0; }
.assistant-count{ flex:none; }                       /* §4.3: --text-secondary, tabular-nums; no change */
.assistant-count--over{ color:var(--text-primary); font-weight:var(--fw-semibold); }   /* weight + words carry it, not colour */
@media (max-width:479px){ .assistant-meta{ flex-direction:column; gap:var(--sp-1); } }
```

| State | Condition (`n` = max - length) | Counter | Textarea | Send |
|---|---|---|---|---|
| Quiet | length < 90% of max (1,800) | not rendered | normal | normal |
| Near | 90% <= length <= max | `נותרו {n} תווים` (`P5-08`), `--text-secondary` | normal | normal |
| Over | length > max | `חרגתם ב-{k} תווים` (`P5-09`), `.assistant-count--over`, **plus** the field error | `.field--error` treatment + triangle glyph message `ההודעה ארוכה מדי. קצרו אותה או חלקו לשתיים.` (existing, doc 21 §4.3) below the textarea, `aria-invalid="true"` | **disabled, with that sentence as its visible reason** |
| Empty / whitespace only | `text.trim() === ''` | not rendered | normal | disabled (the server answers an empty message with the same `message_too_long` code, X4: the UI never sends one) |

- **`maxlength` is never set** on the textarea: it silently cuts a pasted text and loses what the owner wrote. Text is only ever blocked at send, never truncated.
- **Server 400 `message_too_long`** (a count mismatch, or a hand-built request): show the Over state, restore the draft exactly, keep focus in the textarea; no toast.
- **Announcements:** the counter element is **not** a live region (it would read every keystroke). A visually hidden polite `role="status"` node is updated only when the state *changes* (Quiet->Near: `P5-08` with the current n; Near->Over: the error sentence). The textarea's `aria-describedby` lists helper, counter and error ids, so focus on the field reads them.
- **Target/RTL:** the counter sits at the inline-end of the meta row (physical left in RTL), the same edge as `שליחה`; digits tabular. Below 480px it stacks under the helper, inline-start aligned.

### 15.5 Polling lifecycle (`GET /api/assistant/turns/:id?after=`)

**The loop.** After a non-diverted `POST` (202) or an adopted 409: `await GET /turns/:id?after=<lastSeq>`, then wait 1,000 ms, then again (`setTimeout` chained from the response, never `setInterval`, so requests never overlap). `lastSeq` = the highest event `seq` seen. On network failure back off 1, 2, 4, 8 s (cap 8 s) and show the existing offline bar; the draft and the log are untouched. 404 -> §15.3. 401 -> session-expired row (§4.4). Tab hidden: poll at 5 s; on `visibilitychange` visible poll at once. The poll runs **while the panel is closed** (the turn finishes either way); on a terminal result with the panel closed, the pill shows `1 מחכה` and a visually hidden `role="status"` sibling says `P5-11` (the badge text change alone is not announced).

**While `status === 'running'`.**

| Element | Visual | Announcement |
|---|---|---|
| Thinking row | `.assistant-row` `העוזר חושב…` + `.ellipsis` (§4.4), at the log's end; textarea typeable; send disabled with that row as the reason | `role="status"`, announced once when inserted; the row's text is never rewritten while running (no per-second chatter) |
| Slow (elapsed > 15 s, or adopted turn) | the **same row** gains a second sentence + `עצירה` (quiet `sm`, 44 tall): `זה לוקח יותר מהרגיל…` (existing). The server deadline is 90 s (`ASSISTANT_TURN_DEADLINE_MS`); the UI shows nothing new after 15 s | a new status node is appended, so it is announced once |
| `עצירה` clicked | `POST /turns/:id/cancel` -> `{cancelRequested:boolean}`. The button is replaced by the text `עוצרים…` (existing) in the same status node. **Do not assume it stopped**: keep polling until the status is terminal. `cancelRequested:false` means the turn already ended: the next poll resolves it. Focus: the clicked button leaves the DOM, so **focus moves to the textarea** | node text change is announced (polite) |
| `kind:'card'` event | render the card at once, in event order, from `cardKind` + `refId` (the app fetches the record itself; `refId:null` kinds - composer, hand-off - render from app state). Dedupe by `cardKind:refId` against cards already in the log (needed after a reload mid-turn, when the conversation already holds them). Arrival fade (§8.1 #10). The thinking row stays **below** the new card | polite via the log; card prefix `כרטיס מהמערכת:` |
| `kind:'effect'` event | **Not rendered as a row.** It (a) invalidates the setup state (`GET /api/setup`) so the checklist updates live, (b) is added to a local list for the outcome line (§ below). The "done by the assistant" card with Undo (card G) comes from the stored notice at the end of the turn | none (the checklist's state word change is announced by its own status, §3.3) |
| `kind:'error'` event | ignored while running (the code is read from the turn's top-level `code` at terminal) | - |

**Terminal (`status` `completed` | `failed` | `cancelled`).** Remove the thinking row (removed, not faded); `GET /conversation` once and reconcile by `seq` (authoritative; **exception: after `egress_blocked`, §15.2 - never replace the log**). For `completed`, the `reply` string is the assistant's text (several assistant texts are joined with `\n`; render as paragraphs). Re-enable send; focus is not moved. If a completed turn has no reply, no card and no effect, treat it as the unanswered state (below).

**Terminal code -> state.** `code` is the turn's `outcome_code`. Every code in `errors.ts` is listed. Rows tagged **GAP** had no designed state before this section.

| Code | State shown | Region | Input | Doc |
|---|---|---|---|---|
| `null` (completed) | the reply + cards | log | enabled | §4.5 |
| `cancelled` | `עצרנו. {outcome}` | `.assistant-row` | enabled | 21 §4.5 Stopped |
| `deadline`, `timeout` | Error row: `העוזר לא הצליח לענות. {outcome}` + `נסו שוב` + `אפשר להמשיך במסכים הרגילים.` | `.assistant-row--error` | enabled | 21 §4.5 Error |
| `internal`, `overloaded`, `rate_limited` (provider side, as a turn code) | same Error row | same | enabled | 21 §4.5 Error |
| `provider_unavailable` | Error row as above. **Two in a row within 5 minutes in this page session -> the sticky provider-down note** of doc 21 §4.5 (client-side rule: the API exposes no health flag, X5) | row, then `.assistant-note` | enabled for the first; **disabled** once the note shows (placeholder = `העוזר לא זמין כרגע`, §4.3) | 21 §4.5 |
| `result_rejected` | `לא הצלחנו להציג את התשובה. {outcome}` + `נסו שוב` | `.assistant-row--error` | enabled | 21 §11.2 |
| `egress_blocked` | restarted-conversation state | §15.2 | enabled | **GAP**, closed by §15.2 |
| `refused` | `P5-12` + `נסו שוב` is **not** offered (retrying the same text refuses again); `אפשר להמשיך במסכים הרגילים.` | `.assistant-row--error` | enabled | **GAP** |
| `context_too_long` (as a turn code: the history grew too long) | **Same as `egress_blocked`** (§15.2): the server has archived the conversation and wrote its own notice, which the poll's `reply` carries; line 1 is that notice text (not an app copy), then `P5-04` and the `P5-05` divider. No retry, **no** `התחלת שיחה חדשה` button, no refetch. `P5-13` is retired (QA 93 M-1). | §15.2 | enabled | closed by §15.2 |
| `cost_cap_upgrade` | doc 21 §4.5 cap variant 1 (daily, a higher plan exists), button `לצפייה בתוכניות`; **trial plan -> variant 2** (the app knows the plan) | `.assistant-note` | disabled until the panel is reopened or the page reloaded (X2: the first blocked send is the only preflight) | 21 §4.5 |
| `cost_cap_top_plan` | cap variant 3 (no button) | `.assistant-note` | same | 21 §4.5 |
| `cost_cap_platform` | cap variant 4 (no button, never an upgrade prompt) | `.assistant-note` | same | 21 §4.5 |
| `disabled`, `owner_off` | "kill switch flipped while open": footer replaced by `העוזר כבוי כרגע. כל מה שהכנתם נשמר.` + quiet `סגירה`; pill unmounts after close | footer row | removed | 21 §4.5. Same states for `POST` -> `503 disabled` / `403 owner_off` |

**Cost-cap monthly variant (doc 21 §4.5, fifth row) is unreachable** (X2): no code distinguishes daily from monthly. Interim: `cost_cap_upgrade` uses variant 1 and `cost_cap_top_plan` variant 3, both of whose "מחר" is wrong for a monthly block. Needs a backend decision (§15.9).

**The outcome line `{outcome}`** is built from the effects collected in the poll (doc 21 §4.5, M9), never fixed: no effects -> `לא הוכן דבר. לנרשמים לא נשלח דבר.`; otherwise `הוכנו: {kinds}. אפשר לבטל בכרטיסים. לנרשמים לא נשלח דבר.` where `{kinds}` joins the noun phrases `P5-10a-d` with `·` (§14 item 7, as in card E), plural helper per count. `test_queued` adds the existing sentence `נשלח מייל בדיקה אליכם.`; when it is the **only** effect the line is `נשלח מייל בדיקה אליכם. לנרשמים לא נשלח דבר.` (no `הוכנו:`). Kinds and counts only, never names. A failed `POST` produced no turn, so it has no outcome line.

**Unanswered last message (resume, and the safety net).** `GET /conversation` does not return a failed turn's code, so after a reload the owner would see their message with no reply. Rule: if `runningTurnId` is null and the last row is a non-diverted owner message with no later assistant, card or notice row, render a `.assistant-row` below it: `P5-14` + secondary `sm` `נסו שוב`. `נסו שוב` re-sends **that message's text** as a new `POST` (a duplicate owner message appears in the history; accepted). The same row is the fallback for a `completed` turn with no content.

**Resuming a running turn.** `runningTurnId` non-null on load -> thinking row + `עצירה`, poll from `after=0` with the card dedupe above. Reduced motion: dots static, as §4.4.

**Failed POST (not 409/400):** `429 rate_limited` -> helper slot `P5-15`, send **stays enabled** (the cap is hourly, not seconds - X7; the server decides each time), message untouched; `503`/`403` -> kill-switch row above; network or 5xx -> `.assistant-row--error` `P5-16` + `נסו שוב` (re-sends the draft still in the textarea). In every case the draft is restored exactly.

### 15.6 Setup-mode switch UI (`PATCH /api/setup/mode`)

**Model.** `mode` (what the UI obeys) is the server's **effective** mode: `assistant` only if the assistant is effectively enabled, else `manual`. `lastMode` is stored and is never shown. The UI never computes the mode itself and never lets a stored preference override an unavailable assistant. What mode changes: (a) where a new owner lands (`/start` or Home, doc 21 §2.1); (b) what a click on a checklist row does (AI mode: appends an app turn + card to the panel, opening it if closed; manual mode: navigates to the real screen, doc 21 §2.3). Opening the bubble never changes the mode (asking a question is not a switch).

**1. `הגדרה ידנית` (founder P3-M1, doc 24) - unchanged and permanent.** Same label, same secondary button, same places (`/start` top bar, the rail, the import shells, Home). It stays a link to `/#setup`. **Added:** pressing it fires `PATCH /api/setup/mode {mode:'manual'}` **without waiting**: navigation and focus go to the Home checklist heading as today, then the toast `עברתם להגדרה ידנית. כל מה שהכנתם נשמר.` (existing, doc 21 §2.6). A failed PATCH is silent (the owner has already left; the next row click works on the stored mode and the setup read will correct it). On Home in manual mode the button remains **visible and enabled** (it still takes the owner to the checklist); it is never removed, disabled or restyled, in any mode.

**2. `להמשיך עם העוזר` (new) - the way back.** Lives in the **Home checklist header only** (`.checklist__head`), at the inline-end, **only when `mode === 'manual'` and the assistant is available and switched on by the owner** (`/api/assistant/config`: `available && ownerEnabled`). Secondary `sm` button, text label, 44 tall on touch; it is never in a menu and never the primary (the primary on Home is the next step).

```
התחלה — ארבעה צעדים (2 מתוך 4 הושלמו)            [ להמשיך עם העוזר ]
אתם מגדירים ידנית.
▰▰▱▱
```
```css
.checklist__head{ display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--sp-2) var(--sp-4); }
.checklist__mode{ flex-basis:100%; margin:0; font-size:var(--fs-200); color:var(--text-secondary); }
.setup-mode-err{ flex-basis:100%; margin:0; font-size:var(--fs-200); color:var(--text-secondary); }   /* no colour, no glyph beyond the words */
@media (max-width:479px){ .checklist__head .btn{ inline-size:100%; } }
```

- **State sentence** (`.checklist__mode`, so the mode is a word, never a position): `אתם מגדירים ידנית.` (`P5-18`) / `אתם מגדירים עם העוזר.` (`P5-19`). Rendered **only when the assistant is available and on**. When the assistant is unavailable (any of the four switches off, effective mode forced to manual) **nothing about modes renders**: no sentence, no button, no apology; Home shows the plain manual checklist (doc 21 §2.1 "the product must look finished, not broken").
- **Press:** the button gets `aria-busy="true"` and stays enabled; `PATCH {mode:'assistant'}`; on success (a) toast `P5-21`, (b) the assistant panel/sheet opens (the pill's open path, so the stored conversation and the welcome-back line of doc 21 §2.6 appear), focus to its textarea; the sentence flips to `P5-19` and the button is removed from the header (it would now be a no-op). **If the answer says `mode:'manual'`** (the assistant became unavailable meanwhile) do nothing visible except hide the control, as above. **Failure** (network/5xx): the panel still opens (the owner's intent is clear; the preference is secondary) and `P5-20` appears under the header as `.setup-mode-err` (`role="status"`), the button re-enabled; it clears on the next success.
- **Focus on close:** closing a panel that was opened from this button returns focus to `הגדרה ידנית`'s neighbour if the button still exists, else to the pill (the generic §8.2 rule is for pill-opened panels).
- **`/start` has no reverse control:** its mode is by definition assistant, and `הגדרה ידנית` is already the only switch the owner needs there. The rail and the top-bar instances both call the same handler.
- **Mobile (< 768):** the header wraps; the button is full width below the heading (< 480) at `sm` min 44; the strip of §3.4 is untouched. The setup strip (`.setup-strip`) gets **no** switch (it is a pointer, not a settings control).
- **Switching while a turn runs:** mode switches are allowed (they change preference, not the turn). `הגדרה ידנית` does not cancel a running turn; the turn finishes in the background and the pill shows `1 מחכה`.
- **Row clicks in AI mode on Home** open the panel with the card appended; the page behind stays interactive (non-modal desktop panel). If the assistant is down at that moment the row falls back to its manual link (a row is never a dead control).

### 15.7 Focus and live-region summary (for QA)

| Event | Focus | Live region |
|---|---|---|
| Send (any outcome) | stays in textarea | thinking row `status` (polite) |
| Diverted exchange arrives | stays in textarea | `log` reads marker, card, reply once |
| 409 adopted | stays in textarea | helper sentence, polite; `P5-06` when free |
| `עצירה` pressed | -> textarea (button leaves DOM) | `עוצרים…` replaces the row text |
| Terminal error row appears | unchanged | `status` (polite). **Nothing in this panel is `role="alert"` / `aria-live="assertive"`**: assertive would cut off the owner mid-typing |
| `נסו שוב` pressed | -> textarea | the new thinking row |
| Restarted conversation | unchanged | error row + divider, polite |
| Counter crossing 90% / over | unchanged | hidden status node, state changes only |
| `להמשיך עם העוזר` | -> panel textarea | toast `P5-21`, polite |
| Panel closed, turn finishes | unchanged | hidden status `P5-11` next to the pill |

### 15.8 Additions to the visual QA checklist (§12)

1. A diverted message in light and dark, at 320px and at 200% text zoom: dashed marker readable, count line wraps, nothing clipped; with an address (card + reply follow, card first) and with phone-only (reply only).
2. Marker with `removedLines` = 0, 1, 2, 3, 12: the right plural, no "0".
3. `egress_blocked` in-session: old log intact, error row + divider appended, old cards' buttons still work; reload: empty log with divider+P5-04 once, then plain empty state after the next send.
4. 409 with text typed: text byte-identical after adoption and after the turn ends; no auto-send.
5. 2,000 / 2,001 code points, an emoji at the boundary, a 5,000-character paste (not truncated, error shown, send disabled, text restored after a forced 400).
6. Poll killed (offline) mid-turn: offline bar, backoff, resumes; reload mid-turn adopts without duplicate cards.
7. Every code row of §15.5 with the assistant endpoint returning 503: cards still work (doc 21 §4.5 test).
8. Mode switch: `הגדרה ידנית` visible and enabled on `/start`, Home (both modes) and both import shells; `להמשיך עם העוזר` absent when any of the four switches is off; failed PATCH still opens the panel.
9. Screen reader pass (NVDA + VoiceOver, Hebrew): no assertive announcements in the panel; each new log node read once.
10. axe (WCAG 2.2 AA) on panel with each state; `prefers-reduced-motion`; 400px panel and mobile sheet; keyboard-only through every state.

### 15.9 New classes, conflicts, open questions

**Phase 1 token correction (QA 86 A1):** dark `--c-accent-hover` changed from `#3A7CBB` (4.39:1 with white, fails AA) to `#3475B3` (4.84:1); light mode unchanged.

**New classes (no new tokens):** `.msg--withheld` (+ `.msg__withheld-count`), `.assistant-meta`, `.assistant-count--over`, `.checklist__head`, `.checklist__mode`, `.setup-mode-err`. Component inventory (§9): **#31 `WithheldMsg`** (new, §15.1) and **#32 `SetupModeSwitch`** (new, §15.6); `.assistant-meta` extends #23. Everything else is #23/#24 reused.

**Conflicts between the existing spec and the as-built API (nothing overridden silently):**

| # | Existing spec | As built | Proposed resolution (decision needed) |
|---|---|---|---|
| X1 | Doc 21 §5.5: the owner's message shows chips `[התקבלו 3 כתובות]`, then an app system line `זיהינו 3 כתובות…`, then (if other text) the model's reply. §3 placeholder chip (23 §5.3). | The message is stored with **no text**; only `removedLines` (all non-blank lines, not addresses) exists. The address count is only on the import card. The reply is a fixed assistant-voice string, always (no model call). The fixed reply says the card is "above" (`שמעל`) but the card row is stored **after** the reply. | Chip and system line **dropped** for the diverted case; the marker of §15.1 replaces both (doc 21 §19). Order: **preferred fix is backend: insert the `import_review` card row before the `notice` row in `beginTurn`**; interim: the UI reorders inside a diverted exchange (§15.1). If neither, change the string to `בכרטיס שמתחת` (prompt-engineer; the string is quoted to the model). The placeholder chip (§5.3) remains specified for a future model-visible case but is unused today. |
| X2 | Doc 21 §4.5: five cap variants (daily+upgrade, trial, top plan, platform, monthly). | Three codes only: `cost_cap_upgrade`, `cost_cap_top_plan`, `cost_cap_platform`. No daily/monthly distinction; no preflight (`/config` has no cap state). | Ask backend for a `period: 'daily'\|'monthly'` on the failed turn (or two more codes). Until then: monthly copy unreachable, the first blocked send is the only signal. |
| X3 | Doc 21 §4.3: limit 2,000 "from server config". | `GET /api/assistant/config` returns `{available, ownerEnabled, providerRetention}` only. | Add `ownerMessageMaxChars` to `/config` (one field). Until then the client constant 2000 (default) is used. |
| X4 | - | An empty or whitespace-only message returns `message_too_long` (domain code `context_too_long`). | Misleading code; the UI never sends empty. Suggest backend returns `400 message_empty` (no design impact). |
| X5 | Doc 21 §4.5 "Provider down (consecutive failures / health flag)". | No health flag in `/config` or the poll. | Client rule "two `provider_unavailable` in 5 minutes" (§15.5). Backend flag optional. |
| X6 | Doc 21 §4.5 sentence `העוזר עונה כרגע בחלון אחר. אפשר להמשיך כשהוא יסיים.` vs visual 23 §4.4 shortened `…בחלון אחר…`. | The 409 also fires on a same-tab double send. | Use the doc 21 sentence everywhere (§15.3). |
| X7 | Doc 21 §4.5 rate limit: `אפשר לשלוח הודעה נוספת בעוד כמה שניות.` (burst). | `rate_limited` is **30 turns per hour** (`ASSISTANT_TURNS_PER_HOUR`); no `Retry-After`. "A few seconds" would be false. | New copy `P5-15`; send stays enabled. Ask backend for `retryAfterSeconds`. |
| X8 | Doc 21 §4.5 Thinking: the owner's text stays in the box until "the gated text" returns. | The 202 says only `diverted: true/false`. | If `false`, the text is safe: show it from the local draft as the owner bubble; if `true`, clear it (§15.1). |
| X9 | Doc 21 §2.1/§2.6: the mode controls are described only as the `הגדרה ידנית` button. | `PATCH /api/setup/mode` exists with `mode`/`lastMode` on every setup answer. | The reverse control and the state sentence of §15.6; founder P3-M1 untouched. |
| X10 | Doc 21 §11.2 covers `result_rejected` but no copy for provider `refused`, a too-long history, a restart, or an unanswered message after reload. | All four occur. | `P5-12`, `P5-13`, §15.2, `P5-14`. |

**Open questions for the founder / orchestrator:** (1) X1 order fix: backend reorder vs reword. (2) X2/X7: may backend add `period` and `retryAfterSeconds`? (3) Should a restarted conversation keep the divider after reload (the sessionStorage flag is my addition and adds a small state)? (4) The `sessionStorage` draft of doc 21 §4.5 ("session expired") would keep raw pasted addresses in the browser until sent: recommend it is **cleared on any `diverted:true` answer and never written for a draft that matches the client-side address pattern** (a coarse check; the server gate stays the authority). Not decided here.

### 15.10 Every new Hebrew string - **[new copy - pending F-C register review]**

**Every row of the table below is tagged [new copy - pending F-C register review] and must be approved before the Phase 5 design gate.** Register: plural address, no gendered first person, no exclamation marks. `{n}`/`{k}` use the plural helper (`one`/`two`/`many`, 11 §6.3). Proposed `he.ts` keys are under `assistant.*`. IDs are used by doc 21 §19.

| ID | Where | Hebrew (verbatim) | Key |
|---|---|---|---|
| P5-01 | Withheld marker, line 1 | `ההודעה לא מוצגת כאן, כי היו בה פרטים אישיים.` | `withheld.line` |
| P5-02a | Marker count, one | `שורה אחת לא נשמרה.` | `withheld.count.one` |
| P5-02b | Marker count, two | `שתי שורות לא נשמרו.` | `withheld.count.two` |
| P5-02c | Marker count, 3+ | `{n} שורות לא נשמרו.` | `withheld.count.many` |
| P5-03 | Restart row, line 1 (identical to the API constant `CONVERSATION_RESTARTED_REPLY`) | `לא הצלחנו להציג את התשובה, ולכן נפתחה שיחה חדשה. אפשר להמשיך לכתוב כאן.` | `restarted.line` |
| P5-04 | Restart row, line 2 (and the after-reload paragraph) | `העוזר לא יזכור את מה שנכתב עד כאן. מה שהכנתם — קבוצות, תבניות, רשימות — נשאר.` | `restarted.note` |
| P5-05 | Divider | `התחילה שיחה חדשה` | `restarted.divider` |
| P5-06 | Helper after another tab's turn ends | `העוזר סיים. ההודעה שכתבתם נשמרה ואפשר לשלוח אותה.` | `busy.done` |
| P5-07 | New conversation refused while a turn runs | `אי אפשר להתחיל שיחה חדשה בזמן שהעוזר עונה. אפשר לנסות שוב בעוד רגע.` | `busy.noNew` |
| P5-08 | Counter, one / two / many | `נותר תו אחד` / `נותרו שני תווים` / `נותרו {n} תווים` | `count.left.*` (the `many` form is quoted from doc 21 §4.3; `one`/`two` are new) |
| P5-09 | Over-limit count, one / two / many | `חרגתם בתו אחד` / `חרגתם בשני תווים` / `חרגתם ב-{k} תווים` | `count.over.*` |
| P5-10a | Outcome noun, drafts | `טיוטה אחת` / `שתי טיוטות` / `{n} טיוטות` | `outcome.draft.*` |
| P5-10b | Outcome noun, templates | `תבנית אחת` / `שתי תבניות` / `{n} תבניות` | `outcome.template.*` |
| P5-10c | Outcome noun, groups | `קבוצה אחת` / `שתי קבוצות` / `{n} קבוצות` | `outcome.group.*` |
| P5-10d | Outcome noun, imports | `ייבוא אחד שמחכה לבדיקה` / `שני ייבואים שמחכים לבדיקה` / `{n} ייבואים שמחכים לבדיקה` | `outcome.import.*` |
| P5-11 | Pill hidden status, panel closed | `יש תשובה חדשה מהעוזר.` | `pill.newReply` |
| P5-12 | `refused` | `העוזר לא יכול לענות על זה. אפשר לנסח אחרת, או להמשיך במסכים הרגילים.` | `err.refused` |
| P5-13 | **Retired** (QA 93 M-1): `context_too_long` shows the server's notice through §15.2 | - | - |
| P5-14 | Unanswered last message | `לא התקבלה תשובה להודעה הזו.` | `err.unanswered` |
| P5-15 | `429 rate_limited` (hourly) | `שלחתם הרבה הודעות בשעה האחרונה. אפשר לנסות שוב בעוד זמן מה, וכל המסכים הרגילים עובדים.` | `err.hourly` |
| P5-16 | POST failed (network / 5xx) | `ההודעה לא נשלחה. מה שכתבתם נשמר.` | `err.sendFailed` |
| P5-17 | Reverse switch button | `להמשיך עם העוזר` | `mode.toAssistant` |
| P5-18 | Mode sentence, manual | `אתם מגדירים ידנית.` | `mode.isManual` |
| P5-19 | Mode sentence, assistant | `אתם מגדירים עם העוזר.` | `mode.isAssistant` |
| P5-20 | PATCH failed | `לא הצלחנו לשמור את הבחירה. אפשר להמשיך, ואפשר לנסות שוב.` | `mode.saveFailed` |
| P5-21 | Toast after switching to the assistant | `עברתם להגדרה עם העוזר. כל מה שהכנתם נשמר.` | `mode.toast` |

**Quoted unchanged from existing sources (not new; listed so the register review sees the whole surface):** `העוזר חושב…`, `זה לוקח יותר מהרגיל…`, `עצירה`, `עוצרים…`, `שולחים…`, `עצרנו. {outcome}`, `העוזר לא הצליח לענות. {outcome}`, `נסו שוב`, `אפשר להמשיך במסכים הרגילים.`, the outcome lines and `נשלח מייל בדיקה אליכם.`, the five cap notes, `העוזר לא זמין כרגע`, `העוזר כבוי כרגע. כל מה שהכנתם נשמר.`, `העוזר עונה כרגע בחלון אחר. אפשר להמשיך כשהוא יסיים.`, `ההודעה ארוכה מדי. קצרו אותה או חלקו לשתיים.`, `עברתם להגדרה ידנית. כל מה שהכנתם נשמר.`, `התחלת שיחה חדשה`, `הגדרה ידנית`, `לצפייה בתוכניות`.

**Server-owned strings this UI displays (already tagged `[new copy]` in `fixedReplies.ts`; they belong to the same F-C review):** `PASTE_DIVERSION_REPLY`, `PHONE_OR_ID_DIVERSION_REPLY` (shown in assistant voice after the marker), `CONVERSATION_RESTARTED_REPLY` (= P5-03). Note for the review: `PHONE_OR_ID_DIVERSION_REPLY` says `הדיוורים נשלחים רק במייל` - confirm the register.

**Assumptions / not verified:** no render was produced; contrast values for the dashed border on `--bg-sunken` and the counter state are not measured (the §1.3 pairs reused are computed). I have not run the API: the code-to-state table is read from `errors.ts`, `loop.ts` and `service.ts`, so a code emitted elsewhere (the gateway) that I did not trace would fall to the generic Error row. The `sessionStorage` flag and the replace-then-prepend log rule (§15.2 step 4) are my design, not in doc 21, and need the product-designer's sign-off. `P5-12`-`P5-14` and `P5-15`-`P5-16` fill gaps that no earlier doc covered.
