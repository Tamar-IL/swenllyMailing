Browser click-through of the FT-2 import screens (Playwright/Chromium, deviceScaleFactor 1, he-IL, RTL), against the dev API with fake providers.
Desktop 1280x900; `09` is 390px. `16`/`17` ran against a server with IMPORT_COMMIT_ENABLED=false; `18`/`19` use batches whose status was set directly in the dev DB.
axe-core (injected, not a repo dependency): 0 serious or critical on every screen listed; the remaining findings are moderate and pre-existing (no h1 and an h4 on the Subscribers screen).
