# 86 - QA, FT-2 Phase 5: axe, RTL, mobile, keyboard/focus, reflow

**Author:** qa-engineer · **Date:** 2026-12-19 · **Build:** `claude/affectionate-wright-rnfmop` at `c05e4cc`
**Scope:** the assistant UX (pill, panel, mobile sheet, `/start`, cards, mode switch, Settings section). The design review is blocked on F-C and is not covered; visual mismatches seen are listed in section 6.

## Verdict

| Area | Verdict | Why |
|---|---|---|
| axe WCAG 2.2 AA (all states, light and dark) | **FAIL (1 rule)** | one rule fails in the full run (5 hits in 182 runs): `color-contrast` on the enabled primary button in dark mode while hovered (4.39:1). It is a Phase 1 token, not Phase 5 code, but Send hits it. Everything else is clean. |
| RTL | **PASS with 2 minors** | `dir=rtl`, pill and panel at inline-end (physical left), owner bubble at inline-start, no physical CSS in `assistant.css`. A Hebrew file name renders garbled (R2); addresses in assistant text are not isolated (R1). |
| Mobile (390 iPhone 13) | **PASS** | Sheet is modal, siblings `inert`, 36 Tab/Shift+Tab presses never leave the sheet, Esc closes and returns focus to the pill. |
| Mobile (360 and 320 wide) | **FAIL (blocker)** | Every page scrolls horizontally (+29px at 360, +69px at 320). The pill sits partly or wholly outside the viewport (L -12 at 360, L -52 at 320; not clickable by a real pointer at 320) and the sheet is clipped on both sides. Root cause is the app header, not Phase 5 code. |
| Keyboard / focus | **FAIL (2 defects)** | Focus is dropped to `BODY` after sending with the keyboard (K1) and after the new-conversation confirm closes (K2). The rest passes. |
| Reflow (320 CSS px, 200% zoom) | **FAIL at 320, PASS at 640x400 (200% zoom of 1280)** | Same root cause as the 360 failure. |

Reduced motion: PASS. Live regions: PASS (nothing assertive or `role=alert` anywhere, one polite `role=log`).

## How it was run

182 state runs (state x profile x theme) plus 12 behaviour runs, real Chromium, real web app and real API on a throwaway database (dropped), the assistant endpoints scripted by an in-page mock (no model call). Profiles: desktop 1280x800, iPhone 13, 360x740, 320x568 and 640x400@2x (= 200% zoom). Light and dark via `prefers-color-scheme`. axe tags: wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa. Full-run summary: `docs/review/screens-ft2-phase5/summary-full-run.txt` (a harness run writes `results.json` and `summary.txt` there); screenshots in the same folder (dsf 1; `@2x` for four key states).

States covered: `/start` first login and with a conversation; Home in assistant and manual mode; mode switch click and failed PATCH; `הגדרה ידנית` click; pill closed and with the `1 מחכה` badge; panel empty; every card kind (also scrolled); withheld markers 0/1/2/12; diverted send live; running adopted turn and `עצירה`; fresh thinking row; restart warning and after reload; 409 adoption; counter near/over (1799, 1850, 2000, 2001, emoji at the boundary, 5000 paste); server 400; 429 with and without retry time; `deadline`, `refused`, `context_too_long`, `result_rejected`, provider down (sticky), cap upgrade, `owner_off` (turn, and POST 403/503); unanswered row; send failure; privacy note; kebab menu; new-conversation confirm and its 409; resume without duplicate cards; poll offline backoff; poll 404; Settings section, turn-off, clear confirm; assistant unavailable (config false, 503, owner off, `/start` redirect, conversation 503).

## Defects

### Blocker

**M1 - At 360 and 320 CSS px the page overflows horizontally and the assistant is cut off or unreachable.**
Repro: 360x740 (or 320x568), signed in, any page (`/`, `/settings`, `/subscribers`; reproduced with the assistant switched off, so it is not a Phase 5 layout). `documentElement.scrollWidth - clientWidth` = 29 (360) / 69 (320). Pill rect L -12 R 152 (360), L -52 R 112 (320); at 320 Playwright cannot click it. Opening the sheet at 360 shows it 389 px wide, clipped on both edges (header title and Send button cut, see `panel-empty__w360-light.png`).
Expected: no horizontal scroll at 320 (WCAG 1.4.10); pill and sheet fully inside the viewport.
Likely cause: `.app-header__account` is `display:flex` with no wrap and three controls (`הגדרה ידנית`, theme select, `יציאה`) plus the brand and the address block (`apps/web/src/styles/app.css:33-43`, markup `apps/web/src/app/Shell.tsx:67-92`). The header predates Phase 5 (Phase 3 put `הגדרה ידנית` there), but the gate must pass at 320 and the fixed pill/sheet inherit the widened layout viewport.
Severity: blocker for the mobile and reflow gate. Fix belongs to the header, then re-run this harness.

### Major

**K1 - Focus is lost after sending with the keyboard.** Repro: open panel, type, Tab to `שליחה`, Enter. Actual: `document.activeElement` = `BODY` (the button becomes `disabled` while sending/turn runs). Expected (doc 23 §15.7 "Send: stays in textarea"). Likely cause: `disabled={!canSend}` on the submit button, `apps/web/src/components/assistant.tsx:285` with `canSend` at line 248; call `focusInput()` after a send started from the button. Also seen with a mouse click (`panel-diverted-live`). Enter inside the textarea is fine.

**A1 - Dark theme: primary button on hover fails contrast, 4.39:1 (needs 4.5).** Repro: dark scheme, enabled `שליחה` just clicked or hovered (axe rule `color-contrast`, node `button[type="submit"].btn--primary`, white on `#3A7CBB`). Hit in `panel-409-adopt`, `panel-counter-near`, `panel-rate-limited-retry-time`, dark, desktop and iPhone. Cause: `--c-accent-hover:#3A7CBB` (`apps/web/src/styles/tokens.css:106` and `:132`) is lighter than `--c-accent:#2A6BA8`. This affects every primary button in dark. Suggested fix: `#3475B3` gives 4.84:1 with white (computed here; `#3777B5` = 4.70). Not a Phase 5 token, but the gate bar is zero violations.

### Minor

**K2 - Focus is dropped to `BODY` when the new-conversation confirm closes** (Esc or Cancel) - the opener (kebab menu item) is already unmounted, so `Modal`'s focus return (`primitives.tsx:307`) has nothing to focus. Expected: focus to the kebab or the textarea. Cause: `assistant.tsx:435` (`setConfirm(false)` only).

**R1 - An address inside an assistant paragraph is not bidi-isolated.** `Paragraphs` renders plain `<p>` (`assistant.tsx:58-61`); doc 21 §12 says every address and file name is `<bdi>`. In a Hebrew sentence an address followed or preceded by punctuation can reorder. Fix: isolate address-like tokens in `<bdi>`.

**R2 - A Hebrew file name with a Latin extension renders garbled.** `רשימת לקוחות 2026.xlsx` shows as `xlsx.2026 רשימת לקוחות` in the import card (`assistantCards.tsx:158`, `<bdi dir="auto">`; see `panel-withheld-all__iphone-dark@2x.png`). The dot and extension detach from the name. Fix: wrap the extension in its own `<bdi dir="ltr">` or add an LRM before it.

**T1 - Targets below the 44px spec (§8.3), all above the 24px WCAG minimum:** panel `סגירה` 80x40 (`btn--md`), confirm buttons `ביטול`/`התחלה מחדש`/`מחיקה` 40 tall, `/start` `יציאה` 78x40, the add-recipients tabs 41 tall, desktop `להמשיך עם העוזר` 32 tall (spec only requires 44 on touch; mobile is 44). The Settings radio inputs are 13x13 but sit inside a 44px label, which is accepted. WCAG 2.5.8: PASS (axe `target-size` clean).

**S1 - The assistant skip link points at `#assistant-panel`, which does not exist until the panel opens** (best-practice rule `skip-link`; works via the click handler, but a no-JS or middle-click follow goes nowhere). `assistant.tsx:321-327`. Advisory.

Other best-practice advisories (outside the bar): `heading-order` on Home and `/start` (h1 to h3), `region` on the Home page.

## Verified, passing

- **Landing and modes.** First login goes to `/start`; no pill there; exactly one `h1`; one `main`, `header`, `aside`; Swenlly in `lang="en"`. Assistant unavailable (off, 503, owner off): no pill, no skip link, `/start` redirects to `/`. Mode sentence `אתם מגדירים עם העוזר.` / `אתם מגדירים ידנית.`; `להמשיך עם העוזר` only in manual mode; `הגדרה ידנית` visible and enabled everywhere checked; PATCH fired both ways; a failed PATCH still opens the panel and focuses the textarea; toasts shown.
- **Pill and panel.** Focus lands in the textarea on open; Esc closes and returns focus to the pill (also with a turn running); with the menu open the first Esc closes only the menu; skip link is the 2nd tab stop and opens the panel; badge `1 מחכה` plus hidden `יש תשובה חדשה מהעוזר.`.
- **Withheld marker.** 1 -> `שורה אחת לא נשמרה.`, 2 -> `שתי שורות לא נשמרו.`, 12 -> `12 שורות לא נשמרו.`, 0 -> no count line; dashed border and surface; never `role=alert`. Live diverted send: textarea cleared, no thinking row, no text or address left in sessionStorage/localStorage, card rendered before the fixed reply.
- **Turn states.** Adopted turn shows `עצירה` at once, Send disabled, helper sentence, `עוצרים…` replaces the button, focus moves to the textarea. 409: text byte-identical during and after, no auto-resend, `העוזר סיים…` helper after. Restart: old log and cards intact, error row, divider, no retry; after reload the divider paragraph replaces the empty state and the flag is cleared by the next send. Counter exact at 1799/1850/2000/2001, code points not UTF-16, no `maxlength`, 5000 paste kept, Over state disables Send, forced 400 restores the draft. Error rows for deadline, refused, long, rejected; sticky provider-down note after two failures; cap note; owner-off footer and pill unmount after close; unanswered row; send failure restores the draft; resume does not duplicate a card; polling survives two dropped requests; a 404 poll stops quietly.
- **RTL geometry.** Pill x=24 (left edge, inline-end), panel 400 wide on the same edge, owner bubble on the right, Send left of the textarea, textarea `dir=auto`, panel `dir=rtl`, `assistant.css` has no `left/right/margin-left/...` and no `translateX`.
- **Keyboard (desktop).** Panel is non-modal: Tab runs panel then pill then page; Shift+Tab walks close, menu, privacy; Enter sends and Shift+Enter is a newline; on mobile Enter is a newline. The confirm modal traps focus.
- **Mobile sheet (390).** `role=dialog aria-modal`, named, all siblings `inert`, trap holds over 36 presses, `inert` removed after close.
- **Live regions.** No `aria-live=assertive`, `role=alert` or `alertdialog` in any state; one `role=log` polite; counter is not live.
- **Reduced motion.** Panel animation off, the animated dots are `display:none`, no transitions over 10ms in the panel.

## Not verified

Screen reader behaviour (NVDA, VoiceOver, Hebrew voices); real iOS Safari and Android Chrome (only Chromium emulation, so the 360 viewport behaviour in M1 could differ on a device that does not widen the layout viewport; the horizontal overflow itself is real); real pointer and touch hover states beyond axe's sample; `prefers-contrast` and forced colours; the 15 s slow state timed naturally (reached via an adopted turn); the offline bar copy (only the recovery); the Upload/Paste tabs of the add card beyond axe; axe `color-contrast` "incomplete" items (49 scenarios, mostly text over gradients or overlapping nodes; need a manual pass); backend order of the card and reply in a diverted exchange (mock follows the stored X1 order); anything needing F-C copy review.

## 6. Visual-spec mismatches seen (not a design review)

- Panel and pill match §2/§4 geometry (400 wide, 24 inset). Pill overlaps page content by design.
- Primary `שליחה` is 40px tall on desktop vs 44 in spec (T1).
- At 360 the sheet is wider than the screen (M1), so its header and Send are clipped.
- File name bidi (R2).

## Harness

`apps/web/test/e2e/ft2-phase5.e2e.mjs`, not in `npm run test:web`. Header comment has the full steps. Short form (repo root): create and migrate a throwaway DB (`tsx scripts/migrate.ts --database <db>`, `PGHOST=/tmp/pgsock PGPORT=55432 tsx scripts/seed-dev.ts --database <db>`), start the API with `ASSISTANT_ENABLED=true PROVIDER_LLM=fake` and the `DATABASE_*_URL` values for that DB, start `npm run web:dev`, then `npx tsx apps/web/test/e2e/ft2-phase5.e2e.mjs` (about 3 minutes). Filters: `QA_ONLY='regex'`, `QA_NO_SHOTS=1`, `QA_OUT=dir`. It added `axe-core` as a devDependency (`package.json`, `package-lock.json`). Servers started were stopped by PID and the database dropped.
