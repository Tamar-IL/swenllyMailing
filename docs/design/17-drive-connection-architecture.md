# 17 — Customer-Connected Google Drive: Connection Architecture

**Owner:** software-architect · **Date:** 2026-09-15 · **Stage:** Design gate for the opt-in tier
approved in `13-orchestrator-decisions.md` **Round 13 / FD-1** ("yes add drive connection").

**What this document decides.** How a customer connects their own Google Drive with one click,
where the resulting credential lives, how the private-share lane picks their account over the
platform's, what happens when that credential dies, and how every line of it is provable in this
repository with no Google account. It is concrete enough to build from without guessing; where it
is *not*, it says so out loud (§11).

**What it does not decide.** Screen copy and the Hebrew wording of the connect/disconnect flow
(→ product-designer, a follow-on to `11-ux-flows.md §2.9`), the exact DDL text (→
database-engineer, from §3.1/§6), pricing and packaging of the tier (→ founder/PM).

**Precedence.** `00-README.md`'s rules apply unchanged. Nothing here relaxes a safety or consent
control; every new control is additive. In particular **ADV1 (`drive.file` only, never a service
account), ADV3 (`DeliveryLane` is the only delivery contract), ADV4 (credentials resolved per
`storage_accounts` row, a provider id is never a durable identity) and A5 (retire ≠ revoke) are
binding here and are the reason this feature is a row and an indirection rather than a rewrite.**

---

## 0. The shape, in one page

```
 ┌── dashboard (app.swenlly.com) ──────────────────────────────────────────────┐
 │  Settings → "חברו את גוגל דרייב שלכם"                                        │
 │    POST /api/integrations/drive/connect   → { authorizeUrl }                │
 │      · writes oauth_authorizations (state_hash, session_key, tenant, 10 min)│
 │    browser navigates to accounts.google.com  ──────────────┐                │
 │    GET  /api/integrations/drive/callback?code&state  ←─────┘                │
 │      · state single-use, bound to THIS session and THIS tenant              │
 │      · PKCE verifier re-derived, never stored                               │
 │      · code → tokens (pinned token URL, pinned client)                      │
 │      · scope check: drive.file present or the whole connect is refused      │
 │      · storage_accounts row (kind=customer_drive, tenant_id=…)              │
 │      · refresh token sealed into storage_account_secrets (envelope + KMS)   │
 │    POST /api/integrations/drive/disconnect  → revoke at Google + destroy    │
 └─────────────────────────────────────────────────────────────────────────────┘

 delivery (unchanged contract, ADV3):
   file request → deliver.ts → lanes.chooseFor → private-share lane
                                     │
                                     └─ Sharing Engine (engine.ts, unchanged)
                                            │ resolvePrivateShareAccount(tenant)   ← THE ONLY NEW DECISION
                                            │   customer_drive row (status=active) ─┐
                                            │   else central account ───────────────┤
                                            │   else attachment ────────────────────┤
                                            │   else honest refusal                 │
                                            ▼                                       │
                                   PrivateSharePort (gdrive adapter)  ←─ credential resolver
                                                                          (swenlly_secrets pool,
                                                                           unwrap → access token,
                                                                           in-memory only)
```

**The one-sentence invariant.** *A customer's Drive is a different row in `storage_accounts`, a
different credential behind the same port, and nothing else in the system changes* — because
ADV4 already made the account an argument rather than a global. Everything below is the cost of
holding somebody else's credential honestly.

---

## 1. The OAuth flow

### 1.1 Client registration and the consent-screen prerequisites (go-live checklist)

One Google Cloud project, **one OAuth client of type "Web application"**, shared by every
customer. This is the first time this product has external OAuth users, and that changes the
publishing rules:

| # | Item | Why it blocks go-live | Owner |
|---|---|---|---|
| **G1** | Publishing status = **In production** (not *Testing*) | A *Testing* app caps at 100 test users **and expires refresh tokens after 7 days** — a weekly, platform-wide, silent disconnection of every customer. The advisor flagged the 7-day rule as **UNVERIFIED** for non-sensitive-only scopes (`12-advisor-memo.md §2`); we do not get to find out in production. | founder |
| **G2** | Brand verification complete: app name, 120×120 logo, support email, developer contact | Google shows an "unverified app" interstitial otherwise. For an audience that is cautious about the internet by construction, an interstitial warning is a conversion-killer and a support call. **Lead time is days to weeks — start it now.** | founder |
| **G3** | Privacy policy URL + Terms URL, both live and reachable, on a **verified authorized domain** (`swenlly.com`, verified in Search Console) | A Google requirement for the consent screen, *and* an Israeli-privacy-law duty (`12-advisor-memo.md §4`). The policy must disclose that we hold a token to the customer's Drive and what we do with it (Google's Limited Use terms). | founder + counsel |
| **G4** | Authorized redirect URI registered **exactly** as `${APP_BASE_URL}/api/integrations/drive/callback` for prod, plus the loopback form for dev (§1.5) | Google matches the redirect URI byte-for-byte. A mismatch fails the flow loudly at Google, which is the correct direction — but it must be right before the first customer sees it. | platform-engineer |
| **G5** | A screenshot of the live consent screen showing the granted scope list, filed in `docs/` | Advisor §2's evidence requirement, extended: this is now what proves to a future reviewer that we never asked for more than `drive.file`. | founder |
| **G6** | The three UNVERIFIED citations of advisor §2 on file, **plus** a citation that `openid`/`userinfo.email` are non-sensitive (§1.4) | We are about to depend on the non-sensitive classification for *external* users, which is a stronger claim than the first-party one the build has been living on. | founder |

These are recorded in `docs/30-runbook.md §2` as a new "Drive connect go-live" block and gated in
config: **the connect routes refuse to serve while `GOOGLE_CONNECT_ENABLED=false`, which is the
default** (§7 control 11). A checklist that is only prose is a checklist somebody skips.

### 1.2 The three routes and one status route

All four are ordinary `DASHBOARD_ROUTES` entries and therefore appear in `routes.manifest.ts`,
which means the AC-D2 cross-tenant sweep and `test/arch/routes.test.ts` cover them automatically.
That is not a convenience — it is the reason a new endpoint cannot escape the isolation gate.

| Route | Auth | Notes |
|---|---|---|
| `POST /api/integrations/drive/connect` | session | Returns `{ authorizeUrl, expiresAt }`. **POST, so the kernel's CSRF header check applies** — a cross-site page cannot start a connect flow. The page then does `location.assign(authorizeUrl)`. |
| `GET /api/integrations/drive/callback` | session | Google's redirect target. A top-level cross-site GET navigation, so `SameSite=Lax` sends the session cookie and `checkCsrf` correctly skips it (no GET in this API changes state — **this one does, so the `state` parameter carries the whole CSRF burden**; see §1.3). Replies `303` with a `Location` of a **fixed internal path** (§7 control 2). |
| `POST /api/integrations/drive/disconnect` | session | CSRF-protected. Resolves the account **from the session's tenant**, never from a body parameter. |
| `GET /api/integrations/drive` | session | Status for the settings screen: `connected` / `account_email` / `status` / `connected_at` / `last_error_code` / `files_still_central` count. Never returns a token, a Drive object id, or a `credential_ref`. |

The callback handler sets `ctx.reply.code(303).header('location', …)` and returns a body; the
kernel's `reply.send(result)` is harmless behind a 303 + `Location`. No kernel change is needed.

### 1.3 `state`: single-use, session-bound, tenant-bound

New table `oauth_authorizations` (TENANT class — RLS enabled **and forced**, `tenant_isolation`
policy, `swenlly_app` only, no `swenlly_system` grant at all):

```
id                uuid pk
tenant_id         uuid  not null  references tenants(id) on delete cascade
user_id           uuid  not null  references users(id)
provider          text  not null  check (provider = 'google')
state_hash        char(64) not null unique check (state_hash ~ '^[0-9a-f]{64}$')
session_key       char(64) not null          -- sha256 of the session id that started the flow
created_at        timestamptz not null default now()
expires_at        timestamptz not null       -- created_at + OAUTH_STATE_TTL_SECONDS (default 600)
consumed_at       timestamptz
outcome           text                        -- 'connected' | 'denied' | 'scope_refused' | 'error'
```

- The **raw `state`** is 256 bits of `randomBytes`, base64url. It goes into the authorize URL and
  nowhere else; only `sha256(state)` is stored. Same reasoning as `sessions` (`lib/secrets.ts`
  rule 2): a database read must not be able to mint a callback.
- **`session_key`** is `sha256(cookie)` of the session that called `/connect`. On callback we
  recompute it from the presented cookie and require equality. A `state` stolen from a URL (a
  referrer leak, a shoulder-surf, a shared screen) is worthless in another browser.
- **Tenant binding is free**: the lookup runs inside `withTenant()`, so another tenant's session
  cannot even *see* the row — the callback returns "no such flow", not "forbidden" (§7 control 4).
- **Single use** is a rowcount, not a read-then-write:
  `UPDATE oauth_authorizations SET consumed_at=$now, outcome=$o WHERE id=$1 AND consumed_at IS NULL`
  — `rowCount === 1` or the callback is refused as a replay (§7 control 5). `$now` comes from the
  injected `Clock`, and `expires_at` is written from the same clock. **One clock** (`CLAUDE.md §3`):
  no `now()` in these statements.
- Rows are purged by a new sweep in the existing retention family, with the `p_now timestamptz
  DEFAULT now()` signature migration 0140 standardised — **and it is scheduled with the other
  purges in `jobs/worker.ts`**, because lesson RT4-07 is exactly "a sweep nobody schedules".

### 1.4 Scope: `drive.file`, and why never more

```
https://www.googleapis.com/auth/drive.file      ← the only Drive scope, ever
openid                                          ← account identity (see below)
https://www.googleapis.com/auth/userinfo.email  ← the address shown in Settings
```

- **`drive.file` is non-sensitive**: no OAuth verification beyond brand verification, **no CASA**
  (`12-advisor-memo.md §2`; `docs/lessons.md` 2026-09-07 advisor row). It is sufficient because
  the platform *creates* every object it later copies and shares.
- **`drive` and `drive.readonly` are forbidden, in code review and in config.** Either one drags
  the whole OAuth client into restricted-scope verification + an annual CASA assessment
  ($500–$75,000+, 6–12-week first cycle, `research/03 §1`) — and, for a customer-connected tier,
  it would also mean holding read access to a customer's entire Drive. That is the
  full-inbox blast radius of `research/03 §1` in a different costume. **The scope string is a
  frozen constant (`DRIVE_SCOPE` in `adapters/gdrive/privateShare.ts`), and a unit test asserts
  the authorize URL's `scope` parameter equals the exact expected set** — a careless scope string
  in a config file is all it would take.
- **`openid` + `userinfo.email`** buy two things worth having: the settings screen can honestly
  say *which* account is connected (a customer with three Google identities will connect the
  wrong one at some point), and `id_token.sub` is a **stable account identity** that survives an
  email change, which is what `storage_accounts.external_account_id` stores. Both are documented
  as non-sensitive — **UNVERIFIED-PENDING-CITATION (G6)**. If the citation does not hold, the
  fallback is to drop both, show "מחובר" with no address, and set `external_account_id` to NULL;
  nothing else in this design depends on them.
- **Design rule that survives from the central account (`12-advisor-memo.md §2`)**: every file
  enters the customer's Drive *through the API*. `drive.file` cannot see a file a human dragged
  into the Drive web UI. This is a silent-failure trap and belongs in the runbook.

### 1.5 The authorize URL, PKCE, and the redirect URI

```
https://accounts.google.com/o/oauth2/v2/auth
  ?client_id=<GOOGLE_OAUTH_CLIENT_ID>
  &redirect_uri=<exact registered value>
  &response_type=code
  &scope=<the three scopes above, space-separated>
  &access_type=offline          ← without this there is no refresh token and the tier cannot work
  &prompt=consent               ← forces a refresh token even on RE-consent (Google issues one
  &state=<raw state>               only on first authorization otherwise) — a reconnect must not
  &code_challenge=<S256>           silently produce a connection with no refresh token
  &code_challenge_method=S256
```

**PKCE.** A confidential web client does not strictly need PKCE, but it costs nothing and it
closes authorization-code injection independently of the client secret. The **code verifier is
derived, never stored**:

```
code_verifier  = base64url( HMAC-SHA256(SESSION_SECRET, 'pkce:v1:' + state) )   // 43 chars
code_challenge = base64url( SHA256(code_verifier) )
```

This mirrors `cookies.ts`'s `csrfTokenFor` (a derived token with a domain-separation prefix) and
means there is no second secret in the database with a 10-minute life. A deployment that prefers
an independent key may set `OAUTH_PKCE_SECRET`; the derivation is otherwise identical.

**Redirect URI, per environment.** The value is computed once, in `config.ts`, and is not
assembled at the call site:

| Env | `redirect_uri` | Rule |
|---|---|---|
| production / staging | `${APP_BASE_URL}/api/integrations/drive/callback` | `APP_BASE_URL` **must be `https://`** — the config schema refuses to boot a production process with `GOOGLE_CONNECT_ENABLED=true` and a non-https base URL. |
| development | `http://127.0.0.1:<PORT>/api/integrations/drive/callback` | Google permits loopback (and only loopback) over plain http. **Use the literal `127.0.0.1`, not `localhost`** — Google's own guidance treats them differently and `localhost` resolution varies by machine. |
| test | never used against Google; the fake server (§6) is pointed at whatever the app computed, and asserts the two match | A test that hard-codes the redirect URI proves nothing about the code that builds it. |

There is **no `returnTo` parameter anywhere in this flow** (§7 control 2).

### 1.6 Denial, partial grant, and every other unhappy ending

| What Google sends | What we do | What the owner sees |
|---|---|---|
| `error=access_denied` | Consume the state with `outcome='denied'`. No row, no token, no secret. Audit `integration.connect_denied`. | "לא אישרתם את החיבור. אפשר לנסות שוב." Settings unchanged. |
| `error=<anything else>` | Consume with `outcome='error'`, audit with the **error code only** — never the raw query string, which is attacker-influenced text. | A generic "החיבור נכשל" + a retry. |
| Token response **missing `refresh_token`** | **Refuse the connection.** Revoke the access token we just received, store nothing. This is the `prompt=consent` failure mode and a connection without a refresh token is a connection that dies in an hour. | "לא הצלחנו לקבל הרשאה קבועה. נסו שוב ואשרו את כל ההרשאות." |
| Granted `scope` **does not contain `drive.file`** (granular consent: the user unticked it) | **Refuse the connection**, revoke, store nothing, audit `integration.connect_scope_refused` with the granted scope list. | "צריך את ההרשאה ליצירת קבצים בדרייב כדי להפעיל את התכונה." |
| Granted scope contains **more** than we asked for | Accept the Drive part, **record the full granted list** in `granted_scopes`, and raise an operator anomaly. It should be impossible; if it happens, our understanding of the consent screen is wrong and we want to know before a reviewer tells us. | Nothing. |
| `state` unknown / expired / already consumed / wrong session | Refuse. Audit + anomaly (§7 controls 1, 5). | "פג תוקף הבקשה. התחילו מחדש." |
| A customer connects an account already connected to **another tenant** | Refuse (partial unique index, §3.1). Two tenants sharing one Drive would share a share-velocity budget invisibly and mingle two customers' files. | "החשבון הזה כבר מחובר לחשבון סוונלי אחר." Support-assisted override exists. |
| A customer connects a **different** Google account over an existing one | Allowed, and treated as *disconnect-then-connect*: the old account is retired and its token revoked and destroyed by the same path as §2.5, then the new one is stored. Existing Drive shares from the old account keep working (A5). | An explicit confirmation step before the flow starts. |

Nothing in this table ends in a stored credential we cannot use, and nothing ends in silence.

---

## 2. Token custody

> `research/03 §1`: the token store "must be treated like a payments vault". `10-architecture.md
> §7.3` promised exactly this table when the own-account tier arrived. This is that table.

### 2.1 Where the credential lives — and what it is not

**Only the refresh token is persisted.** Access tokens are minted on demand from the refresh
token and held **in process memory only**, with an expiry, exactly as the existing gdrive adapter
already does for the central account. They are never written to Postgres, never logged, never
carried across a process boundary. This is a deliberate reduction of the crown-jewel surface: a
database dump contains one long-lived secret per customer, sealed, and nothing else.

**`storage_accounts` — the account, and no secret material** (additive migration; existing
columns unchanged):

```sql
ALTER TYPE storage_account_kind   ADD VALUE 'customer_drive';   -- migration 0210
ALTER TYPE storage_account_status ADD VALUE 'revoked';          -- migration 0210

-- migration 0211 (a SEPARATE file: PostgreSQL refuses to USE a new enum label in the
-- transaction that added it, and scripts/migrate.ts runs each file in its own transaction)
ALTER TABLE storage_accounts
  ADD COLUMN tenant_id           uuid REFERENCES tenants (id) ON DELETE RESTRICT,
  ADD COLUMN external_account_id text,        -- Google `sub`: stable across an email change
  ADD COLUMN account_email       citext,      -- display only; never an authorization input
  ADD COLUMN granted_scopes      text[],
  ADD COLUMN connected_at        timestamptz,
  ADD COLUMN connected_by        uuid REFERENCES users (id),
  ADD COLUMN disconnected_at     timestamptz,
  ADD COLUMN last_verified_at    timestamptz, -- last SUCCESSFUL provider round-trip
  ADD COLUMN last_error_code     text,        -- a typed code from lib/errors.ts, never a body
  ADD COLUMN last_error_at       timestamptz,
  ADD CONSTRAINT storage_accounts_customer_has_tenant
    CHECK (kind <> 'customer_drive' OR tenant_id IS NOT NULL),
  ADD CONSTRAINT storage_accounts_tenant_only_customer
    CHECK (tenant_id IS NULL OR kind = 'customer_drive'),
  ADD CONSTRAINT storage_accounts_tenant_id_unique UNIQUE (id, tenant_id);  -- for the composite FK

CREATE UNIQUE INDEX storage_accounts_one_live_customer_drive
  ON storage_accounts (tenant_id) WHERE kind='customer_drive' AND status IN ('active','degraded');
CREATE UNIQUE INDEX storage_accounts_one_tenant_per_google_account
  ON storage_accounts (provider, external_account_id)
  WHERE kind='customer_drive' AND external_account_id IS NOT NULL AND status IN ('active','degraded');
```

`credential_ref` (`NOT NULL`, and already `UNIQUE (provider, credential_ref)`) keeps its meaning —
*the name of the credential, never the credential* — and for a customer account it is the
sentinel `db:storage_account_secrets/<account id>`. The row's uuid is generated client-side at
INSERT so the sentinel is unique per account and the existing unique index needs no change.

**`storage_account_secrets` — the vault, 1:1 with the account:**

```sql
CREATE TABLE storage_account_secrets (
  storage_account_id uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL,
  purpose            text NOT NULL DEFAULT 'google_refresh_token'
                       CHECK (purpose = 'google_refresh_token'),
  kek_id             text  NOT NULL,   -- which key-encryption key sealed the DEK ('local:v1', 'awskms:arn:…')
  wrapped_dek        bytea NOT NULL,   -- the data key, sealed by the KEK
  dek_wrap_nonce     bytea,            -- the local wrapper's GCM nonce; NULL for a KMS that carries its own
  ciphertext         bytea NOT NULL,   -- AES-256-GCM(DEK, refresh_token, aad)
  nonce              bytea NOT NULL,   -- 12 bytes, fresh on every write
  aad                text  NOT NULL,   -- see §2.2
  version            integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  rotated_at         timestamptz,
  FOREIGN KEY (storage_account_id, tenant_id)
    REFERENCES storage_accounts (id, tenant_id) ON DELETE CASCADE
);
```

The composite FK is the `14-data-model.md` rule about foreign keys bypassing row security,
applied here: a single-column FK can resolve against a row RLS hides.

### 2.2 Envelope encryption and the KMS seam

A new port, sixth in `ports/` and the first that is not a provider of product function:

```ts
// ports/kms.ts
export type SealedDek = { kekId: string; wrapped: Buffer; nonce: Buffer | null };
export interface KeyManagementPort {
  readonly provider: 'local' | 'awskms' | 'gcpkms';
  /** `context` is authenticated: AWS/GCP pass it as EncryptionContext, the local wrapper as GCM AAD. */
  wrapDek(dek: Buffer, context: Record<string, string>): Promise<SealedDek>;
  unwrapDek(sealed: SealedDek, context: Record<string, string>): Promise<Buffer>;
}
```

- **Now: `adapters/kms-local/keyWrap.ts`.** KEK = `TOKEN_KEK`, 32 bytes base64, injected by the
  host's secret manager. `wrapDek` = AES-256-GCM with a fresh nonce and the context as AAD.
  `kekId = 'local:' + <key version label>`.
- **Later: a cloud KMS adapter**, one file, no schema change — `kek_id` is stored per row, so a
  migration to KMS is a background re-wrap job over rows, not a downtime event, and a read
  accepts any `kek_id` the composed port understands.
- **`lib/envelope.ts`** does the two-layer work and is the only module that ever holds plaintext:
  `sealSecret(kms, ctx, plaintext)` generates a fresh 256-bit DEK, encrypts with AES-256-GCM, and
  wraps the DEK; `openSecret(kms, row)` reverses it. **The AAD/context is
  `swenlly:v1:<tenant_id>:<storage_account_id>:google_refresh_token`** — so a ciphertext row
  lifted onto a different account or a different tenant fails to decrypt *cryptographically*,
  not because a WHERE clause remembered to check. That is the same instinct as the composite FK.
- Config interlocks, in the existing `config.ts` style (the process refuses to start, it does not
  warn): `PROVIDER_KMS=local|awskms` (default `local`); if `GOOGLE_CONNECT_ENABLED=true` then
  `TOKEN_KEK` must be present and decode to exactly 32 bytes; `NODE_ENV=production` with
  `PROVIDER_KMS=local` emits a loud boot warning through the existing `productionWarnings` path
  (local key-wrapping is legitimate for a single-host MVP, and silently legitimate is what we are
  avoiding).

### 2.3 Who may read it: a fourth database role

`swenlly_app` must not read tokens (a new reporting route would dump them), and **`swenlly_system`
must not read tokens** (it is the pre-authentication ingest path — the one place in this system
where untrusted input is first handled). Therefore:

- **New role `swenlly_secrets`** — `NOSUPERUSER`, `NOBYPASSRLS`, no `CREATEDB`, `statement_timeout
  30s`, in `db/roles/roles.sql` alongside the other three. **This amends `10-architecture.md §5`
  from three roles to four**, and the amendment is the point: the token vault gets its own
  credential, so the blast radius of a bug on the tenant path or the ingest path does not include
  it.
- **New pool + accessor `withSecrets(fn)`** in `db/pool.ts`, fed by `DATABASE_SECRETS_URL`. It is
  not a transaction-scoped tenant context — it is a plain read/write on a global table — and it
  is exported alongside `withTenant`/`withSystem`. The pools themselves stay unexported.
- **Grants:** `SELECT, INSERT, UPDATE, DELETE ON storage_account_secrets TO swenlly_secrets`, plus
  `SELECT (id, tenant_id, provider, kind, status, root_folder_id, external_account_id) ON
  storage_accounts`. **Nothing to `swenlly_app`. Nothing to `swenlly_system`. Nothing to PUBLIC.**
- `storage_account_secrets` carries `tenant_id`, so `test/arch/rls.test.ts` will demand RLS
  enabled + forced and a `tenant_isolation` policy bound to `swenlly_app`. **Build exactly that**
  — a policy behind a role that holds no grant is not decorative, it is the second lock that holds
  if someone later adds the grant. `swenlly_secrets` gets its own permissive policy
  `secret_access USING (true) WITH CHECK (true)`, mirroring the `system_access` DUAL pattern.
- The same test asserts `swenlly_system` holds **no** privilege on a tenant-scoped table that is
  not declared dual-scope — so the "system must not read tokens" requirement is enforced by a
  gate that already exists, for free, the moment the table carries `tenant_id`.

**Two test edits the build must make deliberately** (not quietly): `test/arch/rls.test.ts`'s role
assertion becomes four roles by name, each `NOSUPERUSER`/`NOBYPASSRLS`; and its `>= 14`
tenant-table floor rises. Both are named in §9 phase D0 so they are reviewed, not absorbed.

### 2.4 It is never in a log, an error, an audit row or an API response

Four mechanisms, because a rule is not a mechanism:

1. **Unreachable by type.** The plaintext exists only as a local inside
   `domain/integrations/driveCredentials.ts`. The resolver's exported return type is
   `{ accessToken: string; expiresAt: Date; storageAccountId: string }` — `refreshToken` appears
   on no exported type anywhere in the codebase. A caller cannot log what it cannot name.
2. **No secret in an error.** The token/authorization-code exchange lives in
   `adapters/gdrive/oauthClient.ts` and its failure paths carry **status codes and Google's
   `error` field only**, never the request body (which contains the code, the verifier and the
   refresh token) and never a response body verbatim. This mirrors the existing adapter's
   discipline and extends it to the one request that carries a secret in its *body*.
3. **A falsifiable gate.** `test/acceptance/DR-SEC.no-token-in-output.test.ts` drives the whole
   flow — connect, deliver, refresh, revoke — against the fake Google server (§6) with a
   **known sentinel refresh-token value**, capturing every logger line, every `audit_log.detail`,
   every `anomalies.detail` and every HTTP response body, and asserts the sentinel appears
   **zero** times. Per `CLAUDE.md §3` ("a gate that has never been observed to fail has not been
   tested"), the same test file contains a deliberately-failing variant that logs the token once
   and asserts the gate catches it.
4. **Audit records the decision, not the credential.** New audit actions (`integration.connected`,
   `integration.connect_denied`, `integration.connect_scope_refused`, `integration.disconnected`,
   `integration.token_rotated`, `integration.revoked_by_provider`, `integration.drive_degraded`)
   carry `storageAccountId`, `accountEmail`, `granted_scopes`, `outcome` — and nothing else.

### 2.5 Rotation on refresh, and the revoke path

**Rotation.** Every token mint goes through the resolver. If the token response carries a
`refresh_token`, it is sealed and written with an **optimistic version guard**:

```sql
UPDATE storage_account_secrets
   SET ciphertext=$…, nonce=$…, wrapped_dek=$…, dek_wrap_nonce=$…, kek_id=$…,
       version = version + 1, rotated_at = $clockNow
 WHERE storage_account_id = $1 AND version = $2;     -- $2 = the version we read
```

`rowCount === 0` means another worker rotated first; we discard ours and re-read. Without the
guard, two concurrent refreshes can write the *older* token last and brick the connection — and
that failure looks exactly like a customer revoking access, which is the worst possible
misdiagnosis. Audit `integration.token_rotated` with the new `version`, never the token.

**Revoke — customer-initiated (`POST …/disconnect`).** Ordered deliberately:

1. In one tenant transaction: `storage_accounts.status='retired'`, `disconnected_at=$clockNow`,
   audit `integration.disconnected`. **From this instant nothing selects the account** (§3.1), so
   the customer's "disconnect" is true immediately, before any network call.
2. Enqueue job `revoke_storage_credential`. It unwraps the refresh token (via `withSecrets`),
   POSTs `https://oauth2.googleapis.com/revoke?token=<refresh_token>`, and treats **200** *and*
   **400 `invalid_token`** (already dead) as success.
3. On success → `DELETE FROM storage_account_secrets WHERE storage_account_id=$1`.
4. On failure → retry on the job's normal backoff. **After the retry budget is exhausted, delete
   the secret locally anyway and raise the operator alert `integration.revoke_failed`.** This is a
   stated tradeoff: *local destruction is guaranteed; remote revocation is best-effort and
   alerted.* Keeping a crown-jewel credential we were told to destroy, because Google was down,
   is the worse failure — and the runbook gets a manual step ("ask the customer to remove
   Swenlly at myaccount.google.com/permissions").
5. **Existing Drive shares are not revoked** (A5). The UI says so plainly: the files already
   delivered keep working, and they stay in the customer's Drive — we do not delete them, and
   with `drive.file` we could only ever delete what we created anyway.

**Revoke — Google-initiated (detected).** The detection rule is precise, because a coarse one
disconnects a customer on a network blip:

| Signal | Verdict | Action |
|---|---|---|
| Token endpoint returns `400 invalid_grant` on a refresh | **Definitive.** This is Google's signal for revoked / expired / password-changed / account-deleted. | `status='revoked'`, destroy the secret, audit `integration.revoked_by_provider`, operator alert, owner notice (§3.4). |
| A Drive API call returns 401/403 that is not a rate-limit class | **Not definitive** (could be a transient auth blip or a single-object permission issue). | `status='degraded'`, `last_error_code`/`last_error_at`. The next refresh decides. A degraded account still delivers if the token mints. |
| `storageQuotaExceeded` on upload | Not an auth problem at all. | `status='degraded'`, a *specific* owner notice ("הדרייב שלכם מלא"), and the §3.4 fallback carries the file. |

This requires one addition to the closed error vocabulary of `10-architecture.md §3.2`:
**`CredentialRevokedError`**, raised by the OAuth client for `invalid_grant` and by nothing else.
An `AuthError` must never be silently upgraded to a revocation.

---

## 3. Lane resolution

### 3.1 One function decides which account, and it is the only new decision

The tenant setting is a column, not a `settings` jsonb key — it is a policy switch read on every
delivery, exactly like the lane kill switches, and `domain/tenant/settings.ts` is explicitly the
home of *free-form owner copy*, not of policy:

```sql
CREATE TYPE file_storage_mode AS ENUM ('central', 'customer_drive');
ALTER TABLE tenants ADD COLUMN file_storage file_storage_mode NOT NULL DEFAULT 'central';
```

Default `central` keeps zero-setup onboarding (FD-1). `laneSettingsFor()` grows one field,
`fileStorage`, resolved from the tenant row at the top of the flow like every other override.

```ts
// domain/delivery/storageAccount.ts — the whole feature's decision, in one readable place,
// deliberately shaped like lanes.ts's `chooseFor`.
export type AccountChoice = {
  account: StorageAccountRow;
  kind: 'customer_drive' | 'central';
  degradedFrom?: 'customer_drive';
  reason: 'tenant_preference' | 'customer_unavailable' | 'default';
};

export async function resolvePrivateShareAccount(
  tx: Tx, tenantId: string, settings: TenantLaneSettings,
): Promise<AccountChoice | null> {
  if (settings.fileStorage === 'customer_drive') {
    const own = await findCustomerDriveAccount(tx, tenantId);   // status='active' only
    if (own) return { account: own, kind: 'customer_drive', reason: 'tenant_preference' };
    const central = await findCentralPrivateShareAccount(tx);
    return central
      ? { account: central, kind: 'central', degradedFrom: 'customer_drive', reason: 'customer_unavailable' }
      : null;
  }
  const central = await findCentralPrivateShareAccount(tx);
  return central ? { account: central, kind: 'central', reason: 'default' } : null;
}
```

> **A wiring trap the build must close, with a test.** `findActiveStorageAccount(tx, 'gdrive',
> 'private_share')` currently has **no tenant predicate**. The moment `storage_accounts` carries
> `tenant_id`, that query can return the *caller's own customer account* to a code path that
> believes it asked for the central one. `findCentralPrivateShareAccount` must be
> `… AND tenant_id IS NULL`, and a test must seed a tenant with a connected Drive, set
> `file_storage='central'`, and assert the delivery lands in the **central** account.
> `CLAUDE.md §3`: trace the value from where it is produced to where the decision reads it.

Call sites: `domain/sharing/engine.ts`'s `rotate()` (the only place that provisions), and
`domain/delivery/canary.ts` (which must keep asking for the central account explicitly, §5.3).

### 3.2 `file_copies` / `share_map` and rotation, per account

Nothing in the Sharing Engine's algorithm changes, and that is the ADV4 dividend being collected:
`file_copies` already carries `storage_account_id`, `file_copies_external` is already unique per
`(storage_account_id, external_id)`, and `addViewer` already reacts to the provider's error class
rather than a count we tallied. **One rule is added, and it is load-bearing:**

> **A rotation whose target account differs from the current copy's account re-uploads from the
> blob store; it never calls `files.copy`.** A cross-account copy is impossible — the customer's
> `drive.file` grant cannot see an object the platform account created, and vice versa. In
> `copyOrReupload`, the account-mismatch branch precedes the try/catch:
> `if (target.account.id !== from.storageAccountId) return uploadFromBlob(...)`.

This is the mechanism that makes the tier work at all, and it is only possible because
`ports/blob-store` keeps our own canonical bytes (`10-architecture.md §3.1`). Google is a
delivery channel, not the system of record — stated as a hedge months ago, cashed in here.

**The cap is now per customer.** The per-file share ceiling was always a per-object,
velocity-based anti-abuse trigger; what changes is *whose* account absorbs it. Consequences:

- **Rotation is unchanged** (reactive, per `ExternalRef`) — a customer's cap and the platform's
  are the same code path.
- **Pacing is per copy** (`countRecentShares(copyId)`) and therefore already per account. A
  customer's burst no longer spends the platform's velocity budget — which is the single biggest
  operational argument for this tier and worth saying to the founder.
- **Fair-use accounting becomes per-row and must be read per-row**: `storage_accounts.used_bytes`,
  the daily `permissions.create` count and the rotation count are already keyed by account id;
  the dashboard/runbook views must group by `storage_account_id`, not sum across the table, or a
  busy customer will look like a platform-wide problem (or hide one).
- **`SHARE_SOFT_THRESHOLD` and `SHARE_PACE_PER_MINUTE`** stay global config with the existing
  per-tenant overrides. No new knob. A customer on their own Drive may want a *higher* pace; that
  is the existing `tenants.share_pace_per_minute` override, support-assisted.

### 3.3 What the two-button block and the file-request handler need to know

**The two-button block: nothing.** `domain/files/buttons.ts` asks a lane for a result and receives
a URL and a human label; rule 4 of that file ("no string 'Zoho', 'Drive' or 'public link' anywhere
in this file, and there cannot be") holds unchanged. The private-share line's `href` is still not
printed to the recipient (UX §4.5) — the recipient follows the link inside Google's own
notification mail, which now comes from the customer's account. That is the customer-visible
*point* of the tier, and it happens with no change to the block.

**The file-request handler (`domain/files/deliver.ts`) needs three things:**

1. `laneSettingsFor()` must carry `fileStorage` (§3.1).
2. The audit `detail` on `file_share.granted` gains `storageAccountId` and
   `storageKind: 'customer_drive' | 'central'`, plus `degradedFrom` when §3.4 fired. AC-F7's
   question — "who received this file, and on what basis" — grows a fourth column: *from which
   store*. **`v_file_recipients` and the dashboard show the kind, never the raw Drive id**
   (ADV4's naming rule; and a Drive id is a capability-shaped string).
3. The `preferLane` re-delivery path ("שוב", UX §4.4) is unchanged — it reorders lanes, not
   accounts.

### 3.4 The fallback rule when the customer's token is dead

**Ordered, total, and never silent.** The canonical bytes are in the blob store, which is the
whole reason §3.1 of the architecture exists — so the first fallback is a *real* delivery, not a
degradation to an apology:

1. **Customer account `active`** → deliver from it.
2. **Customer account absent / `revoked` / `retired` / `degraded`** → **the central private-share
   lane**, which creates a fresh copy from our own bytes. Requires the private-share lane enabled
   globally and per tenant, and a central account row (there is one).
3. **No central private-share available** (lane killed, or no central account) → **the attachment
   lane**, if `file.sizeBytes <= effectiveAttachmentLimit(...)`. This is the existing degradation
   order in `chooseFor`, reached through the existing code.
4. **Nothing can carry it** → the existing honest refusal: `file_requests.state='denied'`,
   `denial_reason='lane_unavailable'`, and the `file_request_rejected` mail to a verified sender.
   **Never a raw provider error, never a silent drop** (AC-F5's promise, unchanged).

Every step 2/3 delivery additionally does three things:

- **Audit**: `file_share.granted` with `detail.degradedFrom='customer_drive'` and the reason code.
- **Operator alert**: new `AlertClass` `integration.drive_unavailable`, raised through the
  existing `raiseOperatorAlert` chokepoint so the one-alert-per-(class, tenant, window) dedupe is
  inherited rather than reimplemented.
- **Owner-visible notice**, on two channels because founder question F5 says the owner may not be
  able to open the dashboard at all:
  - a persistent banner on Home and Settings, driven by the account row's `status` /
    `last_error_code` (not by a separate notification table — one source of truth);
  - **a line in the daily digest (D9)** plus a one-per-tenant-per-day mail on the first
    occurrence: *"החיבור לגוגל דרייב שלכם נותק. הקבצים ממשיכים להישלח מהחשבון של סוונלי — כדי
    לחבר מחדש, היכנסו להגדרות."* The digest is already the F5 hedge; this reuses it rather than
    inventing a channel.

**Recovery is a reconnect, not a repair.** There is no "retry the dead token" path; a revoked
refresh token never comes back. The banner's only action is "חברו מחדש", which is §1 from the top.

---

## 4. Files already delivered, and files uploaded before connecting

**Existing Drive shares are never revoked — not on connect, not on disconnect, not on
re-connect to a different account.** This is decision **A5** (`retire = no new shares on that
copy; existing viewers keep working`) applied to a new event. Revoking would strip access from
every recipient who already received a file and contradict AC-F5's promise that a requester
always receives a working share. The copies we created in a disconnected customer's Drive stay
in their Drive; we do not delete them (and with `drive.file` we could delete only what we
created, which is exactly those objects — the capability exists and we decline to use it).

**Files uploaded before connecting are NOT re-homed. Recommendation: new copies only.** Three
reasons, in order of weight:

1. **It would spend the customer's quota and velocity on files nobody may ever request again.**
   Re-uploading a library right after a connect is precisely the burst the Sharing Engine exists
   to avoid, aimed at a brand-new account with no reputation — the worst possible moment.
2. **There is no user-visible benefit.** Existing shares keep working either way (A5), and a file
   nobody requests again is delivered from nowhere at all.
3. **The migration happens for free where it matters.** A file moves to the customer's Drive the
   next time it needs a *new copy* anyway — its first delivery after the connect (no active copy),
   or its next quota rotation. Over any realistic period, the active library converges to the
   customer's Drive with zero bulk operations. The mechanism is §3.2's account-mismatch rule.

An **already-active copy is not force-rotated** either: a file with a live central copy and 12
working viewers keeps that copy until it needs a new one. The honest cost of this choice is that
"my files come from my Drive" is true for *new* copies and becomes true for the rest over time —
so the settings screen must say exactly that, with the count (`GET /api/integrations/drive`
returns `files_still_central`), rather than implying an instant migration. An explicit,
support-assisted "move my existing files now" operation is a **named, deferred follow-up**: it is
a paced background job over `file_copies`, not a new mechanism, and it should not be built before
a customer asks for it.

---

## 5. Multi-tenancy, RLS, and diagnostics

### 5.1 The new tables and columns under RLS

| Table | Class | Policy | `swenlly_app` | `swenlly_system` | `swenlly_secrets` |
|---|---|---|---|---|---|
| `oauth_authorizations` | TENANT | `tenant_isolation` (USING + WITH CHECK on `app_current_tenant()`) | SELECT, INSERT, UPDATE | **none** | none |
| `storage_account_secrets` | TENANT | `tenant_isolation` (second lock, no grant behind it) + `secret_access` for `swenlly_secrets` | **none** | **none** | SELECT, INSERT, UPDATE, DELETE |
| `storage_accounts` (now carries `tenant_id`) | DUAL | `tenant_isolation` USING `(tenant_id IS NULL OR tenant_id = app_current_tenant())`, WITH CHECK `(tenant_id = app_current_tenant())`; `system_access` USING/WITH CHECK `(tenant_id IS NULL)` | SELECT; INSERT; UPDATE **column-level** | SELECT/INSERT/UPDATE **on platform rows only** | SELECT (identity columns) |

Three things that are doing real work here:

- **`tenant_isolation`'s USING has the `tenant_id IS NULL` arm** so every tenant can still read
  the shared central accounts, while its **WITH CHECK does not** — a tenant can create only its
  own `customer_drive` row and can never mint a platform-wide account. The clause still mentions
  `app_current_tenant()`, so `test/arch/rls.test.ts`'s policy assertions pass unchanged.
- **`system_access` is scoped to `tenant_id IS NULL`**, not `USING (true)`. The pre-authentication
  ingest path and the provisioning CLI keep exactly the access they have today (platform
  accounts) and gain **no** visibility into which customer connected which Google address —
  `account_email` is personal data and the flood-exposed path has no business reading it.
- **`swenlly_app`'s UPDATE on `storage_accounts` is column-level**, in the style of the existing
  `GRANT SELECT (id, display_name, email) ON users`: `status`, `disconnected_at`, `connected_at`,
  `connected_by`, `account_email`, `external_account_id`, `granted_scopes`, `root_folder_id`,
  `last_verified_at`, `last_error_code`, `last_error_at`. Never `kind`, `provider`,
  `credential_ref` or `tenant_id`. A tenant may manage its connection; it may not re-point one.

### 5.2 The cross-tenant tests that must exist

Beyond the automatic AC-D2 sweep (which the routes get by being in the manifest):

1. Tenant A connects; tenant B's session calls all four routes and sees **404/`not connected`**,
   never A's `account_email` or account id.
2. Under `withTenant(B)`, `SELECT * FROM storage_accounts` returns the central rows **and B's own**
   — and zero of A's. Under no tenant at all: zero rows except none.
3. `swenlly_app` and `swenlly_system` both fail with *permission denied* on
   `storage_account_secrets` — asserted directly, not inferred from the policy.
4. A ciphertext row copied from A's account onto B's account **fails to decrypt** (AAD binding,
   §2.2). This is the test that proves the crypto context is real and not decoration.
5. A file delivered from A's customer Drive never exposes its Drive `externalId` in any tenant-B
   response, and never exposes it to A's *recipients* either (it is not printed; UX §4.5).

### 5.3 Canary and diagnostics — yes to a per-customer check, no to a per-customer round trip

**Recommendation: a daily, token-only liveness check per connected customer account; the full
create → share → read-back → delete round trip stays central-only.**

- The full canary **writes a real file into a real Drive**. Doing that to a customer's personal
  Drive every 15 minutes creates junk in their account, spends their quota and their share
  velocity, and is a product decision we should not make silently on their behalf.
- The token-only check costs one call to Google's token endpoint, no Drive write, no quota, no
  velocity — and it detects the failure that actually matters (a revoked or expired grant) by the
  definitive signal (§2.5's `invalid_grant`), a day before a customer's file request would have
  hit it. Job kind `customer_credential_check`, scheduled by the worker's window-keyed scheduler
  alongside the existing canaries, **with a dead-man's-switch** (the advisor's "the heartbeat not
  running at all" alert class) — a silent scheduler is how this kind of monitoring usually fails.
- A **full per-customer round trip is opt-in and daily** if a customer wants it, and the opt-in
  text must say we will create and delete a small file in their Drive.
- The central canary keeps asking for the central account explicitly (`tenant_id IS NULL`), which
  is the same wiring trap as §3.1 — and it runs on `withSystem`, whose `system_access` policy is
  now scoped to platform rows, so it is *structurally* incapable of canarying a customer account
  by accident. Good.
- **Diagnostics surface** (`GET /api/integrations/drive` + the digest): connection status, the
  last successful round-trip time, the last error *code*, the count of files still on the central
  store, and the count of degraded deliveries in the last 7 days. Everything an owner needs to
  answer "is my Drive actually being used?" without opening a support ticket.

---

## 6. Testing without credentials

### 6.1 `test/helpers/fakeGoogleServer.ts` — an in-process Google that checks our work

Built on the precedent of `test/helpers/fakeS3Server.ts`, and on the same principle
(`10-architecture.md §3.3`): **a fake is an executable model that verifies the request, not a stub
that accepts anything.** A `node:http` server on an ephemeral loopback port, deterministic,
no network, no wall clock.

**Authorization endpoint — `GET /o/oauth2/v2/auth`.** Asserts, and 400s on any violation:
`response_type=code`; `client_id` matches the configured one; `redirect_uri` **equals the
registered string byte-for-byte**; the `scope` set equals the expected set exactly (this is the
test that would catch a widened scope); `access_type=offline`; `prompt=consent`;
`code_challenge_method=S256`; `code_challenge` is 43 base64url characters; `state` present.
Then, per scenario: `302` to `redirect_uri?code=…&state=…&scope=<granted>` · `?error=access_denied`
· a **partial grant** whose `scope` omits `drive.file` · a granted-scope superset.

**Token endpoint — `POST /token`.**
- `grant_type=authorization_code`: verifies client id + secret, `redirect_uri` match, the code is
  known and unused, and — **real PKCE verification** — recomputes `S256(code_verifier)` and
  compares it to the challenge captured at authorize time. A second exchange of the same code
  returns `400 invalid_grant` (§7 control 4/5's server-side half).
- `grant_type=refresh_token`: returns a fresh access token; scenario `rotateRefreshToken` also
  returns a **new** `refresh_token` (drives §2.5's version-guarded rotation); scenario
  `revokedGrant` returns `400 invalid_grant` (drives the revocation-detection rule).
- Scenario `slowToken(ms)` / `tokenOutage(n)` for backoff behaviour.

**Revocation endpoint — `POST /revoke`.** `200` for a token it knows, `400 invalid_token` for one
it does not, and scenario `revokeFails(n)` returning `503` n times, which is how §2.5 step 4's
retry-exhaustion path (local destruction + alert) is proven.

**Drive API surface**, so the **real** `adapters/gdrive/privateShare.ts` is exercised end to end:
`POST /upload/drive/v3/files?uploadType=multipart` (parses the multipart body, asserts the
boundary and the metadata/octet-stream parts are well formed), `POST /drive/v3/files/{id}/copy`,
`POST /drive/v3/files/{id}/permissions` — with scenario **`shareCap(n)`** returning
`403 {"error":{"errors":[{"reason":"sharingRateLimitExceeded"}]}}` after n grants **per file**,
and **`storageQuotaExceeded`** on upload — `DELETE …/permissions/{id}`, `DELETE /drive/v3/files/{id}`.
**`drive.file` semantics are modelled**: any operation on a file id this server did not mint *for
this client* returns `404`. That is what proves the adapter never assumes wider visibility.

**Wiring costs nothing in production code.** `createGDrivePrivateShare` already accepts
`baseUrl`/`uploadUrl`/`tokenUrl` overrides, so the real adapter points at the fake with no change;
the new `oauthClient.ts` takes `authorizeUrl`/`tokenUrl`/`revokeUrl` the same way. **The config
schema must reject all of those overrides when `NODE_ENV=production`** — same rule, same reason,
as `PROVIDER_SCENARIO` (§7 control 11). In tests, nothing drives a browser: the test `fetch`es the
authorize URL with `redirect: 'manual'`, then drives `GET /api/integrations/drive/callback`
through the app's own injection with the session cookie, which is a faithful model of a top-level
navigation carrying a `SameSite=Lax` cookie.

### 6.2 What this proves here, with no Google account

Connect (happy path) · denial · partial grant refused and revoked · a superset grant alarmed ·
state expiry, replay, wrong-session and cross-tenant refusal · PKCE mismatch refused **by the
server** · token sealed, unsealed, and usable · refresh · **rotation with the version guard under
two concurrent workers** · `invalid_grant` → `revoked` + secret destroyed + alert + digest line ·
upload / copy / share **into the customer account** · **cap rotation inside the customer account**
(shareCap) · the account-mismatch re-upload on rotation · the four-step fallback (§3.4) in all four
outcomes · disconnect with revoke success · disconnect with revoke failure and retry exhaustion ·
A5 (an already-granted share still resolves after disconnect) · the no-token-in-output gate,
including its deliberate failure · every RLS assertion of §5.2.

### 6.3 What only a live Google account can prove

Added to `10-architecture.md §3.4`'s live-credential list, and QA may not claim any of them:

1. The consent screen actually renders our brand and **exactly** the three scopes (G5).
2. Publishing-status behaviour: that an "In production" app does **not** expire refresh tokens at
   7 days, and what "Testing" really does with non-sensitive-only scopes (advisor §2, UNVERIFIED).
3. Whether Google's granular consent actually lets a user untick `drive.file` on this screen, and
   the exact response shape when they do.
4. **That `files.copy` of a `drive.file`-created file stays within `drive.file` visibility in a
   *customer's* account.** Advisor §2 marked this UNVERIFIED for the central account; the whole
   auto-duplication mechanic depends on it, and it is now load-bearing in N accounts instead of 1.
5. The real share-velocity threshold, and whether it degrades silently — now per customer and
   plausibly different for a consumer account than for Workspace.
6. **Visitor sharing on the customer's account type** — AC-F4's no-Google-account half, per
   customer (see §8 concern 1).
7. That a full customer Drive returns `storageQuotaExceeded` in the shape we map.
8. That removing Swenlly at `myaccount.google.com/permissions` produces `invalid_grant` on the
   next refresh — the premise of the entire detection rule (§2.5).
9. Whether Google rotates refresh tokens for this client type, and whether the old one dies
   immediately (the version guard is correct either way; the *frequency* is unknown).
10. That `openid`/`userinfo.email` do not change our verification tier (G6).

---

## 7. Security review list — for appsec and the AI red team

Each row names the attack, where the control lives, and the test that proves it. Reviewers should
treat "the test" column as a claim to falsify, not a reassurance.

| # | Attack | Control | Proof |
|---|---|---|---|
| 1 | **State fixation / CSRF on the callback.** Attacker starts a flow with *their* Google account and lures the victim onto the callback URL, binding the attacker's Drive to the victim's tenant. | `state` is single-use, tenant-scoped by RLS, and **bound to `sha256(session cookie)`**; `/connect` is POST + CSRF header. | A test replays a `state` minted in session A against session B (same tenant) and asserts refusal + audit + anomaly. |
| 2 | **Open redirect on the return URL.** | **There is no `returnTo` parameter.** The 303 `Location` is built from `APP_BASE_URL` + a fixed internal path. | A test asserts the `Location` header equals the expected internal URL for every outcome, including every error branch, and that no request parameter can influence it. |
| 3 | **Token exfiltration via logs, errors, audit `detail`, or a response body.** | §2.4's four mechanisms: unreachable by type · no secret in an error · the sentinel-scan gate · audit records decisions. | `DR-SEC.no-token-in-output.test.ts`, **plus its deliberately-failing variant**. |
| 4 | **A second tenant reusing an authorization code** (or a code stolen from a URL/referrer). | The code is exchanged only inside a callback whose `state` row is visible to **one** tenant under RLS; Google itself makes a code single-use; PKCE binds the exchange to a verifier only our server can derive. | Test: tenant B presents A's `code` + `state`; refusal. Test: the same code exchanged twice at the fake server; `invalid_grant`. |
| 5 | **Replay of the callback.** | `UPDATE … WHERE consumed_at IS NULL` with a rowcount check — not read-then-write. TTL from the injected clock. | Test: the identical callback URL twice → second is refused, no second `storage_accounts` row, one audit row for the refusal. |
| 6 | **A customer's Drive file id leaking across tenants.** | `file_copies` is tenant-scoped and forced-RLS; the raw `externalId` is never in an API response (`GET …/recipients` shows the store *kind*); the two-button block cannot name a provider; a Drive id is treated as capability-shaped material. | The AC-D2 sweep, plus an explicit test that no `/api/**` response body for tenant B contains any `external_id` belonging to tenant A (scan the whole body, not one field). |
| 7 | **Issuer/client mix-up** — a `code` minted by a different issuer or for a different client. | The token URL is **pinned config**, never taken from the callback; the client id/secret are pinned; the token response's `scope` is validated; when `openid` is in play the `id_token`'s `aud` must equal our client id and `iss` must be Google's. | Test: the fake server returns an `id_token` with a foreign `aud` → connection refused. |
| 8 | **Scope escalation by configuration.** Someone widens the scope string and nobody notices for a month. | The scope set is a frozen constant; the fake authorize endpoint 400s on an unexpected scope set; a unit test asserts the exact set. | Test asserts equality against the literal three scopes; the fake is the second, independent check. |
| 9 | **SSRF / endpoint override.** The new `*_URL` test knobs pointed at an attacker host in production. | The config schema **rejects `GOOGLE_OAUTH_*_URL` and `GDRIVE_*_URL` overrides when `NODE_ENV=production`** — the same rule that already rejects `PROVIDER_SCENARIO`. | A config test asserts the process refuses to boot. |
| 10 | **Disconnecting or re-pointing someone else's account.** | `/disconnect` resolves the account from the session's tenant; there is no account id in the request. `swenlly_app` holds no UPDATE on `kind`/`provider`/`credential_ref`/`tenant_id`. | AC-D2 sweep + a column-privilege assertion in `rls.test.ts`. |
| 11 | **Shipping the flow before the consent screen is ready.** | `GOOGLE_CONNECT_ENABLED` defaults **false**; the routes 404 and the settings tile is hidden while it is off. | A test asserts the routes are absent from the manifest-driven surface when the flag is off. |
| 12 | **Ciphertext relocation.** A row moved onto another account or tenant by anyone with write access to the vault. | AAD binds ciphertext to `(tenant_id, storage_account_id, purpose)`; the composite FK binds the row to the account within its tenant. | §5.2 test 4. |
| 13 | **Refresh-token overwrite race bricking a connection.** | The version guard of §2.5. | Two concurrent refreshes against the fake server's `rotateRefreshToken` scenario; assert the surviving token is the newest and the connection still mints. |
| 14 | **Injection through `account_email` / `granted_scopes`** into the dashboard or an email. | Both are provider-supplied text: stored, escaped on render, never used as an authorization input (`external_account_id`/`sub` is the identity), never interpolated into a query or a mail header. | A test connects with a hostile display address and asserts it renders inert and never reaches a header. |

---

## 8. Build sequence, mapped to tests

Each phase is independently reviewable and leaves the product working. Phases D0–D2 are
prerequisites; D3–D6 are the feature; D7 is exposure; D8 is live.

| Phase | Build | The tests that close it |
|---|---|---|
| **D0** | Migrations 0210/0211 (enum labels, then columns), `oauth_authorizations`, `storage_account_secrets`, `tenants.file_storage`; `db/roles/roles.sql` gains `swenlly_secrets`; `db/policies/rls.sql` gains the three policy/grant blocks; `db/pool.ts` gains `withSecrets`. | `arch/rls.test.ts` extended **deliberately**: four roles by name, the tenant-table floor raised, the new tables classified. New: `swenlly_app`/`swenlly_system` are denied on the vault; the column-level UPDATE grant is asserted. |
| **D1** | `ports/kms.ts`, `adapters/kms-local/keyWrap.ts`, `lib/envelope.ts`, config interlocks. | Round-trip; tamper-a-byte fails; wrong AAD fails; wrong tenant fails; a missing/short `TOKEN_KEK` refuses to boot. |
| **D2** | `test/helpers/fakeGoogleServer.ts`. | **Prove the gates fail first**: a wrong PKCE verifier, a wrong `redirect_uri`, a widened scope, a reused code — each must 400 before anything else is built on top of it. |
| **D3** | `adapters/gdrive/oauthClient.ts`, `domain/integrations/driveConnect.ts`, the four routes, the state machine, the purge sweep + its schedule. | Happy path · denial · partial grant · superset grant · expiry · replay · wrong session · cross-tenant · open-redirect attempt · the AC-D2 sweep picking up four new routes automatically. |
| **D4** | `domain/integrations/driveCredentials.ts` (unwrap → access token, in-memory cache, version-guarded rotation), `CredentialRevokedError`, the detection rule. | Refresh · rotation under concurrency · `invalid_grant` → `revoked` + secret destroyed · a Drive 403 does **not** revoke · the no-token-in-output gate and its failing variant. |
| **D5** | `domain/delivery/storageAccount.ts`, the `laneSettingsFor` field, the engine's account-mismatch re-upload, the `findCentralPrivateShareAccount` tenant predicate, the fallback + alert class + banner + digest line. | Delivery from the customer account · cap rotation inside it · the four fallback steps · **the central-lookup wiring test** (§3.1) · the degraded audit `detail` read at the decision point, not just written. |
| **D6** | `revoke_storage_credential` job + `/disconnect`. | Revoke called with the right token · secret destroyed · retry exhaustion destroys locally **and** alerts · A5: an already-granted share still resolves afterwards · reconnect with a different account. |
| **D7** | Settings screen (product-designer), `GET /api/integrations/drive`, the per-customer credential check + dead-man's switch, runbook §2 go-live block and a §12 "Drive disconnected" procedure. | The status route's shape; the scheduler's dead-man's-switch alert; a runbook dry run. |
| **D8** | Live bring-up. | §6.3's ten items, recorded in `docs/lessons.md` with dates, exactly as the advisor's live tests are. |

**Parallelisable:** D1 and D2 are independent of each other and of D0's policy work; D7's design
can start immediately. **Serial:** D3 → D4 → D5 → D6.

---

## 9. Concerns for the founder

1. **The customer's account type governs *their* visitor sharing — and we cannot detect it.**
   Advisor §1 concluded that email-OTP visitor sharing (a recipient with **no Google account**)
   looks Workspace-admin-gated and is **UNCONFIRMED** on personal Gmail. A customer who connects a
   personal Gmail Drive may therefore deliver *worse* than our central Workspace account does for
   exactly the recipients this product exists to serve. `drive.file` gives us no way to tell which
   kind of account we are holding; an email domain is a hint, not proof. **Proposal: ask the
   customer during connect, record the answer, show the consequence honestly in Settings, and
   re-evaluate on the first real `permissions.create` failure.** This is a product decision, not
   an engineering one, and it should be decided before the tier is sold.
2. **Google consent-screen branding and verification have a lead time measured in days to weeks**
   (G1–G3). Nothing in this tier can go live without it, and the app must not remain in *Testing*
   (100-user cap, 7-day refresh tokens). Start the brand-verification submission now; the build
   does not have to wait for it, but the launch does.
3. **Drive storage quota becomes the customer's problem — and then ours.** A customer with a full
   consumer Drive gets `storageQuotaExceeded`; §3.4 will quietly carry their files on the central
   account, at our cost, with a notice. **Is that the policy?** The alternative — refuse and tell
   them to free space — is worse for the recipient and better for our bill. Recommend: fall back,
   notify, and cap it (a tenant whose fallback volume exceeds a threshold becomes a support
   conversation, not an unbounded subsidy).
4. **This tier depends on the buyer's browser loading `app.swenlly.com` *and* `accounts.google.com`.**
   That is founder question **F5** again — now gating a paid feature rather than a convenience.
   If a meaningful share of buyers are behind their own filter, they cannot complete a connect
   flow at all, and no amount of engineering changes that. F5 is still the highest-value unknown
   in this project and this decision raises its price.
5. **We are now a custodian of a credential to a customer's Google account.** That changes our
   privacy-policy text, our breach-notification posture, and Google's Limited Use obligations.
   The counsel time already budgeted under **F4** should be extended by an hour to cover it — this
   is cheaper as a paragraph now than as a finding later.
6. **Support burden is new and customer-visible.** A customer who changes their Google password,
   revokes app access, or hits a quota produces a *silent-to-them* failure that our notices have
   to surface. §3.4's two channels (banner + digest) are the design's answer; they are also the
   first thing to test with a real customer.
7. **Two tenants may not share one Google account** (unique index, §2.1). This is deliberate — a
   shared share-velocity budget and mingled files would be invisible to both — but a founder
   running two brands from one Google account will hit it. Support-assisted override exists;
   decide whether that is a policy you want to offer.

---

## 10. Tradeoffs stated plainly

| Choice | Alternative rejected | Why |
|---|---|---|
| Store only the **refresh** token; mint access tokens per process | Cache access tokens in Postgres | Halves the vault's contents for a cheap, already-implemented token call. A shared cache would be a second secret store to secure. |
| A **fourth database role** for the vault | Column-level grants to `swenlly_app` | The brief requires `swenlly_system` never to read tokens; the same argument applies with more force to the role that serves every HTTP request. A role is ~30 lines and makes "a new reporting route cannot dump the vault" structurally true. Cost: one more connection string and one arch-test edit. |
| **Derive** the PKCE verifier from `state` | Store it in `oauth_authorizations` | No second short-lived secret at rest; mirrors the existing derived-CSRF-token pattern. Cost: the derivation depends on `SESSION_SECRET`, so rotating that secret invalidates in-flight flows — acceptable for a 10-minute window. |
| **Lazy** re-homing (new copies only) | Bulk migrate on connect | §4. Cost: "my Drive" is true progressively, which the UI must say rather than imply. |
| **Token-only** per-customer canary | Full round-trip per customer | We do not write junk into a customer's Drive on a schedule without asking. Cost: a Drive-side failure that is not credential-shaped is caught by the first real request, not by the canary. |
| Fallback to the **central account** before attachment | Fall straight to attachment | The canonical bytes are ours (§3.1) and the central lane carries files of any size. Cost: our quota absorbs a customer's outage — see founder concern 3. |
| `file_storage` as an **enum column** on `tenants` | A key in `tenants.settings` jsonb | It is a policy switch read on every delivery, like the lane kill switches; `settings.ts` is explicitly for free-form owner copy. |

---

## 11. What I did not verify

- **No network to Google.** Every statement about Google's behaviour — scope classification,
  granular consent, `prompt=consent` semantics, refresh-token rotation, `invalid_grant` on
  revocation, the 7-day Testing expiry, visitor sharing by account type — is reasoned from the
  advisor memo, `research/05`, and Google's documented shapes. §6.3 is the list that must be
  closed live; §1.1 is the list that must be cited on file. **Do not let a green test suite be
  read as evidence about Google.**
- **I did not run the test suite or apply a migration.** The DDL in §2.1/§3.1 is a specification
  for the database-engineer, not applied SQL. In particular the `ALTER TYPE … ADD VALUE`
  two-file split is reasoned from PostgreSQL's rule that a new enum label cannot be used in the
  transaction that created it, together with `scripts/migrate.ts` running each file in its own
  transaction — **it is not tested here.**
- **I did not verify the AC-D2 fixture's tolerance for new resource kinds.** The four new routes
  are resource-less (they name no path id), so the sweep should cover them without new seed rows —
  but the engineer should confirm rather than assume.
- **The claim that `openid` and `userinfo.email` are non-sensitive is UNVERIFIED** (G6) and has a
  designed fallback (§1.4).
- **I did not design the connect/disconnect screens or their Hebrew copy** — that is the
  product-designer's, and §3.4's notice wording above is placeholder intent, not final text.
- **Cost modelling of the fallback subsidy (founder concern 3) is not done.**
