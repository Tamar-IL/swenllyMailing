# Critic — Step 4 final adversarial gate, Swenlly System 1

**Reviewer:** critic · **Date:** 2026-09-08 · **Branch:** `claude/swenlly-system-1-build-p27xzp` @ `577fee7`
**Question:** not "is the code correct" (appsec, code review and the red team own that) but
**"is this good work, and will it hold up?"** — the design, the decisions, and the honesty of the claims.

**Method, so the reader can weight each finding.** I read `CLAUDE.md`, `00-README`, `05-kickoff-brief`,
`01-prd`, `10`–`15`, `progress.md`, `lessons.md` and the three review reports, then went to the code
for every claim I doubted. What I **ran myself**: the full suite at HEAD against my own migrated
template (`swenlly_tmpl_crit`), and `scripts/boot-check.sh` on an isolated port (3971) against a
database I created, migrated and seeded (`swenlly_boot_crit`). What I **read but did not run**: the
provider adapters, the deploy story (there is none), and anything requiring credentials. Two temp
databases are left behind for a re-checker; no shared-cluster destructive command was run.

**Verdict: FIX-THEN-SHIP the software — but the project is further from a first customer than
`docs/progress.md` reads.** The engineering is materially above the median for a first build and
the honesty discipline is genuinely unusual. Three things are ship-blocking, and one of them is a
Critical the record says is closed.

---

## What I verified, first — because the good news is load-bearing

| Claim | Source | Result |
|---|---|---|
| "Full suite green: 807/807" | `progress.md` 2026-09-08 (last) | **TRUE, exactly.** My run: unit 262 / db 139 / acceptance 294 / web 112 = 807 pass, 0 fail, **0 skipped, 0 todo**, exit 0, from a template I migrated myself. |
| "Boot check 22/22" | `progress.md` | **TRUE** (now 23 checks; all pass). Verified against a freshly created, migrated and seeded DB on port 3971. |
| The red team's regression tests were not weakened to go green | `22-red-team.md` vs HEAD | **TRUE for 7 of 8.** RT-01…RT-05 and RT-07 are **additive only** at HEAD. RT-06 and A3 changed two assertions, both *disclosed in-file* and both **stronger**. RT-08 was substantially rewritten — disclosed, reasoned, and discussed under S-8 below. |
| No unfinished work was lost by the two `git add -A` sweeps / the `LIKE` cleanup | `git log HEAD..<each worktree branch>` | **TRUE.** All ten agent branches are fully merged; working tree clean; zero `TODO`/`FIXME` in ~100 source files; exactly one honest `not implemented yet` (S-2). |
| M3 (concurrent double-confirm) is fixed | `21-code-review.md` | **TRUE and done properly** — `confirmRecord` returns a rowcount, `confirm.ts` treats 0 rows as "someone else won", plus two new concurrency tests (`AC-S2.confirm-concurrency`, `AC-B3.unsubscribe-concurrency`). |
| Fixtures are honestly pinned `verified: false` | `test/fixtures/providers/manifest.json` | **TRUE**, and the manifest names the exact unknown that RT-01 turns on. |

This matters because it means the *numbers* in the record can be trusted. The problems below are
not padding or fabrication — they are gaps between "the tests pass" and "this works in the world",
and one inconsistency of reasoning.

---

## FATAL — I would not let these ship

### C-1. RT-01 (CRITICAL) is recorded as closed. Under the red team's own premise, it is not.

`docs/progress.md`: *"RT-01: the authserv-id rule now applies on every auth-results path."*
`13-orchestrator-decisions.md` Round 8 and the §6.2 amendment say the same. Read
`apps/api/src/adapters/mailgun/authResults.ts` and the fix is narrower than the sentence:

- JSON-shape field → any `pass` **downgraded**.
- `x-mailgun-authentication-results` → **dropped**.
- `Authentication-Results` **header**, authserv-id matched → `pass` **downgraded**, with the
  stated reason: *"our authserv-id is Mailgun's own public, documented identifier — a header
  claiming it is not proof our MX wrote it."*
- `fields['authentication-results']`, Shape B, authserv-id matched → **`pass`, trusted verbatim**
  (line 213). This is the only path in the system that can produce a `pass`.

That is the same evidence — a public, guessable string — reaching **opposite conclusions on two
paths**. And the path that keeps its trust is precisely the one RT-01 demonstrated is
attacker-writable: *"Mailgun posts every MIME header of the incoming message as its own form
parameter."* If that premise holds, a sender writes

```
authentication-results: mx.mailgun.org; spf=pass smtp.mailfrom=shop.co.il; dkim=pass header.d=shop.co.il; dmarc=pass header.from=shop.co.il
```

into their own message and the gate returns `pass` — a spoofed From mints a subscriber and
collects a file, which is the original exploit verbatim.

**Why the regression suite doesn't catch it.** The three field forgeries `RT-01.test.ts` iterates
are a *foreign* authserv-id, *no* authserv-id, and the JSON shape. The one case that matters —
**a field carrying our own authserv-id, with no contradicting header** — is not among them. Case 7
tests exactly that string, but on the **header** path. The fix fits the test; it does not fit the
attack. This is the sharpest instance of the ledger's own row 29 lesson.

**The mitigation on file is ceremony, not a control.** Requiring an operator to type
`MAILGUN_INBOUND_AUTHSERV_ID` in production (`config.ts:317`) does not make the value secret — the
operator has to type whatever Mailgun's MX actually stamps, which is public.

**What would close it.** One of:
1. A captured live route POST that settles which field name Mailgun owns and strips on input. This
   is a 15-minute Phase-9 task and it is the *only* thing that can settle it; until it exists the
   correct posture is **downgrade the field path too and quarantine everything**, i.e. fail closed
   on the unknown rather than fail open on it.
2. Or stop depending on a header at all: `store()` the raw MIME and verify DKIM ourselves.

**Founder impact:** do not point a real Mailgun route at this system until this is settled. Nothing
else on this list changes the risk of a spoofed request minting consent records under Israel's
₪1,000/message regime.

### C-2. The retention invariants are implemented and never run.

`13-orchestrator-decisions.md` G4 flagged this on 2026-09-08 and routed it to devops/platform.
**It is still open at HEAD, and no devops/platform work exists in the repository at all.** I
grepped every enqueue of the four purge kinds: the *only* call sites are
`test/integration/foundation.test.ts`, `AC-S5.pending-ttl-purge.test.ts` and
`RT-08.webhook-triple-body-binding.test.ts`. Nothing schedules them; `worker.ts` sweeps job leases
and nothing else.

Consequences the record does not state:

- **AC-S5 is claimed closed and is not satisfiable in a deployment.** `progress.md` lists
  "AC-S1,S2,S3,S5,S6" as closed for Phase 2. AC-S5 passes only because a test enqueues the job by
  hand. Forged/never-confirmed PENDING rows accumulate forever.
- **PRD §9's "Short retention on raw inbound + pending rows" — an invariant that may only be made
  stricter — does not execute.** Raw inbound bodies (regulated PII under Amendment 13, the
  obligation the advisor confirmed is still live) are retained indefinitely.
- `webhook_nonces` grows unboundedly, and RT-08's fix (below) rests on a sweep that never runs.

The commit message for `591daab` says "the unscheduled purge jobs are a bring-up blocker."
`progress.md` — the file a founder actually reads — never says it. Nor does the acceptance record.

### C-3. There is no way to onboard a customer, and no way to create their inbound address.

PRD §6 MVP item 1 is *"Platform domain + a per-customer inbound address provisioned via Mailgun
Routes."* In the tree:

- **No signup, no tenant-creation, no user-creation route.** The full API surface is 35 routes
  (`routes.manifest.ts`); the only `INSERT INTO tenants` in the repository is
  `scripts/seed-dev.ts`, and the only `INSERT INTO users` is inside the password-reset path.
- **`ensureRoute` — the Mailgun Routes provisioning call, the thing that makes
  `cust-<slug>+subscribe@` exist — is implemented in the adapter and called by nothing** outside
  its own contract test. Verified by grep across `src`, `test` and `scripts`.
- D8's "support-assisted single opt-in" has no support surface: no admin route, no script. AC-S6's
  *"a customer may switch to single confirmed opt-in"* has **no code path at all**; the settings
  screen displays the mode read-only.
- The owner-curated allowlist and the file-request approval queue *are* built (`dashboard/inbound.ts`),
  so this is not a general gap — it is specifically the provisioning seam that was never wired.

This is not a polish item. On the day the founder has a first customer, the operation is: open
psql, insert a tenant, insert a user, hand-create a Mailgun route in their web console, hope the
pattern matches `resolveAddress.ts`'s grammar. A top-tier team would have built the ten-line
provisioning path and one test rather than leaving the MVP's first bullet as a manual runbook that
does not exist.

---

## SERIOUS

### S-1. The org identified its highest-value unknown, flagged it, and then built past it anyway.

**F5 — "can the buyer reach the dashboard at all?"** is rated by the architect (§12.8: *"the
concern I would raise first"*) and by the orchestrator (*"the architect and I both rate this the
highest-value unknown"*) as the top open question. The whole product thesis is that this audience's
browsers cannot open arbitrary domains; if a meaningful share of *buyers* are filtered,
`app.swenlly.com` is unreachable and the dashboard is the wrong surface.

The build then spent Phases 3, 8 and the composer/files screens — essentially the entire frontend
budget, plus 112 web tests and a whole visual system — on that dashboard, and recorded D9 (the
email digest, *"the natural hedge for founder question F5"*) as **"designed, not built."**

`05-kickoff-brief.md` says: *"where you believe a decision is wrong, say so and wait — do not
silently build something else."* The org said so, and did not wait. `CLAUDE.md` §3 says to ask the
founder for genuine forks; this is the definitional genuine fork, it was correctly identified, and
then it was carried as a footnote through eight rounds of decisions while the work it gates
proceeded at full speed. The right move was a one-line question to the founder before Phase 3
started, and it was never asked — F1–F6 were *recorded* for the founder, not *put* to the founder.

### S-2. There is no production deployment story, and the architecture's own SPOF answer is undeployed.

No Dockerfile, no CI, no deploy manifest, no runbook, no backup/PITR plan, no alerting, no README.
`platform-engineer` and `devops-engineer` are on the roster and in the kickoff brief's team list;
neither produced an artifact. Concretely:

- **`PROVIDER_BLOB=s3` throws** (`composition.ts:75`, "not implemented yet"). Production must run
  `fs`. §3.1's entire justification for the blob-store port is *"Keeping our own canonical bytes
  means Google and Zoho are delivery channels, not the system of record… the difference between a
  bad week and an extinction event later."* On a container's local disk with no backup, the
  canonical bytes are **less** durable than the Drive copy they exist to insure against. The
  mitigation is currently anti-durable.
- **Anomalies are dashboard-only.** Nothing alerts an operator or the owner. Given that this
  system's characteristic failure is a *silently wrong success* (§0.3, the architecture's own
  words), a monitoring surface only a logged-in customer can see is not monitoring.

### S-3. The most likely week-one production failure is silent, has no signal, and has no recovery path.

Compose three facts: (a) `MAILGUN_INBOUND_AUTHSERV_ID` is now mandatory operator-typed with no way
to validate it before real mail arrives; (b) the C-1 downgrades mean any shape other than an exact
Shape-B match quarantines; (c) quarantine, correctly, **sends no mail to the sender** and there is
**no route or job that releases a quarantined message** — the approval queue in
`dashboard/inbound.ts` covers file requests, not quarantine.

So a single wrong string, or Mailgun simply posting the JSON shape, drops **100% of subscribes,
confirmations, unsubscribes and file requests** in silence. The would-be subscriber hears nothing;
the owner sees anomaly rows on a screen they may not be able to open (S-1); nobody is paged; and
nothing can be replayed once the raw body TTL fires — except that the TTL doesn't run either (C-2),
which is the one accident in the system's favour. There should be an observe-only bring-up mode
and a quarantine-release path before the first live route exists.

### S-4. The QA gate never ran, and it is the gate that would have caught C-2.

`CLAUDE.md` §6 Step 4 lists **qa-engineer first** — *"does it actually work? tests, edge cases."*
`docs/review/` contains appsec, code review, and red team. There is no QA report and none in git
history. Trust & Safety produced code but no report either. The consequence is structural, not
bureaucratic: **every acceptance test in the tree was written by the engineer who wrote the code it
tests.** That is exactly the condition under which "AC-S5 passes because the test enqueues the job"
survives. An independent QA pass asks "does this criterion hold in a deployment?", which is the
question nobody asked about any of the four purge jobs, about `ensureRoute`, or about `PROVIDER_BLOB=s3`.

The proof-gate spine is the org's central claim about itself. Running six of seven applicable gates
and reporting the result as though all ran is the kind of thing this critique exists to name.

### S-5. Three decisions the orchestrator resolved itself were product decisions in disguise.

The governing rule was *"strictly stricter, or the only implementable reading."* Measured against it:

- **A3 (unknown-requester → confirm) — legitimate conclusion, illegitimate reasoning, and a real
  product cost that was never priced.** The reasoning is wrong: `00-README` says *"When two sources
  conflict, the **higher** rule here wins"* and lists rule 1 (PRDs win) above rule 5 (research/03 is
  authoritative for safety). The decision record inverts that explicit tiebreak by appealing to
  specificity — *"rule 5 is the narrower, controlling one."* That is a convenient reading, and it is
  a dangerous precedent: it lets any future agent override a committed PRD by citing a research doc.
  The *sound* argument was the one made second — AC-F7's "allowlist/confirm status" is inside the
  PRD, so the control survives on the PRD's own terms. Rest it there and delete the precedence
  argument. Separately, the cost was asserted, not measured: *"in practice this affects almost
  nobody, because Button B is pressed by the tenant's own subscribers."* Forwarding is the primary
  organic growth channel in this community — the red team names it as the cheapest token source
  precisely because it is normal — so A3 taxes the viral loop. That is a growth-versus-risk trade
  on a hole whose worst case is "a stranger receives a file the customer deliberately mass-mailed."
  It is the founder's call, not the orchestrator's.
- **A3 + RT-06 compounded, with no designer in the loop.** UX §4.6 promised *"the step never repeats
  for them."* A3 reinterpreted the flow; RT-06 re-scoped it to per-file. Both individually correct;
  together they mean an unknown requester now pays a three-message round trip **per file, forever**,
  in a product whose entire promise is that email is the frictionless transport. Nobody re-ran the
  flow past the product-designer after the second reinterpretation.
- **D8 (single opt-in becomes support-assisted).** Defensible as consent-stricter. But it silently
  deletes half of AC-S6 and, as shipped, "support-assisted" means "not built" (C-3). If the answer
  is "we won't ship self-serve single opt-in", amend AC-S6 and say so; don't leave an acceptance
  criterion half-true.

For contrast, and to be fair: **E6 (bounce → 365-day suppression + an irreversible `BOUNCED`
status) and A5 (retire ≠ revoke) are both genuinely better than the literal PRD** and were reasoned
correctly. RT-06's per-file trust is straightforwardly right.

### S-6. "The delivery lane is pluggable" is architectural readiness, not a fallback.

ADV3 is real in the code — `DeliveryLane`, the registry, placeholders instead of URLs, both halves
of the kill switch, resolution at send time. That is good work and it does convert a rewrite into a
config change. But the risk it was built for is *"NetFree de-whitelists the Zoho public link"*, and
what the config change buys you is: **the attachment lane for files under ~15 MB, and an honest
refusal above it.** There is no second `PublicLinkPort` adapter, and no research doc names a
candidate alternative host known to pass NetFree. So if the #1 external risk fires, the
filtered-internet audience — one of the two audiences the product is defined by — loses large-file
delivery entirely, and the platform's answer is a polite Hebrew error message. The architecture is
ready for a replacement that does not exist. Finding and spiking one candidate alternative is a
half-day and belongs on the P0 list next to the Zoho spike.

### S-7. `/healthz` returns 200 against a database that does not exist.

Found by accident, and it is the same false-green class as ledger row 37 (the boot check answered
by a stray process). My first boot-check run pointed at `swenlly_boot_crit` **before I created it**.
The process booted, logged `http.listening`, and the script reported **18 of 23 checks green** —
including `GET /healthz`, `GET / serves the dashboard`, `GET /api/home without a session is 401`
and every CSP/header assertion — before failing at the first check that touches a table. A liveness
endpoint that cannot tell you the database is missing is a monitor that will page nobody during the
one outage it exists for. The team learned this lesson four weeks of commits ago on a different
surface and wrote it down without generalising it.

### S-8. RT-08 was mitigated and reshaped, not closed — and the record says "closed".

The rewrite of `RT-08.webhook-triple-body-binding.test.ts` (135 insertions / 33 deletions) is
**disclosed in full, in the file, with a genuinely correct argument** about why the finding's two
preconditions cannot both hold under any real fix. I want to be explicit that this is the right way
to change a red-team test, and the ledger row about it is the best row in the file.

That said: the test's title changed from *"a replayed triple carrying a DIFFERENT message must
still be refused"* to *"the two windows cannot abut."* The underlying property — Mailgun's HMAC
covers `timestamp+token`, not the body — is unchanged and remains an accepted risk (§10.4). The
compensating control is the nonce, whose sweep is one of the four jobs nothing schedules (C-2). The
honest line is "RT-08 is mitigated with margin, and its compensating sweep is not yet wired," not
"all eight findings closed."

---

## MINOR

- `scripts/boot-check.sh` requires a pre-built `apps/web/dist` (gitignored) and a pre-migrated,
  pre-seeded database. Neither is in its header comment, so the "verify it actually runs" gate is
  not runnable from a clean checkout as documented. (I had to derive both.)
- `apps/web/public/fonts/README.md` points at `apps/web/test/no-remote-assets.test.ts`, which does
  not exist; the gate is in `css-gates.test.ts`.
- Architecture §1 and §8 promise a Playwright dashboard smoke lane and `test/e2e`. Neither exists,
  and no decision record defers it. The "invisible automation is unusable" risk (PRD §10 risk 3,
  the top *design* risk) is currently validated only by component tests.
- PRD §10 risk 3's own mitigation — *"test with real Haredi users early"* — has not happened and is
  not scheduled. For a product whose #1 risk is Cagan-usability, that is the missing experiment.
- Rate gate: `domain:<d>|tenant:<t>` is metered but bare `domain:<d>` is not, so one attacker domain
  can still spend N tenants' budgets in parallel. RT-05's fix is 90% there.
- `@fastify/multipart` is still a declared, unimported dependency (appsec L-2, not actioned).
- `pkill -f "$ROOT/apps/api/src/main.ts"` in `boot-check.sh` is path-scoped, which is the fix, but
  it will still kill a concurrent legitimate `npm start` from the same checkout.

---

## What is genuinely good — stated plainly, because it is unusual

1. **The numbers are true.** I re-ran everything and found no discrepancy. 807/807, 0 skipped, 0
   todo, 23/23 boot checks. In a build this size that is rarer than it should be.
2. **The honesty discipline is the best thing here.** `manifest.json`'s `verified: false` with a
   contract test guarding the flag; the explicit live-credential list that QA "must not claim"; the
   fonts README that says exactly what is degraded without the binaries; `not implemented yet`
   thrown instead of a stub; and — the strongest signal — `progress.md` **publicly correcting its
   own previous boot-check claim**. An org that corrects its own record in the record is one whose
   record can be trusted, which is why C-2's silent omission from `progress.md` stands out.
3. **The invariants are in the schema, not in the code.** Partial unique index for one active copy;
   composite FKs because FKs bypass RLS; `security_invoker` on every view; `FORCE ROW LEVEL
   SECURITY`; `swenlly_system` denied tenant tables at GRANT level, not policy level; the
   `subscribers_guard_status` trigger. Forgetting is structurally impossible rather than
   conventionally discouraged. This is the part of the design most likely to still be right in a
   year.
4. **The red-team gate was run honestly and its tests were kept in tree red.** Six of eight are
   additive-only at HEAD; the two that changed are stronger and disclosed. Nobody quietly deleted an
   assertion to get to green.
5. **Fixes came with tests, not comments.** M3 got a rowcount guard *and* two new concurrency tests.
   The three self-caught Phase 5–7 defects (72-column send refusal, the single-lane AC-F7 view, the
   pacing clock mismatch) are all regression cases now.
6. The Sharing Engine, the D6 Hebrew matcher, and the job lease/fencing design are each better than
   the requirement asked for, and each states its own accepted tradeoff in its header.

---

## The self-improving loop — is `lessons.md` lessons, or a diary?

**Content: excellent. Form: drifting into a diary, and starting to hide its own best rules.**
`CLAUDE.md` §7 specifies *"one line: symptom → root cause → the rule that prevents it."* Rows 37,
44, 47 and 48 are five-to-nine-line essays. At 40 rows and growing, nobody will "check future work
against" this file — which is the loop's entire purpose. The failure is already visible: **five
separate rows are the same rule, and because they are five rows nobody generalised it.**

**Promote to `CLAUDE.md` culture (three):**

1. **"A gate that has never been observed to fail has not been tested."** Rows 23 (a view that
   answered for one lane), 24 (pacing that never fired), 29 (a lint rule that could not fire), 36
   (an idempotency key that was a no-op) and 37 (a boot check answered by a stray process) are five
   instances of one rule — and S-7 above is the sixth, found today. Every control ships with a test
   that makes it *fire*, not only one that watches it stay quiet.
2. **"A trust rule is applied at every entrance to the value it protects; and an UNVERIFIED
   assumption a security control rests on is a blocker, not a footnote."** Row 38, still the most
   expensive lesson in the file, and C-1 shows it is still not fully obeyed. It belongs in culture
   precisely because obeying it *once* is not obeying it.
3. **New, not yet in the ledger: "Implemented is not wired. A job nobody schedules, an adapter
   nobody calls, and a provider mode that throws are all zero."** C-2 (four purge jobs), C-3
   (`ensureRoute`), S-2 (`PROVIDER_BLOB=s3`). Any AC closed by a mechanism must name the thing that
   *runs* the mechanism in production, or it is not closed.

**Demote out of the ledger and into code comments (noise, in the "dilutes a checkable list" sense —
each is a real bug, none is a rule that generalises):** row 32 (`Promise.all` over a `Tx` — a `pg`
fact that belongs next to `withTenant`), row 33 (`Intl.DateTimeFormat('he-IL')` — belongs in the
formatter), row 34 (the grep gate flagging its own comment — a good anecdote, a one-project rule).

Also missing: **the ledger records no lesson from the process failures themselves** beyond the two
orchestrator self-catches. Two agents were killed mid-work by spend limits and a gate (QA) never
ran. "A gate that was skipped is reported as skipped, never absorbed into 'the suite is green'"
is the lesson, and it is not on file.

---

## The honest one-paragraph status a founder should hear

**Built:** a complete, unusually well-disciplined single-tenant-per-customer email platform —
inbound webhook with signature/replay/rate gates, a fail-closed DMARC gate, double opt-in with an
audit-grade consent log, filter-safe broadcasts with spam-law labelling and paced sending, the
two-button file share with a working Sharing Engine, a Hebrew/RTL dashboard, and 807 passing tests
that I re-ran and confirmed. **Proven:** everything above **against deterministic fakes and a real
Postgres**; the tenant boundary and the consent invariants are enforced by the database, not by
convention; the process really boots and serves the app. **Not proven — and this is the whole other
half:** nothing has ever touched Mailgun, Brevo, Google Drive or Zoho; no message has landed in a
real filtered inbox; no NetFree device has opened a Zoho link; and the one assumption the entire
safety story rests on (which Mailgun field is provider-written) is still unverified and is the
subject of a Critical the record wrongly calls closed. **Deferred, some of it invisibly:** customer
onboarding and inbound-address provisioning are not built; the four retention jobs exist but nothing
runs them; there is no deploy, backup, CI or alerting story at all; production blob storage is a
local directory. **Risky:** the buyer may be behind the same filter as their audience — the team's
own #1 unknown — and the entire frontend was built before asking; and if NetFree de-whitelists
Zoho, the pluggable lane degrades to "no large files for half the audience." **Next, in order:**
(1) capture one live Mailgun payload and settle C-1; (2) answer F5 with one question to the founder;
(3) build tenant provisioning + a purge scheduler; (4) run the QA gate that was never run; (5)
then the three P0 live spikes.

`docs/progress.md` implies something meaningfully sunnier than that: read straight through, it reads
as a finished MVP with two known live-only gaps. The gap between those two paragraphs is this
report.

---

## Verdict

**FIX-THEN-SHIP the software; RETHINK the readiness framing.**

Ship-blocking, in order: **C-1** (settle the Mailgun field against a captured payload, or downgrade
the field path and fail closed until you can), **C-2** (schedule the four purge jobs), **C-3**
(build tenant + Mailgun-route provisioning). Then run **S-4** (the QA gate that never ran) against
the fixed tree, put **F5** to the founder before another frontend hour is spent, and give **S-3** an
observe-only bring-up mode and a quarantine-release path.

Nothing here is a judgement on the engineering, which is good and in several places better than the
brief required. It is a judgement on three specific claims that outran their evidence and one
question the team correctly identified and then walked past.

*I re-check on request once C-1, C-2 and C-3 are closed.*
