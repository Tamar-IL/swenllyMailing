# 39 — AI Red Team, pass 9: closing re-check of the Drive connection tier (fix round 6)

**Reviewer:** ai-red-team · **Date:** 2026-11-28 · **Target:** branch `rt9/final` @ `f0eb0a6` (fix
round 6 merged at `5f8bf80`; Round 18 closure, R18-1..5, R18-1a/2a/4a) · **Diff attacked:**
`git log --stat 3bfdc90..5f8bf80` · **Predecessor:** `docs/review/38-red-team-drive-pass4.md` (pass 8).

**Scope (narrow, by instruction):** the fix round that answered pass 8. (1) R18-1/1a per-recipient
refusal; (2) R18-2/2a sticky quota code, reconnect probe, operator clearer; (3) R18-4/4a trigger,
GUC and narrowed grant; (4) R18-3 dedupe by code and `alerted`. Passes 5–8 are not re-attacked:
the OAuth front door, `sub`-only identity, the shared-grant guard, the probe parser's 17 response
shapes and token selection (pass 8 §3) are relied on as held.

---

## 0. Verdict

**Tier verdict: PASS (conditional on the live go-live items in §5).** Four findings, all **Low**.
None reopens a High or a Medium. The two pass-8 Mediums are closed: RT8-02 (a requester's generic
403 no longer degrades the owner's Drive) and RT8-04 (a later code can no longer replace
`storage_quota_exceeded`, and the token check can no longer clear it). All five `rt8` regressions
pass on `f0eb0a6` (23/23, with the writer-grep arch test and the redaction test).

What remains is at the edges of R18-1's classifier and R18-4's interlock:

- R18-1 decides "account-level" from four legacy `errors[].reason` tokens. Anything else, including
  Google's modern error envelope, which has no `errors[]`, counts as per-recipient. An account that
  refuses everyone then produces a silent, tenant-wide, terminal outage: every requester is
  `denied` with a refusal mail, the account stays `active`, and no operator alert fires
  (**RT9-01**).
- Two of the four allowlisted reasons fire because of a property of the recipient, and the
  requester chooses the recipient. For owners whose configuration produces those reasons, RT8-02's
  cost shift comes back (**RT9-02**).
- The quota probe's scope-refusal detector reads only the legacy envelope. In the modern envelope
  it never pages, so a full Drive stays degraded forever without anyone being told
  (**RT9-03**).
- The 0251 trigger protects the quota *code* but not the *status* that code stands for:
  `degraded → active` with the code left in place passes (**RT9-04**, defence in depth, no live
  writer).

**Why Low and not tier-failing.** No finding gives an untrusted requester anything beyond RT8-02's
cost shift. That cost shift is reachable only under an owner configuration (RT9-02). RT9-01 and
RT9-03 are fail-safe for data and consent: nothing is shared that should not be. They are
availability and observability gaps that the go-live check in §5 is positioned to catch. RT9-04 has
no writer. I would argue RT9-01 up to Medium only if go-live goes ahead without item L3 in §5
(below). With L3 done, it stays Low.

---

## 1. Findings

| ID | Severity | Surface | One line |
|---|---|---|---|
| RT9-01 | Low | 1 | Account-wide 403s with an unlisted reason (e.g. `appNotAuthorizedToFile`), or in the modern envelope (no `errors[]`), are "per-recipient". Result: a silent, terminal, tenant-wide private-share outage. No alert, account `active`, and the digest blames the recipients. |
| RT9-02 | Low | 1 | `cannotShareTeamDriveWithNonGoogleAccounts` and `domainPolicy` (under a Workspace allowlist or trust rule) are triggered by the recipient's own property. One chosen address degrades the owner's Drive, the RT8-02 shape, gated on the owner's configuration. |
| RT9-03 | Low | 2 | `isQuotaProbeScopeRefusal` sees only `errors[].reason`. A modern-envelope scope refusal (`PERMISSION_DENIED` + ErrorInfo `ACCESS_TOKEN_SCOPE_INSUFFICIENT`) never pages, so the full Drive stays degraded and silent. The `ACCESS_TOKEN_SCOPE_INSUFFICIENT` set entry can never match. |
| RT9-04 | Low | 3 | The 0251 trigger guards `last_error_code`, not the `status` it stands for. `degraded → active` (or `→ suspended → active`) with the sticky code left in place is accepted, so the resolver would hand out a full Drive. |

### RT9-01 (Low): an account-level refusal outside the allowlist is a silent, terminal outage

**Narrative.** `isPerRecipientRefusal` (`apps/api/src/domain/sharing/engine.ts:138`) returns true
for every `AuthError{status:403}` whose `detail.reasons` has none of the four
`ACCOUNT_LEVEL_SHARING_REASONS` (`engine.ts:126`). `detail.reasons` comes only from the legacy
`error.errors[].reason` array (`apps/api/src/adapters/gdrive/privateShare.ts:153`). Two
documented Google shapes therefore take the per-recipient branch at `engine.ts:304`:
(a) `appNotAuthorizedToFile`, Google's own `drive.file` 403, which is an app/file condition and the
same for every recipient (plausible after an OAuth-client change); (b) any 403 in the modern
unified envelope (`status: 'PERMISSION_DENIED'`, reason in `details[]`, no `errors[]`). RT6-02
already caught Google using that envelope for storage quota.

The consequence is larger than the accepted-risk text in Round 18's closure ("the symptom is a
rising digest count with no degraded account"):
- Every requester of every file over the attachment ceiling is **terminally** `denied` with
  `lane_unavailable` and a refusal mail. The deliver fallback (`apps/api/src/domain/files/deliver.ts:138`)
  re-runs `chooseFor`. For an over-ceiling file that returns the private-share lane again, so the
  runbook's "falls through to the next lane (e.g. the attachment lane)" cannot happen in practice.
- The account stays `active`. Settings shows it healthy, and no `integration.*` alert is raised.
- The only signal goes to the owner, not the operator: the digest line (`compose.ts`,
  `driveRecipientsRefusedLine`) says Google refused to share *with the recipients*, which points
  the owner at the wrong party. The runbook makes the operator responsible for extending the
  allowlist, but the operator sees nothing.
- Before R18-1 the same condition degraded the account and delivered from central. R18-1 turned a
  costly-but-delivering failure into a free-but-silent one.

**Evidence.** `docs/review/regressions/rt9/acceptance/RT9-01.account-level-403-outside-allowlist-is-a-silent-outage.test.ts`.
Three unrelated requesters, every share refused, run in both envelopes. Observed: all three
`denied/lane_unavailable/recipient_refused`, account `active`, zero `integration.*` alerts. **2/2 fail.**

**Property that makes it a non-issue.** If an account refuses several unrelated recipients and
grants none within a window, an account-level signal fires: an operator alert at minimum. It
must not degrade the account, because that would hand RT8-02 back to the requester. This
"refusals without grants" tripwire keeps R18-1's guarantee and closes the silence. Also parse
`error.details[].reason` (ErrorInfo) next to `errors[].reason`, as RT6-02 requires for every
classifier.

### RT9-02 (Low): a requester can choose an allowlisted reason by choosing what they are

**Narrative.** The question was whether a requester can make `AuthError.detail.reasons` carry an
allowlisted token. **Not through the echo.** Reasons are exact tokens taken from Google's
structured `errors[].reason`. The address appears only in `message`/`text`, which nothing reads
(`privateShare.ts:153`, `engine.ts:131`). **But two of the four tokens are caused by the recipient
the requester picks:**
- `cannotShareTeamDriveWithNonGoogleAccounts`: by its own name, this is a non-Google recipient of
  a shared-drive item. The adapter sends `supportsAllDrives=true` (`privateShare.ts:279`). A
  Workspace owner can move the Swenlly folder into a shared drive, and `drive.file` access
  survives the move. In this market most requester addresses are non-Google.
- `domainPolicy`: under a Workspace allowlist or a Drive trust rule, recipients outside the
  allowed domains are refused while allowed recipients are served.

One request from a chosen address then writes `sharing_forbidden` (`engine.ts` after line 304, the
`degradeCode` branch). Every delivery for the tenant moves to central until the daily token check
clears the code (`markAccountVerified` clears non-quota codes), and the requester repeats. That is
RT8-02's cost shift, reachable only under these owner configurations.

**Evidence.** `docs/review/regressions/rt9/acceptance/RT9-02.recipient-chooses-an-allowlisted-reason.test.ts`.
The refusal is returned for the attacker's address only. Observed: `{status:'degraded',
code:'sharing_forbidden'}` for both tokens. **2/2 fail.**

**Property that makes it a non-issue.** One recipient's refusal never changes account state,
whatever the token. An account-level verdict needs evidence the requester does not control:
refusals of several unrelated recipients (the RT9-01 tripwire, used in the other direction), or a
refusal of a recipient the platform chose, such as a confirmation share to a canary address.
**Trade-off, stated honestly:** for an owner whose shared drive refuses all non-Google recipients,
nearly every requester in this audience fails, so degrading to central is the delivering outcome.
The fix decides *when* to degrade (on evidence). It does not decide *whether*.

### RT9-03 (Low): the probe's scope-refusal detector reads one envelope

**Narrative.** R18-2's safety net works like this: `about.get` refused for scope → page once →
operator uses the manual clearer. It depends on `isQuotaProbeScopeRefusal`
(`apps/api/src/domain/integrations/driveQuota.ts:26`). Its input comes from `quota.ts:34`, which
reads only `body.error.errors[].reason`. In Google's current error model the machine reason lives
in `error.details[]` (`google.rpc.ErrorInfo`). `ACCESS_TOKEN_SCOPE_INSUFFICIENT` is an ErrorInfo
reason, so the set entry at `driveQuota.ts:29` can never match: a value nothing produces (CLAUDE.md
§3). If the live response omits `errors[]`, then `customerCredentialCheck.ts:132` raises nothing,
the account stays degraded every day, all of the tenant's deliveries go central at the platform's
cost, and the only trace is a `debug`-level log line. The same applies to any persistent non-scope
probe failure (a 403 `forbidden`, a malformed body). "Fail safe" here also means "fail silent,
forever".

**Evidence.** `docs/review/regressions/rt9/acceptance/RT9-03.probe-scope-refusal-detector-reads-one-envelope.test.ts`
(real `createGDriveQuotaProbe` against a local server). Observed: `detail.reasons=[]`,
`isQuotaProbeScopeRefusal → false`. **1/1 fails.**

**Property that makes it a non-issue.** A scope refusal is recognised in both envelopes. In
addition, N consecutive daily probe failures of *any* kind on a quota-degraded account raise one
operator alert, so a probe that cannot answer is never silent indefinitely. Runbook go-live step
(b) partly mitigates this already: the operator looks for the alert, and its absence together with
`quota_probe_failed` in the logs is visible at go-live. That is why this stays Low.

### RT9-04 (Low): the trigger guards the label, not the state

**Narrative.** Migration 0251 (`db/migrations/0251_storage_accounts_transition_guard.sql:55`)
refuses a change to a sticky `storage_quota_exceeded` code outside `probe|write|operator`. But a
full Drive is unusable because of `status`: the resolver selects `status='active'`
(`apps/api/src/db/repositories/storageAccounts.ts:58`) and never reads the code. The status
check at line 41 accepts `degraded → active` (and `degraded → suspended → active`) while the code
stays put. The result is `active` + `storage_quota_exceeded`, a full Drive handed to uploads, from
exactly the kind of "unintended writer" R18-4/4a built the trigger to catch. No repository writer
does this today: `markAccountVerified`'s CASE keeps such a row degraded. This is a gap in the
interlock, not a live path.

**Evidence.** `docs/review/regressions/rt9/acceptance/RT9-04.trigger-guards-the-label-not-the-state.test.ts`.
As `swenlly_app` with no GUC, both updates are accepted, giving `{status:'active',
last_error_code:'storage_quota_exceeded'}`. **2/2 fail** (one suite, two cases).

**Property that makes it a non-issue.** While `OLD.last_error_code = 'storage_quota_exceeded'`,
`NEW.status = 'active'` requires an entitled path, or equivalently a CHECK that
`status='active'` implies `last_error_code IS DISTINCT FROM 'storage_quota_exceeded'`.

---

## 2. Held (attacked, survived)

| # | Attack | Why it held (code path / test) |
|---|---|---|
| H1 | Make a refusal mail go to a third party | `deny` sends to `request.requester_email`, the DMARC-verified From read from the row (`deliver.ts:121,222`). The requester only refuses themselves. Sender authenticity: passes 2–5. |
| H2 | Force per-request work onto the central account through lane fall-through | The per-recipient branch returns before any `rotate` (`engine.ts:304`). The deliver fallback re-chooses the same lane for an over-ceiling file (`deliver.ts:138`). Nothing re-homes. `R18` test 2, `RT8-02` (pass). |
| H3 | Exhaust pacing or share-velocity budget with refused shares | The provisional row is deleted on every failure (`engine.ts:281`, `sharing.ts:167`). `countRecentShares` counts only rows that exist (`sharing.ts:226`). `bumpShareCount` runs only on success. |
| H4 | Make the owner's digest count climb without bound | One stamp per request row (`engine.ts:478`, tenant-scoped by RLS and predicate). Inbound is rate-gated per sender (`rateGate.ts`, `RATE_LIMIT_SENDER`, default 20/h). See observation O1. |
| H5 | Inject an allowlisted reason through the address echoed in Google's body | Reasons are exact tokens from structured `errors[].reason`. `text` is never read by the classifier (`privateShare.ts:153`, `engine.ts:131`). (RT9-02 is the non-echo route.) |
| H6 | Flood alerts via distinct codes (R18-3) | The dedupe key is `account:<id>:<err.code>` (`engine.ts:464`), and `err.code` comes from the closed `ProviderErrorCode` vocabulary. Central raises only for `StorageExhausted`/`Auth` that are not per-recipient, so at most two codes per account per window. Requesters cannot choose codes. |
| H7 | `alerted:true` while the raise threw | `raiseCentralDriveAlert` returns `true` only after `withTenant` resolves (commit included) and `false` in the catch (`engine.ts:454`). `R18` "H13" test (queue rejects alerts, so the worker's generic alert fires). |
| H8 | `swenlly_app` sets `swenlly.quota_clear` itself | **Yes, by design.** The probe, write and operator paths all run as `swenlly_app`. The GUC is a correctness interlock, not a privilege boundary. The 0251 header says it is "advisory for a hostile superuser", but it is advisory for this role too. An attacker with SQL as `swenlly_app` already owns that tenant. `RT9-held` case 1. |
| H9 | GUC leaks across pooled connections or into later statements | `set_config(..., true)` is transaction-local. It is gone after COMMIT and after ROLLBACK on a reused connection. `withQuotaClear` resets it after its statement, so a later statement in the same transaction is refused. `RT9-held` cases 2–3. |
| H10 | `INSERT ... ON CONFLICT DO UPDATE` / `UPDATE ... FROM` around the trigger | Both fire the BEFORE UPDATE row trigger: an illegal transition and a sticky-code clear are each refused. An upsert cannot set identity columns (no UPDATE privilege). `RT9-held` cases 4–6. |
| H11 | `swenlly_app` writes `external_account_id`, `kind`, `tenant_id`, `credential_ref`, `root_folder_id` (plus `provider`, `connected_at`, `account_email`, `granted_scopes`) | All `permission denied`. No DELETE grant, so no delete-and-reinsert rewrite. INSERT of a new row is WITH CHECK-bound to the tenant. `RT9-held` 9 column cases + DELETE case; `rls.test`. |
| H12 | `revoked` has an exit other than `retired`; disconnect of a revoked row | `revoked → active/degraded/suspended` are refused (`0251:46`). `retireCustomerDriveAccount` (`status <> 'retired'`) retires a revoked row, and a revoked+full row too, keeping the quota code for a reconnect. `RT9-held` last case; `storage-account-transition-guard` 22/22. |
| H13 | Operator clearer without `--operator`, or unaudited | Refused before the DB is touched (exit 64) for a missing or empty `--operator` and a missing `--reason` (`tenant-settings.ts:85`). The audit row is written in the same transaction as the clear. It clears only the tenant's one live `degraded` row (`storage_accounts_one_live_customer_drive`). Verified by hand; `R18` clearer test. See O2. |
| H14 | Sticky code laundered by a revoke, degrade or token check | `markAccountRevoked`/`markAccountDegraded` keep the code (the newer code goes to `last_error_detail`), and the trigger refuses anything else. `RT8-01`, `RT8-04` (pass), `storage-account-transition-guard`. |
| H15 | Probe never scheduled for a quota-degraded account | The daily check enumerates `active|degraded` across tenants, and `markAccountVerified` returns the row's own code, which gates `probeAndClearQuota` (`customerCredentialCheck.ts:77`). Reconnect probes on `findLatestRowForExternalAccount` in any status (`driveConnect.ts:299`). `R18` reconnect/daily tests. |

**Observations (no finding number, no regression):**
- **O1.** The digest counts *requests*, while the copy says "recipients" (`read.ts:173`). One
  requester at the per-sender limit can make the line read "~480 recipients" in a day. That is
  misleading, not harmful. A tenant with no Drive connected also gets "could not be shared from
  *your* Drive" for a central refusal.
- **O2.** `arg()` takes the next token, so `--operator --clear-drive-degradation shop --reason x`
  proceeds with operator = `--clear-drive-degradation`. The audit identity is then a flag name.
  The CLI is operator-trusted and this predates R18, but rejecting values that start with `--`
  is cheap.
- **O3.** `withQuotaClear`'s `finally` issues a query in a transaction the wrapped statement may
  have aborted. That would replace the real error with `25P02`. No wrapped statement can fail
  today.
- **O4.** The reconnect probe is scoped to the tenant (`findLatestRowForExternalAccount` filters
  `tenant_id`). A full Drive retired by tenant A and connected by tenant B starts `active`, costs
  one failed upload, and then re-degrades. This is self-correcting and is the inverse of "stuck".
- **O5.** The probe clearing a quota row also nulls `last_error_detail`, so a hidden
  `sharing_forbidden` behind the sticky code is forgotten. The next share re-degrades it (one
  request goes central).

## 3. Not tested

- Anything against real Google: whether `appNotAuthorizedToFile`, `cannotShareTeamDriveWithNonGoogleAccounts`,
  `domainPolicy`, or a modern-envelope 403 actually appear on `permissions.create` / `about.get`
  for these configurations. RT9-01..03 are built on Google's documented vocabulary and on RT6-02's
  observed envelope change, not on live responses.
- Google-side abuse heuristics: whether refused `permissions.create` calls count against the
  owner's or the central account's sharing reputation.
- The web Settings rendering of `last_error_detail` and the digest's Hebrew copy beyond the
  existing `R18` assertions.
- Concurrency between the operator clearer and an in-flight degrade (trigger semantics make the
  outcome serialisable; not raced here).

## 4. Regression cases (for eval-engineer)

| File | Cases | Fails on `f0eb0a6` |
|---|---|---|
| `docs/review/regressions/rt9/acceptance/RT9-01.account-level-403-outside-allowlist-is-a-silent-outage.test.ts` | 2 | 2 |
| `docs/review/regressions/rt9/acceptance/RT9-02.recipient-chooses-an-allowlisted-reason.test.ts` | 2 | 2 |
| `docs/review/regressions/rt9/acceptance/RT9-03.probe-scope-refusal-detector-reads-one-envelope.test.ts` | 1 | 1 |
| `docs/review/regressions/rt9/acceptance/RT9-04.trigger-guards-the-label-not-the-state.test.ts` | 1 suite / 2 cases | 2 cases |
| `docs/review/regressions/rt9/acceptance/RT9-held.trigger-guc-and-grant.test.ts` (held pins) | 17 | 0 (17/17 pass) |

All four RT9 files were also copied into `apps/api/test/acceptance/` (import paths rewritten),
run there (7 top-level tests, **7 fail, 0 pass**), and removed. They live only under `docs/review/`.

## 5. Tier verdict and live-only assumptions

**PASS** for the Drive connection tier. No High or Medium is open, the pass-8 Mediums are closed
and their regressions are green, and the four Lows are availability and observability edges that
do not give an untrusted requester new power. RT9-02 restores RT8-02's cost shift only under
owner-side Workspace configuration.

Before `GOOGLE_CONNECT_ENABLED=true`, the operator must close these live-only assumptions, all
unverified against real Google (runbook §2a):

- **L1. G1:** the app is *In production*, not *Testing* (Testing expires refresh tokens weekly, a
  silent platform-wide disconnect).
- **L2. `about.get` under `drive.file`** (R18-2 go-live step). Record (a) the probe works, or
  (b) it is refused **and `integration.quota_probe_unavailable` fires**. If it is refused and no
  alert fires, that is RT9-03 live: capture the response body and fix the detector before go-live.
- **L3. The 403 vocabulary on `permissions.create` (RT9-01/02).** With a real account, capture
  the error body for (i) a recipient Google refuses, (ii) a Workspace with external sharing off,
  and (iii) a shared-drive item shared to a non-Google address. Confirm which envelope and which
  reason each uses, and confirm the classification (per-recipient versus `sharing_forbidden`)
  matches intent. Not in §2a today. It should be added.
- **L4. G2–G6:** brand verification, privacy/terms URLs, the exact redirect URI, a consent-screen
  screenshot showing only `drive.file` + `openid email`, and the non-sensitive-scope citations for
  external users.
- **L5. Shared-grant semantics** (§2a quota-probe paragraph, item 2): confirm a `/revoke` for one
  token kills the Google grant for every token of that client, which is the behaviour the
  shared-grant guard was built around (pass 8 held it against the fake).
- **L6. The share-velocity reason/pattern vocabulary** (`SHARE_QUOTA_PATTERNS`, "UNVERIFIED shapes"
  in `privateShare.ts`): confirm a real share cap surfaces as one of them.
