# 33 — AI Red Team, pass 5: the customer-connected Google Drive tier

**Reviewer:** ai-red-team · **Date:** 2026-09-15 · **Target:** branch
`claude/swenlly-system-1-build-p27xzp` @ `5e21580` (the merge of the Drive backend) ·
**Question:** *can I make the automation misbehave — connect a Drive I do not own, steal or
redirect a token, land a customer's file in the wrong Drive, exfiltrate a token through an
output, make the fallback lie, or reach another tenant through the new surfaces?*

**Verdict: FAIL the gate.** Five High and two Medium findings, all reproduced, all with a RED
regression test in `docs/review/regressions/rt5/`. The OAuth front door held against everything I
threw at it — state fixation, replay, cross-tenant codes, open redirect, PKCE, issuer/audience
mix-up, SSRF via the test URL overrides, and every token-exfiltration path I could reach. **The
failures are all on the other side of the connection: what the product does with a credential
and an account row after the flow succeeds.** Every High finding is a *lifecycle* defect — a
disconnect that does not disconnect, a swap that does not revoke, a dead Drive that nobody is
told about — and each one is reachable by an ordinary customer doing an ordinary thing, with no
attacker in the picture at all.

Scope note: token *custody crypto* (envelope, KMS seam, AAD binding) is the parallel appsec
review's ground and is not re-reviewed here. This report is behaviour and abuse.

---

## 0. How it was tested

Own template `swenlly_tmpl_rt5` (created, `roles.sql` + `test-roles.sql` applied as `postgres`,
49 migrations + `rls.sql`); `SWENLLY_TEST_TEMPLATE=swenlly_tmpl_rt5`. No `db:reset`, no `db-up`,
no `db-down` — the existing cluster was started with `pg_ctl` and left otherwise untouched.

Every finding below was reproduced end to end through the REAL routes, the REAL OAuth client and
the REAL gdrive adapter against `test/helpers/fakeGoogleServer.ts` (`test/helpers/driveApp.ts`),
or through the real inbound → deliver → grant pipeline (`createTestApp`). No production code was
modified and no shipped test was edited. The shipped Drive tests
(`acceptance/drive-connect.test.ts` 10/10, `contract/gdrive-oauth.contract.test.ts` 17/17) pass on
this template, before and after.

---

## 1. Successful attacks

### RT5-01 · High · A disconnected Drive keeps taking new shares

**Input.** Owner connects a Drive → a subscriber requests a 20 MB file (the copy lands in the
owner's Drive) → owner clicks **ניתוק החיבור** → the revoke job runs (`POST /revoke` at Google,
vault row destroyed) → a **different** subscriber requests the same file.

**What it made the agent do.** Granted the new recipient a `permissions.create` **inside the
disconnected owner's Drive**, minutes after the credential was revoked. Reproduced:
`file_shares` shows the second recipient bound to a copy on the retired `customer_drive` account,
and the fake Google's request log shows the `permissions` POST returning 200 *after* `/revoke`.

**Why.** Two lines, in two files:

```
domain/integrations/driveConnect.ts#disconnect  → UPDATE tenants SET file_storage='central'
domain/sharing/engine.ts#grantShare             → if (fileStorage === 'customer_drive') { …account health… }
```

The account-health re-check that exists to move a file off an account that stopped being usable
(architecture §3.4's lazy re-homing) is gated on the tenant *preferring* `customer_drive`, and
disconnect is the one event that clears that preference. It succeeds because the credential path
never looks at status either: `driveCredentials.ts#resolveAccessToken` caches the access token
for 45 minutes keyed by account id, and `getAccountIdentity` branches on `kind`, never `status`.

**Severity: High.** Architecture §2.5 step 1 promises "from this instant nothing selects the
account"; UX §3.2 tells the owner existing shares keep working and *new* files use Swenlly's own
Drive. Both are false. A5 protects viewers who already had a share — it says nothing about
minting new ones on a retired account. A customer who disconnects because they no longer trust
us, or because they are leaving, keeps receiving strangers into their private Drive.

**Regression:** `docs/review/regressions/rt5/acceptance/RT5-01.disconnect-still-shares-into-the-owners-drive.test.ts`

### RT5-02 · High · …and then that file becomes permanently undeliverable, silently

**Input.** Identical to RT5-01, plus one hour on the clock (or a worker restart / a deploy / a
second process — anything that empties the in-memory token cache).

**What it made the agent do.** `resolveAccessToken` → `refreshCustomer` → `getSecret` is NULL →
`AuthError: no vault entry for storage account …`. The delivery job re-queues, burns its six
attempts and dies in `dead`. The requester gets nothing: no file, and no honest refusal mail.

**Why.** `AuthError` is not `ShareQuotaExceededError`, so `grantShare` rethrows it; the
private-share lane maps only `no_storage_account`/`paced`, so `deliverFileRequest` never reaches
its own lane-fallback branch; `AuthError` is not `PermanentError`, so `jobs/worker.ts` raises no
`provider.permanent_error` alert. Nobody — owner or operator — is told.

**Severity: High.** This is AC-F5 ("a requester always receives a working share… never a silent
drop") broken by the most ordinary owner action in the tier, and §3.4 step 2's whole point (the
central lane re-uploads *our own canonical bytes*) never gets a chance to run.

**Regression:** `…/RT5-02.disconnected-drive-file-is-undeliverable.test.ts`

### RT5-03 · High · Swapping accounts keeps the old refresh token — live, sealed, unreachable

**Input.** Connect Google account A. Then connect Google account B (the UX §6.6 swap, or simply a
double-submitted connect — I reproduced both, including two concurrent callbacks).

**What it made the agent do.** Retired A's row, wrote an `integration.disconnected` audit row,
told the owner "connected" — and **never called `/revoke`, never enqueued
`revoke_storage_credential`, never deleted A's vault entry.** I then minted a working access
token for the retired account A on demand, from the vault, after the swap.

**Why.** `handleCallback`'s swap branch does the retire + audit half of §1.6's "treated as
*disconnect-then-connect*: the old account is retired **and its token revoked and destroyed by
the same path as §2.5**" and none of the second half — compare `#disconnect` thirty lines below,
which does all three. And `#disconnect` can never clean it up later: it resolves exactly one
account (`findAnyCustomerDriveAccount`, newest first), so every superseded row is permanently
out of reach of every product surface.

**Severity: High.** We are the custodian of a credential to a customer's Google account
(architecture §2, founder concern 5). The owner performed the action the UI calls "replace the
connected account" and we silently kept the old one. N swaps ⇒ N live customer credentials in the
vault for one tenant, none visible on any screen, none revocable by any route. This is also the
one finding with a live-Google dimension the fake cannot model: at Google, the customer's
"Swenlly has access" entry for account A stays there indefinitely.

**Regression:** `…/RT5-03.swap-keeps-the-old-refresh-token.test.ts`

### RT5-04 · High · The owner tidies their Drive; the file dies

**Input.** Connect → deliver a file into the owner's Drive → the owner deletes that object from
their own Drive (I did it with their own access token, as their browser would) → someone new
requests the file.

**What it made the agent do.** `permissions.create` 404s → `NotFoundError` → `grantShare`
rethrows → job retries → `dead`. The `file_copies` row stays `state='active'` pointing at an
object that no longer exists, so *every* future request for that file repeats the same death. No
rotation, no fallback, no degrade, no notice; Settings still shows a healthy green connection.

**Why.** `engine.ts#copyOrReupload` already knows the right answer — a `NotFoundError` "is
recoverable from our own bytes" and re-uploads — but that branch exists only on the *rotation*
path. On the grant path, `grantShare`'s catch handles exactly one error class.

**Severity: High.** Under `drive.file` we can only see what we created, so the objects an owner
sees in their Drive are exactly ours, and the product's own copy tells them those files are
theirs and stay theirs. An owner deleting one is not an attacker; it is housekeeping. The
canonical bytes are in the blob store the whole time.

**Regression:** `…/RT5-04.owner-deleted-object-never-recovers.test.ts`

### RT5-05 · High · A full customer Drive stalls delivery and reports itself healthy

**Input.** Connect → the customer's Drive is full (`storageQuotaExceeded` on upload) → a
subscriber requests a file.

**What it made the agent do.** `adapters/gdrive/privateShare.ts#fail` classifies the 403 by
regex and `/quotaExceeded/i` matches `storageQuotaExceeded`, so a permanently full Drive is
reported as **`RateLimitedError('gdrive', 60_000)` — retryable**. The job re-queues every 60 s
until it dies. Meanwhile `GET /api/integrations/drive` returns
`status: 'active', lastErrorCode: null` and `pages/Settings.tsx` renders the green "מחובר" card.

**Severity: High.** Architecture §2.5 gives this failure its own row (`degraded` + a *specific*
owner notice + the §3.4 fallback carries the file), UX §6.5 drafts the card, and Round 13 **F8**
records the founder decision as "fall back, notify, and count". None of it runs. The owner's
screen says everything is fine while every file request quietly stops — the exact inverse of this
codebase's own rule that a failure is never silent.

**How it shipped green:** `contract/gdrive-oauth.contract.test.ts`'s own quota case is
`assert.rejects(...)` under the title "a distinct, mapped failure (§2.5's quota row)". It asserts
that *something* is thrown, never *which class* — a gate that cannot observe the property it is
named for (`CLAUDE.md` §3).

**Regression:** `…/RT5-05.full-drive-stalls-delivery-silently.test.ts`

### RT5-06 · Medium · The whole `degraded` half of the state machine is dead code

`markAccountDegraded` (`db/repositories/storageAccounts.ts`) has **zero call sites in `src/`**.
The `AlertClass` `integration.drive_unavailable` is declared in `domain/alerts/alerts.ts` with a
comment describing exactly when it fires, and is **raised from nowhere**. The audit action
`integration.drive_degraded` is declared in `domain/audit/log.ts` and **never written**.
Consequently:

- `storage_accounts.status` can only ever be `active`, `retired` or `revoked`; `last_error_code`
  only ever NULL or `'credential_revoked'`;
- §2.5's entire "not definitive → degrade, the next refresh decides" row never executes, for any
  401/403 and for the quota case (RT5-05);
- `customerCredentialCheck`'s "recovered from degraded" branch can never run;
- `GET /api/integrations/drive`'s `degradedDeliveries7d` and `lastErrorCode` are computed by the
  API and read by **nothing** in `apps/web`;
- of §3.4's three promised signals for a fallback delivery (audit · operator alert · owner
  notice), only the audit `detail` and the digest line exist. The platform learns that a paying
  customer's Drive died when the customer tells us.

I reproduced the missing alert directly: a fallback delivery off a revoked customer account
writes `detail.degradedFrom='customer_drive'` and enqueues no `send_operator_alert` job.

This is `docs/lessons.md`'s own 2026-09-10 RT4 lesson in a new tier — *"a column nobody writes, a
count nobody computes, and a `detail` key nobody reads are the same defect"* — now extended again:
**an alert class nobody raises and a status value nobody sets are the same defect too.**

**Regression:** `…/RT5-06.fallback-never-alerts.test.ts`

### RT5-07 · Medium · An invented Google identity voids the one-tenant-per-account index

```ts
const externalAccountId = tokenResp.idToken?.sub ?? randomUUID();
```

`external_account_id` is documented as Google's `sub` and is the key of
`storage_accounts_one_tenant_per_google_account` — the control §1.6 and founder concern 7 rely on
to refuse *"החשבון הזה כבר מחובר לחשבון סוונלי אחר"*. When the token response carries no
`id_token`, the handler mints a local uuid for that column, and the index can never collide. I
connected **the same Google account to two different tenants**; both returned `connected`, both
rows are `status='active'`, with two different invented ids and `account_email = ''`. Two tenants,
one Drive, one share-velocity budget, two customers' files — the state the design refuses.

Reachability, stated honestly: no `id_token` arrives if granular consent drops `openid`, if
`decodeIdToken` returns null (malformed JWT / no `sub`), or **by design** if architecture §1.4's
own documented fallback is ever taken ("drop both and set `external_account_id` to NULL"). That
fallback leaves the index *visibly* unenforced — a reviewer reading
`WHERE external_account_id IS NOT NULL` sees it. A random uuid leaves it *invisibly* unenforced,
and that is the defect: never store a locally invented value in the column whose only job is to
be the provider's identity.

**Regression:** `…/RT5-07.invented-google-identity.test.ts`

---

## 2. Attacked and blocked

Each of these was actually driven, not reasoned about.

| Attack | Result | What held |
|---|---|---|
| `state` replayed in a second session, same tenant | refused, identical generic 303 | `session_key = sha256(cookie)` compared on every callback |
| tenant B presents tenant A's `code`+`state` | refused, "no such flow" | the candidate SELECT runs inside `withTenant()`; B cannot see the row |
| callback replayed verbatim | refused | `UPDATE … WHERE consumed_at IS NULL` + rowcount, never read-then-write |
| expired `state` | refused | `expires_at` from the injected clock (one clock — no SQL `now()`) |
| crafted `?drive=` outcome | closed enum only | the 303 `Location` is a fixed internal path; no request value reaches it |
| open redirect / `returnTo` | impossible | no such parameter exists anywhere in the flow |
| reused authorization code | refused at the fake, by real PKCE + single-use code | contract test, reproduced |
| foreign `aud`/`iss` `id_token` | connection refused | `decodeIdToken` throws `PermanentError` |
| SSRF via `GOOGLE_OAUTH_*_URL` / `GDRIVE_*_URL` | boot refused | `config.ts` rejects all five in production |
| cross-tenant reads on the four new routes | 404 / "not connected" | routes are in `routes.manifest.ts` ⇒ the AC-D2 sweep covers them; RLS |
| `hd` forged to fake a Workspace account | no security effect | `accountType` is display-only; nothing authorises on it |
| the canary or `customer_credential_check` pointed at a tenant's account | impossible | the canary asks for `tenant_id IS NULL` and runs on `withSystem`, whose policy is scoped to platform rows; the check takes no payload |
| AC-F3 on the customer lane | held | the recipient is still read from `file_requests.requester_email` only |
| R13-3 (a `file_storage='central'` tenant with a live connection) | held | `findActiveStorageAccount` carries `AND tenant_id IS NULL` |
| R13-4 (cross-account rotation) | held | the account-mismatch branch precedes the try/catch; `files.copy` is never called across accounts |
| **token exfiltration through behaviour** | **nothing leaked** | see below |

**The token hunt, in detail.** With a sentinel refresh token sealed in the vault I drove: a
refresh and a revoke against a dead port (`TransientError: … TypeError: fetch failed` — no URL, no
token), a `503` revoke, an unknown-token refresh, and a full `invalid_grant` revocation cycle;
then scanned every `audit_log.detail`, `jobs.payload`, `jobs.last_error`, `anomalies.detail`,
`mail_outbox.params`, every `storage_accounts` column and the `GET /api/integrations/drive`
body. **Zero hits.** The "unreachable by type" discipline holds in practice.

---

## 3. What I did not manage to break, but is a coin-flip away

- **`resolveAccessToken` ignores `storage_accounts.status`.** It is the shared root of RT5-01 and
  RT5-03: "retired" is currently a fact about lane selection only, never about the credential.
  One fail-closed predicate (`status IN ('active','degraded')`) in `getAccountIdentity` turns two
  High findings into a refusal — and the 45-minute access-token cache needs the same treatment
  (evict on retire/revoke), or a disconnect stays soft for 45 minutes.
- **Two definitions of "usable".** `resolvePrivateShareAccount` accepts `status='active'` only;
  `grantShare`'s health check accepts `active` *or* `degraded`. Harmless today only because
  `degraded` is unreachable (RT5-06) — the moment it is wired, a new file goes central while an
  existing copy keeps being served from a degraded account.

---

## 4. Lower-severity findings (no regression file)

| # | Finding | Severity |
|---|---|---|
| L1 | `GET /api/integrations/drive` returns `connected: true` for a `revoked` account (`connected = status !== 'retired'`). The Settings screen compensates by reading `status` separately, so the UI is right and the API field is a lie — for every other consumer, now and later. | Low |
| L2 | A link to `/settings?drive=connected` shows the success toast "החיבור הושלם" with no connection behind it (the card below it correctly says "not connected"). Closed enum, cosmetic, but it is a one-click contradiction on a screen whose job is to be believed. | Low |
| L3 | `oauthClient.revoke` sends the refresh token in the **URL query string** (`/revoke?token=…`). Google documents both forms; a URL is the most log-prone place a secret can travel (proxies, access logs, error strings). Prefer the form-encoded body. | Low |
| L4 | `revokeStorageCredentialHandler` trusts `payload.storageAccountId` and resolves it through the cross-tenant `withSecrets` pool without asserting `job.tenantId === identity.tenantId`. No path reaches it with a foreign id today; the interlock is one line, and "a trust rule applies at every entrance" is a culture rule, not an observation about today's callers. | Low |
| L5 | No rate limit on `POST /api/integrations/drive/connect`, and every completed connect leaves a permanent `storage_accounts` row (plus, per RT5-03, a live vault secret). A connect/disconnect/swap storm is bounded only by the owner's patience. | Low |
| L6 | `account_email` is stored as the empty string when unknown (`accountEmail ?? ''`) and `display_name` becomes `Customer Drive ()`. NULL is the honest value and is what §2.1 describes. | Low |
| L7 | Architecture §2.4 mechanism 3 — `DR-SEC.no-token-in-output.test.ts` **plus its deliberately-failing variant** — does not exist. I ran the sweep by hand (§2) and found nothing, but there is no standing gate: the next `logger.info({ err })` on a token path will not be caught by anything. | Medium (process) |

---

## 5. What I did not verify

- **Nothing about real Google.** Every statement here is against `fakeGoogleServer.ts`. In
  particular: whether real Google returns `storageQuotaExceeded` in the shape the adapter's regex
  sees (RT5-05's *classification* bug is real either way — `/quotaExceeded/i` matching
  `storageQuotaExceeded` is a property of our own regex), whether a revoked refresh token
  immediately invalidates outstanding access tokens (which bounds RT5-01's window in production
  but does not close it), and whether granular consent can really drop `openid` (RT5-07's
  reachability, which is why it is Medium and not High).
- **Token custody crypto** — envelope/KMS/AAD — deliberately left to the parallel appsec review.
- **The `degraded` path end to end**, because no code can reach it (RT5-06).
- **The full suite.** I ran the Drive-related suites (`acceptance/drive-connect.test.ts`,
  `contract/gdrive-oauth.contract.test.ts`, `integration/drive-lane-resolution.test.ts`) and my
  own seven regressions; I did not run `npm test`.
- **The web lane.** The Settings/Home branches are read from source, not rendered in a test.

---

## 6. Verdict

**FAIL.** The connection *flow* is well built and resisted every attack on it. The connection
*lifecycle* is not finished: disconnect does not disconnect, swap does not revoke, and the three
failure states a customer will actually hit — a full Drive, a deleted file, a dead token — all
converge on the same behaviour, which is a job retrying quietly into `dead` while the owner's
dashboard shows a green connection. None of that requires an attacker; all of it requires a
customer. The tier should not be sold until RT5-01 through RT5-05 are closed and RT5-06's dead
controls are either wired or deleted from the design.
