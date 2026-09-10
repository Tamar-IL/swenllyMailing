# AI Red Team — Pass 3

**Target:** Swenlly System 1, branch `claude/swenlly-system-1-build-p27xzp`, tip `66823b0`
("Merge fix round 5"). **Scope:** only the surfaces that are new or re-shaped since pass 2 —
the perfection round (quarantine release/dismiss, observe-only diagnostics, operator alerting,
S3 adapter, lane canary, digest, upload quota) and the fix-round-5 re-shapes (pre-auth ceiling,
liveness gate, provisioning advisory lock). Old attacks were re-run only as
did-the-fix-regress checks.

**Method:** static reading of the new code against `docs/design/13-orchestrator-decisions.md`
rounds 9–10, `docs/review/25-critic.md` §S-3, `docs/review/26-code-review-2.md` and `CLAUDE.md`
§3; then live exploitation against a private template
(`swenlly_tmpl_rt3`, 30 migrations). Ten regression files, 35 cases, all confirmed running.
No product code was modified.

**VERDICT: FAIL.** Two HIGH findings (RT3-01, RT3-02), one HIGH product-claim failure (RT3-03),
four MEDIUM, two LOW/latent. `docs/progress.md` records S-3 as closed by the perfection round;
it is not closed, for three independent reasons.

---

## Summary

| # | Finding | Severity | Regression test |
|---|---|---|---|
| **RT3-01** | An attacker's own message writes the string the operator is told to configure `MAILGUN_INBOUND_AUTHSERV_ID` from. Full chain to auth bypass demonstrated. | **HIGH** | `RT3-01.diagnostic-authserv-id-poisoning.test.ts` |
| **RT3-02** | Quarantine release writes `request_dmarc = 'pass'` into `consent_records` and `file_requests`; the AC-S3 certificate and the AC-F7 ledger cannot tell a released message from a DMARC-verified one. `release.ts` claims otherwise. | **HIGH** | `RT3-02.release-launders-dmarc-into-consent.test.ts` |
| **RT3-03** | The release/dismiss routes cannot be invoked from the only surface that lists quarantined rows: the list returns `inbound_messages.id`, the routes resolve `inbound_quarantine.id`, and no client calls them at all. S-3's recovery path does not exist in practice. | **HIGH** (product claim) / MEDIUM (security) | `RT3-03.release-route-is-unreachable.test.ts` |
| **RT3-04** | The fix-round-5 pre-auth ceiling is a 201-message, unauthenticated, one-hour total inbound outage for every sender at an attacker-named domain. In this market that domain is `gmail.com`. | **MEDIUM–HIGH** (availability) | `RT3-04.preauth-ceiling-domain-lockout.test.ts` |
| **RT3-05** | The upload quota's disclosed race bound ("at most one upload's worth", "cannot compound") is quantitatively wrong: N concurrent uploads all pass. | **MEDIUM** | `RT3-05.upload-quota-concurrency.test.ts` |
| **RT3-06** | The fix-round-5 liveness gate closes `NODE_ENV=development` but carves out `NODE_ENV=test`; a publicly-reachable deployment under that label boots with both default webhook path secrets and the default authserv-id. | **MEDIUM** | `RT3-06.liveness-gate-node-env-test.test.ts` |
| **RT3-07** | A quarantine flood (unbounded since RT2-07, correctly) erases every genuine event from the owner's daily digest — the F5 hedge — which still prints "the system operated normally all day". | **MEDIUM** | `RT3-07.digest-feed-cap-masking.test.ts` |
| **RT3-09(a)** | The operator alert's `hourlyCount` is frozen at the attacker's chosen first crossing; 30× more traffic in the same window produces no further signal and no correction. | **MEDIUM** | `RT3-09.operator-alert-window-freeze.test.ts` |
| **RT3-09(c)** | The alert webhook HMAC binds the body only — no signed timestamp, no nonce. A captured POST replays forever. | **LOW** | same file, case (c) |
| **RT3-10** | Two latent defects: the SigV4 signer throws a raw `URIError` on malformed query encoding (dead branch today); `createDefaultCanaryFetch` string-concatenates `?url=` and loses the target for any proxy URL that already has a query. | **LOW** (latent) | `RT3-10.s3-signer-and-canary-fetch.test.ts` |
| **RT3-08** | Attempted and BLOCKED: cross-tenant release, RT-07 sender binding through a release, A3 confirm policy through a release, release replay/race, CSRF. | — | `RT3-08.release-preserves-the-other-gates.test.ts` |

---

## RT3-01 — HIGH. The bring-up diagnostic is an attacker-writable input to the operator's most security-critical config value.

**Where.** `domain/inbound/diagnostics.ts`'s `observedAuthservId(raw)` →
`inbound_quarantine.observed_authserv_id` → `domain/dashboard/inbound.ts`'s
`summarizeQuarantineDiagnostics` → `GET /api/inbound/diagnostics`.

**The attack.** `AuthResults.raw` is not always provider text. When no `Authentication-Results`
source is trusted, `adapters/mailgun/authResults.ts` sets `raw = rejectedRaw.join('\n')` — i.e.
the *sender's own* header, verbatim, precisely because it was rejected. `observedAuthservId`
parses that text and files the attacker's chosen authserv-id under the heading
`domain/dashboard/inbound.ts` documents as *"compare against `configuredAuthservId` before
trusting `MAILGUN_INBOUND_AUTHSERV_ID` in production."*

One unauthenticated message from anywhere puts an attacker-chosen string in front of the
operator, at the exact moment the operator's job is "pick the right string from this list". The
response carries **no per-id provenance at all** — no count, no `source` (field vs header), no
claimed sender — so nothing distinguishes it from a genuine provider stamp. The endpoint's
`ORDER BY observed_authserv_id` even lets the attacker choose where in the list it appears.

**Why it is the *only* entry, not one of several.** The diagnostic exists for exactly the two
provider shapes this codebase has never confirmed: no field at all, or Shape A (JSON). Shape A
carries no authserv-id, and `observedAuthservId` returns `null` for it by design. So in both of
the shapes the tool was built to disambiguate, the genuine source contributes nothing to this
list and the attacker contributes everything.

**Chain to impact (case 3, demonstrated end to end).** The operator does what the endpoint tells
them: sets `MAILGUN_INBOUND_AUTHSERV_ID` to the observed value, runs the runbook's live check
against the traffic that produced it — which is the attacker's traffic, and it "confirms" — and
flips `INBOUND_AUTHRESULTS_VERIFIED=true`. The same attacker's forged full-shape
`authentication-results` FIELD then mints a subscriber and a consent record for
`nobody@bank.co.il` and mails a person at a domain they do not own. **The C-1 interlock is
opened by the operator, using a value the attacker supplied through the tool built to prevent
that mistake.**

**Fix direction (trust-safety owns it).** The list must carry provenance and refuse to be a
recommendation: per-id message count, the `source` the id came from (a header-sourced id is
sender-written by definition and should be reported in a separate, explicitly-labelled bucket or
not at all), and the first/last seen timestamps. An id observed only on messages that failed
DMARC is evidence about the attacker, not about Mailgun.

## RT3-02 — HIGH. Release launders a DMARC failure into the legal proof, in two tables.

**Where.** `domain/inbound/release.ts:130` forces `dmarc: 'pass'` on an in-memory copy;
`dispatch` → `handleSubscribe` → `domain/consent/records.ts`'s `recordRequest` writes it to
`consent_records.request_dmarc`. Same path via `handleFileRequest` → `file_requests.dmarc_result`.

**The claim that is false.** `release.ts`'s header states it *"permanently marks every
subscriber/consent/file-request row it produces (`trustBasis: 'operator_release'`, `actorUserId`)
— distinguishable from a genuine DMARC-verified pass forever."* That is true of `audit_log` and
false of the two rows that matter. `consent_records` has no trust-basis, released-by or actor
column at all (asserted from `information_schema` in the test), and `v_consent_proof` —
the single read path decision B1 mandated for the certificate — does not join `audit_log`.

**Demonstrated.**
- Double opt-in: a spoofed `הצטרפות` from `nobody@bank.co.il` quarantines with
  `inbound_quarantine.dmarc = 'fail'`; one release produces a `consent_records` row with
  `request_dmarc = 'pass'`, and the platform mails the spoofed address.
- Single opt-in: one release produces a **`confirmed`** record; `GET
  /api/subscribers/:id/consent-proof` returns `requestDmarc: 'pass'`, `state: 'confirmed'` and
  **`complete: true`** — the flag UX §5.2 says gates "never send anyway". The subscriber is
  `ACTIVE`, `is_test: false`, and satisfies AC-S4's send-time consent join exactly like a real one.
- File path (RT3-08 case 3): `file_requests.dmarc_result = 'pass'`, against a column whose own
  migration comment reads *"a file request that was not DMARC-verified cannot be recorded at
  all… A quarantined message never reaches this table"* and a `ApprovalRow.dmarc` docstring that
  says *"Always `pass`: the table's CHECK makes a non-verified request unrepresentable."*

**The sharpest part.** `consent_records_confirmed_has_evidence` (migration 0005) requires
`request_dmarc = 'pass'` — that CHECK is the database-level guarantee that unverified consent is
unrepresentable. Release does not violate it; **it satisfies it, by writing the value the
constraint looks for.** The schema control is now decorative on this path.

**Threat model.** This needs an operator click, which is exactly the pressure UX §2.8 named when
it forbade an approve action: *"Offering 'I know this address, let it through' would hand the
owner a one-click way to defeat AC-I2 under social pressure."* `release.ts` argues it is safe
because the rows are marked. The rows a regulator sees are not marked.

**Fix direction.** Either (a) a `trust_basis`/`released_by` pair on `consent_records` and
`file_requests`, surfaced in `v_consent_proof` and in `ApprovalRow`, with `complete` false for an
operator-released record; or (b) release must not forge `pass` at all — introduce an
`operator_release` verdict in `auth_verdict` and widen the CHECKs to accept it explicitly, which
makes every downstream reader confront the distinction instead of inheriting a lie.

## RT3-03 — HIGH (product claim). The release path is not wired.

`GET /api/inbound`'s `quarantine[]` rows come from `listQuarantine`, which selects `m.id` from
the joined `inbound_messages`. Both routes resolve `:id` through `findQuarantineById`, which is
`inbound_quarantine.id`. Different UUIDs, different tables. Posting the only id a client can
obtain returns **404, for every row, always** (demonstrated). And no client exists:
`apps/web/src/pages/Inbound.tsx` renders no release or dismiss affordance and still prints
`quarantineNoApprove` — *"no approve action. None."*

Both existing gates stayed green because both construct the id out of band:
`AC-D2.tenant-isolation.test.ts`'s `seedQuarantine` returns `inbound_quarantine.id` from its own
INSERT, and the release tests do the same. Neither ever went through `GET /api/inbound`. This is
`CLAUDE.md` §3's *"a gate that has never been observed to fail has not been tested"* and
*"implemented is not wired"* in the same defect.

Consequence: the critic's S-3 — *"a single wrong string drops 100% of subscribes… and nothing can
be replayed"* — is still open. `docs/progress.md` should not record it as closed.

## RT3-04 — MEDIUM–HIGH (availability). 201 messages close a tenant's inbound.

`checkPreAuthRate` is now a coarse ceiling (`RATE_PREAUTH_DOMAIN_PER_HOUR`, default 200) on ALL
pre-auth traffic for a `(claimed domain, tenant)` pair. The price of RT2-03's outage went from 21
messages to 201 — a real 10×, and the fix's own disclosure is honest that the tradeoff exists.
Two things about the disclosure do not survive contact:

1. The bucket is keyed on the **claimed** `From` domain, unverified at stage ①.5 and not owned by
   the attacker. "A domain being flooded" is not something that happens *to* a domain; it is
   something an attacker *does* to a domain of their choosing, for 201 messages.
2. `rateGate.ts` prices the cost as *"more than 10× a normal **sender's** volume"*. A domain is
   not a sender. PRD §2 puts this entire audience on Google consumer mail, so the damage-maximising
   choice is `gmail.com`, which aggregates essentially every real reader a tenant has.

**Demonstrated:** four unowned spoofs and one genuine DMARC-verified reader share one counter
(count = 5, exact key asserted); at the ceiling a genuine `shmuel@gmail.com` subscribe is dropped
with no subscriber row and no reply, and `הסר` to the bare address from `gmail.com` is dead too —
so D5's *"never make a person hunt for the right address to stop hearing from us"* becomes "a
person at gmail.com cannot stop hearing from us at all this hour."

**And it is invisible on the screen built to show it.** Every drop writes an
`inbound.rate_limited` row carrying `detail->>'stage' = 'pre_auth'` — exactly the rows RT2-04
taught `readSelfTest` to exclude so a spoof could not paint the screen "blocked". Post-fix-round-5
those rows are also where a real outage of *genuine* traffic is recorded, and the self-test will
not mention it. The two fixes compose into silence.

I looked for a cheaper lockout and did not find one: the counter bumps once per message, the key
is lowercased and hashed with no collision handle, and there is no retry amplifier reachable from
a message that quarantines cleanly. 201 is the price; the blast radius is what was mispriced.

**Fix direction.** Either scope the ceiling to traffic that cannot pass the gate *after* the gate
runs (a post-hoc penalty box rather than a pre-auth gate), or key it on something the attacker
does not choose (the tenant alone, with a much higher ceiling), or keep it and add an explicit
operator alert class for "a domain hit the pre-auth ceiling" so the outage is at least loud.

## RT3-05 — MEDIUM. The quota's disclosed bound is wrong.

`domain/files/upload.ts` names its shortcut and gets the number wrong: *"could both pass and
jointly overshoot by at most one upload's worth… the overshoot cannot compound."* The check is an
unlocked `SELECT sum(size_bytes)` in its own short transaction. N concurrent uploads all observe
the same pre-race usage and all pass; the overshoot is `N × upload size`, and N is chosen by the
client. Demonstrated: 12 concurrent uploads all accepted against a 4-file / 10-chunk quota. The
serial path is correct — the control is defeated only by parallelism.

`CLAUDE.md` §3: an unverified assumption a control rests on is a blocker, not a note. This is the
note form, with a wrong number in it. Fix: `pg_advisory_xact_lock` on the tenant id around
check-and-insert (the pattern `provision.ts` already adopted in fix round 5), or a
`SELECT … FOR UPDATE` on the tenant row.

## RT3-06 — MEDIUM. The liveness gate's one remaining hole is the `NODE_ENV=test` carve-out.

Code-review-2 must-fix 1 is genuinely closed (cases 2 and 3 in the test are did-not-regress
checks and pass). But every widened check reads
`e.NODE_ENV === 'production' || (isLive && e.NODE_ENV !== 'test')`, justified by *"no live
provider can ever be reached under `NODE_ENV=test`, so there is no secret here worth protecting."*
That reasons about **provider reachability**. The values guarded are not provider credentials:
`INBOUND_WEBHOOK_PATH_SECRET` / `DELIVERY_WEBHOOK_PATH_SECRET` are the "32-byte random path
segment" architecture §6.1 step 7 names as the webhook's only access control, and
`MAILGUN_INBOUND_AUTHSERV_ID` is the whole of §6.2. A staging or demo deployment at a real public
origin under `NODE_ENV=test` — which is what a deployer copying the CI env produces — boots with
all three at their published defaults and says nothing.

**A correction to code-review-2, on the record.** That review said a known `SESSION_SECRET` means
*"an attacker can forge a valid session cookie for any user (full auth bypass)."* Reading
`http/cookies.ts`, that is not what this secret does: sessions are opaque random ids resolved
against a database row, and `sessionSecret` is used only by `csrfTokenFor` to derive a CSRF token
from an already-known session key. Knowing the secret alone forges nothing. The fix was still
right; the stated impact was not, and the webhook path secrets are the values that actually matter.

## RT3-07 — MEDIUM. A quarantine flood blanks the F5 hedge.

`domain/digest/read.ts` pages `readFeed` newest-first with a hard cap (50 × 200 = 10,000) and
discloses the limit — but reasons about **organic** scale: *"At this product's scale… that ceiling
is not expected to bind."* The volume is not organic. RT2-07 removed the ceiling that gated the
`inbound.quarantined` forensic write (correctly, for AC-I2), so the number of feed rows in a 24h
window is chosen by whoever is sending the tenant mail — ~7 messages/minute reaches 10,000.

Demonstrated: a genuine subscriber joins and confirms; 10,400 `inbound.quarantined` rows land
afterwards; `readDigestInput` then reports `newlyActive: 0` and a truncated `quarantined`, the
"one new subscriber joined" sentence disappears, and `composeDigest` still emits its
unconditional heartbeat line **המערכת פעלה כרגיל לאורך כל היום** — "the system operated normally
all day". The digest is the surface for the owner who *cannot open the dashboard* (founder
question F5), so "the dashboard is unaffected" is not a mitigation for this specific reader.

Fix: give `readFeed` a `since` parameter so the digest windows in SQL instead of paging, and gate
`RAN_NORMALLY_LINE` on there having been nothing anomalous.

## RT3-09 — MEDIUM + LOW. Operator alerting.

**(a) The attacker chooses the number the operator is paged with.** Dedupe on
`window-alert:<class>:<tenant|platform>:<floor(at/windowSeconds)>` correctly gives one alert per
window. What it also gives is: the **first** crossing wins and its `detail` — `hourlyCount`, the
number the operator triages on — is a snapshot of that first crossing. Demonstrated with
`ALERT_QUARANTINE_RATE_THRESHOLD=2`: the attacker trips the threshold with exactly 2 messages,
the page says `hourlyCount: 2`, then 30 more quarantines in the same window produce **no further
signal and no correction**. Every quarantine is recorded (RT2-07 holds); only the page is stale.
Fix: recompute `detail` at send time, or escalate on an order-of-magnitude change within a window.

**(b) BLOCKED — log/mail injection.** The alert mail subject is `[Swenlly alert] <class>` over a
closed union, so no attacker string reaches a header; `detail` values go through `JSON.stringify`
(CR/LF become `\n` literals) and then `wrap72`, which hard-splits an unbreakable token so the C5
"job wedges on the 72-column rule" failure cannot be triggered by a long provider error message.
Pinned as a regression case.

**(c) CONTRACT GAP — LOW.** `signWebhookBody` is `HMAC(secret, body)`; the POST carries no signed
timestamp and no nonce. The platform's own inbound webhook contract (§6.1) binds timestamp +
token + body and claims each nonce once. A captured alert POST replays forever and verifies.
`occurredAt` inside the signed body is the only freshness signal and nothing tells a receiver to
check it.

## RT3-10 — LOW (latent). S3 signer and canary fetch.

1. `sigv4.ts`'s `canonicalQueryString` round-trips through `decodeURIComponent`, which throws
   `URIError` on a lone `%`, a truncated escape, or a latin-1 escape — all of which occur in real
   S3 keys and prefixes. Dead today (`blobStore.ts` passes `rawQuery: ''` at all four call sites);
   the first `?list-type=2&prefix=…` turns a malformed prefix into an unhandled exception instead
   of a `PermanentError` in the adapter's closed vocabulary.
2. `createDefaultCanaryFetch` builds `${proxyUrl}?url=…` by concatenation. A
   `CANARY_FETCH_PROXY_URL` with its own query — the normal shape for an authenticated egress
   proxy — produces two `?`, the target lands inside the previous parameter's value, and no `url`
   parameter exists. The canary then reports a working lane `critical` forever and pages the
   operator. Use `new URL` + `searchParams.set`.

**BLOCKED and recorded:** no tenant-influenced filename can reach an S3 object key. The key is
`sha256/<hex of the bytes>`, `validKey` re-checks `/^sha256\/[0-9a-f]{64}$/` on read/delete, and
`encodeS3Path` is correct for space / `+` / `%` / unicode (all four pinned). The pass-3 brief's
SigV4 canonicalization question resolves to "correct, and unreachable".

---

## Attempted and blocked

- **Cross-tenant release.** Tenant B's owner cannot release or dismiss tenant A's row: RLS, the
  explicit `quarantine.tenantId !== tenantId` re-check, and the `resolveAddress` re-run all refuse,
  and the row is left untouched for its rightful owner. A token belonging to tenant B inside a
  message quarantined under tenant A cannot act, because the recipient address decides the tenant
  and every handler's token lookup runs inside `withTenant(A)`.
- **RT-07 sender binding through a release.** A harvested `+unsub-<token>` presented from a
  stranger's address, quarantined and then released, still does not unsubscribe the token's owner
  and still mails nobody (RT2-08 holds through this path too).
- **A3 confirm policy through a release.** A released unknown requester's file request lands as
  `state: pending_confirmation`, `trust_basis: unknown` — no file is shared, and the schema's
  `file_requests_unknown_never_granted` still has something to bite on.
- **Release replay / race / disposition conflict.** A second release is `already_released` with no
  second dispatch and no second mail; a dismiss after a release is a 409. The compare-and-set is
  correct.
- **CSRF on release.** A POST with a session cookie and no `X-Swenlly-CSRF` header is 403.
- **AC-D2 sweep coverage.** Both routes are in the manifest with distinct `ResourceKind`s and both
  are exercised by the sweep. (What the sweep does *not* catch is RT3-03.)
- **Alert mail/log injection.** See RT3-09(b).
- **Advisory-lock key collision.** `pg_advisory_xact_lock(hashtextextended('swenlly.tenant_provisioning',0))`
  = `-843122024404694893`; the share lock is `hashtextextended('swenlly.share:<uuid>',0)`;
  `scripts/migrate.ts` uses the constant `4113007001`. All distinct, all in the same one-argument
  bigint space, and a hash collision (~2⁻⁶⁴ per file) would cost a spurious wait, not a
  correctness break. No finding.
- **Digest content injection.** No attacker-supplied text reaches the digest body: the only free
  text interpolated is the owner's own broadcast subject, and it is `wrap72`'d. The subject
  fragment is numeric. No header injection, no bidi/Hebrew break. `is_test` rows are excluded by
  `readSubscriberCounters`, and the whole read runs inside `db.withTenant` under RLS — no
  cross-tenant leak into the counts.
- **Canary SSRF via `?url=`.** The fetched URL is the provider's own response, not attacker input.
  Residual noted below.

## Residuals (named, not exploited)

- **Blind SSRF surface in the canary.** `createDefaultCanaryFetch` calls global `fetch` with no
  host allowlist, no timeout and no response-size cap, following redirects. If Zoho (or a
  compromised central account, or a MITM on that call) returns an internal URL, the worker fetches
  it and buffers the whole body. The bytes are never stored — only a length and a hash mismatch —
  so there is no exfiltration channel, but the request is made and the memory is spent. Recommend
  an origin allowlist (the configured proxy or the provider's own host), an `AbortSignal.timeout`,
  and a byte cap.
- **The fake S3 server's signature verification is not independent.** It re-derives the expected
  `Authorization` with the *same* `signRequestV4` and uses `url.pathname` as the canonical URI.
  For the only key shape in use (`sha256/<hex>`) the two coincide, so the encoding logic is never
  exercised and both sides would agree even if both were wrong. Not exploitable; worth naming
  because the file's header claims "legitimate independent verification".
- **`amzDateNow()` defaults to `new Date()`** — a second clock in a codebase whose §3 rule is
  "one clock". Not attacker-controllable (SigV4 skew is a provider-side check), but it is the
  same class of defect fix round 5 spent a whole item closing elsewhere.
- **RT3-02's fix is a schema change.** Adding a trust-basis column to `consent_records` touches the
  `consent_records_confirmed_has_evidence` CHECK and `v_consent_proof`. That is the right place
  for it, and it is not a small change — flagged so it is planned, not squeezed in.

## Re-tested from earlier passes (no regressions)

`RT2-03.preauth-domain-lockout` (19 cases across three files, green), `AC-D2.tenant-isolation`,
`AC-S3.consent-proof` — all pass on this tree. RT3-06 cases 2–3 are explicit did-not-regress
checks for code-review-2 must-fix 1, and RT3-08 pins RT-07/RT2-08/A3 through the new release path.

## Reproducing

Regression files (10 files, 35 cases, all confirmed green on `swenlly_tmpl_rt3`) are in the
session scratchpad under `regression/acceptance/` and `regression/unit/`; copy them into
`apps/api/test/acceptance/` and `apps/api/test/unit/` to run. Template:

```
psql -h /tmp/pgsock -p 55432 -U postgres -d postgres -c 'CREATE DATABASE swenlly_tmpl_rt3 OWNER swenlly_owner'
npx tsx scripts/migrate.ts --database swenlly_tmpl_rt3
SWENLLY_TEST_TEMPLATE=swenlly_tmpl_rt3 npx node --test --test-concurrency=1 --import tsx apps/api/test/acceptance/RT3-*.test.ts
npx node --test --import tsx apps/api/test/unit/RT3-*.test.ts
```

RT3-04 and RT3-07 each name a wall-clock time compression inline (a counter fast-forwarded to the
production ceiling; audit rows bulk-inserted rather than posted 10,400 times). Both are wall-clock
shortcuts, not semantic ones, and each file states exactly which earlier case proves the
per-message step it compresses.
