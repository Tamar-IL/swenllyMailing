# Build Progress — Swenlly System 1

Append-only build log (3 lines per chunk), per `docs/05-kickoff-brief.md` §How to work.

---

## 2026-09-07 — Orchestrator: intake of a completed Discovery
Read `CLAUDE.md` → `docs/00-README.md` → `docs/05-kickoff-brief.md` → `docs/01-prd-email-marketing.md`
→ `docs/research/03,04,05,06,07` + `docs/lessons.md`. Skipped protocol Steps 0–1 as instructed.
Opened at the **Design gate** (Step 2) with software-architect + product-designer in parallel.

## 2026-09-07 — Orchestrator: build-environment facts (verified, not assumed)
Node 22.22 / npm 10.9 (registry reachable), Python 3.11, Go 1.24, PostgreSQL 16 **server** binaries
present — a real local cluster starts and accepts queries. **No docker daemon.** No real Mailgun /
Brevo / Google / Zoho credentials, so provider adapters must be port/adapter with runnable fakes.

## 2026-09-07 — Advisor: memo on the five hard-to-reverse calls
`docs/design/12-advisor-memo.md`. Two findings change the build, not just the docs: a Google
**service account cannot own Drive storage** (since 2023-06-01), and safety from CASA comes from
the **`drive.file` scope**, not from owning the account. Five lessons appended to `docs/lessons.md`.

## 2026-09-07 — Design gate passed (architecture + UX)
`10-architecture.md` (TS/Fastify/Postgres-16-only, five provider ports + fakes, forced RLS,
9 phases mapped to AC ids) and `11-ux-flows.md` (RTL screens, 11 Hebrew templates, the self-test
as the answer to the "invisible automation" risk). 18 concerns triaged in `13-orchestrator-decisions.md`.

## 2026-09-07 — Two defects caught before a line of product code was written
AC-B3/AC-S2 are unimplementable under a literal reading of the locked `Reply-To`=owner model (the
"כן" reply lands in a mailbox we do not read); and AC-S2's exact-match rule strands anyone who
answers "כן!" or quotes the original. Both resolved in the decision record; AC-B6 added for the
Israeli spam-law labelling duties that no requirement covered.

## 2026-09-07 — Data layer built and proven (28 tables, forced RLS, 41/41 green)
Migrations 0001–0009, 28 policies, 97 indexes. The AC invariants are enforced **in the schema**,
not in application code: a partial unique index makes two ACTIVE copies unrepresentable (AC-F6), a
composite FK to a generated `is_active` column makes a PENDING recipient unrepresentable (AC-S4).
Verified by destroying the cluster and rebuilding from `scripts/db-reset.sh`: 41 pass, 0 fail.

## 2026-09-08 — Backend: Phase 0 foundation (config, ports, fakes, queue, boot)
`config.ts` (Zod, fail-fast: a live provider with an empty credential refuses to boot, exit 78), the
five ports with real HTTP adapters **and** deterministic fakes covering every §3.3 scenario, the
Postgres job queue with transactional enqueue, `ROLE=web|worker|both`, error taxonomy, Pino with
PII redaction, and the arch gate that fails the build on a domain→adapter import.

## 2026-09-08 — Backend: Phase 1 inbound ingest and the gates (AC-I1..I4)
Webhook with raw-body capture → real HMAC verify → freshness → single-use nonce → store → enqueue,
then tenant resolve → **fail-closed** DMARC gate → rate gate → address-first classification. The
§6.2 authserv-id rule is tested against a forged `Authentication-Results` header both with and
without a genuine verdict to contradict it; a quarantine sends **no mail at all**.

## 2026-09-08 — Backend: Phase 2 subscribe and consent (AC-S1,S2,S3,S5,S6)
Double opt-in with D6's normalize-then-closed-set matcher (`כן!`, `כן תודה`, `מאשר`, and a reply
above a quoted original all confirm; anything unreadable gets **one** clarification and stays
PENDING), consent records carrying both raw texts on the 7-year clock, the TTL purge, single
opt-in, and D5 unsubscribe on every address. 306 tests green from a destroyed-and-rebuilt cluster.

## 2026-09-08 — Phases 0–2 built and proven: ports + fakes, inbound gates, double opt-in (306/306)
AC-I1..I4 and AC-S1..S6 closed against the fakes; the payload-shape halves of I2/I3 are pinned
`verified:false` in a fixture manifest with a contract test that fails if anyone flips them without
a live recording. Verified by the orchestrator on a from-scratch rebuild: 156 + 68 + 82 pass, 0 fail.

## 2026-09-08 — Backend: Phase 5 files, lanes and the two buttons (AC-F1 + the kill-switch test)
Upload → our own blob store first (content-addressed; Google and Zoho are delivery channels, not
the system of record) → `files` + `file_request_tokens` in one transaction → the public-link lane
prepared **best-effort** and reported as partial, never as failure and never as success. The
`DeliveryLane` interface with all three lanes, a uniform result object, lane placeholders in place
of URLs, and both halves of the ADV3 kill switch (global config + per-tenant column). The block
generator emits the UX §3.1 wire text character for character and contains no vendor name at all.
Flipping `LANE_PUBLIC_LINK_ENABLED=false` degrades Button A to the attachment lane where the file
fits and to an honest "אין כרגע קישור זמין" where it does not — no 500s, no dangling links, and the
email-only path untouched.

## 2026-09-08 — Backend: Phase 6 the file-request action (AC-F2, AC-F3, AC-F4 attachment, AC-F7)
The file comes from the token and only the token: six body-injection attacks (naming the other
file, handing over its token, its uuid, a forged instruction block) all receive the address's file.
The file goes to the DMARC-verified `From` and nowhere else: nine redirection channels
(`Reply-To`, `Return-Path`, `Cc`, `Bcc`, `Sender`, `Delivered-To`, `X-Original-To`, body, subject)
are each tested on both lanes, asserted against the provider's own viewer map. A3's
`unknown → confirm` is built as the default, and a leaked token from an unknown address gets a
confirmation, not a file — with the schema refusing the grant independently.

## 2026-09-08 — Backend: Phase 7 the Sharing Engine (AC-F5, AC-F6, AC-F4 private-share)
Reactive rotation on the provider's quota ERROR CLASS (never on a share count we tallied), a
transaction-scoped advisory lock per (tenant, file), idempotent copy intents, and retire-not-revoke.
20 concurrent grants at a cap of 10 produce exactly 2 copies, 1 intent, **1** provider `copy()`
call at max concurrency 1 — stable over five runs. `soft_threshold` is proved correct both far
above and far below the provider cap. The silent-degradation risk (`research/06 §6`) is recorded as
a failing-honestly probe rather than papered over.

## 2026-09-08 — Three defects the gates caught, now regression cases (`docs/lessons.md`)
A refusal mail that **never sent** because an unbounded owner name broke the 72-char rule the send
handler enforces; `v_file_recipients` answering AC-F7 for the private-share lane only, i.e. showing
nothing for most files (fixed by migration 0020, driving the view from the decision rather than
from one lane's artifact); and a pace limit that never fired because `granted_at` came from SQL
`now()` while its window came from the injected clock. 441 tests green (195 + 68 + 178).

## 2026-09-08 — Phases 5–7 merged: delivery lanes, two buttons, file-request action, Sharing Engine (441/441)
AC-F1..F7 closed against the fakes (F4's no-Google-account half and F1's link-resolves half remain
live-only). Its gates caught a refusal mail that silently never sent (72-col rule), an AC-F7 view that
could not see the attachment lane, and pacing that never fired — all fixed and now regression tests.

## 2026-09-08 — Phase 4 merged: broadcasts, lint, paced send, Brevo webhooks, List-Unsubscribe (543/543)
AC-B1, B3, B4, B5, B6, S4 closed against the fakes; AC-B2 (real DMARC alignment) is Phase 9. Three
additive conflicts with Phases 5–7 resolved by keeping both sides. Its own gates caught a send-refusal
that rolled back its own evidence and a paced continuation that could strand a broadcast forever.

## 2026-09-08 — Dashboard (Phases 3+8) and the backend integration pass merged; real boot verified
Link-free code auth, tenant-scoped read API, the Hebrew/RTL dashboard (React 19 + Vite, self-hosted
fonts), the stuck-job reaper (lease + fencing token), `wrap72` on every template, `outbound_sends`
retention, and the L-05 lint rewrite — it had been **blocking the product's own two-button block**.
Merged tree: 252 unit + 130 db + 254 acceptance = **636 pass, 0 fail**; `boot-check.sh` all 13 checks pass.

## 2026-09-08 — Last build items merged: authenticated upload/send routes, placeholder resolution at send time, lint parser unified, B4 ack (745/745)
`send_broadcast` now resolves `{{swenlly:file:…}}` per lane at send time (kill-switch aware); a
stored placeholder can no longer reach a recipient as literal text. **Correction to the previous
entry:** its boot check had been answered by a stray process on the default port — the script's own
server was crashing on a missing secret. Fixed; re-verified on an explicit port: 15/15 checks pass.

## 2026-09-08 — AI red team gate: FAIL (by design — this is the gate working). 8 findings, 21 failing regression assertions now in tree
**RT-01 CRITICAL:** the auth-results *field* path never applied the authserv-id rule, so a sender
writing their own `authentication-results:` header (Mailgun posts every MIME header as a form field)
bypassed the DMARC gate end to end — a spoofed From minted a subscriber and **delivered a file**.
RT-02 HIGH: slug/intent ambiguity let an empty mail to tenant B enrol on tenant A. Trust & Safety
is building the defenses; the acceptance lane is **red until that lands**. AppSec: green. Code review:
approve-with-fixes (the DROP DATABASE hang explained: a swallowed permission error + a real lost epoll wakeup).

## 2026-09-08 — Composer/Files screens and fix round 1 merged (helmet CSP, trustProxy config, DROP DATABASE error surfaced, double-confirm race closed)
Unit 260 · DB 139 · web 112 green; acceptance 264 pass with exactly the 21 red-team assertions red
by design. Boot check 22/22 incl. CSP/header assertions. The swallowed `DROP DATABASE` error is now
surfaced and `swenlly_owner` holds `pg_signal_backend`; leak count 0 → 0 across a full run.

## 2026-09-08 — Trust & Safety defenses merged: all eight red-team findings closed. Full suite green: 807/807
RT-01: the authserv-id rule now applies on every auth-results path and the accepted id must be typed
by an operator in production, never defaulted. RT-02: reserved intent words (0060) + exact-slug-first
resolution + ambiguous parses dropped and audited. Pre-auth metering, normalized sender scopes, a
quarantine ceiling, per-file (not tenant-wide) confirm trust, sender-bound unsubscribe tokens, one
clock for the nonce window (0061). Unit 262 · DB 139 · acceptance 294 · web 112.

## 2026-09-08 — Critic gate: fix-then-ship. **Correction to the previous entry: RT-01 is NOT closed.**
The remaining `pass` path — the provider's auth-results *field* — is the channel the red team showed
a sender can occupy; whether Mailgun's own result is distinguishable from an injected one is a
live-payload fact. Also fatal: the four purge jobs are scheduled by nothing (AC-S5 / §9 retention do
not run), and no tenant onboarding exists (`ensureRoute` is called by nothing). Fix round 2 opened.

## 2026-09-08 — Red team pass 2: FAIL. Five of eight fixes hold; three introduced new defects, two worse than the original
RT2-01: if Mailgun supplies both an A-R field and header (the RFC-normal shape), **100% of legitimate
mail quarantines silently**. RT2-03: the pre-auth meter lets forged mail lock a real reader domain
out. RT2-05: a suspended tenant's slug falls through to another tenant. Nine regression files
preserved in `docs/review/regressions/rt2/`; fix round 3 follows fix round 2 (same files).

## 2026-09-08 — Fix round 2 merged: auth-results interlock, purge scheduler, tenant provisioning, real /healthz (828 + 3 QA red)
`INBOUND_AUTHRESULTS_VERIFIED` (default off) means the gate can grant no `pass` until the live
Mailgun check in the runbook is done — the unverified assumption is now code. The worker schedules
the four purge kinds per window (DB idempotency key). `scripts/create-tenant.ts` + `provisionTenant`
call `ensureRoute`; the seed uses the same path. `/healthz` is 503 without a database, and the
boot check proves that first. QA gate: FAIL (3 red tests in tree) → fix round 3.

## 2026-09-08 — Fix round 3b merged: QA-01 (settings key split — one typed accessor, fixture through the API, migration 0090), QA-02, QA-03, env-example generator, seed default
Acceptance 303/303 incl. QA tests unchanged; unit 279; web 112; boot check 22/22. Engineer flagged a
conditional failure in `purge-scheduler.test.ts` (window counts "5x"): the idempotency index covers
only queued/running jobs, so a finished purge frees its window key for re-enqueue. Fix round 4.

## 2026-09-08 — Fix rounds 3a + 4 merged: all nine pass-2 red-team findings closed with the innocent-traffic case; scheduler window idempotency survives completion. **876/876, 0 red tests in tree.**
RT2-01/02: field/header agreement compared pre-downgrade (a genuine dual stamp is agreement, not
disagreement); a trusted field must carry the full provider shape; the bare 3-token forgery is now
closed without live data, and the remaining residual — a full-shape forgery — is named precisely
and covered only by the `INBOUND_AUTHRESULTS_VERIFIED` interlock. RT2-03: verified traffic never
shares a pre-auth bucket. RT2-05/06: no tier fall-through; older tenant wins a slug collision; new
collisions refused at provisioning. RT2-07: evidence is never dropped, the dashboard collapses.
Three previously-green tests amended with the reason disclosed inline. Boot check 22/22.

## 2026-09-09 — Devops merged: CI (Postgres 16 service, every lane, boot check in production mode), Dockerfile, `ci-local.sh`, `16-deploy.md`. **Final verification: 876/876, boot check green, 0 leaked databases.**
Deploy doc corrected for the fix rounds that landed after its base (purge scheduling and tenant
provisioning are closed; the auth-results interlock is in `config.ts`). Not validated here: a real
`docker build` (no daemon) and a real Actions run — mirrored step for step by `scripts/ci-local.sh`
over the socket; the TCP path is proven at the connection layer only. Build complete; founder
questions F1–F6 and the live-credential list are the go-live gate.

## 2026-09-10 — Perfection round merged: S-3 (quarantine release, observe-only diagnostics, operator alerting), S3 adapter + lane canary + jobs retention + upload quota + scheduledAt, D9 digest. Code review 2 + performance review in.
Merged tree: unit 387 · db 180 · web 112 green; acceptance 354/355 — **one red, by a real merge-semantic bug**: the new `purge_jobs` sweep mixes the injected clock with SQL-stamped rows and deleted a just-raised alert. Fix round 5 takes it with code-review-2's two must-fixes and the five performance migrations. 23 migrations; boot check 23/23.

## 2026-09-10 — Fix round 5 merged. **1,053/1,053 across four lanes; boot check 23/23; 30 migrations; 0 leaks.**
One clock applied to every retention sweep (0140; every SQL sweep takes `p_now`); production hardening
gated on liveness, not the `NODE_ENV` label; the pre-auth meter is a coarse ceiling with no forgeable
exemption; `pg_signal_backend` is test-only; role-aware Docker health check; TOCTOU closed with an
advisory lock; five performance migrations — Subscribers ACTIVE tab **>30 s → 41.8 ms** at 10k.
Orchestrator's own two-line change: `DIGEST_CHECK_INTERVAL_MS` accepts 0 and the test harness sets it,
closing a wall-clock flake (digests firing in unrelated suites after 08:00 Asia/Jerusalem).

## 2026-09-10 — Critic final pass (`29-critic-final.md`) + red team pass 3 (`28-red-team-pass3.md`): FIX-THEN-SHIP; **the system is not ready**, and the record is corrected here
**Corrections to earlier entries.** (1) The 2026-09-08 line "RT2-03: verified traffic never shares a
pre-auth bucket" is **false at HEAD by design** since fix round 5 — every message shared one per-domain
bucket, which on a `gmail.com` audience is a lockout weapon (RT3-04); Round 11 removes pre-auth
dropping entirely. (2) The 2026-09-09 line "Build complete" means the *build*; the *system* is not
ready: nothing has touched a live provider, CI has never run on a runner, the image has never been
built, no backup has been restored. (3) The interlock's **opening procedure was unsound** — the
runbook counted a full-shape forgery as evidence it was safe to flip (N-2) and the diagnostic's
observed-id list was attacker-writable (RT3-01). (4) Quarantine release was recorded closed and was
**unreachable** (RT3-03) and **laundered a DMARC failure into legal proof** (RT3-02). (5) The perfection
round has had **no QA gate** (N-3). Fix round 6 + a QA pass over the perfection round follow.

## 2026-09-10 — Fix round 6 merged (6A trust-safety · 6B backend · 6C devops). All RT3 regressions green.
Interlock opening criterion replaced by the forged-message experiment; the diagnostic separates
provider-sourced ids (with counts, sender-domain spread, header corroboration) from sender-claimed
text; `evaluateAuthGate`'s interlock argument is required and arch-tested. Release stores the *real*
DMARC verdict with `trust_basis='operator_release'` (0161/0162) and is reachable — ids come from the
list endpoint, bulk release capped at 200. **Pre-auth dropping removed** (count + alert only).
Quota under an advisory lock; alert sink required when any provider is live; two operator CLIs
(`tenant-settings.ts`); restore drill (found two real restore bugs) + restored-DB isolation test;
`ROLE=worker` boot phase; CI run end to end over a real TCP Postgres. Remaining before QA: the
release UI.

## 2026-09-10 — Release UI, QA gate 2 (PASS, 2 defects), and polish merged. **1,182/1,182 · 37 migrations · boot check web+worker green · 0 leaks.**
QA-2 drove every perfection-round surface over real HTTP (HMAC re-derived independently; alert dedupe
across a real restart; S3 bytes round-tripped upload→attachment with Hebrew names; runbook §2 step 4
followed as an operator and found executable). Its two defects — a zombie tenant on a failed
provisioning (High) and a certificate blind to a release while PENDING (Medium) — are closed
(0181/0182, resumable provisioning under the advisory lock). Polish: disposition persisted on the
quarantine row (0180), `releasedBy` resolved through a tenant-membership-scoped `users` read policy,
`trustBasis` rendered in the file ledger and approvals (a released row's stored DMARC can read `pass`,
so the old code would have shown a green badge for an audited override). Open, by design: the
same-domain bulk-release vs per-domain tenant rate-scope tension QA noted (runbook note pending).

## 2026-09-10 — Fix round 7 merged. Closing verification: **1,213/1,213 · 42 migrations · boot check web+worker green · 0 leaks · every agent branch merged.**
An operator override unblocks a message and never manufactures consent: a released subscribe always
goes through the DMARC-verified "כן"; `operator_release` consent is never sendable (materialize query
and the recipients trigger both require `dmarc_verified`); the request leg stores the gate's verdict
with a CHECK forbidding a released `pass`; bulk release is 409 until `INBOUND_AUTHRESULTS_VERIFIED`
and then selects on the provider field only. The diagnostic shares the gate's trust function and
`headerCorroborated` flows end to end (the alarm can clear). `users` forced RLS with owner-only
membership writes; digest release count real; alert escalation key unified; `rate_counters`
retention scheduled; CLIs refuse to guess the database. Disclosed shortcut: the sendable-consent
predicate is duplicated in the query and the trigger (a shared object needs an RLS entry) — named follow-up.
**Not proven here, unchanged:** no live provider, no runner-executed CI, no `docker build`, and the
Mailgun field question still gates the interlock. Founder questions F1–F6 open.

## 2026-09-15 — Drive tier, fix round 2 (part 1 of 2) merged: QA3-01 recipient undercount + the degraded-Drive Home banner. **unit 457 · db 227 · ac 443/444 (QA3-02 still red, lifecycle round in flight) · web 205 · 51 migrations · typecheck clean.**
`recipient_count` and the file-ledger summary counted `DISTINCT recipient_email FROM file_shares`, a
table the attachment lane never writes, so the default lane for every small file reported zero
recipients. Both queries now read `v_file_recipients` (0020/0217), driven by granted `file_requests`,
so all four lanes count through one source; QA3-01b drives attachment, central, customer-Drive and
fallback in one tenant and asserts each counts one and the tenant sum is four. The view that had been
"fixed twice and read by nothing" is now wired (two call sites, four routes). 0230 adds the
`file_shares(tenant_id, file_request_id)` index that join always lacked. Home renders the §6.5
"Drive is full" card for `degraded` (quota-shaped `lastErrorCode` → the §6.5 copy; any other code → an
honest generic sentence, never a raw code); Settings shows the same mapped error. The gate was made to
fail on purpose: with the query fix stashed, QA3-01 and QA3-01b both went red. **Open in this round:**
QA3-02 and RT5-01..07 (lifecycle, error→outcome table, degraded/alert/audit wiring), `admin_policy_enforced`
scenario, `supersetGrant` test, `boot-check-drive.ts` honesty — all on the parallel lifecycle branch.

## 2026-09-15 — Drive tier, fix round 2 (part 2 of 2) merged: the connection lifecycle. **unit 457 · db 227 · ac 452/452 · web 205 · 51 migrations · typecheck clean · boot-check web+worker green · boot-check-drive 17/17 · 0 leaks.**
RT5-01..07 and QA3-02 closed, every one with the red-team's or QA's own test now green in the
acceptance suite (promoted out of `docs/review/regressions/rt5/`). Token resolution re-validates
kind+status on every read; a swap or disconnect enqueues revocation for every superseded row; a
vault-missing row revokes rather than looping; Google errors classify by exact `reason`
(`storageQuotaExceeded` → `StorageExhaustedError` → `degraded` → central fallback → operator alert
`integration.drive_unavailable` + audit `integration.drive_degraded`); `lastErrorCode` and
`degradedDeliveries7d` now carry real values because the write side exists; `connected` is true only
for `active`. Lows: form-encoded revoke, tenant-bound revoke job, 10/hour per-tenant `/connect` gate,
missing email claim refuses. Helper seeds a real central fallback by default; `admin_policy_enforced`
scenario added; `boot-check-drive.ts` and runbook §2a no longer overclaim (R14-4). QA3-02 amended on
one line (`done`, not `dead`) — R14-3. **Named follow-up F10:** central-account failures of the same
classes still fall to generic backoff. **Next:** red-team re-attack on the lifecycle and QA follow-up.

## 2026-09-16 — Red-team pass 6 (FAIL, RT6-01..05 + O-1) and fix round 3 merged. **unit 458 · db 229 · ac 458/458 · web 206 · 52 migrations · typecheck clean · boot-check web+worker green · boot-check-drive green · 0 leaks.**
Pass 6 re-opened three closed properties by a second entrance: the daily credential check resurrected
a full Drive (a refresh cannot disprove a quota); Google's current error envelope fell into the auth
bucket; a same-account connect was an unhandled unique violation (HTTP 500, grant unrevoked, no audit).
Plus: the central fallback was unmonitored and its fake could never fail; Google prose reached the
audit trail; a from-scratch cluster never granted the secrets role schema usage. Fixed: the clearers
of `degraded` are enumerated and closed (a quota degradation clears only on a successful write to that
account); storage exhaustion classifies by reason, `RESOURCE_EXHAUSTED` status, or text; the unique
violation becomes `already_connected` with revoke + audit + Hebrew copy (0240); a central-account
failure raises `integration.central_drive_unavailable` and fails permanently rather than retrying into
silence (requester-facing half stays F10); audit detail carries the typed code and HTTP status only;
`db-up.sh`/`ci-local.sh`/`restore-drill.sh` grant `swenlly_secrets` schema usage with an arch test that
fails without it. Process: the spend-limit restart destroyed the QA follow-up's worktree (no report
produced) and the harness provisioned one fix-round worktree from the docs-only default branch; both
reviewer worktrees are now created by the orchestrator from the build branch. **Next:** QA follow-up
(fresh) and a targeted red-team re-check of "every clearer of degraded".

## 2026-11-28 — Container rebuilt; red-team pass 7 (FAIL) + QA follow-up (FAIL) merged; founder decisions FD-2 (Hetzner); deployment definitions merged. **unit 480 · typecheck clean (other lanes re-run when fix round 4 lands).**
The spend-limit rebuild wiped worktrees, local branches, dependencies and the cluster; the pushed branch
was intact. Reviewer worktrees are now created by the orchestrator from the build branch and reviewers
commit per section. Pass 7 answered its own question: the "closed list" of `degraded` clearers was not
closed — the one added clearer fired on a zero-byte `permissions.create`, reconnect laundered a full
Drive, `RESOURCE_EXHAUSTED` alone was read as "Drive full" (every throttle became permanent), the
central-failure path carried Google prose into the generic alert, the refusal path revoked a grant
another tenant's live row still used, and `ci.yml` never got the secrets grant. QA added the
value-flow break (UI keyed on `connected`, which is false for degraded/revoked — the cards never
render; web tests passed on fixtures the API cannot produce), a persistent sharing 403 re-uploading
96 copies into the owner's Drive, status writers without source-state predicates, and a fifth
two-clock occurrence. Decisions R16-1..13 recorded; fix round 4 running over all fourteen items.
**FD-2:** hosting is Hetzner, two environments (`staging` = the founder's "test", `production`), one
VPS each under docker compose. `deploy/hetzner/` merged: compose + overlays, Caddy, env examples
generated from `config.ts` with a unit test that fails on drift, first-boot/release/backup/restore
scripts (restore reuses the drill), CI `deploy-config` + `publish-image` to GHCR, deploy design §9,
runbook §7.6, a 12-step founder checklist for staging. **Verified here:** compose model assertions,
env completeness (made to fail), backup round trip against the shared Postgres, first-boot SQL
ordering through a docker shim. **Not verified here:** `docker build`, `caddy validate`, shellcheck
(CI runs them), Hetzner Object Storage endpoint style, anything on a real server — all named in the
README's first-boot table. **Backend follow-ups from devops:** blank `CANARY_FETCH_PROXY_URL` must
read as unset; Mailgun base URL is US-only (EU knob if residency matters); `OPERATOR_ALERT_EMAIL` is
mandatory for any live deployment.

## 2026-11-28 — Fix round 4 merged (R16-1..13). Closing verification: **unit 491 · db 244 · ac 502/502 · web 212 · 52 migrations · typecheck clean · boot-check web+worker green · boot-check-drive green · 0 leaks.**
A full Drive now clears only on evidence of room: a byte-writing success or Google's `about.get`
quota probe with 50 MB headroom (also run on reconnect, so a reconnect inherits the degradation);
`permissions.create` clears nothing. Storage exhaustion needs a storage signal; 429 is always a
retry; sharing-limit reasons come first. `PermanentError` and every operator-visible sink carry typed
code + HTTP status, and the gdrive adapter no longer puts Google's body in any message. Central
failures retry to `dead` deliberately and raise one platform-deduped alert, with the generic alert
suppressed. A Google grant is never revoked while a live row in any tenant shares the account; the
token is discarded and audited. CI grants the secrets role; the arch test builds a probe database per
script's own grant block. The UI keys on `status` with fixtures the API can produce; a sharing 403
degrades at the `addViewer` call with at most one re-upload; every status writer has source-state
predicates; `audit_log.occurred_at` comes from the injected clock. Deploy env examples regenerated.
**Next:** red-team pass 8 on the two trust-boundary changes; a small backend round for the devops
follow-ups; then the founder's staging first boot.

## 2026-11-28 — Fix round 5 merged and verified; red-team pass 8 merged (FAIL, boundaries held). **unit 538 · db 247 · ac 502/502 · web 212 · typecheck clean · boot-check web+worker green · boot-check-drive green · 0 leaks.**
Fix round 5: blank optional URLs read as unset (a verbatim env example boots), `MAILGUN_BASE_URL`
allowlisted to the US/EU API hosts, the live-alert-destination rule tested (email or webhook). Its
sweep exposed a class every gate had missed because the spine runs on fakes: `MAILGUN_API_KEY` was
required at boot and passed as `null` to the adapter (route provisioning would have failed on the
first real server), and `GOOGLE_DRIVE_ROOT_FOLDER_ID` was required, then replaced by a hard-coded
`'root'` in provisioning. Both wired; a composition-wiring test drives the live adapter against a
stubbed fetch, and a sweep test maps every required-when-live variable to a reader outside `config.ts`
(comments stripped after it matched its own doc comment). Pass 8: the shared-grant guard and the
quota probe survived fifteen attacks; five findings next to them (a requester-controlled 403 degrades
the owner's whole Drive; a later error overwrites the sticky quota code so the token check clears it;
dedupe key without the code; grep-evadable writer enumeration; redaction list). Decisions R18-1..5.
**Next:** fix round 6, then a last narrow re-check, then the founder's staging first boot.

## 2026-11-28 — Fix round 6 merged (R18-1..5). Closing verification: **unit 544 · db 276 · ac 526/526 · web 212 · 54 migrations · typecheck clean · boot-check web+worker green · boot-check-drive green · 0 leaks.**
A requester-controlled sharing 403 is now a per-recipient outcome (stamped on the request, next lane
or honest refusal; the owner's Drive is never degraded by it); `sharing_forbidden` only for Google's
account/domain-level reasons. `storage_quota_exceeded` is sticky across later errors and revocation;
only the probe, a byte write, or an audited operator clearer remove it, and the database trigger
(0251) enforces both the legal status transitions and the sticky rule under a declared path GUC.
`swenlly_app`'s UPDATE grant narrowed to the columns code writes. Central alert dedupes by error code;
`alerted` reflects the raise result. OAuth token keys redacted in logs. A probe refused for scope
pages once and leaves the operator clearer. **Next:** one narrow red-team re-check of R18-1 and the
trigger, then the founder summary and staging hand-off.

## 2026-11-28 — Fix round 7 merged (R19-1..5, R19-2a). **Drive connection tier closed.** Closing verification: **unit 559 · db 284 · ac 564/564 · web 212 · 55 migrations · typecheck clean · boot-check web+worker green · boot-check-drive green · 0 leaks.**
Three distinct refused recipients in 24 h is an account signal (`integration.drive_sharing_refusals`,
owner digest "your Drive is refusing shares (N)") without degrading; only `insufficientFilePermissions`
degrades immediately, because it is the one reason the recipient cannot influence. Both Google error
envelopes feed both detectors through one extractor; an unclassified 403 on the quota probe pages as
`probe_forbidden_unclassified` rather than staying silent. The trigger (0252) refuses leaving
`degraded` while the quota code is set unless the probe, a byte write or the audited operator path
says so. Flag values starting with `--` are usage errors. Red-team pass 9 verdict: PASS; go-live
assumptions L1–L6 in runbook §2a. **System state:** core platform + Drive tier built, gated and
documented; Hetzner deployment definitions for staging and production merged; the founder's next step
is the staging first boot (`deploy/hetzner/README.md`, 12-step checklist). Open founder questions
F1–F10; SES-vs-Brevo is a scheduled adapter round if the founder confirms cost as the motive.

## 2026-11-29 — Amazon SES outbound provider (FD-3) merged. **unit 635 · db 290 · ac 597/597 · web 212 · 56 migrations · typecheck clean · boot-check web+worker green · boot-check-drive green · 0 leaks.**
Advisor: GO with conditions (85–90% cheaper than Brevo at every volume; deliverability rides on
domain reputation; the risk is the account-wide pause). Built: raw-MIME adapter over SES v2 with
Hebrew subjects, `List-Unsubscribe`, attachments, no tracking; SNS webhook with SignatureVersion 1/2,
certificate host allowlisted to `sns.<region>.amazonaws.com`, TopicArn pinned, SubscribeURL fetched
only on the allowlisted host; delivery hooks routed by provider so Brevo's late consent events are
still accepted after the switch; `ProviderSuspendedError` halts all broadcasts via a durable halt row
and a critical alert, cleared only by an operator; per-tenant breaker at 3% hard bounces / 0.08%
complaints over 24 h with a 200-send floor, trigger-guarded pause column, operator resume CLI;
fail-closed configuration-set preflight at boot and before sends; six required-when-live variables in
the composition sweep; canary defaults to the SES simulator address. 21 controls made to fail once.
Future tracks FT-1/FT-2 framed (`docs/product/`), founder questions F11–F21. **Process:** the shared
cluster was found down by the SES engineer (not a container rebuild); it built on a private cluster and
cleaned up. **Next:** AppSec gate on the SNS webhook; founder's staging switch (runbook §2b).

## 2026-11-29 — AppSec gate on SES (two Mediums beside the three held surfaces) and fix round 8 merged. **SES track closed on the engineering side.** Closing verification: **unit 664 · db 290 · ac 607/607 · web 212 · 56 migrations · typecheck clean · boot-check web+worker green · boot-check-drive green · 0 leaks.**
AS-01: a recipient address containing the platform domain could trip the "sender identity unverified"
halt for every tenant — identity match is now whole-element equality, and platform-domain subscribers
are refused and audited. AS-02: a signed SNS event naming a message we never issued fell back to
address resolution, so any AWS account could suppress an address we mailed — now `unmatched`, counted,
alerted at five per window; the runbook gains the required SNS topic policy restricting `Publish` to
SES. AS-03: `AWS_ENDPOINT_URL*` could redirect SES calls — endpoint pinned. AS-04 redaction of AWS
credential names. AS-05 cert URL query/fragment refused and cache keyed by normalised href. R21-6:
sustained cert-fetch failure pages. **Next for the founder:** AWS account, identity + DKIM + bounce
subdomain, configuration set with five event types, SNS topic + policy, suppression, production
access; then the staging switch per runbook §2b.
## 2026-10-25 — Subscription billing (monthly plans), phase 1. **unit 487 · db 229 · ac 492/492 · web 206 · 53 migrations · typecheck clean · boot-check web+worker green.**
Founder: "a subscription model with monthly payment"; 30-day / 500-subscriber trial; own Drive on
every plan; UPAY (upay.co.il) as the provider. Built per `docs/06-prd-subscription-billing.md` §13:
plans + per-tenant account (trigger), the send-gate reservation, plan storage, renewal/dunning
scheduler, pay-now, cancel, `GET /api/billing`, operator CLI. Gates: critic on the PRD; code review
(M1 lost-payment key, M2 PAST_DUE cancel, M3 stale result) and AppSec (H1 tenant role could rewrite
its own billing, M1 card guard) — all fixed with regressions in `BILL-R`. **Blocked:** the UPAY
adapter needs UPAY's developer docs (the readme.io link was a different, crypto company). **Next:**
UPAY docs → adapter + filter spike; design gate for the billing screen; billing emails.


## 2026-12-13 — Branches merged (founder G4) + FT-2 v4 PRD
Merged `swenlly-system-1-build` (main build, SES) and `cool-maxwell` (billing, dev container, shared-host deploy) into
`claude/inspiring-cerf-32488n`. Conflicts in composition/audit/sendBroadcast resolved as unions; the duplicate Mailgun key
fix kept once (`mailgunApiKey`); pre-billing live-config tests and the Hetzner env generator now pin `BILLING_ENABLED=false`
(the merged tree would otherwise have refused to boot staging). FT-2 v4 PRD drafted (`docs/product/42`), awaiting G1/G2.


## 2026-12-13 — FT-2 Phase 1a import backend (CSV + paste), server side
Migrations 0305/0310-0317, upload/parse/normalise/classify/commit jobs, `/api/imports*` + manual add, inbound routing at the top of `dispatch`, enqueue-time mail interlock, delivery-fed halt (R2), R1 neutral reason, ready/staged TTL sweeps; all behind `IMPORT_COMMIT_ENABLED`.
Tests: B1 pipeline/breaker, M10 pins, FT2 import-api acceptance, core/breaker/invite/wave units. Not done: XLSX (1b), web UI + certificate badge, ready-expiry reminder (day 23), low-confirmation flag job, `review: digest` manifest field.
Deviations: bounce rule has a 2-event floor (doc 20 is self-inconsistent), invite lint reports only L-10, invites write no `subscriber_id` on `outbound_sends` (append-only FK), block list is SECURITY DEFINER functions over HMACs (no extra DB role).

## 2026-12-13 — FT-2 Phase 1a gate fix round (docs 63 QA, 64 AppSec)
HMAC keyring boot interlock wired (`app.preflight`, read per tenant under forced RLS: the SECURITY DEFINER function alone saw nothing); scoped blob keys; streaming CSV parse in a terminated-at-deadline worker with early caps and a Content-Length cap; commit flag fails closed; NUL rejected, no stuck `parsing`; capacity reserved under a tenant lock; first wave on bulk imports only; tombstone written on actual send; manual preview metered 20/h and audited; digest binds the invited rows; day-23 reminder and low-confirmation flag wired with e2e tests; one clock at send; AC-S2 race test fixed (loser has three correct outcomes).
Decisions to confirm: every invite now waits `IMPORT_INVITE_GRACE_MINUTES` (15) after the commit click (undo window; QA-10 cannot pass without one); doc 20 corrected for the 2-event bounce floor and the send-time tombstone. Residual: L-3 export has no caller yet, L-6 `record_import_objection` stays executable by the app role (snapshot test pins who), m6 halt-screen copy and m8 request-path cost are product calls.

## 2026-12-13 — FT-2 Phase 1b: XLSX import, behind `IMPORT_XLSX_ENABLED` (default off), through the same pipeline
Upload scanner decides the type by zip contents (central directory listed, never inflated); `source = file_xlsx`; its own byte cap (`IMPORT_MAX_BYTES_XLSX`); parse in the same isolated worker (heap cap + kill timeout), first visible sheet only, cached values only (formulas never read), DOCTYPE/macros/encrypted/ZIP64/external rels refused, entries <= 1000 checked from the end record, inflated total <= 100 MB and 100:1 per entry on ACTUAL output (`maxOutputLength`), shared strings bounded; cell text through the one `normaliseText` (NUL refused, controls/bidi stripped, NFC, lone surrogates repaired). Export stays formula-safe via `lib/csvExport.ts` (tested against an imported `=cmd|...`).
Library: `saxes` 6.0.0 pinned + an owned ~90-line zip reader on node:zlib (doc 20 said `fflate`; native `maxOutputLength` made it unnecessary). SheetJS CE rejected (fixed builds only off-lockfile), ExcelJS (large tree, whole workbook in memory). Risk: we own the reader, so AppSec should gate 1b separately, as planned. Dates arrive as Excel serial numbers (styles are not read). Hidden first sheet is skipped (first VISIBLE sheet).
QA 65 closed: N-2 (injected non-NUL insert failure ends `failed`, not `parsing`) and N-1 (two different ready batches committed concurrently: exactly one accepted; both pass with the lock removed). Found and closed on the way: an `_xD800_` escape yields a lone surrogate that jsonb refuses (would have stranded a batch).
Not done: web UI for XLSX wording (frontend), `sheetCount` in the batch view, AppSec gate on 1b.

## 2026-12-13 — FT-2 Phase 1b: import-screen API gaps and AppSec 67 fixes
New: `/api/imports/config` (+inviteGraceMinutes, pendingTtlDays), view `filename`/`sample` (first 3 rows, staged/mapped only)/`progress.bounces`/`progress.estimatedFinishAt`; `GET /api/imports` (open lists), `POST /:id/exclude {rowNo, excluded}`, `GET|POST /:id/groups {skip}`, `POST /:id/encoding {encoding}`, rows `?q=` and `?class=not_imported` (+`excluded`, `duplicateOfRow`, `total`), upload `?kind=csv|xlsx` early cap. Migration 0319.
Decisions: the encoding override re-decodes the STORED cells (the file stays deleted right after parse, as the owner is told); `utf-8` is refused when the text is not valid UTF-8. Exclude only on `new` rows while `mapped`; excluded rows stay in the ייובאו tab flagged. Doc 21 does not say: how a reserved group name is renamed in the panel (the panel returns `reserved`; the commit still appends the `(מהקובץ)` suffix), and the "add everyone to a group as well as the file column" control (not built: `groupName` and a group column are exclusive today).
AppSec 67: H-1 fixed (`IMPORT_MAX_TOTAL_CHARS`, 10M: CSV is <= 5 MB so ~5M chars; XLSX may be 2x the bytes), L-2 `IMPORT_UPLOADS_PER_HOUR` (30), L-3 refused files are told why not "too large", L-4 engines >=22.2. L-1: `worker.ts` `tick` runs claimed jobs one after another (`for (const job of jobs) await runOne(job)`), so each worker PROCESS holds at most one parse (256 MB heap + <=100 MB inflated + the file); total = that x the number of worker processes (deploy runs one).

## 2026-12-13 — Critic 71 fixes (apps/api + doc 20)
M-1: `POST /api/subscribers/manual/preview` returns `commitAvailable`; when false it carries `unavailable {reason, detail?.cause}` and no digest or class (nothing to "save"); commit-time rollback stays as the backstop, now audited `import.manual_refused`. M-2: the prune of `excluded_emails` on remap is gone (an exclusion lasts the batch); test flipped. M-3: doc 20 says rolled back not held, and lists `excluded_emails` as personal data with the batch's retention. Minors: the upload blob is deleted if the outer commit fails (`uploadWithBlobCleanup`; a process death between write and commit still leaves one unreferenced scoped blob, the port cannot list, so no sweep), exclusion audit carries `addressHmac` + `hmacKeyId`, pasted rows are numbered as pasted (blank lines counted). Each control made to fail once (6 mutants caught).

## 2026-12-13 — FT-2 Phase 2 backend: groups, group audiences, review digests, templates, owner test send
New routes: `/api/groups` (CRUD, `members/preview`, `members`, `save`, archive), `/api/templates` (CRUD, `save`, `use`), `/api/test-sends` (`addresses`, create, get, `confirm`), `GET /api/broadcasts/:id/review`, `POST|DELETE /api/broadcasts/:id/send-lock`; broadcasts take `audienceKind` (`all|group`) + `audienceGroupId`; `acknowledge-warnings` and `schedule` now REQUIRE `contentDigest` (400 missing, 409 `content_changed`). Migrations 0322-0324 (numbers differ from doc 20: 0320/0321 were Phase 1); every route has a manifest `review` policy, enforced by `test/arch/review.test.ts` (digest routes call `requireDigest(`; `none` routes on a broadcast/template/group/import id must be on `reviewNone.allowlist.ts`).
Decisions: R3 caps 10/day and 5/hour on the injected clock (Jerusalem day); R4 no revert (no table, no route); `runLint` now stamps `lint_checked_at` from the injected clock; the DB bumps `content_version` and drops lint/acknowledgement/lock on any draft content change and freezes content after draft; doc 20's audience CHECK passed on a NULL kind, so it is `IS NOT DISTINCT FROM`; a `neutral` test source was added for setup step 4; a template with a file block is refused (`template_has_file_block`), so the composer must strip it. Not built: `swenlly_assistant` role (Phase 4; only the columns and write-once guards exist), membership change after the modal render does not change the broadcast digest (`sendable` is an estimate), `users.status` is not readable by `swenlly_app` so a disabled owner is not re-checked at send time.
Each control made to fail once: digest check, audience gate, group conjunct, hour cap, owner-only confirm, runLint clock, requireDigest removal, allowlist entry, and the three DB guard triggers (broadcasts, templates, test_sends) were each broken and the matching test failed.

## 2026-12-13 — FT-2 Phase 2 gap decisions P2-4 / P2-5 (doc 24)
(a) The send job re-checks before any side effect: audience chosen, group usable and non-empty (until materialised), an active owner (one-column grant `SELECT (status) ON users`, still behind `tenant_member_read`); a refusal PAUSES the broadcast and audits `broadcast.send_refused` step `send_time`. (b) Migration 0325 `groups.membership_version` (statement-level triggers) is in the broadcast digest: a member change after the modal is 409 `content_changed`. (c) A test send on its last attempt ends `failed` (`retries_exhausted`); a reaper-`dead` job is settled on the next GET.
(P2-5) Import routes carry `review` (`{ digestInDomain: fn }` for ready/commit/manual, because their contract is 409 `review_changed`; the arch test checks the handler calls `fn` and `fn` recomputes a digest); doc 20 updated for 0322-0325 and `neutral`; doc 21 fixed (10/day, strip-and-notify). Fixture `configureSender` now seeds an owner when a tenant has none. Each control broken once (11 mutants plus the grant and bump trigger), all caught; one (last-attempt) first slipped through because the lazy settle covered it, so the test now reads the row before the GET.

## 2026-12-13 — FT-2 Phase 2 AppSec 72 fixes (M-1, M-2/L-4, M-3, L-5, L-6)
M-1: migration 0326 `broadcasts.scheduled_membership_version`; the send job pauses with `audience_changed` (audited `broadcast.send_refused`, step `send_time`) when the group's `membership_version` moved since schedule; group edits stay allowed; the reservation is re-sized at the next schedule. A group emptied after scheduling now reads `audience_changed` (change precedes empty); `audience_empty` remains for a send with no bound version.
M-2/L-4: `requireOwner` on POST/PATCH `/api/broadcasts`, acknowledge-warnings, schedule, GET `/test-sends/addresses`; arch test `ownerOnly.test.ts` with `ownerOnly.allowlist.ts` (27 pre-FT-2 routes that still let a member write: settings, imports, billing cancel, quarantine, etc.; owner-only for those is an open AppSec decision). M-3: `saveTemplate` re-runs `checkContent` before `owner_saved_at`. L-5: `normaliseForLint` (invisible/format chars, NFKC) before template checks. L-6: `auditRefusalThrottled`, one row per tenant, action and reason per minute on the injected clock. Each control broken once (8 mutants), all caught.

## 2026-12-13 — FT-2 Phase 2: resume a job-paused broadcast
Migration 0327 `broadcasts.paused_reason`: the send job records `audience_changed|audience_empty|audience_group_unusable|audience_unchosen` (before materialisation only; `owner_inactive` stays a plain pause). Such a broadcast is schedulable again via `GET /review` (now returns `pausedReason`) -> fresh digest -> `POST /schedule`; acknowledge-warnings and send-lock accept it too, and PATCH may change its audience only (text stays frozen, lint kept). Schedule re-binds `scheduled_membership_version` and upserts the reservation (its own old reservation no longer counts against it; narrow `UPDATE (period_start, reserved)` grant). 7 mutants broken, all caught.

## 2026-12-13 — FT-2 Phase 2 gates (QA 73, review 74, critic 75): backend fixes
Migration 0328 (reason on every pause, resumable allow-list, `audience_group_gone`, `test_sends.dispatched_at`). Audience checks only before materialisation (F-1); check and materialise in one tx with the group locked FOR SHARE; schedule locks the group before the digest check; pause releases the reservation and mails the owner (`broadcast_paused_notice`); deleted-group drafts must re-choose; no-op PATCH keeps lint; test send never resends after a failed write; opt-out lint widened (verbs, English, niqqud); idempotent unlock; `GroupView.draftsTargeting`. QA73 repro tests pass; 12 mutants broken, all caught.

## 2026-12-24 — Email designer, growth features, MailerLite comparison
Designed messages (blocks, 12 starters, 8 palettes), `design_draft`, automations, smart groups, A/B subjects, scheduling with the rest-time hold, duplicate / resend, reports, export, sign-up kit; migrations 0351-0355. Spec: `docs/design/26`, comparison and backlog: `docs/product/45`.
Gates: code review, AppSec and the AI red team each found blocking defects; all fixed with tests seen failing first (`RT-designer`, `designAttacks`, "review round" in `growth-features`).
Not done: images (L-01, founder's decision), a live model eval of the new design cases (`--design`), a check in real mail clients.
Second round (critic, red-team re-attack) also said "fix first": group parts now follow the rule on the day; a step added later greets only later people; resume copy matches the query; leaving a step saves it; the file block asks for a mail to the request address (a reply went to the owner and fetched nothing); contact and opt-out checks run on the text as read; prices are no longer taken for phones; Outlook button and column fallbacks; L-16.

## 2026-12-24 — Build night: the founder's real MailerLite account as the yardstick
Built: campaigns, subscribers and fields, pictures and brand, automations with conditions, account and team, forms, API and webhooks, reports, draft protection, sending limits, English owner interface, preference centre by mail. Migrations 0351-0432 (many stop-first: use the release script). State per screen: `docs/product/46`.
Gates: a code or security review per part, two rounds with a browser tester, a critic on the whole ("fix, then ship"), and a red team on the assistant in English; findings fixed with tests seen failing first. Rows in `docs/lessons.md`.
Not done: live assistant eval (replay is 33/37 on stale recordings, below its 90% gate, same before and after English), real provider, real mail clients, own sending domain, payments. The assistant stays off by default. One complaint still stops a small sender until an operator resumes it (founder's decision).
Known small gaps: archived groups cannot be restored; the assistant's group count includes pending people; the reply guard blocks some true sentences and does not read Hebrew in Latin letters. Small wording left from the third browser round: the send dialog shows `{שם|ידיד}` raw; a reader whose topic came back by "כן" gets no acknowledgement of it. `npm audit`: zod 3 (high, fixed only in 4.x, a breaking upgrade) and minimatch/glob (moderate, `npm audit fix`).

## 2026-12-25 — The five gaps against MailerLite
Built side by side and joined: automations as a drawn map with five more starts and three more steps (0440, 0441); 92 ready designs, four row blocks, 14 palettes (0450); pop-up, corner and bar forms as self-contained code, 32 designs (0455); smart groups with 19 kinds of question and sets of conditions (0465); viewer, bookkeeper and editors limited to areas (0470, 0471). 0441, 0450, 0465, 0467, 0470 and 0471 are stop-first: use the release script.
Gates: a separate review of each part. Must-fix findings, all found by reviewers and not by the builders' own green tests: a condition moved into another branch mailed the wrong people; a paused "left the group" automation mailed months-old leavers; "quiet for N days" stopped every automation of a large business; two smart-group conditions timed out on a long file history; a founder made smaller still received subscribers' addresses; ready designs promised things on the owner's behalf. Pop-up forms: AppSec found nothing above low.
Final critic and its four must-fix findings, closed the same day (0443, compatible): a series ended by its own mail; newcomers lost during a pause or while a mailing held a smart group; a birthday corrected across the new year mailed twice; two messages in one minute after Shabbat.
Final run on the joined version: unit and contract 1935 pass (7 known TODOs), web 1098, architecture and integration 923, acceptance 1161, no failures; typecheck, build and `scripts/boot-check.sh` pass; the new sentences were seen in a browser in both languages at 1280 and 390.
Not done: a live assistant eval on prompt ft2-11; pop-ups in Safari, Firefox and real site builders; real mail clients; a role that may send without being an owner (founder's decision); invoices for the bookkeeper.
