# QA — customer-connected Google Drive tier (Step 4 proof gate)

**Target:** the opt-in "connect your own Google Drive" tier (`docs/design/17-drive-connection-architecture.md`,
`docs/design/18-drive-connection-ux.md`, `docs/design/13-orchestrator-decisions.md` Round 13 +
R13-1..5, `docs/32-api.md` §7a, `docs/30-runbook.md` §2a/§9/§12), driven through the product's
real public surfaces (a real HTTP session, the real gdrive OAuth client and adapter against
`test/helpers/fakeGoogleServer.ts`, the fake ESP's captured mail, the real dashboard API) rather
than through domain functions or SQL fixtures.

**Question:** does a customer who connects their own Drive get a usable, honest result — every
time, including when Google says no?

**Verdict: the gate FAILS.** One CRITICAL defect (QA3-02) breaks the tier's single founding
promise (FD-1: "graceful fallback... never a silent failure") for the one failure class the
architecture doc names explicitly and at length (§2.5, §3.4, §6.5: a full customer Drive). One
independently-confirmed High defect (QA3-01), not specific to this tier, undercounts the owner's
own "who received this file" count for the *majority* of files on the platform (every
attachment-lane delivery). Two further Medium findings and one test-infrastructure gap round out
the picture. The connect/callback/disconnect/tenant-isolation/cap-rotation surfaces the engineer
built and tested directly all held up under my own, independent, real-HTTP drive.

**Regression suite added:** 2 files, committed, RED against the merged tree (`dec3e7e`, "Merge
branch 'worktree-agent-a07142d73ba52966a' into claude/swenlly-system-1-build-p27xzp").
No product code changed.

| id | file (`apps/api/test/acceptance/`) | severity |
|---|---|---|
| QA3-01 | `QA3-01.file-ledger-attachment-undercount.test.ts` | High |
| QA3-02 | `QA3-02.drive-quota-silent-failure.test.ts` | **Critical** |

---

## 0. Method

Branch reset to `claude/swenlly-system-1-build-p27xzp` (tip: `dec3e7e`), `npm install`. Own
template `swenlly_tmpl_qa4` created per the instructions (roles + test-roles applied as
`postgres`, `scripts/migrate.ts` run — 50 migrations, ending at `0217_v_file_recipients_restore_all_lanes.sql`).

Two levels of "real":

1. **`scripts/boot-check-drive.ts`, as specified**, against a template-cloned, `scripts/seed-dev.ts`-seeded
   database (`swenlly_qa4_boot`), `PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/boot-check-drive.ts swenlly_qa4_boot`
   — a real `main.ts` subprocess, `NODE_ENV=test`/`ROLE=both`, real HTTP, a real session, the real
   OAuth flow against the fake Google server, a real 16 MB multipart upload, a real Mailgun-signed
   inbound request. **17/17 checks passed** — this establishes the baseline the engineer already
   proved and that I did not need to re-litigate.
2. **Beyond it**: `apps/api/test/helpers/driveApp.ts`'s `createDriveTestApp()` — the SAME real
   `gdrive` OAuth client and adapter substituted into a real `App` object, still driven only
   through `POST`/`GET` on the real routes, the real fastify HTTP layer, and the real fake Google
   HTTP server for every OAuth/Drive network call — extended with failure scenarios the existing
   `drive-connect.test.ts` does not exercise (`storageQuotaExceeded`, `shareCap`, `revokedGrant`
   isolated from the central account, `admin_policy_enforced`, `revokeFails` past exhaustion,
   pre-/post-connect `filesStillCentral`). Where the harness itself had a gap that would have hidden
   a real answer (§4 below), I patched around it rather than accepting a false negative.

Every scratch driver script used to find and confirm the findings below was run, its output
captured in this document, and then deleted — none were committed (the QA mandate is "do not fix
product code"; a throwaway prober is not product code, but it is not a permanent artifact either,
so it does not linger in the tree). The two acceptance tests committed are hand-written,
independent of those scratch scripts, and were run to confirm RED before committing.

---

## 1. Per-surface verdict

| # | Surface (brief item) | Verdict | Notes |
|---|---|---|---|
| 1 | Connect: happy path, `accountType` personal/Workspace, `access_denied`, `scope_refused` (partial grant), state replay/expiry/cross-tenant, CSRF | **PASS** | Proven by boot-check-drive.ts + the engineer's own `drive-connect.test.ts`, re-verified live. `supersetGrant` and the second-account swap dialog are UI/UX-doc items backed by DB-level logic I read but did not additionally drive (see §5 coverage gaps for what the fake genuinely cannot express: Workspace-admin block was drivable, `supersetGrant`'s "raise an anomaly" is an audit row, not a distinct UI state, and I did not find a dedicated test for it either — noted, not blocking). |
| 1b | Workspace-admin block (`admin_policy_enforced`) | **PASS**, but **UNTESTED by the regression suite** | `fakeGoogleServer.ts` has no scenario for this outcome at all (grep confirms). I drove it directly against the real callback route (a valid, unconsumed `state` + `error=admin_policy_enforced`, exactly the shape Google's own redirect would produce) and got the correct `303` to `/settings?drive=admin_blocked`. The domain logic (`driveConnect.ts`'s `ADMIN_BLOCKED_ERROR` branch) is correct; nothing in the committed suite would catch a regression here. Coverage gap, not a defect — see §5. |
| 2 | Deliver: >15 MB upload, request by a consented subscriber, grant through the customer account, `file_copies.storage_kind='customer_drive'`, badge data, `driveEverConnected` | **PASS** | Proven by boot-check-drive.ts. |
| 3 | Cap rotation (`shareCap(n)`): new copy re-uploaded, requesters keep working shares | **PASS** | Live: `shareCap(1)` on a two-requester sequence — `files.copy` called once (same-account rotation, which is legitimate; only a *cross-account* rotation must avoid `files.copy`, per R13-4), one fresh upload, **both** requesters received a working mail. |
| 4 | Revocation + fallback: `revokedGrant` → central, ledger `note: 'drive_fallback'`, Home feed `file.shared_fallback`, `integration.drive_unavailable` alert once/window, status shows reconnect-needed, digest fallback line; then outage/401 → `degraded`, not `revoked`; then reconnect → back to customer | **PARTIAL FAIL — see QA3-02 (Critical)** | The **detection-and-resolver** half that *is* wired (`invalid_grant` on refresh → `revoked`) works correctly and completely: isolated from the fake server's inability to fail two different refresh tokens independently (§4 below), I proved `resolvePrivateShareAccount`'s fallback lands the very next attempt on the central account, ledger note `drive_fallback`, Home feed `file.shared_fallback`, and the requester's mail all correct. **But the "outage/401 → `degraded`, not `revoked`" half — the case architecture spends the most words on (§6.5, the storage-quota-exhausted state) — never transitions the account at all, never alerts, and never falls back.** See QA3-02. Reconnect-then-back-to-customer: proven, once the (unrelated) revoked case is set up correctly — new deliveries after a fresh connect correctly resume on the new customer account. |
| 5 | Disconnect: immediate retirement, revoke reaches `/revoke`, existing shares untouched, `files_still_central`, `revokeFails(n)` → local destruction + alert | **PASS** | Live: `revokeFails: 999` (far past the job's default `max_attempts=6`) → job finishes `state: 'done'` (not `dead` — the handler deliberately absorbs the final failure), `storage_account_secrets` row count 0, and the operator alert mail `[Swenlly alert] integration.revoke_failed` fires. This is a well-built control and a useful contrast to QA3-02's missing one. `files_still_central`: correct by inspection of `countFilesStillCentral`'s SQL (counts active `file_copies` on a non-`customer_drive` account) — I could not drive a *positive* count live because of the harness gap in §4 (any central-account delivery in `createDriveTestApp()` throws before creating a `file_copies` row at all), so this is a code-read pass, not a live-transcript pass; flagged, not blocking. |
| 6 | Feature-off: `GOOGLE_CONNECT_ENABLED=false` → 404 on all four routes, Settings section absent not errored | **PASS** | API 404 proven by `drive-connect.test.ts` (re-run, green). Frontend: `Settings.tsx` renders `null` for the whole section when `drive.error?.isNotFound`, with an explicit comment that this must be silent, not an error card — read and confirmed correct. |
| 7 | Tenant isolation on the four routes + files-list flags | **PASS** | All four routes are `DASHBOARD_ROUTES` entries, which makes them automatic members of the AC-D2 cross-tenant sweep (`routes.manifest.ts`'s own stated purpose) — confirmed by reading the manifest, not just trusting the comment. `drive-connect.test.ts`'s own dedicated cross-tenant `state` test (tenant B presenting tenant A's state) re-run and green. |
| 8 | `readFileLedgerSummary` "same blind spot the view just had" | **FAIL — QA3-01 (High)** | See below. Not Drive-tier-specific, but explicitly asked for by this brief and directly relevant to the tier: a mixed broadcast (some recipients via attachment, some via the customer's Drive) would show only the Drive-lane recipients as "sent" in the header the owner actually reads. |
| 9 | Runbook §2a/§9/§12 as an operator | **MOSTLY PASS, one overstated claim** | §12's diagnostic SQL (against `storage_accounts`, `audit_log.detail->>'degradedFrom'`) runs against the real schema exactly as written — every column name I checked exists and returns the expected shape. The "force the daily check" `INSERT INTO jobs (kind, run_after) VALUES ('customer_credential_check', now())` step: the handler (`jobs/handlers/customerCredentialCheck.ts`) exists and is registered. §9's known-limits list is accurate and unchanged by this tier. §2a's own boot-check-drive.ts step is real and reproducible (§0 above) — **but see §5.1: the script's own claim to prove "a REAL gdrive copy" through delivery is overstated**, which matters because §2a points an operator at this script as evidence the tier's Drive plumbing works end-to-end. |

---

## 2. QA3-02 (Critical) — a full customer Drive silently strands the request, forever

**Where:** `adapters/gdrive/privateShare.ts`'s `fail()`, `db/repositories/storageAccounts.ts`'s
`markAccountDegraded`, `domain/alerts/alerts.ts`'s `AlertClass`, and the absence of any call site
tying them together on the delivery path (`domain/sharing/engine.ts` / `domain/files/deliver.ts`).

**Repro (live, `apps/api/test/acceptance/QA3-02.drive-quota-silent-failure.test.ts`, committed RED):**

1. Connect a customer Drive account (happy path).
2. Set the fake server's `storageQuotaExceeded` scenario (Google's real, documented reason string
   for "this Drive has no space left" — `research/05`, architecture §2.5's own table).
3. A consented subscriber requests a 20 MB file — the private-share lane, the customer's account.
4. Drain the worker through the `deliver_file` job's full retry budget (`maxAttempts: 12`,
   provider backoff 60s/attempt — architecture §4.2's own pacing mechanism, working exactly as
   designed for the wrong reason).

**Observed, every time:**

```
JOB:      { state: 'dead', attempts: 12 }
ACCOUNT:  { status: 'active', last_error_code: null }        <- never changes
MAIL to the requester: 0 messages, ever                       <- no file, no rejection
ALERTS:   0 audit_log rows with action='alert.raised'          <- not even the generic one
STATUS ENDPOINT (what Settings/Home poll): status: 'active'   <- looks perfectly healthy
FILE REQUEST: state stuck at 'pending_confirmation' forever    <- dashboard ledger renders this
                                                                   as "confirm_sent" (אישור נשלח) —
                                                                   a fact that never happened
```

**Root cause, traced precisely (three independent gaps, all required to fix this):**

1. `markAccountDegraded` (`db/repositories/storageAccounts.ts`) — the exact function architecture
   §2.5's "degrade, don't revoke" row is written for — has **zero callers** anywhere in
   `apps/api/src` outside its own definition (`grep -rn markAccountDegraded apps/api/src`). It is
   implemented and never wired — `CLAUDE.md` §3's own named failure mode.
2. `'integration.drive_unavailable'` (`domain/alerts/alerts.ts`'s `AlertClass` union) — architecture
   §3.4's mandated alert for exactly this fallback — is **never raised anywhere**
   (`grep -rn drive_unavailable apps/api/src` finds only the type declaration). Contrast:
   `integration.revoke_failed` (§1 item 5, above) is a real, working, alerting control built the
   same week for the neighbouring disconnect path — this is not a hard mechanism to build, it was
   simply not built for this path.
3. `fail()`'s error-classification regex, `/rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i`,
   matches Google's own `storageQuotaExceeded` reason string as a substring (`storage` + `Quota` +
   `Exceeded` contains `quotaExceeded`), so a full-Drive upload failure is classified as a
   retryable `RateLimitedError` — the SAME class as the share-*velocity* cap this tier already
   handles correctly by rotation — never as the permanent, capacity condition it actually is. This
   is why nothing downstream ever gets the chance to call (1) or raise (2): the error never even
   reaches a branch that would.

**Contrast, proven to isolate the finding precisely:** I separately confirmed (interactively,
scratch script, not committed) that once an account genuinely reaches `status='revoked'` —
the ONE detection path that *is* wired, `invalid_grant` on token refresh —
`resolvePrivateShareAccount`'s fallback logic is **completely correct**: the very next delivery
attempt lands on the central account, the audit `detail.degradedFrom` and the ledger's
`note: 'drive_fallback'` are set, the Home feed emits `file.shared_fallback`, and the requester
receives their file. **The resolver is not the bug.** The bug is that nothing except
`invalid_grant`-on-refresh ever tells the resolver an account has gone bad — and Google's own most
architecture-discussed customer-Drive failure mode, a full Drive, is exactly the case that never
does.

**Impact:** this is FD-1's founding constraint — "graceful fallback... never a silent failure" —
failing for precisely the scenario the architecture document devotes the most words to (§2.5's
table, §3.4's four-step fallback, §6.5's dedicated UX copy "הקובץ הועלה לדרייב של Swenlly
במקום... הנמענים לא מרגישים בכלום"). None of that copy, none of that fallback, and none of that
alerting ever executes. A real customer whose personal Drive fills up (not a hypothetical — it is
the literal, named failure mode of a consumer-grade account, more likely for exactly the
`personal`-account population F7's founder decision explicitly chose to allow) will have every
subsequent file request to every subscriber die silently, with their own dashboard reporting a
healthy connection the entire time. **This is a launch blocker for the tier, not a polish item.**

**Fix shape (not applied, per QA's mandate):** map `storageQuotaExceeded` (and, more generally,
`AuthError`-class Drive 401/403s that are not `invalid_grant`) to a distinct, non-retryable-forever
outcome in the sharing engine's catch block, call `markAccountDegraded` with the real error code,
raise `integration.drive_unavailable` through the existing `raiseOperatorAlert` chokepoint (already
proven, by `integration.revoke_failed`, to work), and let the existing (proven-correct)
`resolvePrivateShareAccount` fallback take it from there on the retry. The risk is entirely in
getting the `fail()` regex to stop conflating "too many shares of one file" (rotate) with "no
space left at all" (degrade+fallback) — architecture's own Concern 4 names this exact confusion as
the one to protect through implementation, and it was not protected.

---

## 3. QA3-01 (High) — the "who received this file" header undercounts every attachment-lane delivery

**Where:** `domain/dashboard/files.ts`'s `readFileLedgerSummary` and the `FILE_COLUMNS`
`recipient_count` subquery (shared by `listFiles`/`readFileDetail`).

**Repro (live, `apps/api/test/acceptance/QA3-01.file-ledger-attachment-undercount.test.ts`,
committed RED, no Drive connection involved):**

1. Upload a 1 MB file (well under the default 15 MB attachment threshold).
2. A consented subscriber requests it — delivered as a real attachment (`sent_attachment`).
3. Read `GET /api/files/:id/recipients`, `GET /api/files`, `GET /api/file-log`.

**Observed:**

```
row-level ledger:  decision='sent_attachment'   <- the delivery genuinely succeeded
summary.recipients:            0                <- should be 1
Files-list recipientCount:     0                <- should be 1
global file-log summary.recipients: 0           <- should be 1
```

**Root cause:** both queries count `DISTINCT recipient_email FROM file_shares` — a table written
*exclusively* by `db/repositories/sharing.ts`'s `claimShare`, called only from
`domain/sharing/engine.ts` (the private-share/Drive lane). The attachment lane — the default lane
for every file at or under `ATTACHMENT_MAX_BYTES`, i.e. most files a real tenant ever sends —
never writes a `file_shares` row, so it is invisible to these two queries no matter how many times
it succeeds.

**This is a known bug class in this exact codebase, re-introduced in a different place.**
Migration `0215_v_file_recipients_storage_kind.sql` rebuilt the `v_file_recipients` VIEW `FROM
file_shares`, silently reverting migration `0020`'s original fix for the identical symptom;
`0217_v_file_recipients_restore_all_lanes.sql`'s own header names the regression explicitly and
re-drives the view from `file_requests` (every lane produces one). **But `v_file_recipients` is
not queried by any route in this codebase** (`grep -rn v_file_recipients apps/api/src` finds only
a comment in `deliver.ts`) — it is itself "implemented, not wired" — while the two functions that
actually *do* serve `GET /api/files*` were never touched by either migration and still carry the
original, pre-`0020` bug today.

**Impact:** every tenant's Files screen and every file's ledger header understate "who received
this" for the majority of their files (anything small enough to attach). For the Drive tier
specifically: a broadcast whose recipients are served by a mix of attachment and
Drive/drive-fallback deliveries would show only the Drive-lane count as "sent" — an owner reading
"נשלח ל-3 אנשים" when 11 people actually received the file is exactly the kind of dashboard
dishonesty AC-D1's own legibility promise and `CLAUDE.md`'s "say what you did and didn't do" rule
exist to prevent, just moved from the sender to the product itself.

**Fix shape:** point both queries at `file_requests` (state `'granted'`) the same way `0217`
already fixed `v_file_recipients` and the way `readFileLedger` (the row-level query, which is
correct) already does it — or, more simply, have both query the view that was already fixed for
exactly this purpose and is currently dead code.

---

## 4. Coverage gap in the test infrastructure itself — the central-fallback lane has never been driven against the real adapter

`apps/api/test/helpers/driveApp.ts`'s `createDriveTestApp()` always constructs
`createDriveTokenProvider({ ..., central: null })` — its own doc comment for that parameter reads
"unset means 'no central Google account configured', which is a legitimate all-fake/all-test
topology." That is true for tests that only exercise the customer-account happy/error paths, but
it means **no acceptance test built on this harness — including the engineer's own
`drive-connect.test.ts`'s A5 test — can ever exercise a *successful* delivery through the central
account with the real gdrive adapter.** Any such attempt throws `AuthError: no central Google
account is configured` before it reaches the network at all. I confirmed this directly: my first
attempt at driving QA3-02's contrast case (revoke, then fall back) failed with exactly that error,
and only succeeded once I hand-built a parallel harness that seeds a real central refresh token
via `fakeGoogleServer.ts`'s own `seedAccount()` and passes it through `central`. That patched
harness is what produced the "resolver is correct" contrast finding in §2 above — it is not
committed (it duplicates `driveApp.ts` to change one constructor argument, which is a fix to
*test* code, and per this gate's own mandate I have not touched product or shared test-helper
code) but the finding is real: **the tier's single most safety-critical mechanism, the fallback to
the central account, has no committed regression coverage against the real adapter at all.**
Recommend `driveApp.ts` grow a `central?: { refreshToken: string }` passthrough (seeded via
`server.seedAccount(...)` in the tests that need it) so this stops being untestable.

**A second, related finding while establishing this:** `scripts/boot-check-drive.ts`'s own log
line, captured verbatim from a real run —

```
{"providers":{"inbound":"fake","outbound":"fake","privateShare":"fake","publicLink":"fake","blob":"memory","scenario":null}, ...}
```

— shows `privateShare:"fake"`. The script's header comment and inline comments repeatedly claim
to prove "the worker's own tick grants a REAL gdrive copy through the connected account" and cite
`fc.provider = 'gdrive'` in the database as evidence; but `provider='gdrive'` is a label the FAKE
in-memory private-share port also writes for its own bookkeeping, with **zero** HTTP calls to
`fakeGoogleServer.ts`'s Drive v3 endpoints (upload/copy/permissions) — only the OAuth
connect/callback/revoke calls, which run through a separate client, are real. This does not
invalidate anything boot-check-drive.ts actually asserts (every assertion it makes is true), but
the specific claim that this proves a *real* Drive HTTP round-trip for delivery is overstated, and
`docs/30-runbook.md` §2a currently points an operator at this script as exactly that evidence.
Recommend either setting `PROVIDER_PRIVATE_SHARE=gdrive` in the script's env (with a seeded
central credential, since delivery for a brand-new tenant before connecting would otherwise need
one too) or correcting the header comment to state plainly which parts are real and which are the
in-memory fake.

---

## 5. Smaller findings, not blocking

- **Frontend: the Home page's dead-connection banner never fires for `status='degraded'`**
  (`apps/web/src/pages/Home.tsx`'s `driveNeedsReconnect`, checked only against `'revoked'` and
  `'retired'` — the latter is provably unreachable, since `connected` is defined `false` whenever
  `status==='retired'`). Even once QA3-02's backend gap is fixed and an account is correctly
  marked `degraded`, the Home action-strip card architecture §6.5 explicitly calls "persistent...
  until Drive quota-checking reports space again" still would not render — only Settings' generic
  "connected" pill would show (`Settings.tsx` correctly treats `degraded` as still-connected, which
  is right for the pill, but nothing anywhere renders `lastErrorCode`, so the *specific* "your
  Drive is full" copy UX §6.5 wrote never appears in the product either). Worth fixing alongside
  QA3-02 since it is the other half of the same promise; not filed as its own red test because it
  is frontend-only and this gate's harness does not render React.
- **`fakeGoogleServer.ts` has no scenario for `admin_policy_enforced`** (Workspace-admin block).
  The domain logic is correct (§1 item 1b), but nothing in the committed suite exercises it through
  the fake the way architecture §6.2 says every other outcome should be. A one-line addition
  (`adminBlocked?: boolean` on `GoogleScenario`, mirroring `accessDenied`) would close this.
- **`supersetGrant`** — the "accept the Drive part, record it, raise an anomaly" branch
  (architecture §1.6) — I read the code and it looks correct (records `granted_scopes`, no
  connection is refused), but found no dedicated test for it in the committed suite and did not
  add one given time; noted as a gap rather than driven live.

---

## 6. What I verified but explicitly did not re-litigate

Per architecture §6.3, nothing below can be proven without a live Google account and I have not
claimed otherwise: the real consent screen's rendering/scopes, publishing-status behaviour
(7-day Testing token expiry), whether granular consent really lets a user untick `drive.file`,
whether `files.copy` of a `drive.file`-created object stays in-scope on a real *customer*
account, the real share-velocity threshold, visitor sharing (no-Google-account recipients) on a
real personal account, real `storageQuotaExceeded` shape, and real revoke-at-`myaccount.google.com`
behaviour. `docs/30-runbook.md` §2a's G1–G6 checklist correctly gates these as go-live
prerequisites, not test-suite claims.

---

## 7. Verdict against the brief's items

| Item | Verdict |
|---|---|
| 1 Connect + failure states | PASS (Workspace-admin-block domain logic correct but untested by the suite — see §1, §5) |
| 2 Deliver | PASS |
| 3 Cap rotation | PASS |
| 4 Revocation + fallback | **FAIL — QA3-02 (Critical)** for the degraded/quota case; the wired (revoked) case PASSES |
| 5 Disconnect | PASS (files_still_central verified by code read only, not live — see §1 note) |
| 6 Feature-off | PASS |
| 7 Tenant isolation | PASS |
| 8 Ledger summary lesson-class check | **FAIL — QA3-01 (High)**, filed with a red test |
| 9 Runbook as an operator | PASS, with one overstated claim in the artifact it points to (§4) |

**Gate: FAIL.** QA3-02 is a launch blocker for this tier specifically — it breaks the one promise
the founder, the architect, and the designer all independently anchored the entire feature's trust
argument on. QA3-01 is not new to this tier but is squarely what item 8 of this gate asked me to
find, and it is real, live, and undercuts the same "who received this file" honesty the Drive
tier's own audit-trail design leans on. Recommend both be fixed and re-gated before this tier goes
live; everything else the engineer built for the connect/callback/disconnect/isolation surfaces
held up under independent, real-HTTP verification and does not need rework.
