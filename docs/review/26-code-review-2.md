# Code Review — Second Pass (fresh eyes)

**Reviewer:** code-reviewer (fresh context). **Scope:** `git diff bbffd89..HEAD` for
`apps/api/src`, `db/`, `scripts/`, `.github/`, `Dockerfile`, `apps/api/test`. Covers fix rounds
1–4, the QA fixes, the trust-safety defenses (RT-01..08, RT2-01..09), devops (CI/Docker), and docs.
**Not re-reviewed:** anything outside `bbffd89..HEAD` (e.g. `unsubscribe.oneclick.ts`,
`filterLint.test.ts` — both unchanged in this range) or files belonging to the three parallel
worktrees (e.g. a stray `scripts/perf-lib.ts` seen mid-review, ignored per instructions).

**Method:** static reading against `docs/design/13-orchestrator-decisions.md` (rounds 5–10),
`docs/lessons.md` (last ~20 rows) and `CLAUDE.md §3`, plus two live probes run against a scratch
template (`swenlly_tmpl_cr2`, dropped after use): one `node --test` acceptance probe against the
real pipeline, one standalone `parseConfig()` call. Both probes are described inline below and were
not left in the tree.

---

## Must-fix

### 1. `config.ts` — every production hardening check is skipped by `NODE_ENV=development`, not just an *unset* `NODE_ENV`. **VERIFIED** (reproduced).

**Where:** `apps/api/src/config.ts:370` (`if (e.NODE_ENV === 'production')`) guards the
`SESSION_SECRET`, both webhook path-secret checks, and the RT-01 `MAILGUN_INBOUND_AUTHSERV_ID`
check. The RT2-09 fix (`config.ts:352-368`, `nodeEnvUnset`) only widens the net for the case where
the raw env var is **absent** (`undefined`/`null`/`''`). It does not touch the block at line 370,
which still tests the *parsed* `e.NODE_ENV` literally against `'production'`.

**Failure scenario, reproduced with a standalone `parseConfig()` call:**

```js
parseConfig({
  NODE_ENV: 'development',                 // explicit, not unset
  PROVIDER_INBOUND: 'mailgun', PROVIDER_OUTBOUND: 'brevo',
  APP_BASE_URL: 'https://app.swenlly.com', // real, non-loopback
  DATABASE_URL: '...', DATABASE_SYSTEM_URL: '...',
  MAILGUN_WEBHOOK_SIGNING_KEY: 'real', MAILGUN_API_KEY: 'real',
  BREVO_API_KEY: 'real', BREVO_WEBHOOK_TOKEN: 'real',
  // SESSION_SECRET, INBOUND_WEBHOOK_PATH_SECRET, DELIVERY_WEBHOOK_PATH_SECRET,
  // MAILGUN_INBOUND_AUTHSERV_ID: all left at their schema defaults
});
```

boots cleanly and returns:

```json
{
  "sessionSecret": "development-session-secret-not-for-production",
  "inboundWebhookPathSecret": "dev-inbound-hook",
  "deliveryWebhookPathSecret": "dev-delivery-hook",
  "authservId": "mx.mailgun.org"
}
```

with live Mailgun **and** live Brevo wired, a real internet-facing `APP_BASE_URL`, and every
"unguessable" value at its public, documented default. `SESSION_SECRET` known ⇒ an attacker can
forge a valid session cookie for any user (full auth bypass, `http/cookies.ts` signs sessions with
this value). `INBOUND_WEBHOOK_PATH_SECRET`/`DELIVERY_WEBHOOK_PATH_SECRET` known ⇒ the "32-byte
random path segment" architecture §6.1 step 7 relies on for the webhook's only access control is
`dev-inbound-hook`/`dev-delivery-hook` — an attacker can POST directly to the inbound/delivery
webhook paths without going through Mailgun/Brevo at all.

This is exactly the class of bug RT2-09 (`docs/review/23-red-team-pass2.md`) was raised against —
"liveness must be inferred from what the process is configured to talk to, not from a label the
deployer may not have set" — and the file's own comment at line 350-355 states that principle in
those words, but the shipped fix only applies it to the *unset* case, leaving the much more likely
deployer mistake (`NODE_ENV=development` copy-pasted into a real deploy manifest, or simply never
changed from a framework's own default) completely open. `NODE_ENV=test` is separately closed
(any live provider + `NODE_ENV=test` is refused unconditionally), so the only gap is `development`
with live wiring.

**Fix:** gate every check currently keyed on `e.NODE_ENV === 'production'` (line 370's block) on
the SAME "is this actually live" predicate the `nodeEnvUnset` branch already computes
(`live.length > 0 || !isLoopbackUrl(e.APP_BASE_URL)`), not on the literal string `'production'`.
Concretely: hoist that predicate once, and use it (OR'd with the explicit `production` check, for
clarity) for the `SESSION_SECRET`, both webhook-path-secret, and `MAILGUN_INBOUND_AUTHSERV_ID`
checks. Add a `config.test.ts` case mirroring the existing "unset NODE_ENV + live provider" test,
but with `NODE_ENV: 'development'` set explicitly.

**Erratum (fix round 6B, backend-engineer, `docs/review/28-red-team-pass3.md` RT3-06):** the
"`SESSION_SECRET` known ⇒ an attacker can forge a valid session cookie for any user (full auth
bypass)" sentence above does not hold up against `http/cookies.ts`. Sessions are opaque, randomly
generated ids resolved against a database row — nothing about the session token is derived from,
or verifiable against, `SESSION_SECRET`. That secret is used in exactly one place,
`csrfTokenFor(sessionKey)`, to derive a CSRF token from a session key the caller must already
possess (i.e. must already be authenticated). Knowing `SESSION_SECRET` alone lets an attacker
compute the right CSRF token for a session they can already see — it forges nothing on its own and
grants no session. The fix this review asked for (gate the check on liveness, not the `production`
label) was correct and shipped; the stated impact of the pre-fix gap was overstated. The values
that actually matter on this path are `INBOUND_WEBHOOK_PATH_SECRET` and
`DELIVERY_WEBHOOK_PATH_SECRET` (the webhook's *only* access control, §6.1 step 7) and
`MAILGUN_INBOUND_AUTHSERV_ID` (§6.2's whole auth-results defense) — both correctly named above,
and both still true impact statements. See RT3-06's regression file
(`apps/api/test/unit/RT3-06.liveness-gate-node-env-test.test.ts`) for the corrected record and for
confirmation that the same-review-found `NODE_ENV=test` note above (*"NODE_ENV=test is separately
closed (any live provider + NODE_ENV=test is refused unconditionally)"*) still holds at HEAD: a
live provider under `NODE_ENV=test` refuses to boot regardless of `APP_BASE_URL`'s loopback
status, verified live in fix round 6B.

---

### 2. `rateGate.ts:240` — `checkPreAuthRate`'s "claimed `dmarc=pass`" exemption is spent by a forgery that costs nothing beyond typing four more clauses, reopening RT-04's unmetered flood for exactly that traffic. **VERIFIED** (reproduced).

**Where:** `apps/api/src/domain/inbound/rateGate.ts:240`:
```js
if (input.claimedDmarc === 'pass') return { allowed: true, breached: null };
```
`input.claimedDmarc` is `message.auth.dmarc`, computed by `readAuthResults` (`authResults.ts`)
**before** the auth gate's C-1 interlock is ever consulted. Per that file's own RT2-02 residual
(explicitly documented, `authResults.ts:105-118`), a `Shape B` field carrying the full clause set
(`spf=`, `dkim=`, `dmarc=pass`, `header.from=`) with our own — public, documented — authserv-id is
"byte-for-byte identical to what a genuine Mailgun-computed field... would produce," and
`isCompleteDmarcPass` (`authResults.ts:223`) only requires SPF/DKIM to be **present**, not
individually passing. So `message.auth.dmarc === 'pass'` is trivially forgeable by anyone who
knows the authserv-id (which is `mx.mailgun.org` by default, and the codebase's own comments call
it "not a secret"). The comment justifying the exemption ("a real pass is not free for an attacker
to produce," `rateGate.ts:223`) is contradicted by the file its own reasoning cites.

**Reproduced** with a probe acceptance test (not left in the tree) against the shipped default
posture (`INBOUND_AUTHRESULTS_VERIFIED=false`): 20 messages, each carrying a forged full-shape
`authentication-results` field claiming a domain the sender does not own, all bypass
`checkPreAuthRate` (`preAuthLimited: 0`) and all reach stage ② unmetered (`quarantined: 20`). Under
the pre-RT2-03 design this traffic would have been dropped after `RATE_LIMIT_TENANT` messages;
under the shipped exemption it is **never** throttled by this meter regardless of volume, for the
one traffic class stage ①.5 exists to bound (traffic that cannot pass the real auth gate). Because
RT2-07 also removed the forensic-write ceiling, the combination means this specific forgery is now
the single unmetered path stage ①.5 was built to close for RT-04, at a forgery cost of a few dozen
extra characters — not a live-payload-only residual like the auth **gate's** own analogous gap
(which the C-1 interlock correctly holds closed).

**Fix:** the exemption should not trust `claimedDmarc==='pass'` on its own; it should only exempt a
verdict this file can actually stand behind — i.e. gate it on the SAME `authresultsVerified`
posture the auth gate uses (`pipeline.ts` already has `config.authresultsVerified` in scope at the
call site), or drop the exemption's threshold to something the RT2-02 fix does not already
concede is forgeable (e.g. require BOTH sources — field AND header — to agree on `pass`, which
`readAuthResults` already computes for `ambiguous` and is much more expensive to forge). Whatever
the mechanism, the residual should be stated with the same honesty `authGate.ts`'s C-1 comment
uses, not asserted as "not free."

---

## Should-fix

### 3. `db/roles/roles.sql:43` — `pg_signal_backend` is granted to `swenlly_owner` unconditionally, including in production (per `docs/30-runbook.md`), for a need that only exists in the test harness. **Plausible** (confirmed the grant is unconditional and that the runbook applies this file to restored/production databases; not exploited live).

`pg_signal_backend` lets its holder call `pg_terminate_backend()`/`pg_cancel_backend()` on **any**
non-superuser backend in the **whole cluster**, not just backends connected to the tenant's own
database. The file's own header says `swenlly_owner` "owns the schema; runs migrations. Nothing
else uses it" — i.e. it is not used at request-serving runtime, which narrows the blast radius
considerably — but the grant itself is not scoped to test/CI: `docs/30-runbook.md:432-435`
instructs operators to apply this same file against a **restored production database**, and
`db-up.sh`/`ci-local.sh` apply it unconditionally too. The comment justifying the grant
(`roles.sql:35-42`) is entirely about the test harness's `DROP DATABASE ... WITH (FORCE)` need; it
does not address why a role with no production runtime use should carry a permanent, cluster-wide
termination capability in a production cluster (relevant if that Postgres instance is ever shared
with other apps/tenants, e.g. a managed multi-database RDS instance).

**Fix:** scope the grant to test/CI only (e.g. a separate `db/roles/roles.test.sql` applied by
`db-up.sh`/`ci-local.sh` but not by the production migration runbook), or replace it with a
narrower `SECURITY DEFINER` wrapper function that only terminates backends whose `usename` is
`swenlly_app`/`swenlly_system` on the caller's own database, rather than blanket
`pg_signal_backend`.

### 4. `Dockerfile:82-83` — the single shared `HEALTHCHECK` always fails for `ROLE=worker` containers; the comment's pointer to a resolution does not exist. **Verified by reading** (confirmed `app.ts`'s `listen()` never calls `http.listen()` for `ROLE=worker`, and confirmed `docs/design/16-deploy.md` contains no healthcheck/compose note despite the Dockerfile comment citing one; not run under a live Docker daemon, per the file's own note that none is available in this environment).

```dockerfile
HEALTHCHECK ... CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz')..."]
```

The Dockerfile's own comment (line 78-81) says: "ROLE=worker with no HTTP server at all — see the
compose note in docs/design/16-deploy.md." `apps/api/src/app.ts:206-217` confirms `listen()` only
calls `http.listen()` when `role === 'web' || role === 'both'`; a `ROLE=worker` process never binds
a port at all. I grepped `docs/design/16-deploy.md` and the rest of `docs/` for any healthcheck/
compose override addressing this and found none — the pointer in the Dockerfile comment is to a
note that was never written. Every `docker run -e ROLE=worker ...` container built from this image
will report `unhealthy` after `--start-period=10s` + `--retries=3`, permanently, for its entire
life — not a transient boot race. Any orchestrator that acts on container health (restart-on-
unhealthy policies, load-balancer/service-mesh readiness gates, plain `docker ps` health columns
ops relies on) will either loop-restart every worker or bury a real problem under permanent,
expected-red noise.

**Fix:** make the healthcheck role-aware (branch on `$ROLE` inside the `node -e` script: for
`worker`, check something else — e.g. a liveness file the worker loop touches every tick, mirroring
`lastTickAt()` — or disable the container-level `HEALTHCHECK` for the worker role via a compose/
run-time override and say so explicitly in `docs/design/16-deploy.md`, which is what the Dockerfile
comment currently claims already happened).

---

## Nice-to-have / low severity

### 5. `provision.ts:56-76`/`137-147` — `assertNoSlugCollision` has a TOCTOU window under concurrent provisioning. **Plausible**, low real-world severity (tenant creation is operator-CLI-only; no HTTP path creates a tenant).

Under Postgres's default `READ COMMITTED` isolation (`db/pool.ts:66`, plain `BEGIN`), two
concurrent `provisionTenant` calls — one for `victim`, one for `victim-subscribe` — can each run
`assertNoSlugCollision`'s `SELECT` before the other's `INSERT` commits, so neither sees the other,
and both commit, reproducing the exact RT2-06 collision the function exists to prevent at
registration time. `resolveAddress.ts`'s RT2-06 runtime backstop (older tenant wins) still applies
if this happens, so the address-hijack itself remains closed — this is a defense-in-depth gap, not
a live vulnerability, and it requires two *operators* racing the same CLI (there is no HTTP/self-
serve path to `provisionTenant`, confirmed by grep). Low priority given the trust level required to
exploit it, but worth a one-line fix: wrap the check+insert in `SELECT ... FOR UPDATE` on a
canonicalized lock (e.g. `pg_advisory_xact_lock` on a hash of the slug family) or run provisioning
at `SERIALIZABLE`.

### 6. `confirm.ts`'s `sendClarificationOnce` (`confirm.ts:173-202`) can write two `subscribe.clarification_sent` audit rows under a genuine concurrent race; the actual mail stays deduplicated. **Plausible**, cosmetic.

Two inbound pipeline runs processing two near-simultaneous ambiguous replies for the same
subscriber can both pass `countAudit(...) === 0` before either's `audit()` write commits, so both
proceed to `enqueueMail`. The **mail** does not double-send — `enqueueMail`'s idempotency key
(`clarify:<subscriberId>`) is deduplicated at the DB level by `jobs_idempotency`'s
`ON CONFLICT DO NOTHING`, and this is a true concurrent race so the first job cannot have reached
`done` yet (the case that key's partial index does not protect). The only residual is a duplicate
audit-log row, which is append-only bookkeeping, not a functional or security defect. Not worth
blocking on; if it's worth closing, do so with the same `WHERE state='pending'`-style rowcount
guard used elsewhere in this file, applied to a small dedicated table rather than the audit log.

### 7. `scripts/ci-local.sh:109` / `.github/workflows/ci.yml:124` — `boot-check.sh`'s port default (3999) is still the shared default the `docs/lessons.md` row-37 false-green incident was about; only the process-matching half of that lesson was fixed. Not a GitHub Actions risk (isolated runners), but a live risk in **this** shared sandbox where multiple engineer worktrees run concurrently.

`ci-local.sh` sets `PORT="${CI_LOCAL_BOOT_PORT:-3999}"` and the GitHub workflow hardcodes
`PORT=3999`. `boot-check.sh` itself correctly fixed the *other* half of the row-37 lesson
(`pkill -f "$ROOT/apps/api/src/main.ts"`, matched on this run's own absolute path, so it cannot
kill another worktree's process) — but the lesson's other prescribed fix, "pass an explicit,
non-default PORT per run," was never applied to either caller. On isolated GitHub Actions runners
this is harmless (one job, one VM). In this repository's own actual working model — three
engineers in parallel worktrees on one host, stated explicitly in this review's brief — two people
running `ci-local.sh`/`boot-check.sh` at the same moment will collide on port 3999, and (per the
row-37 mechanism) whichever server the port ends up bound to answers the other's curl checks. Low
severity because it is a CI-script hygiene issue, not a product defect, but it is the exact failure
mode already paid for once. Fix: derive the default port from `$$` or a caller-supplied label
rather than a fixed 3999.

### 8. `Dockerfile` ships `tsx` (a JIT transpiler) in the runtime image and runs TypeScript source directly in production. Documented, deliberate tradeoff (see the file's own header) — not a defect, flagged only so the tradeoff is visible in this review: every process start pays a transpile cost, and `tsx`/`esbuild` become a production runtime dependency, not just a dev one. No action requested.

---

## Verified clean (no issues found)

- **`authResults.ts` / `authGate.ts`** (RT-01, RT2-01, RT2-02, C-1 interlock): re-derived the logic
  by hand against the attacker's own sentence in each finding; the pre-downgrade agreement compare
  (RT2-01), the full-shape completeness requirement (RT2-02), and the interlock ordering (C-1) are
  all implemented as documented, with the residual honestly scoped to a case that genuinely needs a
  live payload. `evaluateAuthGate`'s `authresultsVerified = true` default is unreachable from
  production (grepped every call site).
- **`unsubscribe.ts`**: token/sender binding (RT-07) and the one-click ack suppression (RT2-08) are
  both correct; the `UPDATE ... WHERE status <> 'UNSUBSCRIBED'` rowcount guard correctly resolves
  the concurrent-trigger race.
- **`consent/records.ts` + `subscribe/confirm.ts`**: `confirmRecord`'s `WHERE state='pending'`
  rowcount guard and the caller's handling of a lost race are correct; combined with the job
  queue's idempotency key, "activate once, welcome once" holds under concurrency.
- **`lib/multipart.ts` decode order vs. `domain/files/upload.ts`'s `sanitizeFileName`**: the QA-03
  fix re-introduces literal CR/LF into a decoded `filename*`/`filename` value, which looks
  concerning in isolation, but the one live consumer (`http/routes/dashboard.ts`'s upload route)
  pipes the raw filename straight into `uploadFile`, which strips `\r\n\t\0` **before** anything
  else happens to the name — confirmed by reading the call graph, no header-injection or log-
  injection path exists. (The inbound webhook's own multipart attachments carry no such
  sanitization, but that field is dead — nothing in `domain/**` reads `InboundMessage.attachments`
  — and it is unchanged in this diff.)
- **Migration `0090` (settings key forward-fill)**: correctly prioritizes an existing canonical
  value over the legacy camelCase one in every field, including the boolean `advertising_label`
  (uses `->` not `->>`, preserving the JSON boolean type); `jsonb_strip_nulls` avoids writing an
  explicit `null` where neither key had a value. No data-loss case found.
- **`jobs/worker.ts` reaper + purge scheduler + migration `0100`**: `enqueue()`'s
  `ON CONFLICT DO NOTHING` with no explicit target applies to any violated unique constraint
  (Postgres's documented behavior for an unqualified `DO NOTHING`), so it correctly covers both
  `jobs_idempotency` (partial, live-only) and the new `jobs_idempotency_window_forever` (partial,
  `window-%`-only) without any application-code change — verified this is actually true of
  Postgres's `ON CONFLICT` semantics, not just asserted by the migration's own comment. All four
  purge kinds and the reaper are wired into `app.ts`'s `createWorker()` call regardless of `ROLE`
  (the worker object always exists; only `start()`/`tick()` invocation is role-gated), closing the
  C-2/lessons.md-row-50 "implemented is not wired" concern for real.
- **`resolveAddress.ts`'s RT2-05/RT2-06 tiebreak**: the "older tenant wins" comparison uses
  `created_at DEFAULT now()` (a transaction-start timestamp, not attacker-suppliable) and the only
  writer of `tenants` is the operator-only `provisionTenant`/CLI path (grepped for `INSERT INTO
  tenants`, one call site) — there is no way for an unauthenticated sender to influence which
  tenant is "older," so the tiebreak is not gameable by anyone who can only send mail.
- **CI workflow** (`.github/workflows/ci.yml`): role creation before database creation (correct
  ordering for `OWNER swenlly_owner`), the CI template and boot-check database are migrated
  separately and correctly, artifact paths and the npm cache (via `actions/setup-node`'s built-in
  lockfile-keyed cache) show nothing anomalous. Would pass on an isolated GitHub runner; see
  "should-fix" #7 for the one caveat that is specific to this repo's own multi-worktree sandbox,
  not to GitHub Actions itself.
- **RT-01, RT-02, RT-04 acceptance-test amendments**: read all three diffs in full against the
  orchestrator decision record (round 10) and `docs/lessons.md`'s row on "the same test proving a
  fix right can encode that fix's own blind spot." Each amendment adds coverage or narrows a claim
  with an inline, load-bearing proof (RT-04's "extra" block includes the counting argument for why
  no cap can satisfy both properties at once) rather than silently weakening an assertion. No
  coverage loss found. `dashboard-auth.test.ts`'s `TRUST_PROXY: 'true'` addition is correctly
  scoped and commented against the M-2 fix that made `trustProxy` opt-in. `filterLint.test.ts` is
  unchanged in this diff range and was not re-reviewed.

---

## Verdict

**Approve with fixes.** Two must-fix items are real, live-exploitable gaps in security controls
this same round of fixes was specifically built to close (#1 reopens the exact "every production
guard behind one label" class RT2-09 already named; #2 quietly undoes part of RT-04's own fix for
the cost of a few extra characters) — both should block a live deployment until closed, and #1 in
particular is more severe than anything closed in this round, since it hands out the session-
signing secret and both webhook path secrets on a plausible, easy deployment mistake
(`NODE_ENV=development`, not merely unset). Everything else — the security-critical logic this
round of fixes actually targeted (auth gate, rate gate scoping other than the one exemption above,
consent/confirm races, unsubscribe token binding, the purge scheduler, the settings migration) —
held up under a fresh, adversarial re-reading and two live probes. The should-fix and nice-to-have
items are real but bounded (operator-only surfaces, cosmetic duplication, CI ergonomics) and do not
need to block a merge.
