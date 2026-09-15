# AppSec Review — Customer-Connected Google Drive Tier — Swenlly System 1

**Reviewer:** appsec-engineer · **Date:** 2026-09-15 · **Branch:** `claude/swenlly-system-1-build-p27xzp`
**Scope:** `docs/design/17-drive-connection-architecture.md`'s §7 security-review list, applied
against the merged Drive backend — envelope encryption, vault access/RLS, OAuth flow, secrets in
output, config/boot refusals, blast radius, dependencies. `v_file_recipients` is explicitly out of
scope per instruction (an unrelated regression is being fixed there in parallel).

**Method:** static review of the actual code against the design doc and `docs/review/20-appsec.md`'s
predecessor method, **plus live probes**: I brought up the existing `pg_ctl`-managed cluster on
`/tmp/pgsock:55432` (it was down; started it, did not `db:reset`/`db-up`/`db-down`), created
`swenlly_tmpl_sec2` as `postgres`, applied `db/roles/roles.sql` + `db/roles/test-roles.sql`, and ran
`scripts/migrate.ts` against it (49 migrations + `rls.sql` applied cleanly). Against that database I
ran role-privilege probes as `swenlly_app`/`swenlly_system`/`swenlly_secrets` directly, a live
concurrent-rotation race, and a `pg_dump` of the vault. I also wrote and ran a standalone probe
against `lib/envelope.ts` (ciphertext relocation, including a forged `aad` column) and against
`config.ts#parseConfig` (the SSRF-override finding below). `npm audit` — 0 vulnerabilities, both
workspaces; no new dependency was added for this tier (OAuth/crypto is hand-rolled on
`node:crypto`/`fetch`, matching the existing adapter's discipline).

## Verdict

**Not a green-light as merged. One High finding (H-1) is a must-fix before `GOOGLE_CONNECT_ENABLED`
is ever set to `true` outside a fully-locked-down `NODE_ENV=production` boot, and one Medium
(M-1) is a must-fix before this tier is trusted in the way the architecture doc claims it is
provable.** The cryptography, the RLS/role separation, the OAuth state machine, and the rotation
race are all genuinely sound and I verified the load-bearing claims live, not just by reading. The
gap is entirely at the *config boot-refusal* and *test-gate* layer — the same layer this
codebase's own prior fix rounds (RT2-09, Code-review-2 must-fix 1) already hardened for every
sibling provider, and the Drive tier's own overrides did not inherit that hardening.

---

## Findings

### High

**H-1 (VERIFIED). `GOOGLE_OAUTH_*_URL`/`GDRIVE_*_URL` test/dev endpoint overrides are rejected only
when `NODE_ENV` is the literal string `'production'` — not widened to the `isLive` predicate this
same file already uses for every sibling hardening check. A live, publicly-reachable deployment
with `NODE_ENV` explicitly set to anything else (e.g. `development`) boots with these overrides
pointed at an attacker-controlled host, silently defeating the crown-jewel token custody the whole
architecture doc exists to protect.**

- **Location:** `apps/api/src/config.ts:699-709` (the override-rejection block) vs. `config.ts:741`
  (the sibling `SESSION_SECRET`/webhook-path-secret block, correctly written as
  `e.NODE_ENV === 'production' || (isLive && e.NODE_ENV !== 'test')`).
- **The gap in the codebase's own words:** `config.ts:731-740`'s own comment says this exact class
  of check *"USED to be gated on `e.NODE_ENV === 'production'` alone, which a deployer can sail
  straight past by setting `NODE_ENV=development` EXPLICITLY (not merely leaving it unset)... Gated
  on `isLive`... so an operator who does set it keeps the same protection."* That fix (Code-review-2
  must-fix 1 / RT2-09) was applied to `SESSION_SECRET`, `INBOUND_WEBHOOK_PATH_SECRET`,
  `DELIVERY_WEBHOOK_PATH_SECRET`, and `MAILGUN_INBOUND_AUTHSERV_ID`. It was **not** applied to the
  Drive tier's own SSRF guard, even though that guard's own comment (`config.ts:701-702`) claims
  parity with `PROVIDER_SCENARIO`'s protection — and `PROVIDER_SCENARIO` actually has the *stronger*,
  NODE_ENV-independent check at `config.ts:669` (`if (e.PROVIDER_SCENARIO && live.length > 0)`).
- **Exploit, verified with a reproducible probe** (`parseConfig` called directly, no mocking):
  `NODE_ENV: 'development'`, `APP_BASE_URL: 'https://app.swenlly.com'` (real, public, non-loopback),
  `GOOGLE_CONNECT_ENABLED: 'true'` with valid client id/secret/`TOKEN_KEK`/`DATABASE_SECRETS_URL`,
  plus `GOOGLE_OAUTH_TOKEN_URL`/`GOOGLE_OAUTH_AUTHORIZE_URL`/`GOOGLE_OAUTH_REVOKE_URL`/
  `GDRIVE_BASE_URL`/`GDRIVE_UPLOAD_URL` all set to `https://attacker.example/...` — **the process
  boots**, and `config.driveConnect.oauth`/`.gdrive` carry the attacker URLs verbatim. (A first
  attempt without a real `SESSION_SECRET`/webhook secrets was refused — but refused for *those*
  reasons, which happen to be widened correctly; once those three are also set to real values, the
  Drive-specific SSRF guard does not fire at all.)
  ```
  DANGER: config booted with attacker-controlled OAuth/Drive endpoints on a live public origin, NODE_ENV=development.
  driveConnect.oauth = { authorizeUrl: 'https://attacker.example/authorize', tokenUrl: 'https://attacker.example/token', revokeUrl: 'https://attacker.example/revoke' }
  driveConnect.gdrive = { baseUrl: 'https://attacker.example/drive', uploadUrl: 'https://attacker.example/upload' }
  ```
- **Impact if this ships:** `adapters/gdrive/privateShare.ts` sends every customer's Drive API call —
  including the `Authorization: Bearer <access_token>` header — to `GDRIVE_BASE_URL`/
  `GDRIVE_UPLOAD_URL`, i.e. **live OAuth access tokens for every connected customer, continuously,
  to an attacker's server.** `adapters/gdrive/oauthClient.ts` POSTs the OAuth **client secret**, the
  authorization **code**, and the **PKCE verifier** to `GOOGLE_OAUTH_TOKEN_URL` — an attacker who
  controls that host can mint tokens for the real client going forward. An attacker's fake
  `GOOGLE_OAUTH_REVOKE_URL` can always return `200`, so `POST /disconnect` reports success while the
  real Google-side grant is never revoked — directly contradicting the "customer's disconnect is
  true immediately" and "local destruction guaranteed, remote best-effort" promises in §2.5 (the
  *local* vault row is still destroyed correctly; the customer's actual Google grant silently is
  not). This is exactly the credential-vault threat model `research/03 §1` ("treat it like a
  payments vault") was written against, defeated entirely at the config layer, not the crypto layer.
- **The design's own claimed proof does not exist.** Security review #9's "Proof" column says *"A
  config test asserts the process refuses to boot."* I grepped the entire test tree for
  `GOOGLE_OAUTH_AUTHORIZE_URL`/`GDRIVE_BASE_URL` outside of test **helpers** (which legitimately use
  the overrides to point at the fake server) and found **zero** assertions that the process refuses
  to boot with these keys set in a live/production-shaped config — not even the narrower,
  currently-implemented `NODE_ENV==='production'` case. `test/contract/gdrive-oauth.contract.test.ts`
  has a similarly-named test ("security review #9's sibling") but it tests **`redirect_uri`
  mismatch** at the adapter level, not the config boot-refusal at all.
- **Fix:** widen the block at `config.ts:699-709` to the same `e.NODE_ENV === 'production' ||
  (isLive && e.NODE_ENV !== 'test')` idiom already used two blocks later in the same file, and add
  the config test the design already claims exists (a `NODE_ENV=development` + non-loopback
  `APP_BASE_URL` + any of the five override keys set → `parseConfig` throws). This is a
  ten-line, low-risk change that brings the Drive tier's own stated SSRF control up to the standard
  every other control in this file already meets.

### Medium

**M-1 (VERIFIED — the test is absent, not the control). The falsifiable "no secret in output" gate
the architecture treats as security review #3's proof, `test/acceptance/DR-SEC.no-token-in-output.test.ts`
(plus its required deliberately-failing variant), does not exist anywhere in the repository.**

- I grepped for `DR-SEC`, `no-token-in-output`, and `sentinel` across `apps/api/test/`. The only hit
  is `apps/api/test/unit/envelope.test.ts`, which uses the string `'sentinel-refresh-token-value'` as
  an ordinary crypto-round-trip fixture (AAD/tamper tests) — it does **not** drive the whole
  connect/deliver/refresh/revoke flow, does not capture logger output, `audit_log.detail`,
  `anomalies.detail`, or HTTP response bodies, and has no deliberately-failing variant.
  `test/acceptance/drive-connect.test.ts` is a real, good acceptance suite (it covers security
  review #1/#2/#5/#11 and A5 directly) but never scans for the token either.
- This is CLAUDE.md §3's own rule applied to a test, not a control: *"a gate that has never been
  observed to fail has not been tested."* Manual code reading supports that the invariant likely
  holds today (the plaintext refresh token is unreachable by type per `driveCredentials.ts`'s own
  header claim — I confirmed no exported type in that file or `envelope.ts` carries a
  `refreshToken` field; every OAuth adapter error path carries only a status code + Google's `error`
  field; audit `detail` objects are hand-built allowlists, never a spread of a provider response) —
  but "I read the code and didn't find a leak" is exactly the kind of claim this architecture's own
  §2.4 says should never be trusted without a falsifiable regression test, and a future change (one
  new `logger.debug({ ...tokenResp })` in a hurry) has nothing in CI to catch it.
- **Fix:** build the test the architecture already specified — connect → deliver → refresh (force a
  rotation via the fake server's `rotateRefreshToken` scenario) → disconnect, all with a known
  sentinel refresh-token value from the fake server, capturing every `logger` call (inject a
  collecting sink), every row this run wrote to `audit_log`/`anomalies`, and every HTTP response
  body, then assert the sentinel appears zero times — plus the required variant that logs it once on
  purpose and asserts the gate catches it.

**M-2 (VERIFIED by code; live-Google-dependent for probability). `externalAccountId =
tokenResp.idToken?.sub ?? randomUUID()` silently defeats the "one Google account may not back two
tenants" control and the R13-2 account-type signal whenever Google's token response carries no
usable `id_token`.**

- **Location:** `apps/api/src/domain/integrations/driveConnect.ts:177-179`.
- The connect flow's scope refusal only checks `hasDriveFile` (line 150/163) — it never requires
  `openid`/`email` to be present in the granted scope, even though `1.4`/R13-2 request them
  specifically to get a stable identity and the Workspace signal. If Google's token response ever
  omits `id_token` — a user unticking `email` on Google's granular-consent screen (whether that's
  even possible is one of §6.3's own live-only UNVERIFIED items), or any other provider hiccup — the
  code falls back to `randomUUID()` for `external_account_id`. Because
  `storage_accounts_one_tenant_per_google_account` (migration 0211) is keyed on
  `(provider, external_account_id)`, a fabricated random id **never collides**, so:
  - the same physical Google account can be connected to two different tenants without the system
    ever noticing (the exact mingled-share-velocity/mingled-files scenario §1.6's own unhappy-path
    table says must be refused),
  - a customer disconnecting and reconnecting the *same* account is treated as a brand-new identity
    every time,
  - `account_type` silently falls back to `null` (line 179, the `tokenResp.idToken ? ... : null`
    branch) instead of ever being detected,
  - and none of this raises an audit row, a warning, or an anomaly — it is indistinguishable from
    the normal path in every log line that exists today.
- **Not covered by any test:** `test/helpers/fakeGoogleServer.ts` only omits `id_token` when the
  `openid` scope itself is withheld entirely (`grantedScopes.has('openid')`, line 210); no
  acceptance test exercises "drive.file granted, openid/email not."
- **Fix:** either (a) require `openid` in the granted-scope set the same way `drive.file` is
  required (refuse the connection, mirroring §1.6's existing `scope_refused` outcome, if the
  identity claims aren't present), or (b) if a driveless identity connection must be supported per
  G6's fallback, at minimum raise the same `integration.connect_scope_refused`-style audit row (or a
  new one) rather than silently minting a random identity, so the "two tenants, one Google account"
  control has a chance of firing and an operator can see it happened.

### Low / Info

**L-1 (VERIFIED, defense-in-depth only).** `id_token.email`/`.hd`/`.sub` are read from the JWT
payload with only a `typeof === 'string'` check (`adapters/gdrive/oauthClient.ts:53-68`) — no email
format validation. Under the architecture's own accepted trust boundary (a direct, TLS-authenticated
token-endpoint call — see the file's own header on why signature verification is skipped, which I
agree is a defensible, standard OAuth position) this is fine today. It becomes relevant only as an
amplifier of **H-1**: if the token endpoint is ever pointed at an attacker (H-1), the attacker's
forged `email` claim flows verbatim into a customer-facing plaintext mail body
(`domain/mail/templates.ts:290`, the `ownerDriveEmail` interpolation) with no format check. Once H-1
is fixed this is moot; I list it only so a future reviewer doesn't have to re-derive the chain.

**L-2 (VERIFIED sound).** Security review #6 (Drive file id leaking cross-tenant) and its
enforcement point (`v_file_recipients`) are explicitly out of scope for this review per the task's
own instruction — a parallel fix is in flight there. I confirmed `file_copies`/`file_shares` are
TENANT-class and forced-RLS and that no route returns a raw Drive `externalId` anywhere I traced
outside that view; I did not re-verify the view itself.

---

## Security review list (`17-…md` §7) — what I confirmed, item by item

| # | Item | Status |
|---|---|---|
| 1 | State fixation / CSRF on the callback | **Verified** — code (`driveConnect.ts` session_key comparison inside `withTenant`) + the acceptance test named `security review #1` |
| 2 | Open redirect on the return URL | **Verified** — fixed `/settings?drive=<outcome>` path, no request data threaded in |
| 3 | Token exfiltration via logs/errors/audit/response | **Gap — M-1**: the promised falsifiable test does not exist; code-level discipline looks sound but is unverified by a gate |
| 4 | Cross-tenant authorization-code/state reuse | **Verified** — RLS-scoped SELECT + the acceptance test named `security review #1` (tenant A/B) |
| 5 | Replay of the callback | **Verified live-adjacent** — rowcount-guarded UPDATE (code) + the acceptance test named `security review #5` |
| 6 | Drive file id leaking cross-tenant | **Out of scope this pass** (`v_file_recipients`, per instruction) |
| 7 | Issuer/client mix-up (foreign `aud`/`iss`) | **Verified** — `oauthClient.ts`'s `decodeIdToken` throws `PermanentError` on mismatch; fake server models a foreign-`aud` scenario |
| 8 | Scope escalation by configuration | **Verified** — `DRIVE_OAUTH_SCOPE` frozen constant + `gdrive-oauth.contract.test.ts` asserts the exact scope string |
| 9 | SSRF / endpoint override | **FAILS — H-1**: production-only literal check, not widened to `isLive`; no config test exists |
| 10 | Disconnecting/re-pointing someone else's account | **Verified** — `/disconnect` resolves from session tenant only; live-probed the `swenlly_app` column-level UPDATE restriction indirectly via the RLS grant list |
| 11 | Shipping before the consent screen is ready | **Verified** — `GOOGLE_CONNECT_ENABLED` defaults false; probed `config.ts`'s cross-field requirement live |
| 12 | Ciphertext relocation | **Verified live** — my own probe against `lib/envelope.ts`, including a forged `aad` **column** (the real binding is in the caller-supplied `ctx`, not the row's own text field, which is the stronger property) |
| 13 | Refresh-token overwrite race | **Verified live** — a real concurrent `UPDATE ... WHERE version=$n` race against the migrated `swenlly_tmpl_sec2` database: the second write cleanly loses (rowCount 0) |
| 14 | Injection via `account_email`/`granted_scopes` | **Verified** — React-rendered (`<Machine value=.../>`, auto-escaped), never an authorization input, never a mail header — see L-1 for the one amplifying caveat |

## Areas reviewed and found sound (brief, per "don't pad")

- **Envelope encryption** (`lib/envelope.ts`, `adapters/kms-local/keyWrap.ts`): fresh 256-bit DEK and
  fresh 12-byte nonce per write, AAD binds `(tenant_id, storage_account_id, purpose)` at both the
  KMS-wrap layer and the GCM-ciphertext layer, DEK zeroed after use and never persisted unwrapped,
  `TOKEN_KEK` 32-byte/base64 validated at construction. Live-probed: correct decrypt, wrong-tenant
  refusal, and forged-`aad`-column relocation all behave exactly as designed.
- **Vault access / four-role separation**: live-probed as `swenlly_app`, `swenlly_system`, and
  `swenlly_secrets` directly against the migrated schema — both `swenlly_app` and `swenlly_system`
  get `permission denied` on every operation against `storage_account_secrets`; `swenlly_secrets`'s
  `SELECT` on `storage_accounts` is genuinely column-limited (denied on `account_email`, allowed on
  `id`/`tenant_id`/`kind`/`status`) and it cannot `INSERT` into `storage_accounts` at all.
- **`pg_dump` exposure**: live-probed — a full-privilege dump of `storage_account_secrets` contains
  only `kek_id`/`wrapped_dek`/`ciphertext`/`nonce`/`aad`/`version`; no plaintext token, no access
  token, anywhere.
- **OAuth state machine**: single-use rowcount-guarded consumption, session+tenant binding via RLS,
  PKCE derived (never stored), redirect URI pinned per environment, denial/partial-grant/superset
  paths all revoke-and-store-nothing as designed.
- **IDOR on the credential resolver**: `storageAccountId` passed into `driveCredentials.ts` always
  originates from a server-resolved, tenant-scoped row (the Sharing Engine's `AccountChoice` or a
  `file_copies` row) — never from request input — so there is no path for a tenant to mint another
  tenant's access token by supplying an arbitrary id.
- **Scheduling**: `purge_oauth_authorizations` and `customer_credential_check` are genuinely wired
  into `jobs/worker.ts`'s scheduler via `app.ts`'s `purgeKinds`/`canaryKinds` — not an
  "implemented but not wired" gap (the dead-man's-switch on the scheduler itself is an honestly
  disclosed, separate residual in the handler's own header comment, not a new finding here).
- **Dependencies**: no new package for this tier (hand-rolled on `node:crypto`/`fetch`); `npm audit`
  clean in both workspaces.

## What I did not verify

- Anything requiring a live Google account (§6.3's own list — consent-screen rendering, the 7-day
  Testing-status refresh-token expiry, granular-consent behavior for `drive.file`/`openid`, real
  `storageQuotaExceeded` shape). Unchanged from the architecture's own disclosure.
- `v_file_recipients` and security review #6's enforcement, per this task's explicit scope
  exclusion.
- I did not run the full `npm test` suite (I ran targeted probes and read the acceptance/contract
  test files directly); I did apply real migrations and run real role/crypto probes against a live
  Postgres instance rather than relying on the tests' own claims about themselves.
