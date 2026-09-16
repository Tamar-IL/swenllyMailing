# 35 — AI Red Team, pass 6: re-attacking the FIXED Google Drive connection lifecycle

**Reviewer:** ai-red-team · **Date:** 2026-09-16 · **Target:** branch
`claude/swenlly-system-1-build-p27xzp` @ `790c83d` (Round 14's lifecycle fix round, merged at
`4d7c382`) · **Predecessor:** `docs/review/33-red-team-drive.md` (pass 5, RT5-01..07) and
`docs/review/34-qa-drive.md` (QA3-01/02).

**Question this pass asks:** *the fix round closed seven findings — did it close the **properties**,
or only the paths the seven tests walked?*

---

## 0. Verdict

**FAIL the gate — five findings, three of them High.**

The fix round is genuinely good work. Every one of RT5-01..07 and QA3-02 is closed at the path it
was filed against, the shared root (`resolveAccessToken` re-validating kind+status before the
cache, on every call) is the right fix and is *stronger* than the evict-on-write design R14-1
originally proposed, and the `degraded` half of the state machine is now wired end to end with a
value-flow test per signal. I attacked all of it and it held. §2 lists what held, with the code
path or test that made it hold.

What it did not do is close the **classes**. Every finding below is the same shape:

> a control was added at the entrance the test walked through, and the *other* entrance to the
> same decision was left as it was.

- The fix round made `storage_quota_exceeded` a reason an account is `degraded`, and did not tell
  the one job that **clears** `degraded` about it — so a full Drive is marked healthy again within
  24 hours (**RT6-01**).
- It replaced a substring regex with an exact `errors[].reason` match, and in doing so narrowed
  detection of "your Drive is full" onto a single *optional legacy* field, while the sibling
  share-quota branch on the next line still reads the message text — so the same condition in
  Google's current error shape lands in the `AuthError` bucket and shows the owner the wrong card
  (**RT6-02**).
- It hardened the connect handler's four refusal paths and left the fifth — the cross-tenant
  collision that founder concern 7 names — as an unhandled `23505` producing a **500**
  (**RT6-03**). The amended RT5-07 is the only test near that control and it now passes
  *vacuously*.
- It routed every customer-side failure into the central fallback, and left the fallback itself
  unmonitored and, in the harness, **structurally unable to fail** (**RT6-04**). R14-6 disclosed
  this as scope; §1's RT6-04 measures what it actually costs.
- It wrote "never a raw provider body" in a doc comment and put the raw provider body in the audit
  row two lines below it (**RT6-05**).

RT6-01, RT6-02 and RT6-03 each **re-open, by a different route, a property RT5/QA3 closed**.
RT6-01 restores RT5-05's green-card lie on a 24-hour timer. RT6-02 restores it for the error shape
Google actually sends today. RT6-03 is the control RT5-07 was filed about, still not implemented as
a refusal.

---

## 1. Findings

Severity is *product* severity: what a customer or the platform actually suffers, with no attacker
required unless stated.

| # | Finding | Severity | Attacker needed? |
|---|---|---|---|
| RT6-01 | The daily token-only credential check resurrects a Drive degraded for a non-credential reason | **High** | No |
| RT6-02 | A full Drive in Google's current error shape is classified as `AuthError` — wrong owner card, wrong code | **High** | No |
| RT6-03 | "One Google account may not back two tenants" is an unhandled `23505`, not a refusal | **High** | Yes (or coincidence) |
| RT6-04 | A failing **central** account is silent in every direction — and the harness cannot observe it | **High** | No |
| RT6-05 | Google's raw error body is written verbatim into `audit_log.detail` | Medium | Partly |

---

### RT6-01 · High · The daily liveness check clears a degradation it never tested

**Regression:** `docs/review/regressions/rt6/acceptance/RT6-01.credential-check-resurrects-a-full-drive.test.ts`
— **observed failing** (`'active' !== not 'active'`).

**Attack narrative.** No attacker. A customer's Drive fills up. The fix round does exactly what
R14-2 promises: `StorageExhaustedError` → `markAccountDegraded(..., 'storage_quota_exceeded')` →
the `integration.drive_degraded` audit row → the central fallback carries the delivery → the
`integration.drive_unavailable` alert fires. I asserted all of that as this test's *setup check*
and it passed — the fix works.

Then one day passes and architecture §5.3's daily liveness check runs.

```
jobs/handlers/customerCredentialCheck.ts:36   WHERE kind='customer_drive' AND status IN ('active','degraded')
jobs/handlers/customerCredentialCheck.ts:49   await deps.oauth.refresh(refreshToken);     // succeeds — the token is fine
jobs/handlers/customerCredentialCheck.ts:51   markAccountVerified(...)
db/repositories/storageAccounts.ts:156-160    SET last_error_code=NULL, last_error_at=NULL,
                                                  status = CASE WHEN status='degraded' THEN 'active' ELSE status END
```

A full Drive has a **perfectly valid refresh token**. The check passes, and the account is
resurrected to `active` with `last_error_code = NULL`.

**Why the fix round missed it.** `markAccountVerified`'s own comment is correct *for the world it
was written in*: "a transient blip that resolved itself must not leave the account stuck looking
unhealthy." When it was written, the only way to be `degraded` was an auth blip, and a successful
refresh really is evidence that the blip passed. The fix round added a **second** degradation
reason that a token refresh cannot disprove, and touched neither the clearer nor its comment. This
is `CLAUDE.md` §3's trust-rule-at-every-entrance read backwards: a new *state* was produced at one
entrance, and the existing consumer of that state was not taught about it.

**What the customer suffers.** Both halves matter:

1. `readStatus` returns `connected: true, status: 'active', lastErrorCode: null`.
   `apps/web/src/pages/Settings.tsx:381` and `Home.tsx:88-90` key UX §6.5's "הדרייב שלכם מלא" card
   off exactly those fields (`explainDriveError`, `apps/web/src/components/drive.tsx:299-301`,
   matches `/quota/i` on `lastErrorCode`). There is **no owner mail** for this condition anywhere
   in `apps/api/src` — I grepped the mail templates and the digest; the card *is* the whole notice
   R14-2 calls "owner notice (F8)". Clearing the code deletes it.
2. `resolvePrivateShareAccount` selects `status='active'`
   (`db/repositories/storageAccounts.ts:52-56`), so the still-full account is chosen again for the
   next file, fails again, degrades again, falls back again — a permanent daily flip-flop that
   spends a wasted upload per file and re-pages the operator once per alert window, forever.

**Reachability, honestly.** `customer_credential_check` is scheduled through `canaryKinds`
(`app.ts:263`) and inherits the lane canary's **default-off** `CANARY_INTERVAL_MS`. So this needs
an operator to have enabled the check — which is precisely what architecture §5.3 and the runbook
ask them to do, and the check is the tier's only revocation-detection path. A deployment that
enables §5.3 gets this; one that does not is running the tier with no revocation detection at all.
Either way it is a defect.

**The property that would make it a non-issue.** *A successful token refresh may only clear a
degradation that a token refresh can disprove.* Scope `markAccountVerified`'s status reset (e.g.
`AND last_error_code IS DISTINCT FROM 'storage_quota_exceeded'`), or re-probe quota before
clearing. The test does not prescribe which.

---

### RT6-02 · High · A full Drive in Google's current error shape becomes an `AuthError`

**Regression:** `docs/review/regressions/rt6/acceptance/RT6-02.full-drive-in-googles-current-error-shape.test.ts`
— **observed failing**, both subtests (`AuthError` instead of `StorageExhaustedError`, on
`files.create` and on `files.copy`).

**Attack narrative.** No attacker; Google's error encoding is the whole finding.
`adapters/gdrive/privateShare.ts#fail` (lines 126-154) after the fix round:

```ts
const errorEntries = body.error?.errors ?? [];
const reasonList   = errorEntries.map((e) => e.reason ?? '').filter(Boolean);
const text         = `${body.error?.message ?? ''} ${reasons}`.trim();

if (reasonList.includes('storageQuotaExceeded')) throw new StorageExhaustedError(...);   // ①
if (patterns.some((p) => p.test(text)) || ...)   throw new ShareQuotaExceededError(...); // ②
...
if (res.status === 401 || res.status === 403) { ... throw new AuthError('gdrive', ...); } // ③
```

**The asymmetry is the finding.** Branch ② still matches against `text`, which includes
`body.error.message`. Branch ① does not — it reads `reasonList` only. Google's current unified
error model returns

```json
{ "error": { "code": 403, "message": "The user's Drive storage quota has been exceeded.",
             "status": "RESOURCE_EXHAUSTED" } }
```

with **no `errors[]` array**. `reasonList` is empty, ① and ② miss, and a permanently full Drive is
thrown as ③ `AuthError`. So the share-velocity condition is detected from Google's prose while the
storage-quota condition is detected only from an optional legacy field.

R14-2 justified the change as "the only form that cannot silently reclassify a new Google code."
That is true of a *new reason string*. It is not true of a *new error envelope*, which is the
change Google has actually been making — and the fix traded one silent misclassification
(`storageQuotaExceeded` matching `/quotaExceeded/i`) for another.

**What the customer suffers.** `err.code` is not cosmetic — it is the value that reaches the
owner's screen. `engine.ts#recordAccountDegradation` (line 344) writes it verbatim into
`storage_accounts.last_error_code`, and `explainDriveError` renders UX §6.5's "your Drive is full,
delete some files" card only for `/quota/i`. With `'auth'` the owner gets the cause-agnostic copy
instead — whose own source comment (`drive.tsx:293-294`) says it exists so we never "tell the owner
to go delete files in a Drive that has plenty of room". The product here makes the mirror-image
mistake: it never tells the owner to delete files in a Drive that has no room at all.
`lib/errors.ts:108-110` states the contract this breaks in its own words: "the string is part of
that contract, not free text."

**Property that would make it a non-issue.** *A classifier for a condition must not be satisfiable
only by one optional field of one of the provider's two error encodings.* Check
`error.status === 'RESOURCE_EXHAUSTED'` and the message text alongside `errors[].reason` — the same
breadth branch ② already has.

---

### RT6-03 · High · "One Google account, one tenant" is an unhandled `23505`, not a refusal

**Regression:** `docs/review/regressions/rt6/acceptance/RT6-03.same-google-account-two-tenants-is-not-refused.test.ts`
— **observed failing** (`500 !== 303`).

**Attack narrative.** Tenant A connects Google account G through the real routes: 303 →
`/settings?drive=connected`. Tenant B — a different Swenlly customer, or the same human with two
shops, or an attacker who has obtained consent on an account already in use — connects the *same*
G. `insertCustomerDriveAccount` violates `storage_accounts_one_tenant_per_google_account`
(migration 0211) and the `23505` **propagates uncaught out of `handleCallback`**. The owner gets a
**500**.

**What is specified.** `docs/design/17-drive-connection-architecture.md:216` —

> | A customer connects an account already connected to **another tenant** | Refuse (partial unique
> index, §3.1)… | "החשבון הזה כבר מחובר לחשבון סוונלי אחר." Support-assisted override exists. |

**What exists.** The index, and nothing that reads it:

- `domain/integrations/driveConnect.ts:235-280` — `insertCustomerDriveAccount` sits in a bare
  `db.withTenant(...)` with no `catch`. `grep -rn 23505 apps/api/src` returns four *comments* about
  unique indexes and **zero handlers**.
- `CallbackOutcome` (`driveConnect.ts:62-67`) has no member for this case, so the closed
  `/settings?drive=<outcome>` enum in `http/routes/dashboard.ts:906-921` has no value to redirect
  to even if it were caught.
- The Hebrew copy exists **only in the architecture doc**: `grep -rn "כבר מחובר" apps/web apps/api`
  is empty.
- No audit row. Every *other* refusal in the same function writes one — `invalid_state`,
  `no_refresh_token`, `scope_refused`, `no_id_token`, `no_email_claim`. This one does not, so the
  "support-assisted override" §1.6 promises has no evidence to work from.

This is `CLAUDE.md` §3's "implemented is not wired — trace the *value* from where it is produced to
where the decision reads it", applied to a constraint violation: the index produces a `23505` that
nothing reads.

**Why this is pass 6 and not pass 5 — the amended test.** RT5-07 was the only test in this
control's neighbourhood, and the amendment made it **vacuous**. It now asserts both connects return
`scope_refused` (the modelled token response carries no `id_token`, which AppSec M-2 correctly
refuses outright), so its `external_account_id`-is-NULL loop and its `live.length <= 1` check
iterate over **zero rows**. The amendment comment says so itself — "vacuously, which is a STRICTLY
STRONGER outcome" — and for the *no-identity* path that is fair. But RT5-07's title and its stated
invariant are "two tenants cannot both hold a live connection to one Google account", and the
**ordinary** path — Google *does* return an `id_token`, two tenants present the same `sub` — is now
exercised by nothing in the suite. A control whose only test passes vacuously has not been observed
to hold. This is the second amendment I would push back on; see §3.

**Secondary consequence, same path.** On the `23505` the tenant transaction rolls back, so no row
is written — but the refresh token Google just issued is neither stored **nor revoked**:
`revokeBestEffort` is only called on the four *checked* refusal paths, and the exception skips
everything after it. Swenlly is left holding a consented grant on the customer's Google account
that exists on neither side of the product — the same "live at Google forever" class as RT5-03,
re-entered through the refusal path.

**Property that would make it a non-issue.** *A constraint that a design names as a user-facing
refusal is caught and turned into that refusal.* Catch `23505` on
`storage_accounts_one_tenant_per_google_account`, revoke the grant we just received, write
`integration.connect_denied` with a reason, add a `CallbackOutcome` member and the Hebrew copy.

---

### RT6-04 · High · A failing **central** account is silent in every direction — and the harness cannot see it

**Regression:** `docs/review/regressions/rt6/acceptance/RT6-04.central-drive-full-is-silent-platform-wide.test.ts`
— **observed failing.** Measured outcome: delivery job `queued` at **10 attempts** with
`last_error = "StorageExhaustedError: gdrive reports no storage space left on this account"`,
**0 mails to the requester, 0 operator alerts raised.**

**Attack narrative.** A tenant that has **never connected a Drive** (`tenants.file_storage =
'central'`, the default — asserted in the test) requests a large file. The platform's own Drive is
full. Both of the fix round's new signals are switched off by a `kind` guard:

```
engine.ts:259-262   if (currentAccount.kind === 'customer_drive' && (... StorageExhaustedError ...))  // recovery
engine.ts:322-323   if (choice.kind === 'customer_drive' && (err instanceof StorageExhaustedError ...)) // degrade
```

and `StorageExhaustedError` is `retryable:false` but **not** a `PermanentError`, so
`jobs/worker.ts`'s own `provider.permanent_error` alert does not fire either. Nobody is told,
in either direction.

**Why R14-6's "pre-existing platform gap, not worsened" is incomplete.** Three reasons:

1. **It is worsened in relative terms, and the asymmetry points the wrong way.** Before the fix
   round both kinds were silent. After it, the customer path is loud and the platform path is
   silent — and the platform path is the one whose blast radius is *every tenant at once*. Worse:
   the §3.4 fallback that all of the new customer-side handling **routes into** is itself
   unmonitored. The fix round's recovery story terminates in an account nobody watches.
2. **The gap is structurally unobservable in the suite.** `test/helpers/driveApp.ts:66-77` seeds
   the default central fake with `exemptFromAccountScenarios: true`. That flag is correct for its
   stated purpose — "the customer's Drive is full" must not also mean "the platform's is" — but its
   consequence is that the one account every committed Drive test falls back to is an account that
   **cannot fail**. `CLAUDE.md` §3: *a gate that has never been observed to fail has not been
   tested.* The fallback has never been observed to fail. (My test reaches it only by naming the
   key explicitly, which `fakeGoogleServer.ts`'s scoped-array form still honours for an exempt
   account — so the harness *can* express this; nothing has asked it to.) This directly answers the
   brief's question 7: **yes**, the seeded central fake makes fixes green partly because the
   fallback never fails.
3. **The requirement is not scoped to a storage kind.** AC-F5 — "a requester always receives a
   working share… never a silent drop" — and FD-1's "graceful fallback… never a silent failure" are
   stated about the *requester*, not about which Google account was serving them.

A 401 on the central account behaves identically (`AuthError`, same two guards, same silence). I
did not drive that case separately; the code path is the same two lines.

**Property that would make it a non-issue.** *When a file request cannot be served at all, someone
is told* — the requester gets an honest refusal, or an operator alert is raised. The test asserts
that disjunction and nothing narrower, so F10 can be answered either way.

---

### RT6-05 · Medium · The provider's raw error body is written into the audit trail

**Regression:** `docs/review/regressions/rt6/acceptance/RT6-05.raw-provider-body-into-the-audit-trail.test.ts`
— **observed failing.** Observed row:

```json
{"message":"files.copy: RT6-05-PROVIDER-AUTHORED-TEXT-requester-was@attacker.example forbidden
  RT6-05-PROVIDER-AUTHORED-TEXT-…","errorCode":"auth","storageAccountId":"f3b0b3d4-…"}
```

**Attack narrative.** `engine.ts#recordAccountDegradation`'s doc comment (lines 332-334) promises
the typed code, "**never a raw provider body** — architecture §2.1's `last_error_code` rule". Line
344 honours it. Line 348 does not:

```ts
await markAccountDegraded(tx, tenantId, storageAccountId, err.code, at);              // typed. good.
await audit(tx, { ..., detail: { storageAccountId, errorCode: err.code, message: err.message } });
```

For `StorageExhaustedError` this is harmless — that class builds its own fixed message. For
`AuthError` it is not: `privateShare.ts:149` constructs
``new AuthError('gdrive', `${what}: ${text || res.status}`)`` where `text` is `body.error.message`
concatenated with every `errors[].reason`/`message` Google sent. `AuthError` is one of the two
classes `rotate`'s catch degrades on, so **every ordinary Drive 401/403** — and, per RT6-02, a full
Drive in Google's current shape — puts an unbounded, provider-authored string into
`audit_log.detail.message`.

**Why it matters in this codebase's own terms.**
- It is the rule the adjacent comment claims to follow. A comment asserting a property the next
  statement breaks is worse than no comment: it is what a reviewer greps for and trusts.
- `domain/alerts/alerts.ts:85-87` states the sibling rule for operator-facing text explicitly:
  "Never a raw subscriber/requester address… a tenant id, a lane name, a job kind, a hashed
  sender." The audit trail is read by the same operators through the dashboard feed.
- The call this most often fails on is `permissions.create`, sent with
  `emailAddress: <file_requests.requester_email>` — an **untrusted inbound email address**.

**Honest scoping.** Whether real Google echoes that address back in a 403 body is the part I could
**not** verify (no live credentials — see §4). The finding does not depend on it: the sink copies
whatever Google returns, verbatim, into tenant-scoped storage. The structured text already has a
home the adapter deliberately gave it (`ProviderError.detail.text`).

**Property that would make it a non-issue.** *The domain records the typed code; the provider's
prose is not re-serialised into a tenant's audit trail.*

---

## 2. Held — what I attacked that survived

Everything below was actually driven on this branch against my own migrated template, not reasoned
about, unless marked *(reasoned)*.

| Attack | Result | What made it hold |
|---|---|---|
| Mint a token on a **retired** account with a warm 45-min cache (RT5-01's root) | refused | `driveCredentials.ts:149-159` — `getAccountIdentity` runs **before** the cache read on every call; the entry is evicted on refusal. `RT5-01` green. |
| Mint a token on a **revoked** account | refused | same predicate; `RT5-02` green |
| Swap A→B and then use A's credential (RT5-03) | refused; A's revoke job enqueued | `driveConnect.ts:252-257` (swap) + `329-336` (disconnect sweeps **every** row, not just the newest). `RT5-03` green |
| Disconnect and have a **new** recipient granted inside the ex-owner's Drive | refused; served from central | `engine.ts:179-186` — the health re-check now keys on the copy's **own** account kind/status, not `tenants.file_storage`. `RT5-01` green, including its positive fallback assertion |
| Owner deletes the object; next requester (RT5-04) | recovered by re-upload | grant-path catch → `rotate('account_migration')` → `copyOrReupload`. `RT5-04` green |
| Full customer Drive, **legacy** `errors[]` shape (RT5-05/QA3-02) | degraded + fallback + alert | `privateShare.ts:135`, `engine.ts:322-326`, `engine.ts:428-434`. `QA3-02` green; I independently observed `status='degraded'`, `last_error_code='storage_quota_exceeded'` and the `integration.drive_degraded` audit row as RT6-01's setup check |
| **Alert flooding** — drive my own account into `degraded` repeatedly to storm the operator | bounded to 1 per window | `alerts.ts:94-99` — `window-alert:<class>:<tenant>:<floor(at/windowSeconds)>` is a queue idempotency key, so every later call in the window is a plain no-op. Per-tenant, so one tenant cannot page about another |
| **Requester-triggered rotation** — can untrusted inbound mail force rotations? | yes, by design; cannot force a *degrade* | rotation on `ShareQuotaExceededError` is the engine's whole mechanism (§4.2) and is bounded by `checkPace` + `MAX_ATTEMPTS=8`. `rotate`'s degrade branch requires a genuine `StorageExhaustedError`/`AuthError` **from the provider**; no request field reaches it |
| **Cost amplification** — force repeated re-uploads of a large file | bounded | after the first `account_migration` rotation the account is either healthy (copy succeeded) or `degraded` and thereafter excluded by `findCustomerDriveAccount`'s `status='active'`; one re-upload per genuine provider failure, not per request |
| Revoke job with a foreign `storageAccountId` (pass-5 L4) | refused, fail-closed | `revokeStorageCredential.ts:51-54` — `job.tenantId` vs `identity.tenantId` interlock, on a pool with no RLS |
| Refresh token in the `/revoke` URL (pass-5 L3) | closed | `oauthClient.ts#revoke` is form-encoded |
| `connected: true` for a `revoked` account (pass-5 L1) | closed | `driveConnect.ts:363` — `account.status === 'active'` only |
| `account_email = ''` (pass-5 L6) | closed | `driveConnect.ts:209-219` — a missing email claim now refuses the connection |
| Fabricated `external_account_id` (RT5-07 / AppSec M-2) | closed | `driveConnect.ts:192-202` — no `id_token` ⇒ refuse, revoke, store nothing. `DR-SEC.no-fabricated-identity` green. **But see RT6-03**: this closed the *fabrication*, not the *collision* |
| The whole OAuth front door — state fixation, replay, cross-tenant `code`+`state`, expiry, open redirect, PKCE, `aud`/`iss` | refused, unchanged from pass 5 | `drive-connect.test.ts` + `gdrive-oauth.contract.test.ts` green; no change in this round touched the claim path |
| Alert/audit rows carrying attacker-controlled strings into the **webhook** | held | `integration.drive_unavailable`'s `detail` is `{fileId, copyId, reason}` and its `subject` is a tenant id — no provider text, no addresses (`engine.ts:429-433`). Only the *audit* row leaks (RT6-05) |
| Race: status flips to `retired` between the re-validation and the Google call | *(reasoned)* — a one-round-trip TOCTOU window, unavoidable | the check-then-use gap is bounded by a single HTTP call, and the revoke job invalidates the token at Google. Not filed: closing it would need a distributed lock for no measurable gain |

**The shipped suite is green on my branch:** `npm run test:ac` → **452 pass / 0 fail** (108 suites),
with my regressions living only under `docs/`.

---

## 3. The three amended tests — did an amendment weaken a property?

Argued from the requirement, not the test text, as asked.

**RT5-01's narrowing — sound.** The original "zero successful `permissions.create` anywhere after
the revoke" was only ever a *proxy* for RT5-01's actual claim, and it was a proxy that became wrong
the moment the harness gained a working central fallback: a correct §3.4 grant is a successful
`permissions.create`. The narrowing to "no grant against a file id in
`t.server.filesOf('rt5-01-owner')`" is the claim itself, and `filesOf` is read *after* the run, so
a fallback that wrongly re-uploaded into the ex-customer's account would still be caught. The added
positive assertion (the new recipient is actually *served*, not merely refused) makes the amended
test **stronger** than the original. No objection.

**QA3-02's `dead` → `done` — sound, with one caveat.** `dead` encoded the bug's symptom on that one
line; a request served through the fallback cannot also leave its job dead, and every other
assertion (degraded, typed error code, mail delivered, alert raised, request resolved) stands
unchanged. A regression that removed the fallback would leave the job `dead` and this assertion
would still catch it. The caveat is that `done` is now reached through a **retry-timing path** —
attempt 1 degrades and rethrows, attempt 2 succeeds — so the assertion depends on the test's
clock-advance loop outrunning the job backoff. It is deterministic here (`ManualClock`, 14 × 70 s),
but it is a more fragile shape than the single-attempt assertion it replaced. Worth a comment, not
a finding.

**RT5-07's inversion — weakened, and this is RT6-03.** The amendment is *correct about what it
asserts*: AppSec M-2 refusing a no-`id_token` grant outright is strictly stronger than storing NULL.
But RT5-07's stated invariant is "two tenants cannot both hold a live connection to one Google
account", and after the amendment both of the loops that check it iterate over **zero rows**. The
amendment comment is candid about this ("vacuously"), and treats vacuity as strength. It is not:
the no-identity path got stronger and the **ordinary** path — a real `id_token`, the same `sub`,
two tenants — lost its only test. RT6-03 shows what was hiding there: a 500 where a refusal is
specified. *An amendment that makes a test's central assertion unreachable must add the assertion
back somewhere, or the control has lost its gate.*

---

## 4. What I did NOT verify

- **Anything about real Google.** Every statement here is against `test/helpers/fakeGoogleServer.ts`
  or a throwaway local stub. Specifically unverified: whether Google's current Drive API really
  omits `errors[]` for a quota 403 in production (RT6-02's *classification asymmetry* is a property
  of our own code either way — branch ② reads the message, branch ① does not); whether a 403 body
  ever echoes the `emailAddress` we sent (RT6-05's PII amplification, which is why RT6-05 is Medium
  and rests on the sink, not the payload).
- **The `/connect` 10/hour gate under multi-process.** *(reasoned, not driven.)* It reuses
  `http/ipGate.ts`, whose own header says: "This map is per-process memory. Behind N web processes
  an attacker… gets N × `limit`" and "**do not add a new security property here that assumes it
  holds under multi-process**." The fix round then used it for a resource-exhaustion control
  (bounding permanent `storage_accounts` rows and vault secrets). Keying on `tenantId` rather than
  IP removes the spoofing limb, so the residual is only the N× multi-process one, and the
  `oauth_authorizations` single-use `state` still bounds *completions* to *starts*. I judged this a
  **Low**, not worth a regression file — but it is a documented limitation being relied on for a
  new purpose, and the gate's own file asked not to.
- **A connect whose vault write fails after the tenant transaction commits.** *(reasoned.)*
  `driveConnect.ts:282-293` leaves a `status='active'` row with no secret, so `readStatus` shows a
  green "מחובר" card until the first file request marks it `revoked`. The code calls this a
  documented residual; it is also the exact "green card for a dead connection" the round set out to
  eliminate. I could not induce it without editing a shipped helper. **Low/Medium, unfiled.**
- **`classifyStorageAccount`'s fail-open default.** `db/repositories/storageAccounts.ts:173-183`
  returns `kind: 'central'` for a row it cannot see or that does not exist — and `kind: 'central'`
  is precisely the value that switches off both the health re-check and the grant-path recovery in
  `engine.ts`. No path reaches it with an invisible row today. `CLAUDE.md` §3 says an unverified
  assumption a control rests on belongs in code as a fail-closed interlock. **Low, unfiled.**
- **The `/settings?drive=connected` stale toast** (pass-5 L2, disclosed-not-closed in Round 14).
  Client-side; not re-tested.
- **Token custody crypto** — envelope/KMS/AAD. AppSec's ground, deliberately untouched.
- **The web lane.** Settings/Home branches read from source, not rendered.
- **`npm run test:unit`, `test:db`, `test:web`.** I ran `test:ac` in full (452/452) plus the Drive
  contract and integration files; I did not run the other three lanes.

### Environment observation (O-1), found while building the template

A cluster built from scratch by the documented procedure produces a **broken Drive tier**. Nothing
in `db/roles/roles.sql`, `db/policies/rls.sql` or `scripts/db-up.sh` ever grants
`USAGE ON SCHEMA public` to `swenlly_secrets` — `db-up.sh`'s `create_db_if_missing` revokes ALL
from `PUBLIC` and then grants usage to `swenlly_app` and `swenlly_system` only. `rls.sql:397-399`
grants table privileges to `swenlly_secrets` that it cannot exercise. Every Drive test fails with
`error: relation "storage_accounts" does not exist`, which I hit and had to repair by hand before
this pass could run at all. The existing shared template is presumably grandfathered from before
that REVOKE. This matters for `docs/30-runbook.md`'s restore procedure, which runs `roles.sql`
unconditionally. Not an agent-behaviour finding — flagging it for devops/appsec.

---

## 5. Verdict

**FAIL.** The lifecycle fix round did the hard part well: the shared root is closed at the right
layer, the `degraded` half is genuinely wired, and the OAuth flow remains the strongest surface in
this tier. But three of the five findings above are the *same properties RT5/QA3 closed*, re-opened
through a second entrance — a clearer that was not taught about a new state (RT6-01), a classifier
narrowed onto an optional field (RT6-02), and a control whose only test was amended into vacuity
(RT6-03). The tier's recovery story also terminates in an account that is both unmonitored and, in
the harness, incapable of failing (RT6-04).

RT6-01, RT6-02 and RT6-03 should block. RT6-04 should either be fixed or F10 should be answered
before the tier is sold, because "the fallback works" is currently an untested claim. RT6-05 is a
one-line fix.

I will re-attack after the next fix round — with particular attention to whether the fix for RT6-01
teaches *every* clearer of `degraded`, and not only `markAccountVerified`.
