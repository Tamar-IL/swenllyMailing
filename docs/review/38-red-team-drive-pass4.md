# 38 — AI Red Team, pass 8: the trust boundaries fix round 4 moved

**Reviewer:** ai-red-team · **Date:** 2026-11-28 · **Target:** branch `rt8/trust-boundaries` @
`88bb81d` (fix round 4 merged at `92a980a`; Round 16 closure) · **Predecessors:**
`docs/review/37-red-team-drive-pass3.md` (pass 7), `docs/review/36-qa-drive-2.md` (QA4).

**Scope (narrow, by instruction):** five surfaces only. (1) the shared-grant guard (R16-6/6a);
(2) the quota probe as a clearer (R16-1/R16-2); (3) `sharing_forbidden` at `addViewer` (R16-9);
(4) `PermanentError` typed fields, `alerted`, `dedupeScope` (R16-4/R16-5); (5) the status
predicates and the writer enumeration (R16-10/R16-1a). The OAuth front door and the broad lifecycle
were covered by passes 5–7 and were not repeated.

---

## 0. Verdict

**FAIL. Five findings: two Medium, three Low.** All five reproduce on `88bb81d` with committed,
failing regressions (12 failing assertions across 5 files). The shared-grant guard (surface 1) and
the probe's parser and fail-safe behaviour (surface 2) hold. The defects are where fix round 4
reasoned about *the account* while the evidence it was acting on described something smaller:

- R16-2 protects a same-account reconnect only when the row being replaced is still live and still
  says `storage_quota_exceeded`. Disconnect-then-connect, or a Google-side revoke, puts the full
  Drive into a state the gate skips. The new row comes back `active` without a probe (**RT8-01**,
  Low: owner-only, and it repeats RT7-06).
- R16-9 treats *any* non-rate 403 from `permissions.create` as an account condition. That call
  names the **recipient**, and the recipient is untrusted inbound email. One requester-chosen
  address degrades the owner's Drive for every requester until the next daily check, and the
  attacker can repeat that daily (**RT8-02**, Medium).
- The same 403 against the **central** account pages "the platform's central Drive account is
  unavailable". R16-5's dedupe key, `(class, account, window)`, has no error code in it, so that
  false page takes the window's slot and a real central failure from another tenant in the same
  window raises nothing (**RT8-03**, Low).
- R16-10 made `degraded` a legal source state for `markAccountDegraded`, and that function
  overwrites `last_error_code`. A later 403 or 401 on a quota-degraded account replaces
  `storage_quota_exceeded` with a code the daily token check is allowed to clear. A full Drive
  goes back to `active` and the probe is never asked (**RT8-04**, Medium: the R16-1 property
  re-opened through a function the closed list files as "does NOT clear").
- The R16-1a writer grep misses five ordinary ways to spell a status write (**RT8-05**, Low:
  nothing in the tree uses them today; the finding is about the guard).

**A caution for whoever fixes RT8-01.** If `about.get` really is refused under `drive.file` (the
named residual, not yet verified live), then today a quota-degraded account can be cleared by only
two paths: RT8-01 (disconnect and reconnect) and RT8-04 (laundering the code). Closing both before
the runbook §2a live check would make a quota degradation **permanent**, with no clearer an owner
can reach. Verify `about.get` under `drive.file` first, or ship RT8-01's fix together with a
fallback (for example, clear on the first successful byte write from a probationary `active`).

---

## 1. Findings

| ID | Severity | Surface | One line |
|---|---|---|---|
| RT8-01 | Low | 2 | Disconnect→reconnect, or a Google revoke→reconnect, brings a full Drive back `active` with no probe. |
| RT8-02 | Medium | 3 | One requester's recipient-specific 403 degrades the owner's Drive for every requester (daily-repeatable denial-of-Drive plus a cost shift onto the platform). |
| RT8-03 | Low | 3, 4 | The same 403 on the central account pages a false platform outage and takes the account-scoped dedupe slot, muting a real central failure in that window. |
| RT8-04 | Medium | 2, 5 | `markAccountDegraded` from `degraded` overwrites `storage_quota_exceeded`. The daily token check then clears the laundered code: a fourth clearer. |
| RT8-05 | Low | 5 | The writer-enumeration grep misses row-constructor SET, schema-qualified names, upsert `DO UPDATE`, `.sql`, and `.sh`. |

### RT8-01 (Low) — reconnect after retire or revoke skips the R16-2 probe

**Narrative.** `handleCallback` (`apps/api/src/domain/integrations/driveConnect.ts:286-292`) runs
the quota probe only when `previous.status !== 'retired' && previous.lastErrorCode ===
'storage_quota_exceeded' && same external_account_id`. There are two owner-reachable ways to fail
the gate:
(a) **Disconnect, then connect the same account.** `disconnect` retires the row and leaves its
code in place. `findAnyCustomerDriveAccount` (`db/repositories/storageAccounts.ts:66-72`) then
returns that retired row, the `!== 'retired'` arm is false, and there is no probe.
(b) **Grant dies while degraded.** The owner removes Swenlly at Google, or any `invalid_grant`
occurs. `markAccountRevoked` (`storageAccounts.ts:140-148`, legal from `degraded`) overwrites the
code with `credential_revoked`, so the gate's code check is false and again there is no probe.
In both cases `insertCustomerDriveAccount` writes a clean `active` row (`storageAccounts.ts:117`).

**Impact.** This is RT7-06 again, through a different door. The owner can clear the "Drive full"
card without freeing space. The next delivery uploads into the full Drive, fails, and re-degrades:
one wasted upload, plus misleading state, per cycle. It is owner self-harm only.

**Evidence.** `docs/review/regressions/rt8/acceptance/RT8-01.reconnect-after-retire-or-revoke-skips-quota-probe.test.ts`
(2 of 2 fail: `{s:'active',c:null}` where `{s:'degraded',c:'storage_quota_exceeded'}` is expected).
The precondition `revoked` in (b) holds, so the failure is the gate and not the setup.

**What would make it a non-issue.** The inheritance decision is keyed on the **Google account's
last known quota state**, not on the single newest row's current code. For example: look up the
most recent row for the same `external_account_id` in this tenant whose last *quota* evidence was
`storage_quota_exceeded`, in any status, and keep that evidence when `markAccountRevoked` sets
`credential_revoked`. Then a revoke or retire cannot erase it. Read the caution in §0 before
shipping this.

### RT8-02 (Medium) — a requester-chosen 403 degrades the owner's Drive for everyone

**Narrative.** `grantShare`'s R16-9 branch (`apps/api/src/domain/sharing/engine.ts:271-294`) sets
`degradeCode = 'sharing_forbidden'` for every `AuthError` with `status === 403` at `addViewer`, and
calls `recordAccountDegradation`, which writes an **account-level** `degraded`. The classifier
(`apps/api/src/adapters/gdrive/privateShare.ts:190-200`) maps every 403 that is not
`rateLimitExceeded`, a share-velocity reason, or a storage signal to that `AuthError`, and never
reads the reason. `permissions.create` takes the requester's `emailAddress`
(`privateShare.ts:273-283`), and the requester is untrusted inbound email. A 403 that depends on
the recipient, such as the recipient's own Workspace domain refusing inbound external shares, is
therefore indistinguishable to this code from "the owner's domain forbids external sharing"
(QA4-02's real case).

**Attack.** Subscribe once (or pass the unknown-requester confirm step from an inbox you control)
from an address Google refuses to share with. Request any file. Then:
- The owner's account becomes `degraded(sharing_forbidden)`. `findCustomerDriveAccount` is
  `status='active'` only (`storageAccounts.ts:52-57`), so every requester of every file of this
  tenant is provisioned on the platform's central account.
- That lasts until `customerCredentialCheck` runs `markAccountVerified`, which clears non-quota
  codes (`storageAccounts.ts:213-234`). The attacker sends one more request per day, indefinitely.
- Cost shift: each file requested during the window is re-provisioned on central. Lazy re-homing
  never moves a working copy back (`engine.ts:166-180`), so those copies stay on the platform's
  storage after the window ends.
- The owner sees a "sharing is forbidden on your Drive" card for a property of a stranger's mailbox.
- Variant (reasoned, not tested): the classifier's 403 storage-text arm
  (`privateShare.ts:178`) would turn the same 403 into `storage_quota_exceeded` if Google's prose
  ever echoed recipient-controlled text containing "storage quota" (a display name, for example).
  The requester **address** cannot carry it, because `parseAddress` rejects spaces
  (`lib/emailAddress.ts:63`). R16-1's own premise is that a full Drive accepts
  `permissions.create`, so a storage classification at `addViewer` is never evidence of a full
  Drive anyway.

**Evidence.** `docs/review/regressions/rt8/acceptance/RT8-02.requester-403-degrades-owner-drive.test.ts`
(2 of 2 fail). After the attacker's single request the account is
`{s:'degraded',c:'sharing_forbidden'}`, and an unrelated reader's share of an unrelated file lands
on `private_share` (central) instead of `customer_drive`.

**What would make it a non-issue.** A 403 at `addViewer` changes only *that delivery's* outcome
(fall back for this recipient, or refuse honestly). The account is degraded only on evidence that
is not tied to one recipient. Options: the reason is in an account-level allow-list
(`insufficientFilePermissions`, `appNotAuthorizedToFile`, the owner's domain-policy reasons); the
same 403 is seen for two or more distinct recipients within a window; or a recipient-independent
probe fails (for example, `permissions.list` on the same object). Per-recipient reasons
(`shareInNotPermitted`, `invalidSharingRequest`, and similar) must never degrade. Verify the exact
reason vocabulary against live Google in runbook §2a.

### RT8-03 (Low) — the same 403 pages a false central outage and mutes a real one

**Narrative.** The central branch (`engine.ts:306-309`) treats `AuthError` at `addViewer` as "the
central account is unusable". It calls `raiseCentralDriveAlert` (`engine.ts:416-427`) and throws
`centralFailure(err)` with `alerted: true` (`engine.ts:393-401`). With the RT8-02 address, a
tenant on central (or any RT8-02 fallback) pages the operator on demand with "the platform's
central Drive account (...) is unavailable", carrying `errorCode: 'auth'`. R16-5's dedupe key is
`window-alert:<class>:account:<id>:<window>` (`domain/alerts/alerts.ts:106-112`), with no error
code in it. A genuine central failure from **another tenant** in the same window, for example the
central Drive filling up (`storage_quota_exceeded`, a different operator action), is deduped
away. `alerted: true` also suppresses the worker's generic `provider.permanent_error`
(`jobs/worker.ts:206`). The operator receives the wrong page and never receives the right one.

**Evidence.** `docs/review/regressions/rt8/acceptance/RT8-03.requester-403-pages-central-outage-and-claims-window.test.ts`
(2 of 2 fail). (1) The central alerts are `['auth']` after a single refused share. (2) After tenant
B's central upload genuinely fails (its copy intent records `StorageExhaustedError:
storage_quota_exceeded (HTTP 403)`), the central alerts for the window are still only `["auth"]`.

**What would make it a non-issue.** (1) A per-recipient 403 is never a central-account condition
(the same fix as RT8-02, on the central branch). (2) The dedupe key includes the typed error code:
`account:<id>:<code>`. One outage still pages once, and a different failure of the same account in
the same window still pages.

### RT8-04 (Medium) — a second degradation launders `storage_quota_exceeded` into a token-clearable code

**Narrative.** R16-10 gave `markAccountDegraded` the legal source states `('active','degraded')`
(`storageAccounts.ts:151-159`). Its `SET last_error_code=$3` is unconditional. A degraded account
is still asked to serve `addViewer` for files whose active copy already lives on it: the pre-check
at `engine.ts:186-192` reroutes only `revoked`/`retired`. Any `AuthError` there calls
`recordAccountDegradation`: the RT8-02 requester 403 gives `sharing_forbidden`, and a plain 401
gives `auth`. Either way the quota code is overwritten. The next `customer_credential_check` calls
`markAccountVerified`. That function keeps the row only when the code is
`storage_quota_exceeded`, so it flips the row to `active` (`storageAccounts.ts:222-229`).
`probeAndClearQuota` is never reached, because it runs only when the post-verify code is the quota
code (`jobs/handlers/customerCredentialCheck.ts:73`). That makes a fourth clearer of a full-Drive
degradation, through a writer the closed list files under "does NOT clear"
(`storageAccounts.ts:188-189`). The owner can trigger it on purpose by requesting a file from an
address that draws a 403. So can any requester (RT8-02). So can an ordinary 401 blip.

**Evidence.** `docs/review/regressions/rt8/acceptance/RT8-04.degrade-overwrites-quota-code-token-check-clears.test.ts`
(fails at the first assertion: the code becomes `sharing_forbidden`). With that assertion removed,
I also observed the end state: after the daily check the row is `{s:'active',c:null}` while the
probe reports 15 GB of 15 GB used.

**What would make it a non-issue.** While a row carries `storage_quota_exceeded`, only
`markAccountWriteSucceeded` and `markAccountQuotaVerified` may remove it. `markAccountDegraded`
either refuses to overwrite it (`last_error_code = CASE WHEN last_error_code =
'storage_quota_exceeded' THEN last_error_code ELSE $3 END`) or records both reasons. The
writer-enumeration test should check, for each non-clearer, that it cannot change a
`storage_quota_exceeded` code. Today it checks only *who* writes, not *what* they may erase.

### RT8-05 (Low) — the writer grep can be evaded by spelling and by file type

**Narrative.** `findStateWriters` (`apps/api/test/arch/storageAccountStateWriters.test.ts:30-48`)
scans only `.ts` under `apps/api/src` and `scripts`. It matches `UPDATE\s+storage_accounts\b` up
to the first `WHERE`/backtick, then needs `status =` or `last_error_code =`. It matches `INSERT INTO
storage_accounts (...)` only when the column list names `status`. Five ordinary spellings get
through, and PostgreSQL executes each one identically:
(a) `SET (status, last_error_code) = ('active', NULL)`;
(b) `UPDATE public.storage_accounts ...`;
(c) `INSERT ... ON CONFLICT ... DO UPDATE SET status=...`;
(d) a SECURITY DEFINER function in `db/migrations/*.sql`;
(e) an operator `.sh` under `scripts/deploy/` (that directory already shells into psql).
No such writer exists today: a repo-wide search finds only the seven listed writers plus two
`INSERT`s that do not name `status`. Separately, and not tested: nothing at the **database** layer
enforces legal source states. `swenlly_app` holds `UPDATE (status, last_error_code, ...)` on its
own rows (`db/policies/rls.sql:300-303`) and no trigger guards transitions. "`retired`/`revoked`
are terminal" is an application convention.

**Evidence.** `docs/review/regressions/rt8/acceptance/RT8-05.state-writer-grep-is-evadable.test.ts`
(5 of 5 probes fail). As a control, a plain `UPDATE storage_accounts SET status='active'` planted
the same way **is** detected, so the failures come from the spelling and not from the harness.
Probes are planted in `finally`-guarded temp files and removed. The import also re-registers the
arch test's own three subtests, which pass and are not counted below.

**What would make it a non-issue.** Make the transition rule a database fact: a `BEFORE UPDATE OF
status, last_error_code` trigger on `storage_accounts` that enforces the legal-source table and the
"quota code is erased only by the two clearers" rule (via a session GUC set by those two
functions). The grep then becomes a backstop. Or widen the grep to `.sql`/`.sh`/`.mjs`, optional
schema qualification, row-constructor SET, and `DO UPDATE SET`, and add a `pg_proc` scan for
functions whose body writes the table.

---

## 2. Held (attacked, did not break)

| # | Attack | Why it held (code path / test) |
|---|---|---|
| H1 | Tenant B connects G while tenant A holds G, then disconnects, to cause or prevent revocation of A's grant. | B's insert loses to `storage_accounts_one_tenant_per_google_account` (migration 0211). The refusal goes through `revokeTokensUnlessShared`, which sees A's live row and sends no `/revoke` (`driveConnect.ts:358-372`). B never holds a row on G, so B's disconnect has nothing to revoke. `apps/api/test/acceptance/R16-6.shared-grant-is-never-revoked.test.ts` (live-tenant credential still refreshes afterwards). |
| H2 | A tenant crafts `external_account_id` to aim the cross-tenant count. | The value comes only from the token-endpoint `id_token.sub` after the aud/iss check (`driveConnect.ts:215-269`), and `insertCustomerDriveAccount` is the only writer. `swenlly_app` does hold a column UPDATE grant on `external_account_id` (`rls.sql:300-303`) that no code uses. That is wider than needed, so narrowing it is recommended defence in depth, but no tenant path reaches it. |
| H3 | A `suspended` row as a lever. | `suspended` has no writer in code (operator SQL only, `0210` header). The guard counts it as live (`secrets.ts:120`), so it can only make the guard **more** cautious (discard instead of revoke), which is the safe direction. The one-account unique index excludes `suspended`, so an operator un-suspend that collides fails loudly with `23505`. |
| H4 | Exploit the documented check-then-revoke window with a deliberate double connect. | Every row on G exists only with G's consent, so every party a race could harm is the same human, and the harm is the documented residual (`grantRevocation.ts:23-26`). Two concurrent same-account callbacks either hit the Google-account constraint, which becomes refusal plus discard (safe), or hit `one_live_customer_drive`, which gives a 500 with nothing stored or revoked. Self-harm only, and no revocation of the surviving grant. |
| H5 | The discarded token leaks. | Refusal paths never store it, and `oauth_authorizations` holds only `state_hash` (`driveConnect.ts:71-74`). Neither `oauthClient.ts` nor `driveConnect.ts` logs. The audit detail is `{ reason }` only. The revoke job's discard branch deletes the vault row before returning (`revokeStorageCredential.ts:66-74`). (Gap noted, not exploitable: `REDACTED_FIELDS` in `lib/logger.ts:39-44` lists `token` but not `accessToken`/`refreshToken`/`code`.) |
| H6 | The `revoke_storage_credential` job re-checks at run time, and the protected row retires between enqueue and run. | The check runs inside the handler (`revokeStorageCredential.ts:65-66`), excluding only its own row. If the protecting row has retired by run time, the count is 0 and the revoke proceeds, which is correct. |
| H7 | `swenlly_secrets` runs tenant-attributable SQL past RLS. | The count is one fixed, parameterised query over the identity columns the role is granted (`secrets.ts:114-124`). Nothing tenant-supplied reaches it except a Google `sub`. |
| H8 | A Google response shape makes `hasQuotaHeadroom` true on a full Drive. | I fuzzed `createGDriveQuotaProbe` with 17 shapes: empty 200, `{}`, no `usage`, `usage`/`limit` as numbers, `limit: null`, negative, `"NaN"`, `usageInDrive` only, `""`, a leading space, 19 digits, an array, 204, an HTML 200, and 403. Every one throws, except `usage > limit`, which returns room = false. Only an **absent** `limit` with a string `usage` is "unlimited" (`quota.ts:54-66`), which is Google's documented contract. |
| H9 | The probe is called with the wrong account's token. | The daily check refreshes the row's own sealed token (`customerCredentialCheck.ts:58-60`). The reconnect probe uses the fresh token and only when `previous.externalAccountId === externalAccountId` (`driveConnect.ts:286-290`). |
| H10 | A probe 403 under `drive.file` fails unsafe at some call site. | Both call sites map any throw to "no room": `.then(..., () => false)` (`driveConnect.ts:289-290`) and a try/catch returning false (`customerCredentialCheck.ts:120-128`). The QA4/R16-1/R16-2 tests drive 503. |
| H11 | A probe races a write to clear wrongly. | `markAccountQuotaVerified` re-checks `status='degraded' AND last_error_code='storage_quota_exceeded'` inside the UPDATE (`storageAccounts.ts:267-277`). A wrong clear costs one failed upload and re-degrades. |
| H12 | Per-request re-upload amplification via R16-9. | `customerRecoveries` bounds same-account re-uploads to one per `grantShare` call. After the degrade, `resolvePrivateShareAccount` falls to central. Total central provisioning is bounded by the number of files requested, not the number of requests (RT8-02 states that cost). `QA4-02` counts uploads at the fake. |
| H13 | `alerted: true` without an alert. | The only producer is `centralFailure`, which runs immediately after `raiseCentralDriveAlert`. That raise swallows its own errors (`engine.ts:426`), so a database failure while enqueueing the alert would leave `alerted: true` with no alert. This is a failure-only path, and the worker's generic alert would hit the same database. Recommend returning the `RaiseResult` and setting `alerted` from it. Not filed. |
| H14 | `err.message` still reaches an operator- or tenant-visible record. | gdrive `AuthError`/`PermanentError` messages are built from `what` + HTTP status (`privateShare.ts:200-203`). `recordRotationFailure` uses code + status for provider errors (`engine.ts:585-587`). The worker alert carries code/status/jobKind only (`worker.ts:206-211`). `jobs.last_error` has no dashboard reader. The one remaining `err.message` sink, `worker.healthz_db_failure`'s `detail.error` (`worker.ts:315-324`), carries only database errors from claim/reap/schedule, with no untrusted input on that path. |
| H15 | `degraded → revoked` on the daily check is illegal. | It is legal and correct (`invalid_grant` is definitive). Its side effect on quota evidence is RT8-01(b). |

## 3. Not tested

- Live Google: the 403 reason vocabulary for recipient-side refusals (`shareInNotPermitted` and
  similar), `about.get` under `drive.file`, grant-wide revocation, and whether a Workspace per-user
  storage cap appears in `storageQuota.limit`. If it does not, the probe would clear a capped user
  daily, giving one failed upload per day. These need runbook §2a.
- Whether Google's 403 prose on `permissions.create` ever echoes recipient-controlled text such as
  a display name (the RT8-02 storage-text variant).
- Multi-process races, beyond the two-callback reasoning in H4.
- The operator `suspended` workflow end to end: there is no code path for it.

## 4. Regressions and real counts

All five files are under `docs/review/regressions/rt8/acceptance/`. Each was proven failing from a
copy in `apps/api/test/acceptance/` (imports rewritten, then the copies deleted) and from its home
directory, on template `swenlly_tmpl_rt8`:

| File | Failing / total RT8 assertions |
|---|---|
| `RT8-01.reconnect-after-retire-or-revoke-skips-quota-probe.test.ts` | 2 / 2 |
| `RT8-02.requester-403-degrades-owner-drive.test.ts` | 2 / 2 |
| `RT8-03.requester-403-pages-central-outage-and-claims-window.test.ts` | 2 / 2 |
| `RT8-04.degrade-overwrites-quota-code-token-check-clears.test.ts` | 1 / 1 |
| `RT8-05.state-writer-grep-is-evadable.test.ts` | 5 / 5 |
| **Total** | **12 / 12 failing** (node:test reports `tests 15, pass 3, fail 12`; the 3 passes are the imported arch test's own subtests) |

Hand-off to eval-engineer and trust-safety-engineer: promote each file into `apps/api/test/acceptance/`
(and RT8-05 into `apps/api/test/arch/`) once its fix lands. RT8-01 and RT8-04 should be fixed in one
change, guided by the caution in §0.
