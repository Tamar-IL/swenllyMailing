# 87 - QA, FT-2 Phase 5 recheck (after `f212b45`)

**Author:** qa-engineer · **Date:** 2026-12-19 · **Build:** `f212b45` (fixes for report 86) · **Harness:** `apps/web/test/e2e/ft2-phase5.e2e.mjs`, full run of 185 runs (state x desktop, iPhone 13, 360, 320, 200% zoom x light, dark) plus 12 behaviour runs, throwaway DB (dropped), servers stopped. Full-run output: `docs/review/screens-ft2-phase5/summary-recheck-run.txt`.

## Overall gate verdict: PASS at 360 and above; one residual FAIL at exactly 320 CSS px on Home

axe (WCAG 2.2 AA): **0 violations in all 185 runs**, light and dark (was 5 hits). Keyboard/focus, RTL, reduced motion and live regions: PASS. Mobile 390 and 360: PASS (no horizontal scroll, sheet and pill inside the viewport). 320: Home still scrolls 21px sideways (R-N1 below), so WCAG 1.4.10 at 320 is not yet met; every other page and all panel states at 320 are clean apart from that Home effect.

## Per-defect verdict

| Id | Verdict | Evidence |
|---|---|---|
| M1 header overflow (blocker) | **Closed at 360 and 640x400; partly closed at 320** | 360: no horizontal scroll anywhere, pill and sheet inside the viewport (`panel-empty__w360-*.png`, `panel-all-cards__w360-light.png`). 320: pill now clickable by a real pointer; overflow fell from +69 to +21px and only on Home, with the assistant off too. Cause (not the header any more): the fixed bottom nav is 341px wide (`NAV.app-sidebar`/`UL.app-nav`) and `.home-columns` / the feed list are 325px. The pill is then 5px clipped on its left edge (L -5). See R-N1. |
| K1 focus lost after keyboard send (major) | **Closed** | `kbd-send-focus-retention`: Tab to `שליחה`, Enter, focus is in the textarea. |
| A1 dark hover contrast (major) | **Closed** | `--c-accent-hover:#3475B3`; axe `color-contrast` 0 hits in every dark run (was 5). |
| K2 focus after confirm closes (minor) | **Closed** | `kbd-confirm-modal-focus-return`: focus is no longer `BODY` after Esc. |
| R1 address isolation in assistant text (minor) | **Closed** | `panel-all-cards`: address in an assistant paragraph is inside `<bdi>`, all 10 runs. |
| R2 Hebrew file name with Latin extension (minor) | **Closed** | DOM: `<bdi dir=auto>רשימת לקוחות 2026</bdi><bdi dir=ltr>.xlsx</bdi>`; extension sits at the trailing (left) edge, reads `רשימת לקוחות 2026.xlsx` (`recheck-filename-bidi.png`). The harness selector was updated to `.fname bdi` for the new markup. |
| T1 targets below 44 (minor) | **Mostly closed** | Panel header, composer, confirm dialog, `/start` `יציאה` and the card tabs are now 44. Left below 44: the privacy note's `סגירה` button (67x32, `.btn--sm` in `PrivacyNote`, `assistant.tsx`) and desktop `להמשיך עם העוזר` (146x32). The latter is acceptable: doc 23 §15.6 asks for 44 only on touch, and iPhone and 360 runs measure 44. The privacy `סגירה` is a residual minor (all of it passes the 24px WCAG minimum). |
| S1 skip link target (advisory) | **Closed** | `skip-link` best-practice advisory no longer appears on Home or panel states. It still appears in the two modal-open states (`panel-new-conversation-confirm`, `settings-clear-confirm`), where the Shell is behind the modal; not in the bar. |

## New or residual findings

- **R-N1 (major, pre-existing Home layout, found by the 320 pass):** at 320x568, `/` scrolls +21px. Repro: 320 wide, signed in, open Home. Elements wider than the viewport: `nav.app-sidebar` / `ul.app-nav` 341px (six items do not shrink), `.home-columns`, `.section`, `.feed`, `.feed-row` and `aside.home-rail` 325px. `/settings`, `/subscribers`, `/broadcasts`, `/subscribers/groups` are clean at 320. Suggested: let `.app-nav__item` shrink (`min-inline-size:0`, smaller padding/label) and give `.home-columns > *` `min-inline-size:0`. Not Phase 5 code, but it is the last thing between this gate and a clean 320.
- **T1b (minor):** privacy-note `סגירה` is 32px tall (see T1).
- **Regression watch:** desktop header (1280) is still one row with the address block on two lines, no wrap of the account controls (`home-assistant-mode__desktop-light.png`); `/start` bar, sheet content, cards and Send at 360 and 390 show no clipping; the 200% zoom (640x400) runs have no horizontal scroll. No new axe, console or page errors in any run.

## Not verified

Same as report 86: screen readers, real iOS/Android devices, the 49 axe "incomplete" contrast items (manual pass), offline-bar copy. The mock follows the stored order for diverted exchanges.

## Artifacts

Replaced screenshots (only the changed states): `panel-empty__w360-light/dark`, `home-assistant-mode__w360-light`, `panel-all-cards__w360-light`, `panel-all-cards__iphone-light@2x`, `home-assistant-mode__desktop-light`; added `recheck-filename-bidi.png`. Rerun steps are in the harness header and report 86.

---

## Recheck 2 (after `dd8148b`: R-N1 and T1b)

Full harness, 185 runs (all states x desktop, iPhone 13, 360, 320, 200% zoom x light, dark) plus the behaviour runs, `QA_NO_SHOTS=1`, throwaway DB (dropped), servers stopped. Output: `docs/review/screens-ft2-phase5/summary-recheck2-run.txt`. Shot only the changed states: `home-assistant-mode__w320-light/dark`, `panel-privacy-open__w320-light`, `recheck2-bottom-nav-320.png`.

Result: **axe 0 violations, 0 failed checks, 0 horizontal scroll and 0 off-screen elements in every run, including all 320 runs.** The only target under 44 px left is desktop `להמשיך עם העוזר` (32, touch-only rule in doc 23 §15.6; 44 on iPhone and 360). Privacy-note `סגירה` now 44 (T1b closed).

| Defect | Verdict |
|---|---|
| R-N1 Home overflow at 320 | **Closed.** No scroll on Home or any panel state at 320; pill fully inside the viewport and clickable. |
| T1b privacy `סגירה` | **Closed.** No sub-44 target left except the accepted desktop one above. |

Bottom nav at 320 (`recheck2-bottom-nav-320.png`, DOM measured at 320 and 360): all six labels are fully readable, none clipped or overlapping; items are 52px wide with 11px labels. `יומן נכנס` wraps to two lines at 320, so that item is taller than its neighbours but stays inside the bar.

Observations, not defects against the bar: at 320 the Home header is tall (about 400 px of the 568 px viewport): the address `cust-shop+subscribe@mg.swenlly.test` breaks mid-token over four lines (`overflow-wrap:anywhere`) with the copy button orphaned below it, and the account controls stack. It is usable and passes reflow, but a designer may want a calmer 320 header (minor, pre-existing layout).

### Final gate verdict

| Area | Verdict |
|---|---|
| axe WCAG 2.2 AA | **PASS** (0 violations, 185 runs, light and dark) |
| RTL | **PASS** (geometry, no physical CSS, address and file-name isolation) |
| Mobile (390, 360, 320) | **PASS** |
| Keyboard / focus | **PASS** (send, confirm close, sheet trap, Esc, skip link) |
| Reflow (320 CSS px, 200% zoom) | **PASS** |

Remaining non-blocking items: the tall 320 header (above), desktop `להמשיך עם העוזר` at 32 px (accepted), best-practice advisories (`heading-order`, `region`, skip link while a modal is open), the 49 axe "incomplete" contrast items needing a manual pass, and everything in "Not verified" (screen readers, real devices). The design review stays blocked on the F-C copy review.
