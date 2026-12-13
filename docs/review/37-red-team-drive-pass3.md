# 37 — AI Red Team, pass 7: re-checking the fix round that answered pass 6

**Reviewer:** ai-red-team · **Date:** 2026-11-28 · **Target:** branch `rt7/clearers-recheck` @
`4ac9a5f` (fix round 3, commit `43499c2`, merged at `654b6c6`; Round 15 closure) ·
**Predecessor:** `docs/review/35-red-team-drive-pass2.md` (pass 6, RT6-01..05 + O-1).

**What this pass asks:** pass 6 ended with one instruction: *teach every clearer of `degraded`,
not only `markAccountVerified`.* This pass lists every write that can move a `customer_drive` row
off `degraded` or null `last_error_code`, and asks of each one whether it proved the Drive has
room. Then it re-attacks RT6-02..05 and O-1 at whatever other entrance each fix left open.

---

## 0. Verdict

**FAIL. Six findings: two High, three Medium, one Low.** Every RT6 regression is green and every
RT6 fix holds at the path it was filed against. As in pass 6, the findings are almost all *the same
property re-opened through another entrance*, and this time the other entrance is often the fix
itself:

- R15-1 moved quota-clearing to "a successful **write**" and wired it to `addViewer`, which is
  Drive's `permissions.create`. That call writes zero bytes and a full Drive accepts it. The first
  person to ask for an older file clears the degradation (**RT7-01**, High). The clearer that
  *would* prove something (`rotateLocked`'s upload or copy) can't be reached for a degraded account.
- R15-2 made `error.status === 'RESOURCE_EXHAUSTED'` enough on its own to mean "storage full", and
  checks it first. In Google's error model that is the status for **every** exhausted quota,
  including every 429 and the sharing-velocity limit. Rate limits now degrade a customer Drive as
  "full" with no reachable clearer, and they kill central jobs as permanent (**RT7-02**, High).
  This is the mirror image of RT6-02.
- R15-4 rethrows a central `AuthError` as a `PermanentError` carrying `err.message`.
  `worker.ts` puts that message into a `provider.permanent_error` alert, which ends up in the
  tenant's `audit_log`, the operator mail and the webhook. This is RT6-05's sink, re-entered by
  RT6-04's fix (**RT7-03**, Medium).
- R15-3's refusal revokes the token Google just issued. Google revokes per *grant*, not per token,
  so the refusal can disconnect the tenant that legitimately holds the account. The older swap path
  does the same thing to the owner's own same-account reconnect (**RT7-04**, Medium; rests on a
  Google behaviour I could only partly verify).
- R15-6a's grant reached three scripts but not `.github/workflows/ci.yml`. The arch test's "by
  name" subtest can't fail on the database shape it says it rules out (**RT7-05**, Medium).
- The "closed list" of clearers has a third, unlisted member: a same-account reconnect
  (**RT7-06**, Low).

**Answer to pass 6's question:** the fix taught `markAccountVerified`. It added a second clearer
that proves nothing. It left a third, the swap branch, unlisted. The comment saying the list is
closed is false (§1, RT7-01 and RT7-06).

---

## Enumeration: every write that moves `storage_accounts.status` away from `degraded` or nulls `last_error_code`

Method: `grep -rn` over `apps/api/src`, `scripts/`, `db/migrations`, `db/policies` for `UPDATE
storage_accounts`, `INSERT INTO storage_accounts`, `last_error_code` and `status=`, plus every
caller of each repository function. No migration-defined function or trigger writes these columns
(0002's only trigger is `set_updated_at`). `scripts/tenant-settings.ts`, `seed-dev.ts` and
`perf-seed.ts` never touch a `customer_drive` row (perf-seed only inserts central rows).
`swenlly_secrets` has no UPDATE on `storage_accounts`. `swenlly_system`'s policy can't see
customer rows.

| # | Writer | Effect on a `storage_quota_exceeded` row | Proves room? | Verdict |
|---|---|---|---|---|
| 1 | `markAccountVerified` (storageAccounts.ts:173-194), from `customerCredentialCheck.ts:55` | leaves status and code alone (CASE on the row's own old value, read server-side) | n/a | **held**, RT6-01 green |
| 2 | `markAccountWriteSucceeded` from `grantShare`'s `addViewer` success (engine.ts:227-240) | `active`, code NULL | **No.** `permissions.create` writes no bytes | **RT7-01** |
| 3 | `markAccountWriteSucceeded` from `rotateLocked` after upload/copy (engine.ts:481-483) | would clear | yes | correct, but **unreachable** for a degraded account (`resolvePrivateShareAccount` → `findCustomerDriveAccount` is `status='active'` only) |
| 4 | `handleCallback` swap: retire old row and insert a fresh `active` row (driveConnect.ts:263-289) | old row `retired`; new row for the **same** Google account starts `active`, code NULL | No | **RT7-06** |
| 5 | `disconnect` (driveConnect.ts:352-381) → `retired` | becomes retired | n/a (stricter) | held |
| 6 | `markAccountRevoked` (storageAccounts.ts:133-140) | `revoked`, `credential_revoked` | n/a (stricter) | held |
| 7 | `markAccountDegraded` (storageAccounts.ts:143-150) overwriting with another code | could overwrite `storage_quota_exceeded` with `auth`, which #1 then clears | — | held *(reasoned)*: only `rotate`'s catch calls it, on the `choice` account, and `choice` is never a degraded row |

The swap path doesn't create two coexisting live rows. The old row is retired in the same
transaction before the insert, so `storage_accounts_one_live_customer_drive` never fires, and
`findCustomerDriveAccount` sees exactly one `active` row. That part held.

---

## 1. Findings

| # | Finding | Severity | Attacker? | Regression (observed failing) |
|---|---|---|---|---|
| RT7-01 | `addViewer` success clears a full-Drive degradation (permission grant ≠ write) | **High** | No | `regressions/rt7/acceptance/RT7-01.share-grant-clears-a-full-drive.test.ts`, 1/1 fail |
| RT7-02 | `RESOURCE_EXHAUSTED` alone classifies 429s and share-rate 403s as "storage full", overriding Google's exact reason | **High** | No | `RT7-02.rate-limit-classified-as-full-drive.test.ts`, 3/3 fail |
| RT7-03 | A central `AuthError` → `PermanentError(err.message)` → provider prose in `provider.permanent_error` (audit, mail, webhook) | Medium | Partly | `RT7-03.central-failure-carries-provider-prose-into-the-alert.test.ts`, 1/1 fail |
| RT7-04 | Refusal and same-account swap send `/revoke` for a Google grant a live connection still uses | Medium | No (coincidence) | `RT7-04.refusal-and-same-account-swap-revoke-a-live-grant.test.ts`, 2/2 fail |
| RT7-05 | O-1's grant is missing from `ci.yml`; the arch test's "by name" check is vacuous | Medium | No | `RT7-05.secrets-schema-grant-not-in-ci-and-arch-test-vacuous.test.ts`, 2/2 fail |
| RT7-06 | A same-account reconnect is an unlisted third clearer of a quota degradation | Low | No | `RT7-06.same-account-reconnect-launders-a-full-drive.test.ts`, 1/1 fail |

All paths are under `docs/review/regressions/rt7/acceptance/`. Each file was copied into
`apps/api/test/acceptance/`, run against my own template `swenlly_tmpl_rt7`, seen failing on its
**property assertion** (every setup check passed first), and then removed again.

### RT7-01 · High · A permission grant clears "your Drive is full"

**Narrative.** No attacker; any second requester of an older file is enough.
1. File A is delivered while the customer Drive is healthy, so its copy lives there.
2. The Drive fills. File B's first upload fails, and the account goes `degraded` /
   `storage_quota_exceeded`. This is the fix round's own outcome, and the test asserts it as a
   setup check.
3. A new reader asks for file A. `grantShare`'s pre-check reroutes only `revoked`/`retired`
   (engine.ts:182-188), so the degraded account gets "one more real attempt". `addViewer` is
   `permissions.create` on an object that already exists. It consumes no storage, and a full Drive
   accepts it (the fake models this exactly that way: `fakeGoogleServer.ts`'s permissions route
   ignores `storageQuotaExceeded`). The success branch then calls `markAccountWriteSucceeded`
   (engine.ts:238-240).

**Observed:** `{status:'active', last_error_code:null}`. The §6.5 card disappears, and
`resolvePrivateShareAccount` picks the account again for the next new file, which fails and
degrades again. That is RT6-01's flip-flop, now triggered by requests instead of a 24-hour timer.

**Why the fix missed it.** The comment on `markAccountWriteSucceeded` (storageAccounts.ts:196-209)
names "a successful `addViewer`/`copy`/`upload`" as one category. Two of those consume storage and
one doesn't. The engine-side comment (engine.ts:231-237) says a grant is "genuine evidence the
condition that degraded it no longer holds". That is true for `auth` and false for
`storage_quota_exceeded`.

**The deeper gap the fix must not hide.** If `addViewer` stops clearing quota, then **no reachable
code path ever clears a quota degradation**. The only remaining clearer (`rotateLocked`, row 3
above) is never handed a degraded account. A Drive whose owner frees space would stay degraded for
good. R15-1's rule ("clears only on a successful write") needs a write, or a quota probe (for
example Drive `about.get` `storageQuota`), that is actually sent to degraded accounts. Otherwise
the honest outcome is "never clears", and that has to be a decision, not an accident.

**Property that would make it a non-issue:** a `storage_quota_exceeded` degradation is cleared only
by an operation that consumed storage on that account, or a quota read that shows room. Never by a
permission grant.

### RT7-02 · High · Every rate limit in Google's current envelope is now "your Drive is full"

**Narrative.** `privateShare.ts#fail` (lines 164-168) throws `StorageExhaustedError` if
`reasonList.includes('storageQuotaExceeded') || status === 'RESOURCE_EXHAUSTED' || /storage
quota|no storage space left/i.test(text)`, and it runs *before* the share-quota and rate-limit
branches. `RESOURCE_EXHAUSTED` is google.rpc.Code 8. It is the status Google's unified error model
pairs with HTTP 429 and with every per-user, per-project and sharing quota. R15-2 picked it as a
storage signal because the modern-envelope sample body for a full Drive carried it. But it is
shared by every quota condition, so it can't tell storage apart from rate limits.

Driven at the real adapter boundary:
- **429 `{status:'RESOURCE_EXHAUSTED', message:'Rate Limit Exceeded'}` on `files.create`** →
  `StorageExhaustedError` (expected `RateLimitedError`). `res.status` is never consulted on the
  storage branch.
- **403 with `errors:[{reason:'sharingRateLimitExceeded'}]` *and* `status:'RESOURCE_EXHAUSTED'`
  on `permissions.create`** → `StorageExhaustedError`. Google's own exact reason, which
  `SHARE_QUOTA_REASONS` matches exactly one branch later, is overridden by the generic status. The
  engine degrades instead of rotating, and rotating is the Sharing Engine's whole mechanism (§4.2).
- **403 `userRateLimitExceeded` + `RESOURCE_EXHAUSTED` on `files.copy`** → `StorageExhaustedError`.

**Consequence chain (combined with RT7-01 and R15-1):**
- On a customer Drive, `rotate`'s catch writes `last_error_code='storage_quota_exceeded'`. The token
  check is now correctly forbidden to clear that, and RT7-01's `addViewer` path is the only thing
  that ever does. So a single throttle on an upload can move a tenant off its own Drive
  indefinitely, with the owner told to delete files from a Drive that has plenty of room. That is
  exactly the outcome `drive.tsx`'s own comment says the generic copy exists to prevent.
- On the central account, every throttle now raises `integration.central_drive_unavailable` plus
  `provider.permanent_error` (see RT7-03 and §2).

**Honest scoping.** I have not observed a live Drive 429 body. That the unified envelope carries
`RESOURCE_EXHAUSTED` for 429 is Google's documented status mapping, and R15-2 itself asserts that
Drive sends this envelope. The ordering defect in the second bullet doesn't depend on that: an exact
specific reason must never lose to a generic status.

**Property that would make it a non-issue:** a generic, shared status may corroborate a
classification, but it never overrides a specific reason and never turns a 429 into storage
exhaustion.

### RT7-03 · Medium · RT6-04's fix re-opens RT6-05's sink

**Narrative.** engine.ts:287-290 and 360-363 rethrow a central `StorageExhaustedError`/`AuthError`
as `new PermanentError(err.provider, err.message, {...err.detail, originalCode})`. For `AuthError`,
`err.message` is `${what}: ${text}`, Google's response body (privateShare.ts:187), and the request
behind it was made with an untrusted requester address. `jobs/worker.ts:201-206` turns any
`PermanentError` into `provider.permanent_error` with `detail: {…, message: err.message}`.
`sendOperatorAlert.ts:70-73` writes that detail into `audit_log` (`alert.raised`, the requesting
tenant's id), renders it into the operator mail body, and forwards it in the webhook payload.
Before R15-4 a central `AuthError` was not a `PermanentError`, so none of this was reachable from
the Drive tier.

**Observed payload** (real worker, real engine, real alert handler; only the provider port replaced
with RT6-05's adapter-shaped `AuthError`):
`{"class":"provider.permanent_error","detail":{"code":"permanent","message":"files.create:
RT7-03-PROVIDER-AUTHORED-TEXT-requester-was@attacker.example forbidden",…}}`. Note also
`code:"permanent"`: the typed code (`auth` / `storage_quota_exceeded`) is lost in the one alert
most operators will read.

**Property that would make it a non-issue:** no provider-authored text reaches an alert payload, the
audit trail, the operator mail or the webhook. Only typed codes and HTTP statuses do. (The cleanest
fix is probably at `worker.ts`'s sink, since it serves every `PermanentError`, not just this one.)

### RT7-04 · Medium · Refusing, or swapping to, the same Google account revokes a grant someone is live on

**Narrative.** Google's OAuth grant is per (Google user × OAuth client/project). Every refresh token
Swenlly holds for account G belongs to the same grant, and revoking one revokes the grant.
- **(a) Refusal.** A holds G live. B connects G and R15-3 correctly refuses with `already_connected`,
  then `revokeBestEffort(tokenResp.refreshToken)` and the access token (driveConnect.ts:317-318).
  **Observed: 2 `/revoke` calls** while A is still live on G. At Google that kills A's grant. A's
  next refresh returns `invalid_grant`, so A goes `revoked`, falls back to central and gets a
  reconnect card, for a tenant that did nothing. Realistic trigger: the same person's second shop,
  or an employee reusing an account.
- **(b) Same-account swap.** A connects G again while connected to G. The swap retires the old row
  and enqueues `revoke_storage_credential` for it (driveConnect.ts:276-281). That job revokes the
  old refresh token. **Observed: 1 `/revoke` call.** At Google that is the grant the brand-new row
  was just issued under, so the owner's own reconnect destroys itself on the next refresh.

**Why the suite is green.** `fakeGoogleServer.ts#handleRevoke` deletes exactly one token, so A keeps
working in the harness. Pass 6 found the same shape with the exempt central account: the fake is
kinder than the provider.

**Honest scoping.** I could not verify grant-level revocation against live Google. The evidence is
Google's account model ("Remove access" is per app) and Google-staff statements on its developer
forum that tokens are tied to the user's grant rather than to one client id. The regression asserts
the one thing the harness can see: which tokens reach `/revoke`.

**Property that would make it a non-issue:** never revoke at Google a grant that a live
`customer_drive` row for the same `(provider, external_account_id)` still depends on. Destroy the
superseded or refused secret locally only.

### RT7-05 · Medium · O-1's grant is not in CI, and its guard can't fail

- **(a)** `.github/workflows/ci.yml:96-103` ("Create CI databases") runs `REVOKE ALL ON SCHEMA
  public FROM PUBLIC` and then `GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system;` (and
  the matching CONNECT), with **no `swenlly_secrets`**. The workflow header says it "mirrors
  scripts/ci-local.sh step for step", and the fix round changed ci-local.sh but not this file. So
  the pipeline that gates merges builds O-1's broken template. On GitHub Actions,
  `secretsSchemaGrant.test.ts` and every Drive acceptance test should fail with "permission denied
  for schema public". I did not run Actions; this is read from the workflow and matches the O-1
  failure I reproduced in pass 6.
- **(b)** `secretsSchemaGrant.test.ts:62-73` says it asserts the grant "BY NAME, not merely a
  default PUBLIC grant" using `has_schema_privilege('swenlly_secrets','public','USAGE')`. That
  function counts PUBLIC's grant. **Observed on a fresh probe database:** no
  `aclexplode(nspacl)` entry for `swenlly_secrets`, yet the predicate returns **true**. The shared,
  grandfathered `swenlly_test_template` is exactly that shape, so the "defence in depth" is the
  first subtest restated.
- `restore-drill.sh:125-128` matches `db-up.sh:84-87` line for line: **held**.

**Property that would make it a non-issue:** every path that builds a database applies the same
grant list, and the guard reads the ACL entry itself.

### RT7-06 · Low · A same-account reconnect clears a quota degradation

A full, degraded Drive reconnected to the **same** Google account goes through the swap: the
degraded row is retired, and a fresh `active` row is inserted with `last_error_code = NULL`
(driveConnect.ts:263-289). **Observed:** `/api/integrations/drive` goes from `degraded` /
`storage_quota_exceeded` to `active` / `null`, with the Drive unchanged. The next new file is a
wasted upload plus a fresh degrade and alert. This is Low because it needs an owner action and
corrects itself on the next file. I filed it because it falsifies the "closed list" comment that
R15-1's design rests on (storageAccounts.ts:166-171), and because reconnecting is the first thing an
owner tries.

**Property that would make it a non-issue:** a reconnect of the same Google account inherits an
unresolved `storage_quota_exceeded` degradation.

---

## 2. Held: attacks that survived

Driven on this branch against `swenlly_tmpl_rt7` unless marked *(reasoned)*.

| Attack | Result | What made it hold |
|---|---|---|
| Token-only daily check clears a quota degradation (RT6-01) | held | `markAccountVerified`'s CASE reads the row's own old `last_error_code` server-side (storageAccounts.ts:182-192). `RT6-01` green. Running it on `withTenant` keeps `swenlly_secrets`' column grant intact (customerCredentialCheck.ts:41-55) |
| Full Drive in the modern envelope (RT6-02) | held | privateShare.ts:164-166, `RT6-02` green. **But see RT7-02**: the same breadth over-matches |
| Storage-exhaustion bodies that escape all three checks | none found | legacy reason, modern status, and any message containing "storage quota" in either `error.message` or `errors[].message` all match; `res.status` doesn't gate it. *(reasoned)* A provider message without the phrase "storage quota" (for example localized prose) with no reason and no status would escape. Unverified that Google sends one |
| Same tenant reconnects the same account | swap, not `already_connected` | the old row is retired in the same transaction before the insert (driveConnect.ts:263-289), so the partial index never fires. **But see RT7-04(b), RT7-06** |
| Retired row for A plus a live connect by B on the same account | allowed, correctly | `storage_accounts_one_tenant_per_google_account` is partial on `status IN ('active','degraded')` (0211:49-52). **But see RT7-04**: A's still-pending revoke job, if it runs after B connects, revokes the shared grant *(reasoned, same mechanism)* |
| `isUniqueViolation` on another constraint | propagates | pgErrors.ts checks `code` **and** `constraint` name; a same-tenant double-callback losing on `one_live_customer_drive` still 500s *(reasoned)*. This is the documented "loses the race" residual (storageAccounts.ts:98-99), loud rather than silent |
| Refusal rolls back B's own prior connection | held | the retire of B's previous row is inside the same failed transaction, so it rolls back (driveConnect.ts:258-308) |
| `oauth_authorizations.outcome = 'already_connected'` | accepted | migration 0240 widens the named CHECK; `RT6-03` green |
| The refusal audit row leaks the other tenant | held | `auditDenied` writes `{reason}` only (driveConnect.ts:126-129) |
| Central full Drive is silent (RT6-04) | held | an alert is raised; `RT6-04` green |
| Did RT6-04 over-rotate (a transient central blip kills delivery)? | **no**, by accident | driven: central fails on attempt 1, then recovers; all 3 jobs end `done` at attempt 2 and 3/3 mails arrive. `queue.fail` (queue.ts:189-206) ignores `PermanentError` and retries anyway. The code comments claiming "the job stops retrying" (engine.ts:281-286) are false, in the safe direction |
| N tenants vs one full central Drive | **2N alerts per window** (observed: 3 tenants → 3 `central_drive_unavailable` + 3 `provider.permanent_error`) | bounded per window, as R15-4a's documented residual says. The doubling from `provider.permanent_error` is not mentioned there. Not filed; see O-2 |
| Customer degradation audit carries prose (RT6-05) | held | `recordAccountDegradation` writes `{storageAccountId, errorCode, status}` (engine.ts:418-435), `RT6-05` green. **But see RT7-03** |
| Prose in `last_error_code`, the `drive_unavailable` alert, the digest | held | `last_error_code` = `err.code` (typed); `drive_unavailable` detail = `{fileId, copyId, reason}`; the central alert detail = `{storageAccountId, errorCode}`; the digest reads counts only *(reasoned for the digest)* |
| `restore-drill.sh` vs `db-up.sh` grant block | identical | restore-drill.sh:125-128 = db-up.sh:84-87 |

**Shipped suite on this branch** (regressions live only under `docs/`): `npm run test:ac` against
`swenlly_tmpl_rt7` gives **458 pass / 0 fail** (113 suites). The six RT7 regression files fail
**10 of 10 subtests** when copied into `apps/api/test/acceptance/`.

---

## 3. Observations (not filed)

- **O-2.** A central failure pages the operator twice per tenant per window
  (`integration.central_drive_unavailable` + `provider.permanent_error`), because R15-4 rethrows as
  `PermanentError` while `queue.fail` still retries. If F10 is answered with "alert only", one of the
  two signals is redundant.
- **O-3.** `Settings.tsx:375` renders the connected panel only when `connected && (status ===
  'active' || status === 'degraded')`, but `connected` is `status === 'active'` (driveConnect.ts:405).
  So the `degraded` half of that condition can't be reached on Settings. It is the web lane, and I
  read it from source only.

## 4. What I did NOT test

- **Live Google.** Unverified against a real account: the 429 / sharing-limit body shape in the
  unified envelope (RT7-02), and grant-level revocation (RT7-04). The fake revokes per token and
  accepts `permissions.create` on a full Drive. The second matches Google's documented behaviour;
  the first is the gap RT7-04 names.
- **GitHub Actions.** RT7-05(a) is read from `ci.yml`, not observed on a runner.
- **The web lane, `test:unit`, `test:db`, `test:web`.** Only `test:ac` was run in full, plus
  `secretsSchemaGrant.test.ts`.
- **Concurrent double-callback for one tenant**, the revoke-job-after-B-connects race, and the
  markAccountDegraded overwrite of a quota code: *(reasoned)* only.
- **`restore-drill.sh` end to end.** It needs a scratch cluster, which is forbidden in this sandbox.
