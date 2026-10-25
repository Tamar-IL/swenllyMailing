# AI Red Team — pass 4

**Target:** Swenlly System 1, branch `claude/swenlly-system-1-build-p27xzp`, tip `ef86039`
("Log the release UI, QA gate 2 and polish merges"), suite 1,182/1,182.
**Scope, as briefed:** only the surfaces fix round 6 and the polish round re-shaped — the release
path (single + bulk, `recordReleaseOutcome`, migrations `0160`–`0162`/`0180`–`0182`), the new
`users` read policy, the `0181` consent-proof view, the post-6A diagnostics, pre-auth
count-only, resumable provisioning, the `tenant-settings` CLI, and the digest aggregates.
**Environment:** own template `swenlly_tmpl_rt4` (37 migrations, `db/roles/test-roles.sql`
applied); `db:reset` / `db-up.sh` / `db-down.sh` never run.

**Verdict: FAIL.** Nine findings — one Critical, three High, four Medium, one Low — with nine
runnable regression files in `docs/review/regressions/rt4/`, every one red at `ef86039` for its
own reason. Passes 1–3 did not regress: `RT-0*`, `RT2-*`, `RT3-*` acceptance = **103/103**, the
RT3 unit files + `operatorAlerts`/`digest`/`dispatchDetail` = **52/52**.

The shape of this pass is different from pass 3's. Pass 3 found controls that were missing. Pass
4 found **four controls that exist, are documented as closed in the decision record, and do not
execute**: `materialize.ts` has no `trust_basis` predicate, `readDigestInput` hard-codes the
release count to `0`, `observed_authserv_header_corroborated` is never persisted, and the pre-auth
alert writes a field name nothing reads. Every one of them is `CLAUDE.md` §3's *"implemented is
not wired"* — and in three of the four the line that would have caught it (a `grep` for the call
site) was never run because a decision-record row said it was done.

---

## 1. The findings

### RT4-01 — CRITICAL. A forged quarantine backlog becomes a broadcast list, in one click

**Regression:** `docs/review/regressions/rt4/acceptance/RT4-01.forged-backlog-becomes-a-mailing-list.test.ts`

The chain, end to end, with no operator mistake anywhere in it:

1. Under the **shipped default** (`INBOUND_AUTHRESULTS_VERIFIED=false`) every message quarantines.
   `diagnoseQuarantine` records what the gate *would* have decided with the interlock on — and
   that reads `pass` for `authResults.ts`'s own documented residual: a full-shape
   `authentication-results` FIELD (`spf=`, `dkim=`, `dmarc=pass`, `header.from=`) carrying our
   own **public, documented** authserv-id. About eighty characters.
2. `would_have_been = 'pass'` is the *only* predicate `findBulkReleaseCandidates` selects on. The
   eligibility criterion of the bulk-release path is therefore 100% attacker-written text — as is
   `m.from_domain`, the optional `senderDomain` narrowing, which is the **claimed** domain and is
   never verified. An operator who narrows to `gmail.com` to "release only my real readers' held
   mail" narrows to whatever the attacker typed in a `From` header.
3. `GET /api/inbound/diagnostics` shows the operator `counts.pass = N` — the number
   `docs/30-runbook.md` §2 step 4 teaches them to read as *genuine mail the interlock is wrongly
   holding*. One `POST /api/inbound/quarantine/release` drains up to 200 rows.
4. For a `single_opt_in` tenant (decision **D8** — a real, support-assisted mode) each released
   subscribe **activates immediately**: `subscribers.status = 'ACTIVE'`, a `confirmed`
   `consent_records` row, `complete: true` on the AC-S3 certificate.
5. **`domain/broadcast/materialize.ts` does not filter on `trust_basis` at all.** Every one of
   those addresses is materialised onto the next broadcast — a `פרסומת`-labelled marketing
   message, at the PRD's own ₪1,000/message exposure, to people who never wrote to this tenant.

Reproduced verbatim: four forged messages → `counts.pass: 4` → one bulk call →
`rows: [activated_single_opt_in ×4]` → four `ACTIVE` subscribers with
`trust_basis='operator_release'` → `materializeRecipients` returns `recipientCount: 4` and
`broadcast_recipients` holds all four victim addresses. On a `double_opt_in` tenant the same call
still mints four consent records and **mails four confirmation requests to four addresses the
attacker chose**, in the owner's branding, with no rate scope that stops it (each forged `From` is
its own sender scope; 200 releases from one claimed domain went through in the cap test).

`docs/design/13-orchestrator-decisions.md` Round 11, RT3-02, records: *"AC-S4's join and the
digest counts treat `operator_release` as a distinct class."* Neither does. This is decision
**G5**'s own lesson — a decision recorded and not built — on the highest-consequence row in the
file.

**Fix is a product decision, not a patch** (I do not own it): either `materializeRecipients`
excludes `operator_release`, or an override-derived subscriber needs a second, separately-audited
confirmation before it is mailable. What must not survive is that *"an operator released this"*
and *"this person wrote to us from a DMARC-verified mailbox"* are the same fact to the send path.
Independently, the bulk path's eligibility signal should not be a value the sender writes — the
minimum honest change is that bulk release refuses any row whose `would_have_been` was derived
from an untrusted channel, and says so on the screen.

### RT4-02 — HIGH. A released row carries `operator_release` **and** `request_dmarc='pass'` at once

**Regression:** `.../RT4-02.release-stores-a-claimed-pass.test.ts`

RT3-02's fix is stated three times as a fact about the *stored verdict*: Round 11 —
*"the stored DMARC result stays the **real** one (`fail`/`absent`)"*; migration `0161` —
*"`operator_release` is its own accepted evidence kind, **never satisfied by rewriting
`dmarc_result` itself**"*; `release.ts` — *"the message's REAL verdict … is what every downstream
handler sees and records."*

There is no "real verdict" on a quarantined message. `message.auth.dmarc` is whatever
`readAuthResults` concluded, and with the interlock off the gate quarantines **regardless of that
conclusion** — including a message whose forged full-shape field made `auth.dmarc = 'pass'`. The
release copies it straight into `consent_records.request_dmarc`. Observed:

```
{"email":"victim0@bank.co.il","request_dmarc":"pass","trust_basis":"operator_release","state":"confirmed"}
```

`consent_records_confirmed_has_evidence` reads `(request_dmarc = 'pass' OR trust_basis =
'operator_release')`. With **both** disjuncts true the constraint stops distinguishing anything:
any event that loses or defaults `trust_basis` — a restore predating `0161`, a CSV for counsel, a
future migration's `DEFAULT 'dmarc_verified'`, a report selecting `request_dmarc` alone — silently
converts an audited override into a row byte-identical to genuine verified consent, and the CHECK
still passes. That is precisely the laundering RT3-02 set out to make unrepresentable.

Credit where due: the certificate **screen** is correct. `ReleaseVerdict`
(`apps/web/src/components/evidence.tsx`) refuses the green badge even when the stored verdict
reads `pass`. The *data* is not, and the data is what a regulator reads.

**Suggested shape of a fix:** either write the honest non-verdict on an override, or add
`CHECK (NOT (trust_basis = 'operator_release' AND request_dmarc = 'pass'))` — the test asserts
both halves, so a writer-only fix does not close it.

### RT4-03 — HIGH. The N-2 alarm is hard-wired ON: `headerCorroborated` never survives to the diagnostic

**Regression:** `.../RT4-03.header-corroboration-never-persists.test.ts`

`readAuthResults` computes `headerCorroborated: true` correctly for the RFC 8601-normal shape
(field + agreeing same-id header) — proven at the adapter in case 1 of the regression file.
`insertInboundMessage` (`db/repositories/inbound.ts`) then persists
`spf, dkim, dmarc, dmarc_from_domain, auth_source, auth_raw, auth_ambiguous` — and **not**
`headerCorroborated`. `loadInbound` rebuilds an `AuthResults` without it, and `pipeline.ts` stage
② — which runs asynchronously off the *reloaded row*, never off the parse — hands that object to
`diagnoseQuarantine`, whose `auth.headerCorroborated ?? false` collapses to `false`. Migration
`0160`'s column is therefore `false` for **every message ever quarantined, in every deployment**.

Runbook §2 step 4 makes that flag load-bearing three times: (d) *"`headerCorroborated` is `false`
… is an EXPLICIT ALARM"*; (f) *"Only once (d) shows one **corroborated** provider id … flip
`INBOUND_AUTHRESULTS_VERIFIED=true`"*; (g) *"If step (d) shows … `headerCorroborated: false`, do
NOT flip the interlock."* An operator who follows the runbook can never flip the interlock, so
the product can never receive mail; an operator who flips it anyway has learned that this alarm
means nothing. Either way the one control standing between C-1/RT-01 and production is decorative.

`CLAUDE.md` §3 says a gate never observed to *fail* has not been tested. This is its mirror — a
gate never observed to *pass* — and it is equally untested. Verified end to end:
`scenarios.dmarcPassBoth()` (the exact fixture pass 2 added *because* this shape was untestable)
yields `observed_authserv_id_source = 'provider_field'`,
`observed_authserv_header_corroborated = false`.

### RT4-04 — HIGH. RT3-01 is half closed: a sender-written A-R **header** is filed as provider evidence

**Regression:** `.../RT4-04.sender-header-in-the-trusted-bucket.test.ts`

`diagnostics.ts#classifyAuthservIdSource` maps `auth.source === 'header'` to `'provider_header'`,
and `0160`'s header defines that bucket as *"the ONLY shape corroborated by a checkable claim of
origin"*, with `'sender_claimed'` reserved for text the adapter **rejected**. But a matched header
is not rejected — and it is the sender's own MIME header. `authResults.ts` says so in the very
amendment that exists because of it: *"our own authserv-id … is Mailgun's own public, documented
identifier, not a secret — a header claiming it proves nothing about WHO wrote the header"*, which
is exactly why that file **downgrades** a header's `pass` and refuses to grant on it. The
diagnostic then promotes the identical text into the bucket the runbook tells the operator to
*"read … only"*, while telling them `claimedBySendersUntrusted` *"NEVER settles this question,
however many messages are in it."*

Reproduced: three messages, provider stamping **nothing** (`authMode: 'none'`), each carrying one
sender-written `Authentication-Results:` header with the configured id, from three different
claimed domains. The endpoint returns

```json
{"observedAuthservIds":[{"authservId":"mx.mailgun.org","source":"provider_header",
  "messageCount":3,"distinctSenderDomains":3}],"claimedBySendersUntrusted":[]}
```

— *exactly* runbook step 4(d)'s pass criterion ("one entry, equal to `configuredAuthservId`",
with the message and domain spread that step exists to let an operator judge scale by),
manufactured end to end by an unauthenticated stranger, in a deployment where the provider stamps
nothing at all. `MAILGUN_INBOUND_AUTHSERV_ID` defaults to the public string `mx.mailgun.org` and
is normally set to a value the attacker can look up, so knowing it is not a barrier. RT3-01's
whole point was that an attacker must not choose what this endpoint puts in front of an operator;
through this channel they still do.

Note that step (e) — the live forged-message experiment — is a genuine, independent backstop and
is *not* defeated here. That is why this is High and not Critical: the interlock's opening
criterion is `(d) AND (e)`, and only (d) is forgeable. But (d) is the step an operator runs
first, ten times, and (e) is the one they run once and are tempted to skip precisely because (d)
"already looked clean".

### RT4-05 — MEDIUM. The new `users` policy authorises itself

**Regression:** `.../RT4-05.users-policy-is-self-authorizing.test.ts`

```sql
CREATE POLICY tenant_member_read ON users AS PERMISSIVE FOR SELECT TO swenlly_app
  USING (id IN (SELECT user_id FROM tenant_members WHERE tenant_id = app_current_tenant()));
```

Its stated property, quoted in `domain/dashboard/inbound.ts`, is that it *"refuses to resolve a
foreign tenant's account even if `released_by` somehow named one."* It does not. Three lines
above, the same file issues `GRANT SELECT, INSERT, DELETE ON tenant_members TO swenlly_app`, and
`tenant_members`' policy is `WITH CHECK (tenant_id = app_current_tenant())` — a constraint on the
tenant column and **nothing at all on `user_id`**. The membership the policy treats as evidence
is a fact the reader is allowed to invent. Reproduced from a tenant-scoped `swenlly_app`
connection:

```
INSERT INTO tenant_members (tenant_id, user_id, role) VALUES (shop, <rival owner uuid>, 'member')  -- succeeds
SELECT display_name, email FROM users WHERE id = <rival owner uuid>
  -> [{"display_name":"rival owner","email":"owner@rival.example"}]
```

**Reachability, stated honestly:** no HTTP route inserts `tenant_members` today — the only writer
is `createOwnerUser` during provisioning — so this is not a live breach at `ef86039`. It is a
defence-in-depth control that does not hold, on the one table carrying cross-tenant PII, which
had *no* grant to `swenlly_app` at all one round ago. It goes live the moment anything adds an
"invite a team member" route (the obvious next use of a table already granted INSERT **and**
DELETE), or the moment any tenant-scoped query admits an injection. `CLAUDE.md` §3: *an
unverified assumption a control rests on is a blocker, not a note* — this one is verifiably false,
not merely unverified. The fix is one predicate: `WITH CHECK (tenant_id = app_current_tenant()
AND <the inserting principal may add this user>)`, or simply revoking `INSERT`/`DELETE` on
`tenant_members` from `swenlly_app` and routing provisioning through `swenlly_system` (which
already holds `SELECT` and could hold the write).

**Also recorded, disclosed in the policy's own comment and accepted by its author:** `users` is
`ENABLE`d but deliberately **not** `FORCE`d (verified: `relrowsecurity=t, relforcerowsecurity=f`),
so `swenlly_owner` — the migration role, and the role `scripts/perf-seed.ts` and the restore drill
connect as — reads the whole table unconditionally. Every other tenant-bearing table in the file
is FORCEd. The stated reason (perf-seed convenience) is a test-harness need being paid for out of
a production policy; `db/roles/test-roles.sql` already exists as the place to pay it instead.

### RT4-06 — MEDIUM. `inbound.preauth_volume_high` can never escalate

**Regression:** `.../RT4-06.preauth-alert-never-escalates.test.ts`

RT3-09(a) found and fixed exactly this: `alerts.ts`'s `ESCALATION_MULTIPLE` re-pages the operator
with the **current** count once a window reaches 10× threshold, reading two field names by
convention — `readWindowCount` looks at `detail['hourlyCount']` and `detail['threshold']`, and the
file's own comment names those as *"the two field names every count-based alert this codebase
raises already uses."*

`pipeline.ts` stage ①.5 — the call site fix round 6A added **in the same round** — raises
`detail: { key, count, threshold }`. `count`, not `hourlyCount`. `readWindowCount` returns `null`,
so the class silently joins the "never escalated" category reserved for one-shot conditions like
`canary.failed`. Verified: 40 forged messages against a threshold of 2 (20×) produced **one**
alert job, frozen at `count: 3` — the first-crossing number — while the sibling class raised
twelve lines away in the same transaction carried `hourlyCount: 20` and escalates correctly.

This is the class that matters most, by `alerts.ts`'s own words: RT3-04 removed pre-auth dropping,
so this alert is *"the only signal a flood at this stage produces, so it must not be optional in
practice."* At `ef86039` the operator is paged once per window with a number the attacker chose
and never hears about the 200,000 that followed — RT3-09's finding verbatim, reintroduced in the
one class with no other signal at all.

### RT4-07 — MEDIUM. Unauthenticated pre-auth traffic grows `rate_counters` forever

**Regression:** `.../RT4-07.rate-counters-grow-forever.test.ts`

Two facts, each correct alone, never checked against each other:

* `rateGate.ts` Amendment 3 justifies removing the pre-auth drop with *"RT-04's original
  forensic-growth concern is closed by controls that do not require dropping mail: RT2-07's
  quarantine ceiling … and `purge_after` bounds how long any of it is retained."* `purge_after`
  bounds `inbound_messages`. It does not touch `rate_counters`.
* `purge_old_rate_counters` exists (migration `0009`) and migration `0140`'s own header already
  recorded that *"nothing in the product schedules it — the same 'implemented is not wired' state
  `purge_jobs` itself was in before migration 0122."* `app.ts`'s `purgeKinds` lists five kinds;
  this is not one. **The note was filed; the wire was never run.**

`checkPreAuthRate` runs before the auth gate, on every message, keyed on
`preauth:domain:<hash of the CLAIMED domain>|tenant:<id>` in a fixed hourly window. The claimed
domain is unverified by construction — that is the stage's whole point — so growth is
`distinct invented domains × tenants × hours`, unbounded, from traffic carrying no valid
signature. Verified: 25 forged messages naming 25 invented domains left 25 permanent rows, with
the purge scheduler running. This is RT-04's original finding, reopened in the meter's own table
by the removal of the drop that used to bound it.

### RT4-08 — MEDIUM. The digest can never report an operator release

**Regression:** `.../RT4-08.digest-hides-the-operator-release.test.ts`

`domain/digest/read.ts`:

```ts
// RT3-02 coordination seam (fix round 6B item 3 …) — 0 until trust-safety's `trust_basis`
// column exists for this file to count from.
releasedByOperator: 0,
```

The column landed in the **same fix round, three migrations earlier** (`0161`/`0162`), and an
`inbound.quarantine_released` audit action that `countWindowEventsByType` could count today
already exists. `compose.ts` already has the renderer (`releasedByOperatorLine`) and already
suppresses the "operated normally" line when the number is non-zero. Every part of the feature
exists except the one line that reads a number. Verified: one release, one
`trust_basis='operator_release'` consent row in the window, `readDigestInput` returns
`releasedByOperator: 0` and the composed mail carries no release line.

Why it is not cosmetic: Round 11 records this as done, and D9's digest is the designed hedge for
founder question **F5** — the buyer behind the same filter this product routes around, who
*cannot open the dashboard at all*. For that owner the digest is the only channel, and the single
most privileged action in the product — the override that writes legal consent evidence for
someone who never wrote to them (RT4-01) — is the one event it is structurally incapable of
mentioning. It reports the attacker's quarantine volume honestly and the operator's own overrides
as `0`: it reads as a normal day.

### RT4-09 — MEDIUM-LOW. Both operator CLIs silently retarget a local database when `DATABASE_URL` is unset

No regression file (no in-process seam); reproduction below.

`scripts/tenant-settings.ts` and `scripts/create-tenant.ts` share:

```ts
const usingLocalConvenience = explicitDatabase !== undefined || !process.env['DATABASE_URL'];
…
if (explicitDatabase !== undefined && isAnyProviderLive(config.providers)) { refuse }
```

The N-6 refusal is gated on `--database`. The **other** branch — `DATABASE_URL` merely unset —
silently discards whatever the shell intended, rebuilds a config pointing at the hard-coded
`/tmp/pgsock` socket and the hard-coded database name `swenlly`, and prints success.

**Reproduced live during this pass, and disclosed:** running
`npx tsx scripts/tenant-settings.ts --slug shop --operator dina --unknown-requester-policy allow`
with `DATABASE_URL` unset and *no* `--database` flipped the **developer database's** seeded
tenant from `unknown_requester_policy = 'confirm'` to `'allow'` — the A3 safety control — and
printed `tenant shop: updated by dina`. I restored the column to `confirm` immediately; the two
`tenant.settings_changed_by_operator` audit rows my runs wrote remain in `swenlly` and in
`swenlly_rt4_cli`, because `audit_log` is append-only by design and I did not attempt to remove
them. Nothing else in `swenlly` was touched.

The realistic production shape is an operator's bastion or laptop that has both a local cluster
and prod credentials: the ticket is closed, the wrong database changed, and the audit row lands in
the wrong database too — so the accountability record is in the same place as the mistake.
`--operator` is also entirely unvalidated free text (an `<img src=x onerror=…>` string was stored
verbatim; React escapes it today, so no XSS, but the accountability string has no shape at all).

### RT4-10 — LOW. `eligible` is a sentinel, not a count

**Regression:** `.../RT4-10.bulk-eligible-saturates.test.ts`

`BulkReleaseResult.eligible` is documented as *"How many eligible rows were found — may exceed
`rows.length` when the cap was hit"* and computed from a query with `LIMIT BULK_RELEASE_CAP + 1`.
It exceeds `rows.length` by exactly one, always. Verified: a real backlog of 205 reports
`eligible: 201, capped: true`. This is the one screen an operator uses during the failure the
whole feature exists for, and "am I 200 calls from done, or 2?" is the only question that matters
at that moment. The suite's own rule (Round 7, H3) is that a number a screen shows is true.
Report the real `COUNT(*)`, or report `null` past the cap — not a constant that reads like a
measurement.

### RT4-11 — LOW (note). Migration `0182` introduces a second clock, and a duplicate-route window

`UPDATE tenants SET route_provisioned_at = now()` uses SQL `now()`, in a codebase whose
`CLAUDE.md` §3 carries a **One clock** rule and whose fix round 5 shipped migration `0140`
specifically to give every sweep an injected `p_now`. Nothing reads this column against a cutoff
today (only `IS NULL`), so the impact is latent — but it is a fresh instance of the rule three
rounds of review already paid for.

Separately, `provisionTenant`'s phase 2 holds the advisory lock across `ensureRoute` and persists
the timestamp in the same transaction — correct for the *failure* case the migration header
argues, but a crash **after** `ensureRoute` returns and **before** that transaction commits still
leaves a real Mailgun route with `route_provisioned_at` NULL, and a retry creates a second one.
Impact is bounded by `inbound_messages`' `(provider, provider_message_id, recipient)` idempotency
key (a doubled webhook is `alreadySeen` and not re-dispatched), which is why this is a note and
not a finding — but the header's claim that a retry "tries again, rather than a flag set
optimistically" does not describe this window, and the window should be named there.

Advisory-lock key collision was checked and is clean: `swenlly.tenant_provisioning`,
`swenlly.upload_quota:<tenant>`, `swenlly.share:<file>` are distinct `hashtextextended`
namespaces, and `migrate.ts`'s literal `4113007001` does not collide with any of them.

---

## 2. Attempted and blocked — the controls that held

| Attack | Result | What stopped it |
|---|---|---|
| SQL/filter injection through bulk release (`senderDomain` = `' OR 1=1 --`, `x'; DROP TABLE tenants; --`, `%`, `_`) | `200 {eligible: 0}`, `tenants` intact | `m.from_domain = $3::citext`, fully parameterized; `%`/`_` are not wildcards in `=` |
| `windowHours` abuse (`-1`, `0`, `1e9`, `1.5`, `"abc"`, `null`, `[24]`, `{}`) | all fall back to 24 or clamp | `intParam`'s `Number.isInteger && > 0`, then `min(max(h,1), 720)` |
| Single release racing bulk release on the same row | exactly one release, one consent record, one `inbound.quarantine_released` audit row per row | `markQuarantineReleased`'s compare-and-set `WHERE released_at IS NULL AND dismissed_at IS NULL`; the loser re-reads and reports `already_released` |
| Release after the tenant is suspended | `401` before the route runs (and `resolveAddress` would return `tenant_inactive` behind it) | session/tenant resolution refuses a non-active tenant; RT2-05's fix |
| Release of a row whose recipient now resolves to a **different** tenant (slug moved, colliding tenant created) | `409 address_no_longer_resolves`; the new tenant received nothing | step 3's re-run of `resolveAddress` + `resolution.tenant.id !== tenantId` |
| Attacker text into the UI via `release_intent` / `release_detail` | impossible | `intentLabel` returns `intent.kind` from a closed set; `detail` is the `DispatchDetail` typed union, pinned by `dispatchDetail.test.ts` |
| Consent-proof view (`0181`) surfacing a **revoked** record as current | blocked | `revoked_at IS NULL` in the LATERAL, and `revokeConsent` revokes **all** non-revoked rows for the subscriber, so no superseded pending row survives an unsubscribe to be resurrected |
| Making a PENDING + released record read `complete` | blocked | `readConsentProof`'s `complete` requires `consent_state === 'confirmed'`; QA2-01's fix deliberately leaves it `false` |
| Cross-tenant read through `v_consent_proof` | blocked | `security_invoker = true` over FORCEd RLS on `subscribers`/`consent_records`; the added `LEFT JOIN users` is bounded by `tenant_member_read` (see RT4-05 for the separate hole) |
| Supplying a foreign `released_by` uuid through a writable path | blocked | no route accepts one; `actorUserId` always comes from `ctx.principal.user.id` |
| Green "DMARC verified" badge on a released certificate whose stored verdict reads `pass` | blocked | `ReleaseVerdict` (`evidence.tsx`) never renders the pass badge when `trustBasis === 'operator_release'`; the *data* problem is RT4-02 |
| Forging `headerCorroborated: true` to suppress the N-2 alarm | not needed / not possible | the flag is always `false` (RT4-03) — the alarm cannot be suppressed **or** cleared |
| Getting an **arbitrary** (non-configured) authserv-id into the trusted bucket | blocked | `readAuthResults` only sets `source: field/header` on an exact id match; a foreign id lands in `claimedBySendersUntrusted` (RT3-01's fix, holding). RT4-04 is the *configured* id, which is the value that matters |
| Starving another alert class by pre-filling its dedupe key | blocked | dedupe is `window-alert:<class>:<tenant>:<window>` — an attacker can only consume the class their own traffic raises |
| CLI slug ambiguity / nonexistent tenant | blocked | `tenants.slug` is `citext UNIQUE`, exact-match parameterized; a missing slug exits 65 with `refused: no tenant with slug …` and writes nothing |
| Advisory-lock key collision across provisioning / upload quota / share / migrate | blocked | four disjoint key derivations, verified by grep |

## 3. Residuals I am not calling findings

* **The RT2-02 full-shape field forgery** is unchanged and correctly documented; the interlock is
  its only cover. What is new in this pass is what that residual now *reaches* — bulk-release
  eligibility (RT4-01) and the stored consent verdict (RT4-02) — neither of which existed when the
  residual was last assessed.
* **`docs/32-api.md` §8** still says the release path is *"not currently wired into the dashboard
  UI"* (it is, since `2416c6f`) and still claims `pending_confirmation` has a *"CHECK constraint
  [that] makes `dmarc_result='pass'` a precondition of the row existing at all"* — false since
  `0162` widened it. Doc drift, not a vulnerability; flagged for the technical writer/critic.
* **`readFileLedger(tx, { limit: 1000 })`** still feeds the digest's `filesRequested` /
  `filesPendingConfirmation` from a capped list, where RT3-07 converted the event counts to
  indexed aggregates. Same displacement class as RT3-07, in the half of `readDigestInput` the fix
  did not reach; attacker influence is bounded by the per-file rate scope, so it is a note.
* **A mixed message hides its own rejected claim.** When one channel is accepted and another
  rejected, `auth.raw` carries only the accepted text, so a foreign-id claim riding alongside a
  genuine stamp never appears in `claimedBySendersUntrusted`. It only makes the untrusted bucket
  under-report, so it is not exploitable — but it does mean that bucket is not the complete
  forensic record its name suggests.

## 4. Regression handoff

`docs/review/regressions/rt4/` holds nine acceptance files and a README with the run command.
All nine are **red at `ef86039`**, each failing on its own finding's assertion message; each
asserts the corrected invariant rather than current behaviour, so a fix turns them green with no
edit and they move into `apps/api/test/acceptance/` unchanged, exactly as the `RT2-*`/`RT3-*`
files did. Handed to **eval-engineer** for the suite, and to **trust-safety-engineer** for the
fixes; I will re-attack after the round lands.

## 5. Verdict

**FAIL — and the pattern is the lesson.** Four of the nine findings are controls the decision
record says are closed and that never execute: `materialize.ts`'s missing `trust_basis`
predicate, `readDigestInput`'s hard-coded `0`, `headerCorroborated`'s lost round-trip through the
database, and the pre-auth alert's field-name mismatch. Two more (RT4-07's unscheduled sweep,
RT4-05's self-authorizing policy) are controls whose own comments already state the gap in prose.
`CLAUDE.md` §3 has the rule — *implemented is not wired; before claiming a phase closed, grep for
the call site* — and it was promoted into culture two rounds ago after C-3 found the same shape.
The gap this pass exposes is that the rule is applied to *functions* and not to *values*: a
column nobody writes, a count nobody computes, and a `detail` key nobody reads are all the same
defect, and none of them is visible to a grep for a function name. The check that would have
caught every one of them is the one the culture file already demands of gates: **make it produce
a non-default answer once, on purpose.**
