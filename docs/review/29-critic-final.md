# Critic — final adversarial gate, Swenlly System 1

**Reviewer:** critic · **Date:** 2026-09-10 · **Branch:** `claude/swenlly-system-1-build-p27xzp` @ `66823b0`
**Question the founder asked:** *"I want a perfect system."* — how far is this from that, and do the org's own claims survive contact with the code?

> Persisted verbatim by the orchestrator: the critic's session could not write files. Nothing below was edited.

## Method

I re-read `25-critic.md`, then `progress.md` from the Critic gate onward, `13-orchestrator-decisions.md` rounds 9–10, `26-code-review-2.md`, `27-performance.md` (incl. §8), `23-red-team-pass2.md`, `24-qa.md`, all of `lessons.md`, `CLAUDE.md` §3, `16-deploy.md`, `README.md`, `30-runbook.md` — then went to the code for every claim I doubted.

**What I ran myself, at HEAD:**

| Check | Result |
|---|---|
| Full suite on my own template (`swenlly_tmpl_crit2`, created + migrated by me, `test-roles.sql` applied as `postgres`) | **1,053/1,053, 0 fail, 0 skipped, 0 todo, exit 0** — unit/contract 395 · db 188 · acceptance 358 · web 112. Exactly the claimed number. |
| `boot-check.sh` on non-default ports (3977/3978/3993) against a db I created, migrated, seeded | **24/24 green**, incl. phase 0 (`/healthz` against a nonexistent db is 503 — the gate observed to fail) |
| **C-2 live:** real `ROLE=worker`, `NODE_ENV=production`, default config, cold start | all **five** purge kinds enqueued and `done` within 15s, key `window-496951`. Not a test — a process I started. |
| **C-3 live:** `create-tenant.ts` → `provisionTenant` → `ensureRoute` → signed webhook POST over HTTP into a production-mode process | route provisioned (`match_recipient("^cust-critshop(\+.+)?@mg\.swenlly\.com$")`), idempotent on re-run, address **routable**: PENDING subscriber + `subscribe.confirmation_sent` |
| **C-1 live:** genuine DMARC-passing subscribe at the shipped default | `status=quarantined`, `reason=authresults_unverified`. Interlock holds in a real process. |
| Worktree branches vs HEAD | **all merged, zero unmerged commits.** No agent's work was lost to the five spend-limit resumptions. |

**Not run:** anything needing live credentials; `docker build` (no daemon); the Actions workflow (nothing pushed to `origin`); the red-team pass-3 files (running in parallel).

**Disclosure about my own harness.** My first three probe runs were contaminated by *my own* stray `ROLE=worker` process — launched with a different `PLATFORM_MAIL_DOMAIN`, not killed because my `pkill -f` pattern used an absolute path while my launch used a relative one. It produced a spurious `not_our_domain` drop I briefly took for a C-3 defect. I found it with `ps`, killed everything, re-ran **every** result above in a clean process table. This is `lessons.md` row 37 in its natural habitat; the hazard is live in this environment and it bit the reviewer.

---

## Verdict

**FIX-THEN-SHIP the software. The readiness framing is now honest — and one round stale.**

The three fatals are closed as *mechanisms*, and I proved two by running the real process rather than reading the test. That is genuine. But the highest-value finding this pass is not a fatal that stayed open — it is a fatal that was closed and then given an **unsound release procedure**:

> The C-1 interlock cannot be opened safely, because the runbook's own criterion for opening it counts the attack it exists to stop as evidence that it is safe to open.

Ship-blocking, in order: **N-2** (fix the interlock's release criterion before any real Mailgun route points here), **N-1** (correct the RT2-03 record and price the silent legitimate-traffic drop it now accepts), **N-3** (run QA against the perfection-round surface — the largest new code area in the build has had no independent functional gate).

---

## Part 1 — every pass-1 fatal and serious, re-verified

| # | Pass-1 finding | Status | Evidence |
|---|---|---|---|
| **C-1** | RT-01 recorded closed, still open | **PARTIAL — still a live-blocker** | `authGate.ts:94` checks the interlock first; `pipeline.ts:178` is the one production call site, passes `config.authresultsVerified` explicitly. Live: genuine DMARC-pass quarantines. **But** the procedure that opens it is unsound — N-2. |
| **C-2** | Retention jobs implemented, never run | **CLOSED** | `app.ts:199-212` wires five purge kinds; live cold worker enqueued+completed all five under `PURGE_INTERVAL_MS`'s default; `lastPurgeCheckAt = -Infinity` so the first tick schedules; `jobs_idempotency_window_forever` (0100) makes "once per window" a DB property, not a throttle |
| **C-3** | No onboarding, `ensureRoute` called by nothing | **CLOSED** (one footgun, N-6) | one code path shared with `seed-dev.ts`; verified end to end through a real HTTP webhook |
| **S-1** | F5 identified, built past anyway | **PARTIAL** | D9 exists and fires (I watched `send_owner_digest` + `send_mail` complete live). It is a **read-only report**. The process failure was answered with "recorded in the closing summary" — recorded again. |
| **S-2** | No deploy story; `PROVIDER_BLOB=s3` throws | **MOSTLY CLOSED** | S3 adapter real (156 lines + hand-rolled SigV4 + `fakeS3Server.ts` + contract test + `LIVE_CREDENTIALS` fail-fast). CI real, random port. Healthcheck role-aware. **Never executed:** no remote-tracking branch, no Docker daemon, no restore drill |
| **S-3** | Week-one silent failure: no signal, no recovery | **PARTIAL** | 7 alert classes through one chokepoint with `window-alert:` dedupe; `POST /api/inbound/quarantine/:id/release\|dismiss`, idempotent, `trust_basis='operator_release'`. Three gaps below. |
| **S-4** | QA gate never ran | **CLOSED for its surface, OPEN for the perfection round** | `24-qa.md` is genuinely independent, driven over real HTTP, found a CRITICAL 807 green tests had hidden. It ran at `577fee7`. |
| **S-5** | Three orchestrator decisions were product decisions | **ARGUMENT corrected; DECISION not revisited** | Round 9 withdraws the specificity reading (`lessons.md` row 53). The other three parts unchanged. |
| **S-6** | Pluggable lane has nothing to plug in | **PARTIAL** | Canary real, default-off, filtered-egress proxy contract. `ls apps/api/src/adapters/` still shows exactly one `PublicLinkPort`: `zoho`. |
| **S-7** | `/healthz` 200 against a missing database | **CLOSED, the right way** | boot-check phase 0 **makes the gate fail first**: `ok GET /healthz against a nonexistent database is 503` |
| **S-8** | RT-08's compensating sweep never ran | **CLOSED** | `purge_webhook_nonces` completed on my live cold worker start |

### C-1 in detail — the mechanism holds; the *opening* has no lock

**(i) The default is still fail-open.** `evaluateAuthGate(auth, fromDomain, authresultsVerified = true)`. The 12-line defence is correct today — I grepped, every call site passes the argument — and the reasoning is sound. It is still a **default-open parameter on the one control the entire safety story rests on**, in a file whose own header cites *"a trust rule applies at every entrance."* The comment asks a future reader to grep before removing an argument; **no arch test enforces it.** Make the parameter required and add the gate: one line in ~20 unit tests, class deleted.

**(ii) The runbook has no step that can settle the question.** §2 step 4 is entirely about *typing the right authserv-id*. The C-1 question is different: does Mailgun strip or rank a sender-written `Authentication-Results` claiming its own id before turning MIME headers into form fields? The only test that answers it: from a domain you control, send a message carrying a hand-written `Authentication-Results: mx.mailgun.org; spf=pass …; dkim=pass …; dmarc=pass header.from=<a domain you do NOT own>` and check whether it arrives in the `authentication-results` **field**. Fifteen minutes. Not in the runbook.

**(iii) The release criterion actively counts the attack as evidence.** See N-2.

### S-1 in detail — the digest is a notification, not a hedge

`compose.ts` produces honest Hebrew sentences, numbers read from the dashboard's own read functions, deviations from the §4.11 sample flagged and correct. Good work. It is also entirely one-way: there is no owner-command address in the grammar (`subscribe`/`confirm`/`file`/`unsub` — nothing else) and `assertTemplateRules` forbids links by design. Every action the digest reports on — approve a file request, release a quarantine, curate the allowlist, send a broadcast, upload a file — is reachable **only** through `app.swenlly.com`.

If F5 resolves badly, the buyer now learns, by email, that they cannot do anything. **D9 halves the consequence of F5; it does not answer F5, and F5 is still the highest-value unknown in the project.**

### S-3 in detail — three gaps in an otherwise well-built answer

1. **Alerting is optional in production.** `OPERATOR_ALERT_EMAIL`/`_WEBHOOK_URL` unset produces a boot **warning** — I saw it verbatim in my live production boot. The same build turned an unverified assumption into a fail-closed interlock and left the paging path, the control S-3 exists to create, as a log line. With any live provider, no alert sink should be a config error.
2. **Stage ①.5 has no alert class.** The seven classes cover stages ② and ③, the reaper, the tick, provider errors. The pre-auth ceiling is now the one stage that can silently drop **legitimate** mail (N-1). It raises a dashboard anomaly and pages nobody.
3. **Recovery does not scale to the failure it was built for.** Release is API-only (the runbook says so), session-authenticated **as the customer's own owner user** — there is no platform-operator role — one message id at a time, no bulk. The scenario is "a day of subscribes quarantined." The tool is "log in as your customer and curl."

### S-5 in detail — one of four parts moved

- **Precedence argument:** withdrawn correctly, generalised into row 53. Closed.
- **The A3 forwarding tax:** still asserted, never measured, still not put to the founder.
- **The A3 escape hatch:** `unknown_requester_policy` is a real column with a real `'allow'` value — no dashboard control, no CLI flag, no runbook procedure. `A3.unknown-requester.test.ts:257` sets it with raw `UPDATE`. Settable only by hand-editing a production column.
- **D8 / AC-S6:** `consentModeEditable: false`, a DB trigger refuses `swenlly_app`, and I found **no** operator procedure in `30-runbook.md`, `README.md` or any script. "Support-assisted" still means "not built and not written down." AC-S6 remains half-true, two rounds on.

---

## Part 2 — claims vs reality, round 2

| Claim | Result |
|---|---|
| "1,053/1,053 across four lanes" | **TRUE, exactly.** 395/188/358/112, 0 skipped, 0 todo, my own template |
| "boot check 23/23" | **TRUE and understated** — 24 assertions pass, incl. phase 0 |
| "0 leaks" | **TRUE** for the ephemeral `swenlly_t_*` class; 25 long-lived reviewer scratch databases remain, expected here |
| "The worker schedules the four purge kinds per window" | **TRUE, verified on a real process.** Five kinds now, not four |
| "`create-tenant.ts` + `provisionTenant` call `ensureRoute`; the seed uses the same path" | **TRUE**, and the address is genuinely routable end to end |
| "`/healthz` is 503 without a database, and the boot check proves that first" | **TRUE.** Observed |
| "One clock applied to every retention sweep (0140; every SQL sweep takes `p_now`)" | **TRUE** |
| "the pre-auth meter is a coarse ceiling with no forgeable exemption" | **TRUE — and incomplete to the point of misleading.** See N-1 |
| "RT2-03: verified traffic never shares a pre-auth bucket" (2026-09-08, never corrected) | **FALSE at HEAD, by design.** See N-1 |
| "Subscribers ACTIVE tab >30 s → 41.8 ms at 10k" | **Not independently re-measured.** §8's method is unusually rigorous (genuine BEFORE on a migration-stripped db, index confirmed *by name* in the plan, real product query text) and §6's "what I did not measure" is the most honest section in the review folder. Accepted on its own evidence |

**Are the amended tests still honest?** Yes — and this is a strength. `RT2-03` carries a 25-line in-file amendment stating plainly *"That specific claim is now FALSE BY DESIGN"* and lists what the file can and cannot still prove. `RT-01`'s C-1 block explains why the bare three-token forgery is closed *without* live data and **narrows** the residual rather than enlarging it. `purge-scheduler` discloses the 0100 index change. `26-code-review-2.md` read all three diffs in a clean context and found no coverage loss; I spot-checked RT-01 and RT2-03 and agree. **Nobody weakened an assertion to get to green in this build.** That discipline is the best thing in this repository.

**Is every test in the tree the version that was verified?** At **HEAD**, yes — all ten worktree branches fully merged, tree otherwise clean, suite green from my own template. **In the tree, no** — see N-5.

---

## Part 3 — new findings

### N-1 (SERIOUS) — RT2-03 is closed in the record and reopened in the code, and the trade was never priced

`checkPreAuthRate` at HEAD:

```ts
const key = `preauth:domain:${domainKey}|tenant:${input.tenantId}`;
const start = windowStart(at, 3600);
const count = await bump(tx, key, start);
if (count > limits.preauthDomainPerHour) { … }   // RATE_PREAUTH_DOMAIN_PER_HOUR = 200
```

No exemption. `pipeline.ts` stage ①.5 runs this on **every** message before the auth gate, so genuine DMARC-passing traffic shares the bucket with forgeries — exactly the property RT2-03 was raised to remove. Removing the exemption was the right response to code-review-2 must-fix 2; the choice is defensible and disclosed in `rateGate.ts` and the test file.

Two things are wrong with how it landed:

1. **The record still says the opposite.** `progress.md` 2026-09-08: *"RT2-03: verified traffic never shares a pre-auth bucket."* Nothing corrects it. The fix-round-5 entry says only *"the pre-auth meter is a coarse ceiling with no forgeable exemption"* — a sentence about the attacker, silent about the customer. This is the same class as C-1 in pass 1 — a claim outliving its evidence — one round later, and this org has repeatedly shown it *can* correct its own record, which is why the omission stands out.
2. **The cost was reasoned, not measured.** In this market a tenant's subscribers concentrate at a handful of domains. A broadcast to a few thousand people producing >200 `gmail.com` inbound messages in one clock hour — subscribes, confirmations, unsubscribes, file requests — silently drops the remainder of that hour's `gmail.com` mail for that tenant. Silently is by AC-I4's own design; and per S-3 gap 2, **no operator alert class covers stage ①.5**. Nobody computed expected reply rate against the ceiling. 200/hour is a guess wearing a default.

Red team pass 3 has `RT3-04.preauth-ceiling-domain-lockout.test.ts` open on the behaviour; I defer severity there and flag the **record** and the **unpriced trade**, which are mine.

### N-2 (SERIOUS — the reason C-1 is still a live-blocker) — the bring-up diagnostic counts the attack as evidence for opening the gate

`30-runbook.md` §2 step 4(d), the criterion that authorises flipping the interlock:

> *"If `would_have_been` counts are dominated by `pass` with the id confirmed correct, the interlock is very likely safe to flip. A significant share of genuinely-forged mail … would show as `fail`/`injection_suspected` even after the id is right — that is the gate doing its job."*

**That second sentence is false for the exact forgery class the interlock exists to guard.** Verified live, clean process table, production-mode process, interlock at its shipped default: a message whose `authentication-results` field carries the full clause set with our own authserv-id and `header.from=victim-bank.example`, sent by someone who does not own that domain, is recorded as:

```
 would_have_been | observed_authserv_id | configured_authserv_id
-----------------+----------------------+------------------------
 pass            | mx.mailgun.org       | mx.mailgun.org
```

Byte-identical to a genuine stamp — the codebase's own comments say so — and therefore filed in the `pass` bucket *and* in the "observed id matches configured id" column. **A spoofing campaign already running against the tenant increases the number the runbook uses as its green light.** The instrument built to make the interlock safe to open is the instrument an attacker fills.

`diagnostics.ts` itself is well-built: read-only, forced `authresultsVerified: true`, reuses the same grammar, never touches a verdict. The defect is not the module — it is that **its output was given decision authority it cannot carry**, in the one procedure where being wrong is a spoofed consent record under a ₪1,000/message regime.

*(Red-team pass 3's `RT3-01` attacks the other output — poisoning the observed-authserv-id list. Together they mean **both** columns the operator is told to read at the decisive moment are attacker-influenced. I have not duplicated their finding.)*

**What closes it:** replace 4(d) with a forged-message test, and make the diagnostic report `source` (`field`/`header`/`none`), a per-id message count, and whether any corroborating header existed — so "50,000 passes, all field-only, no header ever" reads as the alarm it is rather than as confidence.

### N-3 (SERIOUS) — the perfection round has had no QA gate

`24-qa.md` ran at `577fee7` and is excellent: it drove the real HTTP surfaces and found a CRITICAL (QA-01) that 807 green tests had hidden, because every fixture wrote the product's storage directly instead of going through the product's own write path. Row 55 is the sharpest lesson in the ledger.

Everything below landed **after** it and has never been through an independent functional pass: the D9 digest, quarantine release/dismiss, the seven-class alerting path, the S3 adapter, the lane canary, jobs retention, the upload quota, `scheduledAt`, and five query/index changes. Code review 2 and the performance review both ran — neither asks "does a real owner get a usable result?" That is precisely the question QA-01 shows nobody else asks. ~250 tests were added over that surface, all by the engineers who wrote the code it tests.

### N-4 (MINOR, process) — the ledger carries a rule the code deliberately violates, unresolved

Row 62: *"`send_owner_digest` needs the same 'operator/test deliberately enables this' default-off contract `lane_canary` already has; **not fixed here**."* Fix round 5's answer was to set `DIGEST_CHECK_INTERVAL_MS: '0'` **in `test/helpers/app.ts`** and leave the production default at 60,000.

On the merits that is the right call — a digest is a product feature and should run; `digest-scheduler.test.ts` still sets the production interval explicitly on a manual clock and covers enable/disable and a real DST boundary, so coverage was not lost. But nobody amended row 62. Per `CLAUDE.md` §7 the ledger is what future work is checked against; a row prescribing a change the codebase deliberately rejects, with no recorded resolution, will send the next agent to re-open a settled question or "fix" a correct default. One line closes it.

### N-5 (MINOR, process) — `progress.md`'s last line describes HEAD, not the tree

As I write, eight untracked files sit in the shared main working tree, mtimes within the last ten minutes: `RT3-01`…`RT3-08`. Red-team pass 3 is writing regression tests directly into the tree that `lessons.md` row 46 exists to protect — its own rule: *"reviewers write reports only, and regression tests are promoted by a named engineer in a worktree."* That rule was written after this exact mechanism cost the orchestrator two incidents.

Consequence for the founder: **"1,053/1,053" is true of `66823b0` and is already not true of the checkout.** Eight findings are in flight.

### N-6 (MINOR) — `create-tenant.ts` will provision a route for the wrong domain and say "done"

```ts
const usingLocalConvenience = explicitDatabase !== undefined || !process.env['DATABASE_URL'];
```

Two hazards on the one command an operator runs to onboard a paying customer:

- Passing `--database` in a production shell **silently discards** the real `DATABASE_URL`/`DATABASE_SYSTEM_URL` and rebuilds them from `PGHOST`/`PGPORT`.
- `PLATFORM_MAIL_DOMAIN`, `APP_BASE_URL` and `INBOUND_WEBHOOK_PATH_SECRET` come from the CLI's own environment. Run it in a shell lacking them and it takes schema defaults — I reproduced exactly this, provisioning `cust-critshop@mg.swenlly.com` against a database whose existing tenant used `mg.swenlly.test`, with no warning and a cheerful `inbound route provisioned:` line. Against a live Mailgun account that is a real route, on the wrong domain, forwarding to the wrong URL.

**Fix:** refuse `--database` when any provider is live; assert the provisioned pattern's domain against the tenant rows already in that database before calling `ensureRoute`.

### N-7 (MINOR) — CI has never executed

`.github/workflows/ci.yml` is real and well-built (role creation before database creation, separate CI template and boot-check databases, per-run random port closing code-review-2 #7). `git branch -a` shows **no remote-tracking branches**: nothing pushed, Actions has never run it. `ci-local.sh` mirrors it step for step and *has* run — more than most teams do — and by this build's own promoted rule, a gate never observed to run has not been tested. Same for `docker build`.

### N-8 (MINOR) — pass-1 minors, re-checked

- `@fastify/multipart` removed. **Closed.**
- `apps/web/public/fonts/README.md:43` still points at `apps/web/test/no-remote-assets.test.ts`, which still does not exist (the gate is in `css-gates.test.ts`). **Open across two rounds.** Trivial — except it is a pointer *to a gate*, and a wrong pointer to a gate is how a gate gets deleted.
- No Playwright, no `test/e2e`. Architecture §1/§8 still promise both; still no decision record deferring them. **Open.**
- Real-user testing with Haredi users still unscheduled. PRD §10's top *design* risk still has zero evidence. **Open.**
- `boot-check.sh`'s own default port is still 3999 (CI now randomizes). **Open, low.**
- Pre-auth metering still per-`(domain, tenant)`; one attacker domain still spends N tenants' budgets. Irrelevant at one customer. **Open, low.**
- `README.md`'s pipeline diagram omits stage ①.5 — the stage that can now silently drop legitimate mail. **Open, low.**

---

## What is genuinely good — stated plainly, because it is unusual

1. **Two of the three fatals are closed in a way I could prove by running the product**, not by reading a test. That is the standard the pass-1 "implemented is not wired" lesson asked for, and it was met.
2. **S-7 is the model fix.** The gate was made to fail on purpose, first, before any other assertion — the promoted culture rule obeyed rather than cited.
3. **The amended tests are honest, including where honesty is expensive.** `RT2-03` writes *"That specific claim is now FALSE BY DESIGN"* into its own header.
4. **`27-performance.md` §6 and §8.** A genuine BEFORE on a migration-stripped database, the index confirmed *by name* in the plan, the real product query text, and an explicit list of what was not measured — including that the `listBroadcasts` rewrite is a no-op at today's scale.
5. **`24-qa.md` justified the whole gate spine.** It found, over real HTTP, a defect 807 green tests could not see, and named the root cause as a fixture bypassing the product's own write path. That is what an independent gate is *for* — and why N-3 matters.
6. **The S3 adapter, the alerting chokepoint and the release path are real engineering**, not scaffolding placed to close a review item: hand-rolled SigV4 against a fake S3 server; `trust_basis='operator_release'` so an override is forever distinguishable from a DMARC pass; one alert chokepoint so "no storms" is a property, not a convention.
7. **Nothing was lost to the five spend-limit interruptions.** Every worktree branch is fully merged into HEAD; the tree is clean; the suite is green from a template I built myself.

---

## What "perfect" would still require — top ten by founder impact

### (a) Closable here, by engineers

1. **Replace runbook §2 step 4(d) with a forged-message test**, and make the diagnostic report `source`, per-id counts, and header corroboration. Until this exists, flipping the interlock is an unguarded action. *(N-2 — highest value on this list.)*
2. **Correct the RT2-03 record and price the ceiling.** Compute expected post-broadcast inbound rate per top domain against `RATE_PREAUTH_DOMAIN_PER_HOUR`; add an alert class for stage ①.5 drops. *(N-1)*
3. **Run the QA gate against the perfection-round surface** — digest, release, alerting, S3, canary, quotas — over real HTTP the way `24-qa.md` was run. *(N-3)*
4. **Make `evaluateAuthGate`'s third parameter required**, with an arch test that fails the build on a two-argument call. *(C-1 residual i)*
5. **Make `OPERATOR_ALERT_*` a fail-fast when any provider is live**, not a boot warning. *(S-3 gap 1)*
6. **A platform-operator path for quarantine release, plus a list/bulk form.** "Log in as the customer and curl one id at a time" does not survive the failure it was built for. *(S-3 gap 3)*
7. **Operator paths for `consent_mode` and `unknown_requester_policy`** (a CLI flag plus a runbook section), or amend AC-S6 to say self-serve single opt-in will not ship. Two rounds is long enough for an acceptance criterion to stay half-true. *(S-5)*
8. **A restore drill:** dump → fresh cluster → `roles.sql` alone → restore → migrate-status → boot-check green. Make the backup a gate that has been observed to work. *(S-2)*
9. **Nobody has named this one: there is no `ROLE=worker` boot check.** `boot-check.sh` runs `ROLE=web` only, so the worker container's start path, its liveness file and the new role-aware Docker healthcheck have never been exercised as a *process*. I did it by hand today; nothing in the repo does. Add a phase that boots `ROLE=worker`, asserts the liveness file is fresh, and asserts a purge window landed.
10. **Also unnamed: the restore path is the one path no test covers.** `rls.sql` is re-applied on every migrate run and the arch tests prove tenant isolation on a *migrated* database. Nothing proves it on a *restored* one — the exact path `30-runbook.md` §7 tells an operator to walk, and the exact path where `test-roles.sql` must **not** be applied. One integration test that restores a dump and re-runs the tenant-isolation assertions closes it.

### (b) Closable only with live credentials

The Mailgun field question (C-1 — still the single most consequential unverified fact in the system); plus-addressing survival through a real filtered mail client (A13); Brevo domain authentication and real deliverability into a filtered inbox; a real NetFree device opening a Zoho link; Drive `drive.file` + email-OTP against a real Google account; one real `docker build`; one real Actions run; one real S3 round trip.

### (c) Founder decisions

**F5 — is the buyer behind the same filter as their audience?** Still unanswered, still the team's own top-rated unknown, now with a second surface (D9) built on the same assumption. The A3 forwarding tax (growth vs. risk on a hole whose worst case is "a stranger receives a file the customer deliberately mass-mailed"). Whether self-serve single opt-in ships at all. The Brevo tier (E1's 300/day cap makes a 1,000-person broadcast a four-day operation). Who is paged, at what address, on day one.

### (d) Legal / counsel

The `פרסומת` label and footer wording (E5/F4 — the mechanism is engineering, the words are counsel's). Amendment 13's notification threshold and the consent-evidence retention period. Processor/DPA terms with Mailgun, Brevo, Google and Zoho.

---

## The honest one-paragraph status the founder should hear now

**Built and verified by me at HEAD:** a complete, unusually well-disciplined email platform — inbound webhook with signature/replay/rate gates, a fail-closed DMARC gate with a working bring-up interlock, double opt-in with an audit-grade consent log, filter-safe broadcasts with spam-law labelling and paced sending, the two-button file share, a Hebrew/RTL dashboard, an owner's daily digest, operator alerting, a quarantine-release path, an S3 blob adapter, a delivery-lane canary, and 1,053 tests I re-ran and confirmed, plus a 24-check production boot. **Newly proven since the last critique, by running the product rather than the tests:** the retention sweeps really run on a cold worker start; a customer can really be onboarded from a CLI and their address is really routable end to end; the auth interlock really quarantines a genuine message. **Not proven, and this is still the other half:** nothing has touched Mailgun, Brevo, Google Drive, Zoho or S3; no message has landed in a real filtered inbox; CI has never run on a runner and the image has never been built; no backup has ever been restored; and the one assumption the safety story rests on is still unverified — with the added problem that **the procedure written to verify it cannot detect the thing it is looking for, and counts the attack as evidence that it is safe to proceed.** **Deferred, and named:** self-serve single opt-in (AC-S6 is half-true), the escape hatch for the A3 forwarding tax (a column you edit by hand), a second public-link lane, browser end-to-end tests, and any testing with a real Haredi user. **Risky:** the buyer may be behind the same filter as their audience — still unanswered, now with two surfaces built on top of it; a busy hour of legitimate `gmail.com` traffic can now be silently dropped by a ceiling nobody sized against real reply rates; and the largest new code area in the build has had a code review and a performance review but no independent functional gate. **Next, in order:** (1) fix the interlock's release criterion before any real Mailgun route points here; (2) correct the RT2-03 record and price the pre-auth ceiling; (3) run QA over the perfection round; (4) then the live spikes.

**Does that match `docs/progress.md`'s last entries?** Closer than last time, and still not matching. Every *number* in the last two entries is true — I checked all of them. What the record does not say is that RT2-03's stated property was withdrawn; that the perfection round has had no QA gate; that the interlock's opening procedure is unsound; that CI and the image have never executed; that no restore has ever been performed; and that F5 is unanswered. The 2026-09-09 line **"Build complete"** is the one most likely to mislead a founder: the build is complete, the *system* is not ready, and those are different sentences.

**Left behind for a re-checker:** `swenlly_tmpl_crit2` (migrated template) and `swenlly_boot_crit2` (migrated + seeded, contains my probe rows and the `critshop` tenant). No shared-cluster destructive command was run; `db:reset` / `db-up` / `db-down` were never invoked.
