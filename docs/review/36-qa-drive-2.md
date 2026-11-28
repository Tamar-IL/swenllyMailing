# QA follow-up gate — customer-connected Google Drive tier, after fix rounds 2 and 3

**Branch / base:** `qa4/drive-followup` on `4ac9a5f` (Round 14: RT5-01..07 + QA3-01/02; Round 15: RT6-01..05 + O-1).
**Question:** does a customer who connects their own Drive get a truthful, usable result every time, including when Google says no, and do the closures hold when each control is broken?

## Verdict: **FAIL**

The lifecycle engine (classification, degrade, fallback, alerts, same-account refusal, revoke-on-swap, credential-check survival) now behaves as designed on the paths the engineers tested, and all of it works over real HTTP against the fake Google server. Four defects remain that matter: two High, three Medium, one Low, plus a coverage verdict (13 controls whose removal leaves the suite green).

| id | severity | one line | regression (red on this tree) |
|---|---|---|---|
| **QA4-01** | **High** | Round 14's `connected = (status==='active')` made the owner-facing **degraded** and **reconnect-needed** states unreachable: Home shows no banner, Settings shows the "connect your Drive" card to a degraded or revoked owner. Web tests pass on impossible fixtures `('degraded', true)`. | `QA4-01.degraded-and-revoked-ui-unreachable.test.tsx` (3 red) |
| **QA4-02** | **High** | A persistent non-quota 403 on `permissions.create` against the customer's Drive makes the engine upload **96 x 20 MB copies** into the owner's Drive for one request, never degrades the account, never falls back, mails nobody, no alert; job ends `dead` on a generic `RateLimitedError`. The R14-2 "one error, one outcome" table is wired only where `rotate`'s catch runs, not where `addViewer` runs. | `QA4-02.customer-share-403-loops-uploads.test.ts` |
| **QA4-03** | Medium | RT6-01 re-opens through its own fix: a successful **share of an existing copy** (consumes no storage, succeeds on a full Drive) runs `markAccountWriteSucceeded` and flips `degraded` back to `active`, nulling `last_error_code`, while the Drive is still full. The write that would prove space (a new upload) is unreachable because a degraded account is never selected, so a genuine recovery is never observed. The clearer has **no test** (no-op'd SQL leaves everything green). | `QA4-03.share-on-existing-copy-clears-quota-degradation.test.ts` |
| **QA4-04** | Medium | R15-4 "the job stops retrying" is false: `PermanentError` is ignored by `queue.fail`; a full central Drive runs **12 attempts** (12 uploads) then `dead`. The only test accepts "mail OR any alert", so removing the named alert class, the alert call, or the permanence leaves it green. A one-off central 401 pages the operator twice (`integration.central_drive_unavailable` + `provider.permanent_error`) although the job then succeeds on attempt 2. Requester half stays F10 (request sits `pending_confirmation`, 0 mails): disclosed, not re-filed. | `QA4-04.central-failure-job-is-not-permanent.test.ts` |
| **QA4-05** | Medium | O-1 closure incomplete: `.github/workflows/ci.yml:102-103` still grants schema USAGE to `swenlly_app, swenlly_system` only. Built exactly that way, the arch test is 0/2 and `drive-connect` fails 3 tests. Runbook says "all three" scripts. The arch test reads one template, so it cannot see a script regress. | `QA4-05.ci-workflow-lacks-secrets-schema-grant.test.ts` |
| **QA4-06** | Medium | `markAccountDegraded` / `markAccountVerified` / `markAccountWriteSucceeded` have no status predicate: a disconnect that lands mid-upload is undone by that upload's failure (`retired` -> `degraded`, visible on the owner's own status endpoint). `markAccountVerified` also nulls `last_error_code` on a `revoked` row. | `QA4-06.disconnect-midflight-resurrects-retired-account.test.ts` |
| **QA4-07** | Low | One-clock rule: `degradedDeliveries7d` compares `audit_log.occurred_at` (DEFAULT `now()`) to a cutoff from the injected clock; advancing the injected clock 8 days leaves the count at 1; `>=` -> `>` survives. | `QA4-07.degraded-window-uses-two-clocks.test.ts` |
| **QA4-08** | Low | Docs: `docs/32-api.md` §7a never states `connected` means "status is active" nor lists `lastErrorCode` values (root of QA4-01); runbook §7 says a degraded account "usually resolves on its own / wait for the automatic re-check" (false for quota since R15-1); runbook has no entry for `integration.central_drive_unavailable`, `drive_unavailable`, `drive_degraded`, `revoke_failed`; O-1 paragraph omits ci.yml. | (documentation; no executable test) |

Every regression above was run from a copy inside the proper test directory against the unmodified tree and observed failing for the intended assertion (QA4-02: "96 copies...", QA4-03: "flipped back to active...", QA4-04: "ran 12 attempts", QA4-06: "now 'degraded'", QA4-07: "still counted", QA4-05: ci.yml row, QA4-01: 3 red), then moved back to `docs/review/regressions/qa4/`. Nothing under `apps/*/test/**` was left modified.

## 1. End-to-end re-run over real HTTP (fake Google server, real gdrive adapter, real routes)

Run twice, once per error envelope (`legacy` and `modern`), identical outcomes:

| step | observed |
|---|---|
| connect (real authorize/callback) | `connected:true, status:'active'`, `/settings?drive=connected` |
| send a file (20 MB) | copy on the customer account, `storageKind:'customer_drive'`, requester mailed once |
| fill the Drive, next file | account `degraded`, `last_error_code:'storage_quota_exceeded'`; `deliver_file` job **done** on attempt 2 (first attempt degrades + rethrows, second falls back); requester mailed; audit `file_share.granted` with `storageKind:'central', degradedFrom:'customer_drive'`; exactly one `integration.drive_unavailable` alert (tenant-scoped) per window; audit `integration.drive_degraded` detail `{storageAccountId, errorCode, status:403}` only (no prose) |
| status endpoint | `connected:false, status:'degraded', lastErrorCode:'storage_quota_exceeded', filesStillCentral:1, degradedDeliveries7d:1` (value flows API-side) |
| UI value flow | **breaks here**: see QA4-01 (`connected:false` => Home null, Settings "not connected") |
| daily `customer_credential_check` (+24 h) | row **stays** `degraded`, error code kept, `last_verified_at` advanced (RT6-01 holds against the token check) |
| a write that succeeds | a share of an existing copy clears it **while still full** (QA4-03) |
| second tenant, same Google account | 303 `/settings?drive=already_connected`; fake saw `/token` then two `/revoke` calls (access + refresh); tenant B has zero rows, audit `integration.connect_denied{already_connected_elsewhere}`, `oauth_authorizations.outcome='already_connected'`; tenant A still has exactly one live row and one vault entry |
| same tenant reconnects same account | treated as a swap (old row `retired`, new row `active`, disconnect audit, revoke job ran, vault 1 row), not a refusal |
| central account full | `integration.central_drive_unavailable` raised once per window; no crash; job `dead` **after 12 attempts** (QA4-04) |
| customer share 403 (non-quota) | QA4-02 |
| `/connect` x12 | 429 from the 11th (gate works; untested before this gate) |

## 2. Controls made to fail (mutation table)

Each row: the control, how it was broken (one-line patch, restored with `git checkout`), the named test that turned red. **SURVIVED** = the whole committed suite stayed green, i.e. the control had no test that can fail. Pins for survivors are in `docs/review/regressions/qa4/pins/` (green now, red under the mutation, observed).

| # | control | how broken | result |
|---|---|---|---|
| M1 | status re-validation on token read (R14-1) | `if (false)` for the retired/revoked check in `driveCredentials.ts` | SURVIVED alone; red only together with M18 (`RT5-01: a disconnected Drive takes no new shares`). Two layers, each redundant with the other. |
| M18 | grant-path check on the copy's own account (R14-1/RT5-01) | gate on tenant preference again | SURVIVED alone (resolver layer covers); red with M1. |
| M2 | revoke-on-swap | delete the `enqueue` in the swap branch | red: `RT5-03: connecting a second account revokes and destroys the first account's refresh token` |
| M3a | exact reason `storageQuotaExceeded` | drop the reason clause | SURVIVED (message branch covers) -> pin A red |
| M3b | modern `RESOURCE_EXHAUSTED` status | drop the status clause | SURVIVED (message branch covers) -> pin A red |
| M3c | message patterns | drop the message clause | SURVIVED (reason/status cover) -> pin A red |
| M4 | degraded -> `drive_unavailable` alert | `if (false)` on the raise | red: `QA3-02`, `RT5-05`, `RT5-06` |
| M5a | quota degradation survives credential check (status) | restore unconditional `degraded -> active` | red: `RT6-01` |
| M5b | same (error code nulling) | restore unconditional `NULL` | red: `RT6-01` |
| M6 | write-success clearer | UPDATE reduced to `last_verified_at` | **SURVIVED, no test at all** (QA4-03) |
| M7 | same-account refusal | rethrow instead of mapping | red: `RT6-03` |
| M7b | catch on the constraint name, not bare `23505` | drop the constraint comparison | **SURVIVED** (390 tests) -> pin B red |
| M8a | central alert, grant path | drop the call | **SURVIVED** (that path has no test) |
| M8b | central alert, first-copy path | drop the call | **SURVIVED** (generic `provider.permanent_error` satisfies the OR) |
| M8c | central `PermanentError` conversion | rethrow original | **SURVIVED** (QA4-04) |
| M9 | audit hygiene | add `message: err.message` back | red: `RT6-05` |
| M10 | tenant interlock on the revoke job | `if (false)` | **SURVIVED** (659 tests) -> pin B red |
| M11 | `/connect` rate gate | `if (false)` | **SURVIVED** -> pin B red |
| M12 | `connected` only for `active` | `!== 'retired'` | **SURVIVED** (QA4-01's test pins the web side; and see QA4-01: the UI cannot tolerate the fix as shipped) |
| M13a/b | recipient counts from `v_file_recipients` (list and summary) | read `file_shares` again | red: `QA3-01`, `QA3-01b` (both) |
| M15 | revoke token in body not URL (L3) | token back in the query | **SURVIVED** -> pin B red |
| M20 | vault-missing marks `revoked` + audit (RT5-02) | skip the mark | **SURVIVED** (test asserts only `granted\|denied`) -> pin B red |
| M21 | 7-day boundary `>=` | `>` | **SURVIVED** (QA4-07: two clocks) |
| M14 | secrets schema grant | reverted `db-up.sh` line is **not** observable by any test; the arch test reads one pre-built template | no test can see a script regression (QA4-05); built a template exactly as `ci.yml` does: arch test 0/2 |

Counts: 24 breakages applied. Clean red on a named test: 8 (M2, M4, M5a, M5b, M7, M9, M13a, M13b); red only in combination: M1+M18; survived the whole committed suite: 16 (M1, M18, M3a, M3b, M3c, M6, M7b, M8a, M8b, M8c, M10, M11, M12, M15, M20, M21); M14 not observable by any test. Pins turn 10 of the survivors red (M3a-c, M7b, M10, M11, M15, M20, plus QA4-04/-03/-07 cover M8b/c, M6, M21 once fixed).

## 3. Independent enumeration of every writer of `storage_accounts.status` / `last_error_code`

Method: `grep -rn "storage_accounts"` over `apps/api/src`, `scripts/`, `db/` (migrations, policies, roles, functions), `.github/`, runbook SQL; plus the grants (`swenlly_app` UPDATE on status/lifecycle columns, `swenlly_system` UPDATE on the table, `swenlly_secrets` SELECT only).

| writer | moves status / error code | callers |
|---|---|---|
| `insertCustomerDriveAccount` | creates `active` | `handleCallback` |
| `retireCustomerDriveAccount` | any -> `retired` (error code left) | `disconnect`, swap branch |
| `markAccountRevoked` | any -> `revoked`, code `credential_revoked` | `driveCredentials` (x2), `customerCredentialCheck` |
| `markAccountDegraded` | **any -> `degraded`** (no status guard) | `engine.ts#recordAccountDegradation` |
| `markAccountVerified` (clearer 1) | `degraded` non-quota -> `active`; nulls code on **any** row incl. `revoked` | `customerCredentialCheck` |
| `markAccountWriteSucceeded` (clearer 2) | `degraded` (any reason) -> `active`, nulls code; no status guard on the code reset | `engine.ts` grant path (`addViewer`), `rotateLocked` |
| central rows | `provision.ts` / `perf-seed.ts` / `seed-dev.ts` INSERT only | not customer rows |
| `swenlly_system` UPDATE grant | **no code uses it** on this table | n/a |
| runbook SQL (`status='suspended'`) | operator, central row only | manual |
| migrations / scripts / CLIs | none update status or error code | n/a |

Result: the engineer's closed list of two clearers matches the code exactly; **no third clearer exists**. The finding is not a hidden writer but that clearer 2 accepts the wrong evidence (QA4-03), clearer 1 and 2 and the degrader lack a status predicate (QA4-06), and the list is not mutation-tested (M6).

## 4. Helper honesty (`createDriveTestApp`)

`central: false` patched into each lifecycle test: `RT5-02`, `RT5-05`, `QA3-02` go **red** (they need the fallback, so the exempt central fake is not masking anything for them); `RT5-04` and `RT6-01` stay green (they assert account state or same-account re-upload, which do not need a fallback). `central: { failWith }` works (RT6-04, QA4-04). Residual: no committed test makes the central account fail on the **grant** path (M8a) or on a transient 401.

## 5. Edge cases

| case | outcome |
|---|---|
| two rows (one `retired`, one `degraded`) during a share | file whose copy is on the retired row: rotated by `account_migration` to the central fallback, delivered; file on the degraded row: share attempted on the degraded account (QA4-03 clears it); new file: fallback + `drive_unavailable`. Correct. |
| disconnect while a delivery is mid-flight | the delivery's later failure resurrects the retired row (QA4-06); a later token mint is refused once the vault entry is gone |
| share request while `degraded` | new copies fall back; alert raised once per dedupe window (3 fallbacks across ~64 injected minutes -> 2 alerts), `integration.drive_degraded` audit once |
| `degradedDeliveries7d` at exactly 7 days | untestable with the injected clock (QA4-07) |
| credential check on a `revoked` row | enumeration excludes it; the repository function itself nulls `last_error_code` on a revoked row if called (race window between enumeration and write) |
| same tenant reconnects same account | swap, not refusal (verified) |
| transient central 401 | job retries and succeeds on attempt 2; operator paged twice for a blip (QA4-04) |
| `explainDriveError` null/undefined/''/unknown | generic copy, never a raw code; `share_quota_exceeded` would show the "Drive full" copy (wrong remedy) but that code is never written today |
| intermittent 500 on a swap with a **manual** clock | `findAnyCustomerDriveAccount` orders by `connected_at DESC` only; two rows with the identical timestamp can return the retired one, the swap then skips the retire and violates `one_live_customer_drive` (500). Reproduced 2 of 6 runs with the manual clock. Not reachable with a real clock except on a same-millisecond double connect; observation, no test. |

## 6. Frontend

`npm run web:build` clean; `npm run test:web` 206/206. The suite is green because it cannot see QA4-01. Settings branches (lines ~371/375/387) and `driveHomeCardKind` depend on `connected`; the API sends `connected:false` for `degraded` and `revoked`. New copy (`oauthAlreadyConnectedElsewhere`, `errorCodeGeneric`) is pure Hebrew with one inline Latin brand token ("Swenlly") not isolated in a `<bdi>`, same as the existing `quotaExhaustedBody`; visual RTL rendering was **not** checked in a browser. `already_connected` is parsed and rendered through `DriveOAuthReturnNotice` (unit-tested; end-to-end only up to the 303 location).

## 7. Docs vs behaviour

See QA4-08. Also confirmed correct: §7a callback outcome enum includes `already_connected`; runbook §2a's account of what `boot-check-drive.ts` proves matches the script.

## 8. Real counts (this tree, own template `swenlly_tmpl_qa4`, `DIGEST_CHECK_INTERVAL_MS=0`)

| lane | tests | pass | fail |
|---|---|---|---|
| `test:unit` (unit + contract) | 458 | 458 | 0 |
| `test:db` (arch + integration) | 229 | 229 | 0 |
| `test:ac` | 458 | 458 | 0 |
| `test:web` (after `web:build`) | 206 | 206 | 0 |
| `typecheck` | clean | | |
| `scripts/boot-check.sh` | all checks passed | | |
| `scripts/boot-check-drive.ts` | all checks passed (17+ checks) | | |

One unrelated flake seen once under a mutation run (`AC-S2 / M3 two concurrent "yes" confirmations`), green on the clean full lane; not investigated.

## 9. Not tested

Real Google (revoking the OLD refresh token on a same-account reconnect may invalidate the NEW one at Google; the fake treats tokens as independent; the daily check would catch it a day later). A real browser / RTL pixels. Multi-process worker races (all in-process). Token-bucket behaviour of the alert window across restarts. Real Workspace sharing-policy error shape for QA4-02 (the test injects a plausible 403 `forbidden`; the exact reason string Google uses was not verified). The `perf` and restore-drill scripts.

## 10. Recommended fix direction (for the engineers; QA does not edit product code)

1. QA4-01: pick one meaning for `connected` and document it; either send `connected:true` for `degraded`/`revoked` (and fix the one consumer that needed the L1 honesty) or change every web predicate to key on `status`; feed the web tests from real payloads.
2. QA4-02: in `grantShare`'s recovery branch, call the same degrade routine (`recordAccountDegradation`) for `AuthError`/`StorageExhaustedError` from `addViewer` before `rotate`, and bound re-uploads per request.
3. QA4-03: only an upload/copy success may clear `storage_quota_exceeded`; add an explicit re-probe path for a degraded account (or let the first upload of the day try it).
4. QA4-04: make `queue.fail` end a job whose error is `PermanentError` immediately; assert attempts and the named alert class.
5. QA4-05: add `swenlly_secrets` to ci.yml; add the static gate.
6. QA4-06: `WHERE status IN (...)` on all three writers.
