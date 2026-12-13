Browser click-through of the FT-2 import screens (Playwright/Chromium, deviceScaleFactor 1, he-IL, RTL), against the dev API with fake providers.
Desktop 1280x900; `09` is 390px. `16`/`17` ran against a server with IMPORT_COMMIT_ENABLED=false; `18`/`19` use batches whose status was set directly in the dev DB.
axe-core (injected, not a repo dependency): 0 serious or critical on every screen listed; the remaining findings are moderate and pre-existing (no h1 and an h4 on the Subscribers screen).

## Task 3 refresh (backend 975a296 / 6d7fd99)
- 01: Subscribers with the open-import banner (continue / delete).
- 03: mapping with sample column, filename/sheet note, encoding select.
- 04: review with groups panel and exclude buttons; 05: after excluding a row; 06: "all" chip with duplicate-of-row text.
- axe (mapping, review, Subscribers): no violations; Subscribers now has an h1 and no h4.

## Fix round (docs 69/70)
- 69-sample-refreshed-after-encoding-override-390: replaces the failing shot; after choosing Windows the sample shows the new decoding (verified both directions against a real API).
- 05: excluding one address also marks its other row (file rows 2 and 5) excluded; row numbers are the file's own (blank line counted).
- 20: refused manual add at 390px ("לא נוסף ..." with the reason, stays on the confirm step; refusal simulated at the HTTP layer).
- 21: group tick, 44px row, at 390px.
- Also fixed: the phone tab bar covered the whole screen (fixed with both top and bottom 0).

## Critic 71 fix round
- 20 (390px, replaced) and 22 (desktop): manual add with IMPORT_COMMIT_ENABLED=false. The dialog opens on "הכתובת לא נוספה" and what unblocks it; no address field, no tick, no save button, no request to /api/subscribers/manual (checked in the browser). Own throwaway database, dropped afterwards.
- Pre-existing, not from this change: the Subscribers page itself is 429px wide at 390px (scrollWidth 429) before the dialog opens; the dialog fits (16..374).
