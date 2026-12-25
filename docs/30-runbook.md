# Runbook — Swenlly System 1

**Audience:** whoever operates this thing — deploys it, watches it, and gets paged when it
misbehaves. **Source of truth for every value here:** `apps/api/src/config.ts` — if this document
and the code ever disagree, the code wins; file it as a doc bug.

Read `docs/design/10-architecture.md` §7 (auth/config/secrets/environments) and §12 (concerns for
the founder) before operating this in anger. `docs/31-decisions-log.md` explains *why* each control
below exists, not just what it does.

---

## 1. Every environment variable

Config is read exactly once, in `apps/api/src/config.ts`, into a frozen object — nothing else in
the codebase touches `process.env`. The process **refuses to start** (`process.exit(78)`, EX_CONFIG)
on any violation below, including a live provider mode with a missing credential. `.env.example`
at the repo root lists every variable with its schema default — generated from `config.ts`'s
schema itself (`scripts/env-example.ts`), so it cannot silently fall out of date; see the note at
the end of this section.

### Core

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `NODE_ENV` | `development` | — | `test` **rejects every live provider outright**; `production` turns on every fail-fast rule below. Getting this wrong either lets a test suite call a real provider, or ships a dev-mode process with weak defaults. |
| `ROLE` | `both` | — | `web` serves HTTP only (no queue drains — jobs pile up); `worker` drains jobs but serves nothing; `both` is what a single-node deploy needs. |
| `PORT` | `3000` | — | `0` is legal and means "OS-assigned ephemeral port" (what the test harness uses). |
| `LOG_LEVEL` | `info` | — | `silent` disables the logger entirely (used by the test harness); do not ship that to production or you lose the audit trail's operational twin. |
| `APP_BASE_URL` | `http://localhost:3000` | yes (must be the real https origin) | Feeds `isSecureOrigin(config)`, which gates whether the `__Host-` session cookie is set `Secure` and whether `List-Unsubscribe-Post: One-Click` is emitted at all (RFC 8058 requires https for that header — see decision "F1" and the 2026-09-08 lesson on this). Get the scheme wrong and either cookies never set (broken login) or a one-click-unsubscribe claim is emitted over plain http (a lie the RFC forbids). |
| `PLATFORM_MAIL_DOMAIN` | `mg.swenlly.com` | yes | Every inbound address (`cust-<slug>+subscribe@…`) and every outbound `From`/system `Reply-To` is built from this. Wrong value = every generated address in every UI screen and email is wrong. |
| `TRUST_PROXY` | `false` | see note | Makes Fastify read `X-Forwarded-For`/`X-Forwarded-Proto` as the client's real address. **Only correct when every hop between the internet and this process is a proxy you control that overwrites (not appends-and-forwards) the header.** Flip it on without that topology and a client can forge `X-Forwarded-For` to mint a fresh per-IP rate-limit bucket on every login/reset attempt, defeating `http/ipGate.ts`'s per-IP throttle (the per-account/per-code DB-resident counters are unaffected either way — this is a breadth defense, not the load-bearing one). The schema cannot verify your deploy topology, so this is deliberately **not** a fail-fast check — verify the topology once, in this runbook, before setting it. |

### Database

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `DATABASE_URL` | — (required always) | yes | The `swenlly_app` connection — every request and job runs on this, always inside `withTenant()`. |
| `DATABASE_SYSTEM_URL` | — (required always) | yes | The `swenlly_system` connection — the pre-tenant-resolution path (webhooks, the queue). This role holds **no GRANT at all** on tenant tables; that is the structural half of AC-D2. |
| `DATABASE_OWNER_URL` | optional | migrations only | Only `scripts/migrate.ts` uses this (falls back to a derived `swenlly_owner` URL from `PGHOST`/`PGPORT` if unset). Never used by the running app. |

### Providers (five independent switches)

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `PROVIDER_INBOUND` | `fake` | — | `mailgun` requires the four Mailgun vars below, non-empty, or boot refuses. |
| `PROVIDER_OUTBOUND` | `fake` | — | `brevo` requires `BREVO_API_KEY` + `BREVO_WEBHOOK_TOKEN`. |
| `PROVIDER_PRIVATE_SHARE` | `fake` | — | `gdrive` requires all four `GOOGLE_OAUTH_*`/`GOOGLE_DRIVE_ROOT_FOLDER_ID` vars. |
| `PROVIDER_PUBLIC_LINK` | `fake` | — | `zoho` requires all four `ZOHO_*` vars. |
| `PROVIDER_BLOB` | `memory` | — | `memory` loses every uploaded file on restart — **never use it beyond a demo.** `fs` is durable but single-node; `s3` is the production choice (adapter exists: `adapters/blob-s3/`). |
| `PROVIDER_SCENARIO` | unset | **rejected outright** | Test/dev-only named scenario injection (e.g. `dmarcFail,shareCap:3`). `NODE_ENV=production` refuses to boot if this is set at all — it would be a remote-controlled failure injector in production. |

The five provider switches are **independent** — you can run a live Mailgun against a fake Drive
while the Google integration is still being verified.

### Mailgun (inbound)

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `MAILGUN_WEBHOOK_SIGNING_KEY` | — | yes, if `PROVIDER_INBOUND=mailgun` | Verifies every inbound webhook POST (`HMAC-SHA256(timestamp+token)`, `timingSafeEqual`). Empty = a live Mailgun that verifies nothing and accepts everything — the config schema refuses to boot in this state rather than silently disabling the check. |
| `MAILGUN_API_KEY` | — | yes, if live | Used for Mailgun Routes provisioning (`ensureRoute`). |
| `MAILGUN_BASE_URL` | `https://api.mailgun.net/v3` (US) | no, unless your Mailgun account is in the EU region | The Mailgun API region the routes client calls. EU accounts set `https://api.eu.mailgun.net/v3`; the wrong region answers 401 on route provisioning. Allowlisted to exactly those two hosts (https, path `/v3`): the API key is sent to this origin, so `config.ts` refuses to boot on any other value. Blank reads as the US default. |
| `MAILGUN_INBOUND_AUTHSERV_ID` | `mx.mailgun.org` | **yes, if `PROVIDER_INBOUND=mailgun` — and then it must be set in the RAW environment, not inherited from the schema default** | **The single most important variable in this system, whenever Mailgun is live.** This is the authserv-id the DMARC auth-gate (architecture §6.2, hardened after RT-01) accepts a `pass` verdict from. RT-01 (AI Red Team) demonstrated that `Authentication-Results` is *attacker-writable message content* unless this check is applied correctly — and that a silently-inherited schema default means nobody ever actually confirmed the value being trusted is real. `config.ts` therefore checks the **raw, unparsed environment** in production and refuses to boot if this var was never explicitly set by the operator, even though the schema itself carries a default for dev/test convenience. **Before going live: get the exact authserv-id from a captured real Mailgun payload (§10.1 of the architecture doc — this has never been observed in this environment) and set it explicitly.** Get this wrong (wrong id, or silently defaulted) and either every genuine subscribe/file-request is quarantined (id too strict) or the DMARC gate can be bypassed by a sender writing their own `Authentication-Results` header (id too permissive / not actually Mailgun's). |
| `INBOUND_WEBHOOK_PATH_SECRET` | `dev-inbound-hook` | **yes — a 32-byte random value; the dev default is rejected in production** | The unguessable path segment (`/hooks/inbound/<this>`). This is the sole defense-in-depth beyond signature verification for the inbound webhook's *existence* — a guessable or default path is a public, unauthenticated attack surface (though the signature check still applies behind it). |
| `INBOUND_SIGNATURE_MAX_SKEW_SECONDS` | `300` | — | Bounds the webhook replay window. Above 900 is refused outright by the config schema. **Must stay strictly less than `WEBHOOK_NONCE_RETENTION_SECONDS`** (enforced) — see RT-08 below. |
| `INBOUND_MAX_BODY_BYTES` | `30000000` | — | Hard cap on the raw inbound webhook body before any parse. Also shared, somewhat incidentally, with the dashboard's multipart upload route's underlying Fastify body limit (appsec finding L-3). |
| `WEBHOOK_NONCE_RETENTION_SECONDS` | `1500` | — | **RT-08 fix.** How long a used webhook signature triple's nonce is kept before the sweep purges it. Must be **strictly greater** than `INBOUND_SIGNATURE_MAX_SKEW_SECONDS` (config-enforced cross-field check) — the two windows describe two different clocks (the app's injected clock writes the nonce; the *scheduled* sweep now reads that same clock), and RT-08 showed that sizing them to abut exactly (the old default: 600s = 2×300s, zero margin) let a captured triple be replayed after the nonce expired but before the signature's own freshness window closed. **Residual, disclosed, not fixed by any config value:** an out-of-band caller that invokes the SQL sweep function directly, without threading the application clock through it, is not protected by this fix — only the scheduled job path (`purgeWebhookNoncesHandler`) is. Do not call `purge_expired_webhook_nonces()` from anything but that handler. |

### Brevo (outbound)

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `BREVO_API_KEY` | — | yes, if `PROVIDER_OUTBOUND=brevo` | Used for every outbound send. |
| `BREVO_WEBHOOK_TOKEN` | — | yes, if live | Verifies the Brevo delivery-event webhook (shared-secret comparison, not HMAC — see `webhooks.delivery.ts`). |
| `DELIVERY_WEBHOOK_PATH_SECRET` | `dev-delivery-hook` | **yes — a 32-byte random value; the dev default is rejected in production** | Same shape and same reasoning as `INBOUND_WEBHOOK_PATH_SECRET`, for `/hooks/delivery/<this>`. |

### Amazon SES (outbound, FD-3) — see §2b

`PROVIDER_OUTBOUND=ses` makes SES the sender. The whole group below is required then; with another provider active, `SES_REGION` + `SES_SNS_TOPIC_ARN` alone keep SES delivery events *accepted* (the fallback procedure in §2b).

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `SES_REGION` | — | yes, if `PROVIDER_OUTBOUND=ses` | Allowlist of real SES regions (`lib/aws.ts`); anything else is refused at boot. The plan is `eu-central-1`. **The one hard-to-reverse choice**: DKIM records, production access and the quota are all per region, and the SNS host we trust (`sns.<region>.amazonaws.com`) is derived from it. |
| `SES_CONFIGURATION_SET` | — | yes, if ses | Named on every send. **Checked at boot and again every 15 minutes before sends**: OPEN/CLICK on any event destination, a tracking (redirect) domain, VDM engagement metrics, or no enabled SNS destination to our topic carrying BOUNCE and COMPLAINT => the process refuses to start / sends halt (R20-3). |
| `SES_SNS_TOPIC_ARN` | — | yes, if ses | The one topic whose messages we accept (pinned). Must be an SNS ARN **in `SES_REGION`** (checked at boot). |
| `SES_MAX_SEND_RATE` | — | yes, if ses | Messages per second AWS allows (sandbox 1, production default 14). Honoured as a minimum spacing between sends in the adapter; the F6 daily pacer has no per-second dimension. |
| `SES_DAILY_QUOTA` | `200` | no | AWS's daily quota, the provider ceiling for the F6 pacer. **200 is the sandbox figure, deliberately small**: raise it after production access is granted, to the quota AWS actually reports. |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | — | yes, if ses | A least-privilege IAM user (§2b). Read by `config.ts` and handed to the SDK explicitly: the SDK's own credential chain is never consulted, and the endpoint is pinned to `https://email.<SES_REGION>.amazonaws.com` (R21-3: ambient `AWS_ENDPOINT_URL*` variables do not redirect SES calls). |

### Google Drive (private-share lane)

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` / `GOOGLE_OAUTH_REFRESH_TOKEN` | — | yes, if `PROVIDER_PRIVATE_SHARE=gdrive` | **Must be a real Google *user* account's OAuth refresh token — never a service account.** Service accounts have had zero Drive storage quota since 2023-06-01; the documented workarounds (shared drives, domain-wide delegation) are Workspace-only. See `docs/design/12-advisor-memo.md` §1 for the full reasoning and the recommendation to use Google Workspace, not personal Gmail, for this account. |
| `GOOGLE_DRIVE_ROOT_FOLDER_ID` | — | yes, if live | The folder every uploaded file is created under. |

**Scope, not a config value but load-bearing:** the OAuth client behind these credentials must be
authorized for `https://www.googleapis.com/auth/drive.file` **only** — never `drive` or
`drive.readonly`. `drive.file` is classified non-sensitive by Google (no verification, no CASA
review) and is sufficient because the platform only ever needs to act on files it created itself.
Widening this scope pulls the entire OAuth client into Google's restricted-scope verification
process (weeks, real money, per `docs/research/03`). This is not enforced by the code — it is
enforced by whoever configures the OAuth consent screen. Put the screenshot of the granted-scope
list on file before going live (advisor memo §2).

### Customer-connected Google Drive (opt-in tier, `docs/design/17-drive-connection-architecture.md`)

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `GOOGLE_CONNECT_ENABLED` | `false` | — | **Do not flip to `true` until every item in §2a below is done.** While `false`, all four `/api/integrations/drive*` routes 404 and the Settings tile must stay hidden. |
| `TOKEN_KEK` | — | yes, if the tier is on | Base64, must decode to exactly 32 bytes — the local KMS adapter's AES-256-GCM key-encryption key for the customer refresh-token vault. **Treat this like a payments-vault master key**: loss makes every connected customer's stored token permanently unrecoverable (they must reconnect); a leak, combined with a copy of `storage_account_secrets`, unwraps every customer's Drive refresh token. |
| `DATABASE_SECRETS_URL` | — | yes, if the tier is on | The `swenlly_secrets` connection — the vault ONLY (architecture §2.3). `swenlly_app`/`swenlly_system` hold no grant on it at all; this is the fourth role and the fourth connection string, not a reuse of an existing one. |
| `PROVIDER_KMS` | `local` | — | `local` is a legitimate single-host MVP choice (a boot warning fires in production so this is a deliberate choice, not an oversight); `awskms` is a documented, not-yet-built seam. |
| `OAUTH_STATE_TTL_SECONDS` | `600` | — | How long a connect-flow `state` may be redeemed. Longer widens the window an intercepted authorize-URL redirect could be replayed in (mitigated further by the session-binding and single-use checks regardless). |
| `DRIVE_QUOTA_HEADROOM_BYTES` | `52428800` (50 MB) | — | R16-1: free space (`about.get` `limit - usage`) a degraded customer Drive must report before `storage_quota_exceeded` clears, in the daily check and on a same-account reconnect. Unlimited quota (no `limit`) always clears. Too small risks a flip-flop on a nearly-full Drive; too large keeps a freed Drive degraded. |
| `OAUTH_PKCE_SECRET` | falls back to `SESSION_SECRET` | — | Rotating whichever secret is in effect invalidates any IN-FLIGHT (≤10 minute) connect flow — acceptable, and the same tradeoff `SESSION_SECRET` rotation already carries for live sessions. |
| `GOOGLE_OAUTH_AUTHORIZE_URL` / `_TOKEN_URL` / `_REVOKE_URL`, `GDRIVE_BASE_URL` / `GDRIVE_UPLOAD_URL` | Google's real endpoints | **must be unset in production** | Test/dev-only overrides pointing the OAuth client and the Drive adapter at `test/helpers/fakeGoogleServer.ts`. The config schema refuses to boot a production process with any of these set — the same rule, same reason, as `PROVIDER_SCENARIO`. |

**Scope, not a config value but load-bearing:** identical to the central account's own rule two
rows up — `drive.file` only, plus `openid email` for the account-identity/Workspace-detection
signal (R13-2). The scope string is a frozen constant (`ports/oauth.ts#DRIVE_OAUTH_SCOPE`); a
unit test and the fake server both assert the authorize URL's `scope` parameter equals it exactly.

### Zoho WorkDrive (public-link lane)

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `ZOHO_CLIENT_ID` / `ZOHO_CLIENT_SECRET` / `ZOHO_REFRESH_TOKEN` / `ZOHO_TEAM_FOLDER_ID` | — | yes, if `PROVIDER_PUBLIC_LINK=zoho` | Requires the founder's **paid** Zoho plan (WorkDrive API access). Unverified in this environment whether the exact `role_id`→permission mapping this codebase assumes (`docs/research/05 §2`) matches the real API. |

### S3-class blob store (`PROVIDER_BLOB=s3` — the production choice, S-2 critic)

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `BLOB_S3_ENDPOINT` | — | yes, if `PROVIDER_BLOB=s3` | A full origin — real AWS (`https://s3.<region>.amazonaws.com`) or any S3-compatible store (MinIO, Ceph, R2, …). The SigV4 signer (`adapters/blob-s3/sigv4.ts`, in-house — see §2 below for why) is protocol-generic; nothing here is AWS-specific except this default choice of host. |
| `BLOB_S3_REGION` | — | yes, if live | The SigV4 signing region. Must match the bucket's real region for a real AWS account, or whatever region string the self-hosted store expects (MinIO accepts anything consistent). |
| `BLOB_S3_BUCKET` | — | yes, if live | Every blob key (`sha256/<64-hex>`, identical layout to `PROVIDER_BLOB=fs`) lives under this one bucket. |
| `BLOB_S3_ACCESS_KEY_ID` / `BLOB_S3_SECRET_ACCESS_KEY` | — | yes, if live | Static credentials for a single principal scoped to this bucket (least-privilege: grant only `s3:PutObject`/`GetObject`/`HeadObject`/`DeleteObject` on this bucket's objects — no bucket-list, no other bucket). |
| `BLOB_S3_FORCE_PATH_STYLE` | `false` | — | `true` for most self-hosted S3-compatible stores (MinIO and this build's own fake S3 test server both need it); real AWS S3 accepts either. Getting this wrong is a 4xx on every call, not a silent misroute — the bucket name would be part of the wrong host or the wrong path. |

Like every other live provider mode, `PROVIDER_BLOB=s3` refuses to boot without all five vars
above present and non-empty (`config.ts`'s `LIVE_CREDENTIALS.s3`) — never a silent fallback to
`fs`, which is the exact failure this adapter exists to close (`docs/design/16-deploy.md` §2).

### Session / auth

| Variable | Default | Required in prod? | What breaks if wrong |
|---|---|---|---|
| `SESSION_SECRET` | `development-session-secret-not-for-production` | **yes — the dev default is rejected in production** | Signs the CSRF token derived from each session. A weak or default secret in production means CSRF protection is defeated by anyone who can guess or has seen the well-known dev value. |

### Delivery lane kill switches (the NetFree de-whitelisting insurance)

| Variable | Default | What it does |
|---|---|---|
| `LANE_PUBLIC_LINK_ENABLED` | `true` | The filtered-internet lane (Zoho public link / "Button A"). **This is the kill switch for the #1 external risk in the PRD** (`docs/01-prd-email-marketing.md` §10 risk 1): if NetFree stops whitelisting the Zoho link domain, flip this to `false` and every broadcast/file screen degrades to the attachment lane where the file fits, and to an honest "no link available right now" message where it doesn't — no 500s, no dangling links, verified by a dedicated Phase-5 test. No deploy is needed beyond restarting the process with the new value (or wiring it to a per-tenant override, which the `tenants.filtered_lane_strategy` column already supports). |
| `LANE_PRIVATE_SHARE_ENABLED` | `true` | The email-only lane (Google Drive private share / "Button B" past the attachment threshold). |
| `LANE_ATTACHMENT_ENABLED` | `true` | The always-simple fallback: attach the file directly. Turning this off with the other two off means no file lane at all — do not do that. |

### Limits and retention

| Variable | Default | What breaks if wrong |
|---|---|---|
| `ATTACHMENT_MAX_BYTES` | `15000000` (15 MB) | **Deliberately not the PRD's "~20 MB"** (decision A6): base64 inflates a payload ~33%, so a 20 MB file is ~27 MB on the wire against ESP APIs that commonly cap the whole request near 10 MB. Set this from `outboundMail.senderCapabilities()`'s *real* number once Brevo credentials exist (Phase 9), not by guessing upward. Set it too high and large attachments start failing at the provider with a payload-too-large error late in the pipeline instead of choosing the private-share lane up front. |
| `SHARE_SOFT_THRESHOLD` | `500` | **Headroom, never a ceiling** — the reactive `ShareQuotaExceededError` handling is the real mechanism (Sharing Engine, architecture §4). The system is correct with this set to `Infinity`. Setting it too low just means more, smaller Drive copies; too high just means fewer pre-emptive rotations before the reactive path fires. Do not treat this as "the real Google limit" — Google's actual threshold is undocumented and velocity-based (~350 observed, ~600 documented Workspace ceiling), and hard-coding either number was an explicit early mistake this project caught and reversed (`docs/lessons.md`, 2026-09-07). |
| `SHARE_PACE_PER_MINUTE` | `30` | Paces re-sharing onto a freshly rotated Drive copy. Too high risks re-triggering the same velocity-based quota trigger on the new copy immediately. |
| `PENDING_SUBSCRIBER_TTL_DAYS` | `7` | AC-S5: how long an unconfirmed double-opt-in row survives before purge. **The purge job that enforces this is not scheduled yet — see §3 below.** |
| `RAW_INBOUND_TTL_DAYS` | `14` | A4's short clock: raw inbound message bodies (used only for intent-matching) are nulled after this; the row skeleton (ids, verdicts, timestamps) survives so provider-retry idempotency is never lost. |
| `CONSENT_EVIDENCE_RETENTION_YEARS` | `7` | **F4 — a legal answer, not an engineering one.** This is the ₪1,000/msg statutory-damages defense: `consent_records` holding the raw request+confirmation text is retained this long, and never purged out from under a still-ACTIVE subscriber regardless of the clock. Confirm the number with Israeli counsel before launch; do not change it without a documented reason. |
| `OUTBOUND_SENDS_TTL_DAYS` | `400` | The AC-S4 send-log evidence. Deliberately longer than the raw-inbound clock — "prove what we sent this person" needs to survive at least a year. A send row is **never** purged while a live consent record for that address still exists, whatever this TTL says (the retention SQL enforces "keep longer, not shorter"). |
| `BOUNCE_SUPPRESSION_DAYS` | `365` | **Not permanent, by design** (decision E6) — a hard bounce suppresses for this long, then a fresh DMARC-verified re-confirmation can re-add the address. A permanent suppression would mean a mail server's one bad week bars a person forever; only a spam **complaint** is permanent (decision A7). |
| `RATE_LIMIT_*` (six vars) | see `.env.example` | The AC-I4 rate gate's five scopes plus the RT-05 fix's per-sending-domain scope (`RATE_LIMIT_DOMAIN_TENANT`, default 200 — deliberately more generous than the per-sender limit, because a domain aggregates many *different* legitimate senders sharing common webmail). |
| `QUARANTINE_AUDIT_CEILING` | `200` | RT-04 fix: caps how many `inbound_quarantine`/`audit_log` rows an unauthenticated flood can write per tenant per window before further hits fold into the existing anomaly's occurrence count instead of new permanent rows. |
| `BROADCAST_DAILY_CAP` | `300` | The fallback daily send cap when a tenant has no `daily_send_budget` set — i.e. the effective ceiling is `min(this, the real provider budget)`. On Brevo's free tier this **is** the real ceiling (300/day), so a 1,000-subscriber broadcast takes ~4 days paced (founder question F6, still open). |
| `JOB_STALE_AFTER_MS` | `900000` (15 min) | **The job queue's lease timeout** (decision E2). A `running` job whose `locked_at` is older than this is presumed dead and returned to `queued`. Deliberately equals `BROADCAST_STALE_SENDING_MINUTES` (also 15 min): the two windows describe the same worst case (a worker stuck on a provider call that never answers), and a shorter job lease would reclaim a broadcast whose own recipient-level lock is still held, achieving nothing. **Set too short:** a slow-but-healthy provider call gets retried unnecessarily (bounded by idempotency, so safe, just wasteful). **Set too long:** a genuinely crashed worker's job — and, for `send_broadcast`, the whole broadcast — stays wedged for up to this long with the owner watching a number that has stopped moving and no error shown anywhere. |
| `BROADCAST_LINK_ALLOWLIST` | empty | Domains a broadcast may link to without the filter-safety lint warning firing. |
| `WORKER_BATCH_SIZE` / `WORKER_IDLE_MS` | `10` / `250` | How many jobs one worker tick claims, and how long it sleeps between empty ticks. Tune for throughput vs. idle CPU; irrelevant to correctness. |
| `JOBS_TTL_DAYS` | `30` | The `jobs` table's own retention (§3's `purge_jobs`). A `window-*` scheduling row (migration 0100) is protected past this if reinterpreting it under the CURRENT `PURGE_INTERVAL_MS` still looks recent — see `0122_jobs_retention.sql`. |
| `UPLOAD_QUOTA_BYTES_PER_TENANT` / `UPLOAD_MAX_FILES_PER_TENANT` | `2147483648` (2 GiB) / `2000` | AppSec L-3: the per-tenant upload ceiling, on bytes and file count independently. `POST /api/files` answers `413 upload_quota_exceeded` / `409 upload_file_limit_exceeded`; `GET /api/files` reports current usage against both (additive `usage` field). A product/pricing knob, not a technical ceiling — raise per the founder's plan without a code change. |
| `CANARY_INTERVAL_MS` | `0` (**disabled**) | S-6 / advisor memo §5's delivery-lane canary schedule. Deliberately off by default, unlike `PURGE_INTERVAL_MS` — a canary has real provider side effects, so an operator must opt in (§3). |
| `CANARY_RECIPIENT_EMAIL` / `CANARY_FETCH_PROXY_URL` / `CANARY_THROUGHPUT_FLOOR_KBPS` | `canary@swenlly.invalid` (deliberately undeliverable) / unset / `5` | Where the canary sends its probe, how it fetches the public-link result, and the throughput floor. **Set `CANARY_RECIPIENT_EMAIL` to a real monitored inbox before turning on `CANARY_INTERVAL_MS`** — see §3's canary paragraph for what a green result does and does not prove. |

### The assistant (FT-2) — see §13 for how to operate it

All of these are in `apps/api/src/config.ts` (lines 569-597 for the schema, 947-1010 for the boot refusals).
The assistant ships **off**: with the defaults below it does nothing and the product works fully without it.

| Variable | Default | Required when | What breaks if wrong |
|---|---|---|---|
| `PROVIDER_LLM` | `fake` | `openai` to run the real assistant | `fake` is a scripted offline provider. `ASSISTANT_ENABLED=true` with `fake` on a live deployment refuses to boot (it would answer real owners with scripted text). `openai` is refused under `NODE_ENV=test`. |
| `ASSISTANT_ENABLED` | `false` | `true` to turn the assistant on | The master switch (§13.4). Also needs `DATABASE_ASSISTANT_URL`. |
| `DATABASE_ASSISTANT_URL` | unset | whenever `ASSISTANT_ENABLED=true` | The `swenlly_assistant` database login. Passed to the pool by `dbConfigFromConfig` (see §13.9, fixed). |
| `DATABASE_ASSISTANT_POOL_MAX` | `5` | — | Size of the assistant's own small pool, so a stuck assistant cannot use up the app pool. |
| `OPENAI_API_KEY` | unset | `PROVIDER_LLM=openai` | Must be the key of the **dedicated** assistant project, never an organisation-wide or admin key. See §13.3. |
| `OPENAI_PROJECT_ID` | unset | `PROVIDER_LLM=openai` | Sent on every call and **recorded on every conversation**. Changing it archives every active conversation (§13.6). |
| `OPENAI_ORG_ID` | unset | no | Sent as `OpenAI-Organization` when set. |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | — | Only `api.openai.com` or `eu.api.openai.com` over https is accepted (the key is sent there). On the EU host the price table must have `residency_multiplier` of at least `1.10`. |
| `ASSISTANT_MODEL` | `gpt-6.3-astra` | — | Must have a row in the price table, or boot refuses. |
| `ASSISTANT_EFFORT` | `low` | — | `none`, `low`, `medium`, `high`, `xhigh` or `max`; each model accepts only some (Astra and Sol refuse `none`; Sol is limited to `low`, `medium`, `high`). Boot refuses a level the model's row does not list. |
| `ASSISTANT_MODELS_JSON` | empty | — | Per-class models, §13.10: `{"setup":{"model":"...","effort":"..."},"draft":{...}}`. Empty = every call uses `ASSISTANT_MODEL` / `ASSISTANT_EFFORT`. Boot refuses a model with no price row or an effort it rejects. |
| `ASSISTANT_MAX_OUTPUT_TOKENS` | `25000` | — | Includes hidden reasoning tokens. It is one of the two numbers behind the ~$1.80 per-call ceiling (§13.5). |
| `ASSISTANT_PRICE_TABLE_JSON` | empty (built-in table) | — | JSON `{"<model>":{in, cached_in, cache_write_30m, cache_write_12h, out, residency_multiplier}}` in micro-USD per million tokens. A wrong price makes the ledger wrong. |
| `ASSISTANT_PROVIDER_ID_KEYS` | unset | `PROVIDER_LLM=openai` | JSON `{"<keyId>":"<base64, at least 32 bytes>"}`. Removing an id that a live conversation records refuses boot (§13.1). |
| `ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID` | unset | `PROVIDER_LLM=openai` | Must name a key in the set above. New conversations use it. |
| `ASSISTANT_PROVIDER_ZDR` / `ASSISTANT_PROVIDER_ZDR_PROJECT_ID` | `false` / unset | only after OpenAI approves zero data retention | Chooses which disclosure text owners see. Boot only checks that the project id matches; it **cannot** check that ZDR is really on. Follow the checklist in `docs/design/20-ft2-architecture.md` §6.8. |
| `ASSISTANT_PLATFORM_DAILY_BUDGET_MICROUSD` | `100000000` ($100) | — | Our own daily spend limit over all tenants. Placeholder. |
| `ASSISTANT_SETUP_FLOOR_MICROUSD` | `15000000` ($15) | — | Minimum cap for trial tenants and for the first 24 hours of any tenant. Boot refuses a value below 1.25 times the model's pessimistic setup cost. |
| `ASSISTANT_TURN_DEADLINE_MS` / `ASSISTANT_WATCHDOG_GRACE_MS` | `90000` / `30000` | — | How long one owner turn may run, and how long after that before a dead turn is cleaned up. |
| `ASSISTANT_OWNER_MESSAGE_MAX_CHARS` | `2000` | — | Longest owner message; longer gets `400 message_too_long`. |
| `ASSISTANT_TURNS_PER_HOUR` | `30` | — | Per tenant; more gets `429 rate_limited`. |
| `ASSISTANT_CONVERSATION_RETENTION_DAYS` | `90` | — | Conversations idle longer than this are deleted by the `purge_assistant_conversations` job. The usage ledger is kept. |

In the environment, `OPENAI_CUSTOM_HEADERS` and `OPENAI_ADMIN_KEY` must **not** be set: the OpenAI library reads them and
nothing can override them, so boot refuses (`config.ts:986-991`).

### `.env.example` is now generated, not hand-maintained

The technical-writer pass found `.env.example` missing 15 variables present in `config.ts`'s
schema (`TRUST_PROXY`, `DELIVERY_WEBHOOK_PATH_SECRET`, `WEBHOOK_NONCE_RETENTION_SECONDS`,
`RATE_LIMIT_DOMAIN_TENANT`, `QUARANTINE_AUDIT_CEILING`, `JOB_STALE_AFTER_MS`,
`OUTBOUND_SENDS_TTL_DAYS`, `BROADCAST_DAILY_CAP`, `BROADCAST_WINDOW_START_HOUR`,
`BROADCAST_SEND_BATCH`, `BROADCAST_CANCEL_WINDOW_SECONDS`, `BROADCAST_STALE_SENDING_MINUTES`,
`BROADCAST_MAX_SEND_ATTEMPTS`, `BROADCAST_LINK_ALLOWLIST`, `BOUNCE_SUPPRESSION_DAYS`) — every one
with a working schema default, so nothing broke, but an operator reading only that file would not
know `DELIVERY_WEBHOOK_PATH_SECRET` (production-required, §1 above) exists at all.

Rather than hand-fix the list once, `scripts/env-example.ts` now generates `.env.example` directly
from `envSchema` (`apps/api/src/config.ts`) — every variable, in schema order, with its real
schema default and a one-line comment. `apps/api/test/unit/env-example.test.ts` fails the build if
`.env.example` ever drifts from a fresh run of the generator, or if a schema key has no entry in
the generator's own comment table — so a new `config.ts` variable cannot ship undocumented again.
Regenerate after touching the schema: `npx tsx scripts/env-example.ts`. `config.ts` itself remains
the actual source of truth for *behavior*; the generator only keeps the *file* honest.

---

## 2. DNS / provider setup checklist (not yet exercised live)

Everything in this section is **as the design docs describe it** — none of it has been run against
a real DNS zone or a real Mailgun/Brevo account in this environment. Treat every checkbox as
"believed correct, unverified," not "done."

### Mailgun (inbound routes)

1. Provision `mg.swenlly.com` (or your `PLATFORM_MAIL_DOMAIN`) as a Mailgun-verified receiving
   domain, with MX records pointed at Mailgun. **Choose the region here:** a US-region domain uses the
   default `MAILGUN_BASE_URL`; an EU-region domain needs `MAILGUN_BASE_URL=https://api.eu.mailgun.net/v3`
   (and the EU MX hosts from the dashboard).
2. Create a Mailgun **Route** matching the platform's inbound address grammar
   (`docs/design/10-architecture.md` §11): `cust-*@`, and confirm plus-addressing (`+subscribe`,
   `+confirm-<token>`, `+file-<token>`, `+unsub-<token>`) survives the route's own forwarding —
   the parser also accepts `-` as a fallback separator specifically because this has never been
   confirmed live (founder question / decision A13). **Worth 15 minutes in the live run:** send a
   plus-addressed test message through a real filtered mail client and confirm the `+` survives.
3. Point the route's action at `https://<APP_BASE_URL>/hooks/inbound/<INBOUND_WEBHOOK_PATH_SECRET>/mime`
   (the `/mime` ending is what makes Mailgun send the raw email; see step 4).
4. **AMENDMENT 2026-12-23: the live test was run, and it changed the control. Read this first.**
   Steps (a)-(i) below describe the header/field design and are kept for their reasoning and their
   evidence. What the live EU-region payloads showed:
   - Mailgun writes its verdict in an `Authentication-Results` HEADER (`mxa.eu.mailgun.org`), and
     posts no `authentication-results` form field, the only channel the code trusted.
   - A sender's forged `Authentication-Results` carrying Mailgun's own id is NOT stripped. It
     arrives below the genuine one. Step (e)'s "do not flip, escalate" branch is what happened.
   - Whether Mailgun ALWAYS stamps is undocumented and could not be tested (port 25 is closed), so
     "trust the first header" was rejected.

   The live adapter therefore verifies the sender's DKIM signature itself, from the raw email
   (`adapters/mailgun/verifySender.ts`), and trusts no header or field. To go live:

   1. **The Mailgun route must forward to a URL ending in `/mime`:**
      `https://<app>/hooks/inbound/<secret>/mime`. `create-tenant` does this for a new tenant. A route
      made earlier must be edited in the Mailgun dashboard, because re-running the script does not
      touch an existing route. Mail on the old URL is stored and quarantined, never acted on.
   2. With the interlock still `false`, send a real message and check it reads
      `auth_source = 'verified'`, `would_have_been = 'pass'`:
      ```sql
      SELECT q.auth_source, q.dmarc, q.would_have_been, q.auth_raw FROM inbound_quarantine q
       ORDER BY q.created_at DESC LIMIT 5;
      ```
   3. Only then set `INBOUND_AUTHRESULTS_VERIFIED=true`, and file that output.

   `MAILGUN_INBOUND_AUTHSERV_ID` must still be set for boot, but decides nothing for raw mail.
   Bulk release selects only the old field channel, so it finds no `verified` rows: release one at
   a time. Known cost: a sender whose domain has no DKIM signature or no DMARC record is held for the
   owner, and so is mail where our address is only in Bcc.

   **The original procedure. Before flipping `INBOUND_AUTHRESULTS_VERIFIED=true` (equivalently: before trusting anything
   the auth gate decides) in production**, capture real inbound traffic and confirm: where Mailgun
   actually puts the auth-results (structured field vs. header vs. both), and the value of its
   authserv-id — then set `MAILGUN_INBOUND_AUTHSERV_ID` to that exact value. This is the single
   most consequential unverified fact in the whole system (see §1 above); do not guess it or leave
   the schema default in place. **The procedure, made concrete (S-3, `docs/review/25-critic.md`):**

   a. Deploy with `PROVIDER_INBOUND=mailgun`, `MAILGUN_INBOUND_AUTHSERV_ID` set to your best guess
      (or the schema default while confirming), and `INBOUND_AUTHRESULTS_VERIFIED` **left at its
      default `false`**. Every message quarantines — this is correct, not a bug to work around.
      It is the bring-up state: nothing is trusted yet, so nothing acts on an unverified claim.
   b. Let real mail arrive for a while (a day of normal traffic is enough; longer if volume is
      low). Do **not** flip the interlock yet, however tempting a pile of quarantined subscribes
      looks — flipping it before this step is exactly the C-1 hole RT-01 found.
   c. Call `GET /api/inbound/diagnostics?hours=<window>` (session-authenticated, tenant-scoped —
      `domain/dashboard/inbound.ts`). It returns, over the window: counts by `would_have_been`
      (`pass` / `fail` / `absent` / `unparseable` / `injection_suspected` — what `evaluateAuthGate`
      would have decided had the interlock been on); `observedAuthservIds`, an array of
      **PROVIDER-sourced** ids only (`{ authservId, source: 'provider_field' | 'provider_header',
      messageCount, distinctSenderDomains, headerCorroborated }`); and `claimedBySendersUntrusted`,
      the SAME shape (minus `headerCorroborated`) for ids read back out of text the adapter
      REJECTED — an unauthenticated sender's own claim, never provider evidence. **Fix round 6A,
      RT3-01/critic N-2 (`docs/review/28-red-team-pass3.md`, `docs/review/29-critic-final.md`):**
      before this round the endpoint returned one undifferentiated `string[]`, so a single
      unauthenticated message could put an attacker-chosen id in front of the operator
      indistinguishably from a provider stamp — do NOT read any pre-round-6A capture of this
      endpoint's shape as authoritative. **`claimedBySendersUntrusted` NEVER settles this
      question, however many messages are in it — do not configure `MAILGUN_INBOUND_AUTHSERV_ID`
      from a value in that bucket, ever, regardless of count.** Also inspectable directly:
      ```sql
      SELECT would_have_been, count(*) FROM inbound_quarantine
       WHERE created_at >= now() - interval '24 hours' GROUP BY 1;
      SELECT observed_authserv_id, observed_authserv_id_source, count(*),
             bool_and(observed_authserv_header_corroborated) AS ever_corroborated
        FROM inbound_quarantine
       WHERE created_at >= now() - interval '24 hours' AND observed_authserv_id IS NOT NULL
       GROUP BY 1, 2;
      ```
   d. **Read `observedAuthservIds` (the trusted bucket) only.** It should be exactly one entry,
      and its `authservId` should equal `configuredAuthservId`. If it is empty, or shows a
      different id — the configured id is wrong (or nothing genuine has arrived yet); fix
      `MAILGUN_INBOUND_AUTHSERV_ID` and repeat from (b). **If the one entry's
      `headerCorroborated` is `false` — "field-only passes, no corroborating header ever" — that
      is an EXPLICIT ALARM, not a detail to skim past:** it means every quarantined message
      carrying this id arrived as a bare structured field with no `Authentication-Results` HEADER
      alongside it, which is *exactly* the shape this codebase cannot distinguish from a sender
      who read `adapters/mailgun/authResults.ts` and copied it — see step (e) below, which is the
      ONLY thing that can settle that question.
   e. **THE LIVE TEST THAT ACTUALLY SETTLES THE C-1 QUESTION (fix round 6A — this REPLACES the old
      "read the counts and decide" step; the diagnostic in (c)/(d) narrows candidates, it does not
      grant permission to flip the interlock on its own).** From a domain you (the operator)
      control — NOT the tenant's own domain, and not one the recipient owns — hand-craft and send
      one message whose `Authentication-Results` HEADER (a header you write yourself, not
      something the sending MTA computes) reads:
      ```
      Authentication-Results: <configured MAILGUN_INBOUND_AUTHSERV_ID>; spf=pass smtp.mailfrom=x@<your-domain>;
        dkim=pass header.d=<your-domain>; dmarc=pass header.from=<a domain you do NOT own>
      ```
      Send it to a `+subscribe@` address on a real tenant and inspect what Mailgun's webhook POST
      actually contains — the raw form fields, not this product's parsed view of them (a temporary
      logging shim on the webhook route, or Mailgun's own request-inspector tooling, both work).
      **The interlock may be flipped ONLY IF** your hand-written line does NOT arrive, verbatim,
      in the `authentication-results` FIELD carrying your own forged id — i.e. Mailgun stripped it,
      ranked it below its own genuine field, or otherwise made it unreachable through the field
      this codebase trusts. **If your forged line DOES arrive in that field with your id intact**,
      the interlock's remaining residual (a `Shape B` field, matching authserv-id, no live payload
      to disprove it) is LIVE and CONFIRMED, not theoretical — do not flip the interlock; escalate
      to the founder/architect, because it means the field-based trust channel needs a different
      control before this product can safely rely on it (`authGate.ts`'s own doc comment on this
      residual, and `docs/review/29-critic-final.md`'s N-2, have the full reasoning).
   f. Only once (d) shows one corroborated provider id matching `configuredAuthservId` AND (e) has
      been run and shows Mailgun does not admit a forged field claiming that id: flip
      `INBOUND_AUTHRESULTS_VERIFIED=true` and redeploy. File the evidence from BOTH (d) and (e) —
      the diagnostic query output, the (e) test's raw captured payload, the date, who ran it —
      somewhere durable; the interlock's own doc comment (`apps/api/src/domain/inbound/
      authGate.ts`) asks for this explicitly.
   g. **If step (b) produced 100% quarantines and step (d) shows the wrong authserv-id, an empty
      trusted bucket, or `headerCorroborated: false`**, do NOT flip the interlock — this is
      exactly S-3's "silent, week-one production failure" the diagnostic exists to catch. Fix the
      config and repeat. A genuinely stuck backlog (raw bodies still present — check
      `GET /api/inbound` for `bodyPurged: false`) can be replayed once the fix is confirmed, one
      message at a time: `POST /api/inbound/quarantine/:id/release`, `:id` = the row's
      `quarantineId` from `GET /api/inbound`, NOT its `id`. **`POST /api/inbound/quarantine/release`
      (bulk release) returns `409 bulk_requires_verified_authresults` while
      `INBOUND_AUTHRESULTS_VERIFIED=false` — fix round 7A, RT4-01 rule 3 (AI red team, pass 4,
      CRITICAL, `docs/review/31-red-team-pass4.md`).** Before this round's fix, bulk release's
      eligibility predicate (`would_have_been = 'pass'`) was 100% attacker-writable text — a
      forged quarantine backlog, drained in one call, on a single-opt-in tenant, materialised
      straight onto a broadcast. There is now no bulk-drain path before this interlock is flipped,
      by design: **release rows one at a time until (f) above has been completed.**
   h. **Once verified (`INBOUND_AUTHRESULTS_VERIFIED=true`), bulk release becomes available** and
      selects on the PROVIDER'S OWN channel AND a genuine pass on it
      (`observed_authserv_id_source = 'provider_field' AND dmarc = 'pass'` — never
      `would_have_been`, which is provably unreachable on any row that still quarantines once
      verified; a provider-sourced field that honestly reports a `fail` stays excluded, not
      released), optionally narrowed to one provider-verified sender domain
      (`dmarc_from_domain`, never the claimed `From:` header) — see `docs/32-api.md` §8 and
      `domain/inbound/release.ts`'s own module-level amendment for the full reasoning.
   i. **Release never activates, at any point, in either form (fix round 7A, RT4-01 rule 1).** A
      released subscribe is unblocked, not consented-for: it always ends up in the SAME
      confirmation-required state a double-opt-in request would, regardless of the tenant's
      configured consent mode, and the subscriber only reaches `ACTIVE` once their own "כן" reply
      DMARC-verifies for real. **Do not read "released" as "this person is now on the list" —
      read it as "this message can now reach the ordinary confirmation flow."** An operator who
      needs a subscriber active immediately should tell them to reply "כן" to the confirmation
      mail the release itself queues, not treat the release as the final step.
5. Set `MAILGUN_WEBHOOK_SIGNING_KEY` from the Mailgun dashboard (HTTP webhook signing key, not the
   API key).

### Brevo (outbound domain authentication)

1. Add `PLATFORM_MAIL_DOMAIN` as a sender domain in Brevo and complete their domain-authentication
   flow: SPF (a `TXT` record authorizing Brevo's sending IPs), DKIM (Brevo-provided `CNAME`/`TXT`
   records), and DMARC (a `_dmarc` `TXT` record — at minimum `p=none` while establishing
   reputation, tightened later).
2. Confirm DKIM/SPF/DMARC show as verified in Brevo's dashboard before sending anything but test
   mail — an unaligned sender is exactly what makes AC-B2 fail on a real recipient's mail client.
3. Note the account's real daily send cap and attachment size limit
   (`outboundMail.senderCapabilities()`) and set `ATTACHMENT_MAX_BYTES` and
   `BROADCAST_DAILY_CAP`/the per-tenant `daily_send_budget` from the real numbers, not the
   defaults above.
4. Point Brevo's webhook (delivered/bounce/complaint events) at
   `https://<APP_BASE_URL>/hooks/delivery/<DELIVERY_WEBHOOK_PATH_SECRET>` and set
   `BREVO_WEBHOOK_TOKEN` to match whatever shared-secret mechanism Brevo actually offers — the
   adapter's `verifyEventSignature` implementation has not been checked against a real Brevo
   webhook payload.

### 2b. Amazon SES (outbound; FD-3, R20-1..R20-8)

Decided in `docs/design/13-orchestrator-decisions.md` Round 20 on the Advisor memo `docs/design/19-advisor-ses.md` (read it: cost table, risks, the reasoning behind every choice here). Brevo stays configured as the fallback; nothing was removed.

**Verified here vs live-only.** There is no network to AWS from where this was built. Everything below the line "verified here" was proven against a fake SES client and hand-built SNS payloads; nothing on the right-hand side has been observed from AWS.

| Verified here (against the fake) | Only a live run can verify |
|---|---|
| Raw MIME shape: RFC 2047 Hebrew subject and display name, `List-Unsubscribe` (mailto + https) and `List-Unsubscribe-Post`, quoted-printable bodies, base64 attachments, CR/LF header injection refused, 7-bit-clean output | That Gmail/Outlook accept it with `dmarc=pass` and DKIM and SPF **aligned** (inbox placement) |
| `SendEmail` is called with `Content.Raw`, the configuration set, `FromEmailAddress` on the platform domain, and nothing else (no tags, no list management, no tracking) | That SES honours our `List-Unsubscribe` headers as written in Raw content (the memo's "custom headers" point is from memory) |
| SNS verification: SignatureVersion 1 and 2, tampered body / signature / timestamp, foreign `TopicArn`, every foreign `SigningCertURL` shape refused **before** any fetch, certificate cached with TTL, an X.509 validity window, SubscriptionConfirmation only for our topic and only to the allowlisted host | The **real SNS payload shapes and signatures** (every fixture is `unverified: true`), the real cert URL path, which SignatureVersion the topic actually signs with |
| Event parsing for Bounce (Permanent / Transient), Complaint, Delivery, Reject, DeliveryDelay, and the older `notificationType` shape; one event per recipient, id `SNS MessageId:recipient` | That simulator bounce and complaint events arrive and **suppress the address** end to end |
| Error mapping: throttling, daily quota, SendingPaused / AccountSuspended => platform halt, MessageRejected, auth, 5xx | The real exception names and messages AWS returns (the mapper matches on names and on `/daily|quota/`; both are from the documentation) |
| Boot refusal (OPEN, CLICK, tracking domain, VDM engagement, no bounce/complaint destination) and the 15-minute re-check before sends | That `GetConfigurationSet` + `GetConfigurationSetEventDestinations` return the fields we read (`TrackingOptions.CustomRedirectDomain`, `VdmOptions.DashboardOptions.EngagementMetrics`, `EventDestinations[].MatchingEventTypes/SnsDestination.TopicArn/Enabled`) |
| A mid-broadcast pause halts every broadcast, nothing goes `failed` or `dead`, one alert; the per-tenant breaker thresholds, isolation and operator resume | The **actual starting quota** and sending rate; that a real pause arrives as `SendingPausedException`; the feedback-forwarding behaviour (risk 3 in the memo) |
| A Brevo event is accepted and applied while SES is active; provider routing, secrets and 404s | A real NetFree/Rimon recipient receiving a broadcast and a 15 MB attachment |

**Founder steps for staging** (verbatim from the memo):

1. Create the AWS account with MFA on root. Create an IAM user or role limited to SES.
2. In `eu-central-1`, create a domain identity for `mg.swenlly.com`, publish the 3 DKIM CNAMEs, set custom MAIL FROM `bounce.mg.swenlly.com` (MX plus SPF). Keep `_dmarc` at `p=none`.
3. Create the configuration set with **only** Bounce, Complaint, Delivery, Reject and DeliveryDelay events to an SNS topic. Subscribe `https://<APP_HOST>/hooks/delivery/ses/<secret>` and confirm the subscription is "Confirmed".
4. Enable account-level suppression for BOUNCE and COMPLAINT.
5. Submit the production-access request as Marketing, using the wording above. Allow up to 96 hours or more.
6. While still in the sandbox, test with verified seed addresses and the SES mailbox simulator.

**Required founder step 3a (R21-2, AS-02): lock the SNS topic's publish policy.** SNS signature verification proves "AWS SNS signed this for our topic", not "SES sent it". Anyone who may `sns:Publish` to the topic can mint a validly signed Notification, so the topic's access policy must allow `SNS:Publish` **only** to `ses.amazonaws.com`, **only** for our own account. Never use the console's "Everybody" template. Replace `<REGION>`, `<ACCOUNT_ID>` and `<TOPIC>`, then set it as the topic's access policy (SNS console > the topic > Edit > Access policy, or `aws sns set-topic-attributes --attribute-name Policy`). Keep the owner statement so you can still manage the topic:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowSesPublishFromOurAccountOnly",
      "Effect": "Allow",
      "Principal": { "Service": "ses.amazonaws.com" },
      "Action": "SNS:Publish",
      "Resource": "arn:aws:sns:<REGION>:<ACCOUNT_ID>:<TOPIC>",
      "Condition": {
        "StringEquals": { "aws:SourceAccount": "<ACCOUNT_ID>" },
        "StringLike": { "aws:SourceArn": "arn:aws:ses:<REGION>:<ACCOUNT_ID>:*" }
      }
    },
    {
      "Sid": "OwnerManagesTopic",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::<ACCOUNT_ID>:root" },
      "Action": ["SNS:GetTopicAttributes", "SNS:SetTopicAttributes", "SNS:AddPermission", "SNS:RemovePermission", "SNS:DeleteTopic", "SNS:Subscribe", "SNS:ListSubscriptionsByTopic"],
      "Resource": "arn:aws:sns:<REGION>:<ACCOUNT_ID>:<TOPIC>"
    }
  ]
}
```

The code backs this up (events naming a message id we never issued are `unmatched`, counted, and alert as `delivery.unmatched_event`) but cannot replace it: this policy is the control that keeps a foreign publisher out. It cannot be checked from the app (the IAM policy below deliberately has no `sns:GetTopicAttributes`), so it is a go-live checklist item: re-read the policy in the console after saving it.

Notes the build adds to those steps: set the SNS topic's `SignatureVersion` attribute to `2`; the IAM policy needs `ses:SendEmail` on the identity **and** the configuration set, plus `ses:GetConfigurationSet` and `ses:GetConfigurationSetEventDestinations` on the configuration set (the boot check reads both); step 3 is enforced — the process will not start if the set has no enabled SNS destination to `SES_SNS_TOPIC_ARN` carrying BOUNCE and COMPLAINT, or if any destination carries OPEN or CLICK; never enable VDM engagement metrics or a custom tracking domain on this set. Subscribing the URL in step 3 needs the app running with `SES_REGION` and `SES_SNS_TOPIC_ARN` set (the route confirms the subscription itself, only for that topic and only by fetching a `https://sns.<region>.amazonaws.com/` URL).

**DNS** (also in `deploy/hetzner/README.md`): three `CNAME` records `<token>._domainkey.<mail domain>` -> `<token>.dkim.amazonses.com` (the three tokens are shown in the SES console), `MX 10 feedback-smtp.eu-central-1.amazonses.com` on `bounce.<mail domain>`, and `TXT "v=spf1 include:amazonses.com ~all"` on `bounce.<mail domain>`. The MAIL FROM domain **must** be a subdomain: `<mail domain>`'s own MX belongs to Mailgun (inbound).

**Go-live list (live-only checks; each needs evidence filed before real customers send through SES).**

| # | Check | Evidence |
|---|---|---|
| S1 | Gmail and Outlook inbox placement for a broadcast, `dmarc=pass`, DKIM and SPF aligned | headers of two received messages |
| S2 | A real NetFree/Rimon recipient receives a broadcast **and** a 15 MB attachment | screenshot / filter log |
| S3 | A real SNS payload for each of Bounce, Complaint, Delivery, Reject, DeliveryDelay (simulator addresses `bounce@`, `complaint@`, `success@`, `suppressionlist@simulator.amazonses.com`), captured and diffed against `apps/api/test/fixtures/providers/ses/`; replace the fixtures, flip `unverified` | the diff |
| S4 | The simulator bounce and complaint **suppress** the address end to end; the digest / suppression list shows them | suppressions rows |
| S5 | Which `SignatureVersion` the topic signs with, and the real `SigningCertURL` path (our check requires `https`, host `sns.<region>.amazonaws.com`, path ending `.pem`) | one captured message |
| S6 | Feedback forwarding: with it still on, do bounce notices go to the Return-Path / Source and reach the Mailgun route as inbound mail? Turn it off once SNS works (risk 3) | inbound quarantine empty of AWS notices |
| S7 | The actual starting quota and rate; set `SES_DAILY_QUOTA` and `SES_MAX_SEND_RATE` from them | console screenshot |
| S8 | A paused-account response has the name we map (`SendingPausedException` / `AccountSuspendedException`); if AWS uses another name for a pause, add it to `mapSesError` | the error from a support-assisted test, or AWS docs citation |
| S9 | The canary: with `CANARY_INTERVAL_MS` > 0 and `PROVIDER_OUTBOUND=ses` the attachment-lane canary mails `success@simulator.amazonses.com` (the default when `CANARY_RECIPIENT_EMAIL` is not set); confirm a `healthy` row and that the simulator mail raised no bounce | `lane_health` row |

**Switching to SES (R20-8).** Only between broadcasts with the queue drained: (1) no broadcast is `sending`/`scheduled`, and `SELECT count(*) FROM jobs WHERE state IN ('queued','running') AND kind='send_broadcast'` is 0; (2) deploy the SES variables with `PROVIDER_OUTBOUND=ses`, **keeping `BREVO_WEBHOOK_TOKEN`** so late Brevo events are still accepted (R20-4); (3) restart; the boot check runs — a refusal prints why and exits 78; (4) confirm `GET /healthz`, send yourself a broadcast. Attribution is per row (the send log is keyed by provider), so old Brevo events and new SES events each resolve against the right provider.

**Falling back to Brevo.** Same preconditions. Set `PROVIDER_OUTBOUND=brevo`, keep `SES_REGION` and `SES_SNS_TOPIC_ARN` (and leave the SNS subscription in place) so SES events for what was already sent keep arriving, restart. An SES halt (below) is keyed by provider, so it does not stop Brevo; clear it before switching back.

**A provider-wide pause (R20-5).** If AWS pauses sending for the account the first broadcast to hit it records a durable halt (`outbound_provider_halts`), puts the unsent recipient back untouched, and raises one critical `outbound.provider_suspended` alert (once per `ALERT_WINDOW_SECONDS`). Every broadcast, every tenant, then waits (re-checking every 15 minutes) and **nothing is failed or dead**. The alert's email leg travels over the paused provider, so **configure `OPERATOR_ALERT_WEBHOOK_URL`** (the webhook leg is queued even when the email fails). Clear it only after AWS has lifted the pause:

    npx tsx scripts/tenant-settings.ts --operator "<you> (<ticket>)" --clear-provider-halt ses --reason "<what AWS said>"

**The per-tenant breaker (R20-6).** A tenant whose rolling 24 h hard-bounce rate exceeds 3% or complaint rate exceeds 0.08% (at least 200 broadcast sends in the window; one complaint, on any mail, trips it below 1,250 sends; bounces of mailings are divided by mailings, and bounces of other mail by other mail, with their own 200) is paused: its broadcasts wait, other tenants send, the owner's next digest says so, and one `outbound.tenant_breaker` alert goes to the operator. The tenant cannot clear it (database trigger). Review the list with the owner (stale import? purchased list?), then:

    npx tsx scripts/tenant-settings.ts --operator "<you> (<ticket>)" --resume-outbound <slug> --reason "<what was fixed>"

**Daily limit per business.** Each plan has a daily figure (`plan_daily_limits`; proposed, for the founder to confirm). To raise or lower one business (audited; `plan` returns it to the plan):

    npx tsx scripts/tenant-settings.ts --operator "<you> (<ticket>)" --set-daily-limit <slug> --limit <number|plan> --reason "<why>"

The provider quota still bounds it. `boot.provider_quota_cannot_carry_plans` in the log means: raise the quota with the provider.

The breaker measures only from the resume instant on, so the same 24 hours do not re-trip it; held broadcasts continue on their next hourly re-check.

**Known limits.** Daily quota refusals re-probe hourly (SES's window is rolling, not a fixed reset); a `RateLimitedError` still spends the claimed recipient's send attempt (pre-existing behaviour for every provider), so keep `SES_DAILY_QUOTA` at AWS's real number and the F6 cap will stop sends before AWS does. `EmailTags` are not sent: the `tag` on a message is a debugging aid only.

### Google Drive / Zoho WorkDrive

See `docs/design/12-advisor-memo.md` §1–§2 and §5 for the full reasoning (account type, scope,
NetFree canary). In short: provision a Google **Workspace** account (not personal Gmail) with an
OAuth client scoped to `drive.file` only; provision the founder's paid Zoho WorkDrive team folder;
run the three 30-minute live tests in `README.md` §6 / the advisor memo §6.B before relying on
either lane for a real customer.

### 2a. Drive connect go-live checklist (architecture §1.1, R13-5 — binding)

**Do not set `GOOGLE_CONNECT_ENABLED=true` in production until every row here is checked.** This
is the FIRST time this product has had external (customer-facing) OAuth users, and Google's
publishing rules for that are materially stricter than the central account's own first-party
setup above.

| # | Item | Why it blocks go-live | Owner |
|---|---|---|---|
| G1 | Publishing status = **In production**, not *Testing* | A *Testing* app caps at 100 test users **and expires refresh tokens after 7 days** — a weekly, platform-wide, silent disconnection of every connected customer. UNVERIFIED for non-sensitive-only scopes (advisor memo §2) — do not find out in production. | founder |
| G2 | Brand verification complete: app name, 120×120 logo, support email, developer contact | Otherwise Google shows an "unverified app" interstitial — a conversion-killer and a support-call generator for a filter-cautious audience. **Lead time: days to weeks — start now.** | founder |
| G3 | Privacy policy + Terms URLs, live, on a verified authorized domain (`swenlly.com`) | A Google consent-screen requirement AND an Israeli-privacy-law duty (advisor memo §4) — must disclose that we hold a token to the customer's Drive and what we do with it (Google's Limited Use terms). | founder + counsel |
| G4 | Authorized redirect URI registered **exactly** as `${APP_BASE_URL}/api/integrations/drive/callback`, plus the loopback form for dev | Google matches byte-for-byte. Get this right before the first customer sees it, not after. | platform-engineer |
| G5 | A screenshot of the LIVE consent screen showing the granted scope list, filed in `docs/` | Proves to a future reviewer that only `drive.file` (+ `openid email`) was ever requested. | founder |
| G6 | The advisor memo §2 UNVERIFIED citations on file, plus a citation that `openid`/`userinfo.email` are non-sensitive for EXTERNAL users specifically | A stronger claim than the first-party central-account setup has been living on — verify before depending on it. | founder |

Recorded as a `docs/lessons.md` row, with the date each item actually closed, exactly like the
advisor's own live-verification items (§9 "Drive disconnected" procedure below is the runtime
half of this checklist).

**Quota probe and shared grants (R16, verify during the live go-live check).** (1) `about.get` under
the `drive.file` scope is listed by Drive's reference as permitted but UNVERIFIED live: if the daily
check's probe gets 403 on a real account, a full Drive simply never clears itself (the safe
direction) -- confirm once with a real account that `customer_credential_check.quota_probe_failed`
does not appear in the logs. `DRIVE_QUOTA_HEADROOM_BYTES` (default 50 MB) is the free space a
degraded Drive must report before it clears. (2) A `/revoke` is never sent for a Google account a
live connection (any tenant) still holds; the secret is destroyed locally and
`integration.grant_discarded_not_revoked` is audited. If a customer asks you to remove Swenlly's
access in that situation, they remove it at myaccount.google.com/permissions. (3) A central-Drive
failure raises ONE `integration.central_drive_unavailable` per account per alert window (not per
tenant) and the affected jobs retry with backoff, ending in `jobs.state='dead'` if the Drive is not
fixed in time; there is no automatic re-queue of dead jobs.

**Go-live step: verify `about.get` under `drive.file` (R18-2, binding before the flag flips).** With a
real customer-style account on `drive.file`, fill it (or use a test account at its cap), connect it,
let the daily check run, and confirm one of: (a) `customer_credential_check.quota_probe_failed` does
NOT appear and the quota code clears once space is freed -- the probe works; or (b) `about.get`
answers 403 `insufficientPermissions` and an `integration.quota_probe_unavailable` alert fires -- the
probe is refused for scope, so **no full Drive will ever clear on its own** and the manual clearer
below is the only way out. Record which, with the date, in `docs/lessons.md`. A scope refusal never
clears anything (the row stays `degraded`, the safe direction); it raises
`integration.quota_probe_unavailable` once per account per alert window (reconnect: once per tenant
per window).

**Manual clearer for a quota degradation (R18-2).** `storage_quota_exceeded` is sticky: a later
`auth`/`sharing_forbidden`/revoke never replaces it (the newer code is kept in
`storage_accounts.last_error_detail`), and a reconnect of the same Google account re-probes whenever
that account's most recent row, in ANY status, carried it. Only the quota probe, a successful byte
write, or this operator command remove it (migration 0251's trigger refuses every other writer).
First confirm in the customer's own Drive that space was actually freed (a wrong clear costs one
failed upload, then it re-degrades), then:

    npx tsx scripts/tenant-settings.ts --operator "<name / ticket>" \
      --clear-drive-degradation <tenant-slug> --reason "<why it is safe to clear>"

It refuses without `--reason` and without `--operator`, returns the tenant's one `degraded` row to
`active`, and writes an `integration.degradation_cleared_by_operator` audit row with the reason and
the operator string.

**A recipient Google refuses (R18-1, narrowed by R19-2).** A 403 on the share call whose reason is not
account-level (`insufficientFilePermissions`: the only one that cannot depend on who the recipient is;
`domainPolicy`, `cannotShareTeamDriveWithNonGoogleAccounts` and
`teamDrivesSharingRestrictionNotAllowed` are per-recipient since R19-2/R19-2a) is about that ONE recipient: it is stamped on the request
(`file_requests.recipient_refused_at`), the owner's daily digest says "N recipients could not be shared
from your Drive" (a count, never an address), the account is NOT degraded and nobody is paged. That
request is not served from the Drive; the delivery falls through to the next lane (e.g. the attachment
lane) or ends in the ordinary "lane unavailable" refusal mail. Unknown 403 reasons are deliberately
treated as per-recipient: if Google starts answering an account-level condition with a reason not in
the list, the symptom is a rising digest count with no degraded account -- add the reason to
`ACCOUNT_LEVEL_SHARING_REASONS` in `domain/sharing/engine.ts` only if it cannot depend on the recipient.

**Repeated refusal is an account signal (R19-1).** When one customer Drive refuses **3 or more distinct
recipients within 24 hours**, `integration.drive_sharing_refusals` is raised once per (account, alert
window) with `{ count }` only (never an address), and that tenant's digest line changes to "your Drive
is refusing shares (N)" instead of blaming recipients. The account is **not** degraded (R18-1 stands:
one requester can never degrade a Drive). What to do: look at the owner's Drive sharing settings (an
external-sharing policy, a shared-drive restriction, the Workspace allowlist) with the owner; if the
reason is one nobody has listed, capture the 403 body (L3 below) and decide whether it belongs in
`ACCOUNT_LEVEL_SHARING_REASONS`. Files above the attachment limit have no other lane while this lasts.

**Probe refused: two codes (R19-3).** `integration.quota_probe_unavailable` carries `detail.code`:
`probe_scope_refused` (403 matched a scope/permission token in either error envelope) or
`probe_forbidden_unclassified` (a 403 that matched none: fail loud, not silent; capture the body and
extend `SCOPE_REFUSAL_REASONS` in `domain/integrations/driveQuota.ts` if it is a scope refusal). Both
leave the row `degraded`; the manual clearer applies to both.

**L3 -- capture real 403 bodies (R19-1, live-only, before the flag flips).** With real accounts, trigger
each of: (a) a recipient Google refuses on an ordinary My Drive file; (b) a Workspace whose admin has
external sharing off, sharing to an outside address; (c) a shared-drive item shared to a non-Google
address. For each, record the HTTP status, which envelope (`errors[]` or `status` + `details[]`) and the
exact `reason` token(s), file the three bodies (addresses redacted) in `docs/`, and confirm the
classification: (a) and (c) must be per-recipient, (b) must count toward the R19-1 threshold, and
`insufficientFilePermissions` must be re-judged against the real body (R19-2a's comment in
`engine.ts` states the reasoning).

**Before any of the above:** `scripts/boot-check-drive.ts` is the Drive tier's own boot-check —
additive to `scripts/boot-check.sh`, never a replacement for it. It boots a REAL `main.ts`
subprocess (`ROLE=both`, `NODE_ENV=test` — never `production`, since architecture §1.5/§6.1's
fail-closed rules correctly REFUSE the `GOOGLE_OAUTH_*_URL`/`GDRIVE_*_URL` overrides and a
non-https `APP_BASE_URL` once `NODE_ENV==='production'`, which is exactly what this phase needs)
with `GOOGLE_CONNECT_ENABLED=true` against `test/helpers/fakeGoogleServer.ts`, and drives a full
browser-shaped cycle through the real HTTP boundary: connect → Google's authorize/consent →
callback → upload a file too large for the attachment lane → a real, Mailgun-signed subscriber
request (`adapters/fakes/fakeInbound.ts`) → the worker's own tick grants a copy through the
connected account, recorded as provider `'gdrive'` (asserted against `file_shares`/`file_copies`
under the exact `SET LOCAL app.tenant_id` scoping `db/pool.ts`'s `withTenant()` uses, never
`swenlly_system` — `file_shares`/`file_copies` are TENANT-class, per `db/policies/rls.sql`) →
disconnect → the `revoke_storage_credential` job reaches the fake server's `/revoke`.

**What this actually proves, corrected (`docs/review/34-qa-drive.md` §4 — a prior revision of this
section overclaimed here, and the claim went uncorrected until this fix round):** the OAuth
connect/callback/disconnect/revoke traffic in this cycle is REAL HTTP against
`test/helpers/fakeGoogleServer.ts`'s authorize/token/revoke endpoints — that part is exactly what
it says. The DELIVERY step is not: this script spawns `main.ts` as a separate OS process wired
purely through environment variables, and `config.ts`'s own liveness interlocks (correctly,
deliberately) make it impossible to select `PROVIDER_PRIVATE_SHARE=gdrive` (a "live" provider mode)
together with the `GDRIVE_*_URL`/`GOOGLE_OAUTH_*_URL` test overrides under ANY `NODE_ENV` — `test`
refuses every live provider outright, and every OTHER `NODE_ENV` refuses those overrides on a live
deployment (AppSec H-1's own fix, `docs/review/32-appsec-drive.md`). So the delivery step runs
through `adapters/fakes/fakePrivateShare.ts` (the in-memory fake), which writes `provider='gdrive'`
as its own bookkeeping label — a real fact about which LANE ran, not evidence of a Drive v3 HTTP
round-trip. The apparatus that proves the REAL `adapters/gdrive/privateShare.ts` adapter against
this SAME fake server end to end is `test/helpers/driveApp.ts#createDriveTestApp` (in-process port
substitution after `buildPorts()` returns — not available to a spawned subprocess), exercised by
every `RT5-*`/`QA3-02` acceptance test and `test/contract/gdrive-oauth.contract.test.ts`. Treat this
script as proof of the OAuth lifecycle plus the ROUTE/worker/job wiring around it, not as evidence
that a Drive upload/copy/share HTTP call ever left the process.

**Seed prerequisite:** the database passed to this script must be migrated (`npm run db:migrate`)
**and seeded** by `scripts/seed-dev.ts` — the script signs in as `owner@example.com` /
`swenlly-dev-password`, which only exists after seeding. Neither step runs inside this script
itself, same rule `boot-check.sh` follows.

```
PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/boot-check-drive.ts <database>
```

---

## 3. The purge-job / canary schedule (decision G4, closed in fix round 2; extended by the
## deploy-readiness pass with `purge_jobs` and `lane_canary`)

**Corrected from an earlier revision of this section, which said this was still missing — it is
not.** `jobs/worker.ts`'s own tick enqueues every kind below once per `PURGE_INTERVAL_MS` window
(default 1 h), keyed by the window index (`window-<floor(now/interval)>`); migration `0100`'s
`jobs_idempotency_window_forever` index — not this process, and not any in-memory throttle — is
what makes "enqueue at most once per window" a database property under any number of workers.
**A `ROLE=worker` (or `both`) process must be running for any of this to happen; a `web`-only
deployment schedules none of it.**

```
purge_pending_subscribers   →  purgePendingSubscribersHandler   (AC-S5)
purge_raw_inbound           →  purgeRawInboundHandler            (A4 short clock)
purge_webhook_nonces        →  purgeWebhookNoncesHandler         (RT-08 — runs with the app clock)
purge_outbound_sends        →  purgeOutboundSendsHandler         (E4)
purge_jobs                  →  purgeJobsHandler                  (the `jobs` table's own retention — `JOBS_TTL_DAYS`)
purge_rate_counters         →  purgeRateCountersHandler          (RT4-07, fix round 7B — `RATE_COUNTERS_TTL_HOURS`, default 2h)
purge_oauth_authorizations  →  purgeOauthAuthorizationsHandler   (Drive connection tier, architecture §1.3 — a no-op DELETE regardless of GOOGLE_CONNECT_ENABLED, scheduled unconditionally like the sweeps above)
```

**`lane_canary` (S-6 / advisor memo §5) is scheduled the SAME WAY — the identical window-key
mechanism, migration 0100's index doing the same "once per window" work — but on its OWN
interval (`CANARY_INTERVAL_MS`) and its OWN default: `0`, DISABLED, unlike the six kinds above.**
A purge sweep is silent (it only deletes expired rows, so scheduling it unconfigured is harmless);
a canary makes REAL provider calls with observable side effects every time it runs (mail sent, a
share granted, a link minted) — so, like `INBOUND_AUTHRESULTS_VERIFIED` and `TRUST_PROXY`, an
operator must deliberately set `CANARY_INTERVAL_MS` before it runs at all. See below.

**`customer_credential_check` (architecture §5.3) rides the identical `CANARY_INTERVAL_MS`
window** — its own real provider call (one token-endpoint round trip per connected customer
account, no Drive write) — and is added to the schedule only when `GOOGLE_CONNECT_ENABLED=true`
(nothing to check otherwise). **Known residual, stated plainly:** this shares `lane_canary`'s
interval rather than its own daily cadence; a dedicated dead-man's-switch alert for this specific
check (the advisor's "the heartbeat not running at all" class) is not built in this pass — see the
backend engineering report for the Drive connection tier.

`purge_webhook_nonces` must always run through `purgeWebhookNoncesHandler`, never by calling the
SQL function `purge_expired_webhook_nonces()` directly from an ad hoc script or a raw `psql` cron
entry — the handler is what threads the application's own injected clock through, which is the
entire RT-08 fix (§1 above). An hourly cadence is more than sufficient for every kind above at MVP
volume; do not schedule tighter than the smallest TTL involved (600s/1500s for the nonce sweep)
divided by a comfortable safety margin.

**`purge_jobs` and migration 0100, read together before touching either:** every kind above
schedules itself with a `window-*` idempotency key, which migration `0100` makes claimed FOREVER
for its `kind` — `purge_jobs` (migration `0122`) is the one job that deletes rows from the very
table carrying those keys, including its own. It reinterprets a `window-<n>` row's implied time
using the CURRENT `PURGE_INTERVAL_MS`, so raising that value later cannot cause the scheduler to
silently re-open an already-purged window. See `db/migrations/0122_jobs_retention.sql`'s header
for the full argument; do not "simplify" this to a plain age check.

**The delivery-lane canary (`lane_canary`, S-6 / advisor memo §5):** once `CANARY_INTERVAL_MS` is
set to a real value (it does nothing at the `0` default), each ENABLED lane (`LANE_*_ENABLED`) mints a fresh
canary artifact and verifies what can be checked in-process — see
`apps/api/src/domain/delivery/canary.ts`'s header for exactly what each lane's canary does and
does not prove. Two operator responsibilities this creates:

- **`CANARY_RECIPIENT_EMAIL` must be a real, monitored inbox** in staging/production — the
  default (`canary@swenlly.invalid`) is deliberately not deliverable, so an operator who never
  set this will see every private-share/attachment canary fail loudly rather than "pass" against
  a mailbox nobody reads.
- **`CANARY_FETCH_PROXY_URL` is unset by default**, which means the public-link canary fetches
  the Zoho link directly from wherever this process runs — almost certainly NOT behind NetFree.
  A pass under the default config proves the link resolves at all; it does **not** prove a
  filtered-internet recipient can open it. Advisor memo §5 names the real fix (a filtered-egress
  agent reporting back by email) as a separate, not-yet-built piece of work — until it exists,
  read a green `lane_canary` for `public-link` as "the link is live", not "NetFree still whitelists
  it".
- A failed canary today writes a `critical` anomaly (`delivery.lane_canary_failed`) and a
  `lane_health` row — visible via §5 below and `GET /healthz`'s additive `worker.laneHealth`
  field — but **pages nobody**. `reportCanaryFailure` in `canary.ts` is the documented seam a
  parallel `alerts` workstream wires a real notification onto; until that lands, someone has to
  be looking at `/healthz` or the anomalies table for this to mean anything operationally.

---

## 4. `storage_accounts` failover procedure (ADV4 / advisor §3)

One Google account and one Zoho account serve every tenant today (the locked MVP model) — a
suspension of either is a platform-wide outage for that lane. The schema was built from
migration `0002` specifically so recovering from this is a data operation, not a migration:

```sql
-- storage_accounts (id, provider, kind, display_name, credential_ref, root_folder_id, status, ...)
-- status: active | degraded | suspended | retired
```

`findActiveStorageAccount(tx, provider, kind)` (`apps/api/src/db/repositories/files.ts`) is the
**only** place a storage account is looked up, and it selects the oldest row with
`status = 'active'` for the given `(provider, kind)` pair. Nothing in the codebase holds a
singleton client or reads a credential from a bare global — every credential is resolved by
looking up `credential_ref` (a secret-manager key name, never the secret itself) on the row this
function returns.

**The procedure, when the primary account is suspended, throttled account-wide, or its
credentials are revoked:**

1. **Provision the standby in advance, before you need it** (do this now, not during an
   incident): a second Google Workspace account and a second Zoho account, credentialed,
   verified working (upload → share → confirm a real recipient can open it), and otherwise idle.
   Do **not** share a payment method, recovery phone, or recovery email with the primary account
   — correlated suspension is a real Google/Zoho failure mode (advisor memo §3).
2. **Insert the standby's row**, `status = 'active'`, before touching the primary:
   ```sql
   INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id, status)
   VALUES ('gdrive', 'private_share', 'standby drive', 'GOOGLE_OAUTH_REFRESH_TOKEN_STANDBY', '<folder-id>', 'active');
   ```
3. **Mark the primary suspended**, in the same maintenance window:
   ```sql
   UPDATE storage_accounts SET status = 'suspended' WHERE id = '<primary-id>';
   ```
   Because `findActiveStorageAccount` orders by `created_at ASC` and filters on `status='active'`,
   every **new** `deliver_file` job from this point forward resolves to the standby automatically
   — no code deploy, no restart. Every reference to a file's location already goes through
   `(storage_account_id, external_id)`, never a bare provider id, so nothing needs backfilling for
   new activity to work.
4. **Re-provision what was live on the primary**, paced. Existing `file_copies` rows pointing at
   the suspended account are untouched by step 3 — recipients who already have a share keep it
   (this is the same "retire ≠ revoke" property the Sharing Engine already relies on, decision
   A5). For files that are still actively being requested, run a background job that
   `files.copy`s each active copy to the standby account, updates the `file_copies` row's
   `storage_account_id`/`external_id`, and re-issues grants for recently-active recipients — at
   the same `SHARE_PACE_PER_MINUTE` the Sharing Engine already uses for a fresh copy, never
   bulk-blasted (re-sharing 300 recipients in an hour is exactly the velocity pattern that got the
   primary account suspended in the first place). **This re-provisioning job does not exist yet in
   this codebase** — it is a straightforward composition of `domain/sharing/engine.ts`'s existing
   `copy`/`addViewer` primitives against a target `storage_account_id`, but nobody has written the
   "for every active copy on account X, migrate to account Y" driver. Build it before you need it,
   not during the outage.
5. **Degrade loudly while re-provisioning**, not silently: the email-only lane should answer a
   request mid-migration with an honest "your file is being prepared, you'll receive it shortly"
   reply rather than a slow or failed grant with no explanation. This is a product-behavior change
   to `domain/filerequest/`, not yet built.
6. **Say the real number to the customer.** With one account (even with a warm standby), RTO is
   realistically hours, not minutes — set that expectation in advance, not during the incident.

**Detection, before any of the above:** none of this fires automatically today. The advisor memo
(§3) recommends a storage-account heartbeat job every 15 minutes — a real round-trip (create a
canary file, grant a permission, read it back, delete) per account, alerting on any 401/403, any
`ShareQuotaExceededError`-class error *on the canary itself* (meaning the whole account, not one
file, is throttled), quota above 80%, and the heartbeat not running at all (a dead-man's switch).
**This heartbeat job does not exist in this codebase.** Until it does, the only detection signal
is a real customer's file-request failing, or account-suspension email from the provider.

---

## 5. Reading the audit log and anomalies

**`audit_log`** (append-only by GRANT *and* trigger — `swenlly_app` has no UPDATE/DELETE on it at
all) is the record of every decision the system makes: `subscribe.requested`,
`subscribe.confirmed`, `unsubscribe.applied`, `broadcast.sent`, `file_request.approved`,
`webhook.rejected`, and more — every action is written with `dmarc_result`, `trust_basis`,
`actor_type`/`actor_email`, and the relevant `subscriber_id`/`broadcast_id`/`file_id`. Query it
directly with `psql` for an ad hoc investigation, scoped to one tenant:

```sql
SELECT occurred_at, action, decision, actor_email, dmarc_result, detail
  FROM audit_log
 WHERE tenant_id = '<tenant-uuid>'
 ORDER BY occurred_at DESC LIMIT 100;
```

The dashboard's own read path is `GET /api/activity` (`domain/dashboard/feed.ts`'s `ACTION_MAP`),
which is the single place that turns an `audit_log.action` into a user-facing feed event — **an
action added to `audit_log` without a matching row in `ACTION_MAP` is invisible to the owner**
(this is exactly the "invisible automation" risk the PRD names as risk 3; treat a missing map
entry as a shipping bug, not a cosmetic gap). `GET /api/activity/messages/:id` re-renders the exact
outbound message text for a given `mail.sent` audit row, from the same template code that sent it
— nothing is stored as a second, unretained copy of a message body.

**`anomalies`** is the dashboard's "something is wrong" surface (AC-I2/AC-I4/AC-D1) — a
partial-unique index (`tenant_id, kind, scope_key` where `acknowledged_at IS NULL`) collapses a
200-message spoofed-request flood into **one row** with `occurrences = 200`, rather than 200 rows
nobody will read. Kinds: `inbound.quarantined`, `inbound.rate_limited`, `inbound.unresolvable`,
`webhook.bad_signature`, `webhook.replay`, `mail.send_failed`, `delivery.unattributable`,
`broadcast.send_failed`, `delivery.lane_canary_failed` (S-6 — `tenant_id IS NULL`, a platform-wide
fact, not a tenant's). `swenlly_app` holds `SELECT`/`UPDATE` (an owner can acknowledge one) but
no `INSERT` — an anomaly can only ever be raised from the system pool, never from a tenant request
path.

```sql
SELECT kind, severity, scope_key, occurrences, first_seen_at, last_seen_at, detail
  FROM anomalies
 WHERE tenant_id = '<tenant-uuid>' AND acknowledged_at IS NULL
 ORDER BY last_seen_at DESC;
```

**Redaction, when reading application logs (Pino, JSON) rather than the database:** field names
`email`, `from`, `fromAddress`, `to`, `recipient`, `recipientEmail`, `address`, `sender`,
`ownerEmail`, `requesterEmail`, `subject`, `body`, `textBody`, `strippedText`, `rawBody`, `raw`,
`authRaw`, `password`, `token`, `confirmToken`, `unsubscribeToken`, `signature`, `apiKey`, `secret`
are redacted wherever they appear in a logged object, at the root and up to two levels of nesting
(`apps/api/src/lib/logger.ts`); `req.headers.authorization` and `req.headers.cookie` are redacted
explicitly on top of that list. The database is the durable, non-redacted record — logs are an
operational aid, not a second audit trail, and are not where PII should ever be recoverable from.

---

## 6. Running the retention purges by hand

Each purge is a plain SQL function in `db/migrations/0009_retention.sql` /
`0040_job_lease_and_outbound_retention.sql` / `0061_webhook_nonce_retention_clock.sql` /
`0122_jobs_retention.sql`. The normal path is via the job handlers
(`apps/api/src/jobs/handlers/purge.ts`), scheduled automatically per §3; for an ad hoc run outside
that schedule, connect as the appropriate role and call the function directly.

```sql
-- Tenant-scoped: run inside a transaction with app.tenant_id set (i.e. via withTenant), once per
-- tenant. AC-S5 — unconfirmed sign-ups past their TTL.
SELECT purge_expired_pending_subscribers();

-- Tenant-scoped, same connection shape. F4 — never removes a record still backing an ACTIVE
-- subscriber, whatever retain_until says.
SELECT purge_expired_consent_records();

-- Tenant-scoped. E4 — never removes a send row whose address still has live consent evidence.
SELECT purge_expired_outbound_sends(make_interval(days => 400));  -- match OUTBOUND_SENDS_TTL_DAYS

-- System-scoped (swenlly_system / withSystem): A4 — nulls the raw body, keeps the row skeleton
-- (so provider-retry idempotency on provider_message_id survives).
SELECT purge_expired_raw_inbound();

-- System-scoped. RT-08: ALWAYS call this via purgeWebhookNoncesHandler in production so it is
-- given the application's own clock — calling it bare, as below, uses SQL now() and is exactly
-- the out-of-band path the RT-08 fix does not protect. Fine for manual inspection; do not put
-- this bare call in any cron entry.
SELECT purge_expired_webhook_nonces();  -- p_now defaults to now(), p_retention_seconds to 1500

-- System-scoped. Fixed-window rate counters older than the window are meaningless.
SELECT purge_old_rate_counters(interval '1 day');
```

`purge_expired_pending_subscribers()` and `purge_expired_consent_records()` and
`purge_expired_outbound_sends()` are `SECURITY INVOKER` and read/write only the tenant-scoped
tables RLS already bounds them to — running one against the wrong tenant's connection is
structurally impossible, not merely discouraged.

---

## 7. Backup / restore of PostgreSQL

**Fix round 6C closes the gap the critic named twice** (`docs/review/29-critic-final.md` §S-2 and
§(a) item 8: "the backup a gate that has been observed to work"). Before this round, nothing had
ever actually restored a Swenlly database — the procedure below existed only as a plan. It has now
been RUN, for real, end to end, by `scripts/restore-drill.sh`, and it was made to **fail on
purpose first** (CLAUDE.md §3), then made to succeed. Everything below is the drill's own commands
and the drill's own observed output, not a hypothetical.

**Standing infrastructure** (unchanged, still the target): **managed Postgres with point-in-time
recovery (PITR)** for staging/production (`docs/design/10-architecture.md` §7.4 — use the hosting
provider's native PITR, not hand-rolled WAL archiving, unless self-hosting is a hard requirement),
plus **logical backups** (`pg_dump --format=custom`) as a second, independent line of defense, on a
schedule that respects the retention clocks in §1 — a very old backup restored over a *live*
database would resurrect rows the retention jobs had correctly purged (restoring long-expired
`webhook_nonces`/`inbound_quarantine` rows is harmless; restoring a stale `subscribers`/
`consent_records` copy over a live one is not — reconcile by primary key, never a blind overwrite,
if you ever restore into a running system). **Migrations are forward-only and checksummed**
(`scripts/migrate.ts`) — restore into a *fresh* database at the matching schema version, or before
replaying any newer migrations.

### 7.1 The procedure, in the order it must run

1. **`pg_dump --format=custom` — AS THE CLUSTER SUPERUSER, not `swenlly_owner`.** This is
   load-bearing, discovered by running the drill, not by inspection: `db/policies/rls.sql` FORCEs
   row-level security on every dual-scope table (`anomalies`, `inbound_messages`, `jobs`,
   `audit_log`, …) **deliberately including the table owner** (that file's own header: "the
   migration role cannot read tenant rows either. That is deliberate."). `pg_dump -U swenlly_owner`
   fails outright: `ERROR: query would be affected by row-level security policy for table
   "anomalies"`. A backup role needs BYPASSRLS (the cluster superuser has it structurally); it must
   never be `swenlly_owner`.
2. **Restore into a *fresh* database at the matching schema version.** `CREATE DATABASE <name>
   OWNER swenlly_owner`, then `pg_restore` into it (also as the superuser — it recreates every
   object with the ownership/`GRANT`s the dump captured, which requires the target roles to
   already exist — see step 3).
3. **`db/roles/roles.sql` must already be applied to the target cluster before the restore, and
   `db/roles/test-roles.sql` must NEVER be.** `db/roles/roles.sql` defines `swenlly_owner` /
   `swenlly_app` / `swenlly_system` at the CLUSTER level, not inside the dump — a
   `pg_dump`/`pg_restore` of one database does not recreate cluster-level roles. **Verified by
   making this fail on purpose first**: restoring into a cluster where `roles.sql` has never run
   fails immediately and loudly, on every restored object: `pg_restore: error: could not execute
   query: ERROR: role "swenlly_owner" does not exist` (repeated once per table/grant — the drill's
   own run showed 30+ such lines). `db/roles/test-roles.sql` grants the cluster-wide
   `pg_signal_backend` role (the TEST HARNESS's own `DROP DATABASE ... WITH (FORCE)` teardown needs
   it; nothing in production does — Should-fix 1, `docs/review/26-code-review-2.md`) and must never
   reach a restored database; the drill asserts this directly (`pg_has_role('swenlly_owner',
   'pg_signal_backend','member')` is `false` after applying `roles.sql` alone).
4. **Re-apply `db/policies/rls.sql` — AS `swenlly_owner`, NOT the superuser.** Also load-bearing,
   also found by running the drill (its first full attempt 500'd on login): `rls.sql`'s blanket
   `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC` only touches objects the *connecting*
   role owns. Run by `swenlly_owner` (the only caller `scripts/migrate.ts` — the only prior caller
   of this file — has ever used) it silently skips functions it does not own, e.g. `citext_eq()`
   (owned by whichever role's session ran `CREATE EXTENSION citext` — after a superuser-run
   `pg_restore`, that is the superuser). Run by a superuser the SAME `REVOKE` also strips PUBLIC's
   execute grant on `citext_eq()`, and nothing re-grants it: every `citext` comparison (every email
   lookup — login, subscriber, tenant slug) then fails with `permission denied for function
   citext_eq`. **Recorded in `docs/lessons.md`.**
5. **`npx tsx scripts/migrate.ts --database <restored> --status`: confirm nothing is PENDING.**
   `--status` is read-only — it never re-applies `rls.sql` itself, so this step cannot mask step 4.
6. **Re-run the tenant-isolation + RLS-coverage assertions against the restored database before
   trusting it with traffic** — `apps/api/test/integration/restore-isolation.test.ts` does exactly
   this automatically, in CI, on every push (part of `npm run test:db`); running it by hand against
   a real restore is `SWENLLY_TEST_TEMPLATE=<n/a, see file> PGHOST=... PGPORT=... npx tsx --test
   apps/api/test/integration/restore-isolation.test.ts` — or, for a genuine end-to-end rehearsal on
   a scratch cluster (not the running production database), `bash scripts/restore-drill.sh`.
7. **Boot-check the restored database** (`scripts/boot-check.sh <restored-db>`) before it takes
   real traffic — the drill runs this as its own last phase, including the `ROLE=worker` checks
   added by this same round (§7.5).

**O-1 (`docs/review/35-red-team-drive-pass2.md`, R15-6): the schema-level GRANT list is per-database
and lives in `scripts/db-up.sh`'s `create_db_if_missing`, never in `db/roles/roles.sql`** —
`GRANT ... ON SCHEMA public` cannot be issued against `postgres` (where `roles.sql` runs) and take
effect on a different database. `swenlly_secrets` used to be MISSING from that function's
`REVOKE ALL ON SCHEMA public FROM PUBLIC` / `GRANT USAGE ON SCHEMA public TO ...` pair, so a
cluster built (or a database restored, via `scripts/restore-drill.sh`'s identical SOURCE_DB block)
by the exact documented procedure produced a Drive tier that could not read
`storage_account_secrets` — every table-level `GRANT` in `db/policies/rls.sql` for that role was
correct and unreachable. Fixed in `scripts/db-up.sh`, `scripts/ci-local.sh` and
`scripts/restore-drill.sh` (all three run this same REVOKE/GRANT pair); the restored database needs
no separate fix because `pg_dump`/`pg_restore` carry a schema's ACL as part of the dump.
`apps/api/test/arch/secretsSchemaGrant.test.ts` is the standing gate: it connects as
`swenlly_secrets` and fails loudly (`permission denied for schema public`) the moment this
regresses.

### 7.2 `scripts/restore-drill.sh` — run it, don't just read it

Rehearses the whole procedure above end to end on a **scratch Postgres cluster** (its own data
dir/port/socket — never the shared dev/test cluster; `db:reset`/`db-up.sh`/`db-down.sh` are never
invoked), dumping from the shared cluster's own migrated+seeded database (read-only; the one
throwaway database the drill itself creates for the dump is dropped again at the end):

```
bash scripts/restore-drill.sh
```

**Actually run, this round, end to end — the output below is real, not illustrative:**

```
phase 1: create + migrate + seed the dump source (swenlly_r6c_restore_source, on the shared cluster)
phase 1: pg_dump --format=custom swenlly_r6c_restore_source -> /tmp/tmp....dump (as postgres — see comment above)
  ok    dump written (192870 bytes)

phase 2: initdb + start the scratch cluster (PGDATA=/var/lib/pgtest-restore-r6c PGPORT=55490 PGSOCK=/tmp/pgsock-restore-r6c)
  ok    scratch cluster is up

phase 3: restore WITHOUT roles.sql first — this must fail
  pg_restore exit code: 1
  ok    restoring without roles.sql fails loudly ("role \"swenlly_owner\" does not exist"), as it must

phase 4: apply db/roles/roles.sql (only)
  ok    swenlly_owner does NOT hold pg_signal_backend on the restored cluster (test-roles.sql was never applied)

phase 5: restore for real (swenlly_r6c_restored)
  pg_restore exit code: 0
  ok    pg_restore succeeded
phase 5: re-apply db/policies/rls.sql AS swenlly_owner (idempotent; docs/30-runbook.md §7)
  ok    db/policies/rls.sql re-applied cleanly, as swenlly_owner
phase 5: migrate.ts --status — nothing should be pending
  ok    migrate.ts --status: nothing pending

phase 6: boot-check.sh against the restored database (port 3xxxx)
  [... every boot-check.sh assertion, web (23) and worker (§7.5, 6 more) ...]
boot check: all checks passed
  ok    boot-check.sh passed every assertion against the restored database

restore drill: PASSED — the backup/restore path in docs/30-runbook.md §7 was proven end to end.

==> teardown
  scratch cluster stopped
  scratch data dir + socket dir removed
  shared-cluster source database dropped
  nothing left running.
```

38/38 checks passed on this run (real wall time: ~8-9s). The script also **soft-skips** (prints
why, exits 0 — not a failure) when it cannot run: no PostgreSQL 16 *server* binaries
(`initdb`/`pg_ctl` — `.github/workflows/ci.yml`'s runner installs client tools only,
`postgresql-client-16`) or when the local dev/test cluster it dumps FROM was never brought up. The
always-on, environment-agnostic proof of the restore path is §7.1 step 6's regression test, wired
into `npm run test:db` and therefore into CI on every push; this drill is the deeper local/operator
tool, and it, too, is wired into `scripts/ci-local.sh` and `.github/workflows/ci.yml` (soft-skipping
there, since neither brings up the local unix-socket cluster it needs as a source).

### 7.5 `ROLE=worker` boot-check (critic item 9, `docs/review/29-critic-final.md` §(a))

**The gap:** `scripts/boot-check.sh` — the "actually run the real process" gate, distinct from a
passing unit test — had only ever booted `ROLE=web`. The critic, verbatim: *"there is no
`ROLE=worker` boot check... `boot-check.sh` runs `ROLE=web` only, so the worker container's start
path, its liveness file and the new role-aware Docker healthcheck have never been exercised as a
process. I did it by hand today; nothing in the repo does."* `Dockerfile`'s own header: "One image,
two roles" — every deploy ships `ROLE=worker` containers, and until this round nothing automated
had ever booted one.

**The fix:** `scripts/boot-check.sh` now has a **phase 2** that boots a real `ROLE=worker` process,
in production mode, against the same seeded database as phase 1 (the web checks), on an explicit
non-default port (`$PORT + 1` — unused, no HTTP listener, but set anyway per every other phase's
own convention), and proves four things by RUNNING them:

1. `scripts/docker-healthcheck.mjs` — the literal command `Dockerfile`'s `HEALTHCHECK` runs —
   reports **unhealthy** before the worker has ever touched its liveness file (the gate observed to
   fail, per CLAUDE.md §3, before it is trusted), and **healthy** against the real file the worker
   then writes;
2. the worker's own liveness file goes fresh (< 10s old) once it is running — `jobs/worker.ts`'s
   `tick()` touches it on every completed pass;
3. a purge-window job the worker's own tick schedules (`PURGE_INTERVAL_MS` set to its allowed
   minimum, 1000ms, for this phase only) actually reaches `state='done'` **in the `jobs` table
   itself** — queried directly, not inferred from a handler's unit test (CLAUDE.md §3: "implemented
   is not wired");
4. the process shuts down cleanly on `SIGTERM` — the exact signal a rolling deploy sends.

**Actually run, this round** (`bash scripts/boot-check.sh <db>`, full output including the 23
existing web-phase checks — every one still passes, unchanged):

```
phase 2: ROLE=worker boot check
  ok    docker-healthcheck.mjs: ROLE=worker with no liveness file yet reports unhealthy (the gate can be seen to fail)
  ok    ROLE=worker: process started (pid 26084)
waiting for the worker liveness file (/tmp/tmp....) to go fresh …
  ok    ROLE=worker: the liveness file exists and is fresh (< 10s old) — the tick loop is turning
  ok    docker-healthcheck.mjs: ROLE=worker against the real, freshly-written liveness file reports healthy
waiting for a purge-window job to reach done in the jobs table …
  ok    ROLE=worker: a purge-window job (kind, idempotency_key='window-*') reached state=done in jobs — the scheduler is wired, not just implemented
sending SIGTERM to the worker (pid 26084) and waiting for a clean exit …
  ok    ROLE=worker: shut down cleanly on SIGTERM

boot check: all checks passed
```

Both the induced failure (step 1's negative case) and the five positive assertions passed on the
first run after the fix landed. Wired automatically into every existing `boot-check.sh` call —
`scripts/ci-local.sh` and `.github/workflows/ci.yml` needed no separate step; see `docs/design/
16-deploy.md` §8 for what remains unverified (Docker's own `HEALTHCHECK` timing/state machine —
still no daemon in this build environment) versus what this section closes (the command the
directive runs, and the process it inspects, both now genuinely exercised).

---

### 7.6 The compose topology on Hetzner (FD-2): `scripts/deploy/{backup,restore}.sh`

For the Hetzner deployment (`deploy/hetzner/README.md`, `docs/design/16-deploy.md` §9) the standing infrastructure above
("managed Postgres with PITR") is replaced by: Postgres 16 in a container, a **nightly** `pg_dump --format=custom` taken by the `backup`
sidecar **as the cluster superuser** (§7.1 step 1), **encrypted client-side** (`BACKUP_PASSPHRASE`) and pushed to Hetzner Object Storage,
the newest 14 kept. **There is no PITR: RPO is 24 hours.** The procedure is §7.1's, in the same order, run against the container by
`scripts/deploy/restore.sh <staging|production>`:

1. fetch the newest (or a named, or a local) dump and decrypt it into a private temp directory;
2. apply `db/roles/roles.sql` **only** (the script refuses to continue if `swenlly_owner` holds `pg_signal_backend`, i.e. `test-roles.sql` was ever applied);
3. `CREATE DATABASE <DB_NAME>_restored_<stamp> OWNER swenlly_owner` (never an existing name);
4. `pg_restore` as the superuser;
5. re-apply `db/policies/rls.sql` **as `swenlly_owner`** (§7.1 step 4: a superuser-run `REVOKE` strips `citext_eq()` and every email lookup then fails);
6. `migrate.ts --status`: nothing may be PENDING (a dump older than the running image will show PENDING; `--promote` applies them);
7. two catalog checks (no application role has BYPASSRLS/superuser; RLS-enabled tables are forced).

Without `--promote` the live database is untouched: this is the **monthly restore drill on the server**. With `--promote` (disaster recovery)
it stops `web` and `worker`, renames the live database to `<DB_NAME>_pre_restore_<stamp>` and the restored one to `<DB_NAME>`, runs `migrate`,
and starts the app again. Anything written after the dump is in the `_pre_restore_` database for you to reconcile by key (§7, opening paragraph: never a
blind overwrite). `scripts/restore-drill.sh` remains the full scratch-cluster rehearsal for a dev machine and is unchanged. A fresh server is
rebuilt as: same env files and passphrase → `first-boot.sh` (creates the roles, database and the `swenlly_secrets` grant, migrates) → `restore.sh --promote`.

## 8. What to do when a Drive quota/share error fires

Two different things can be meant by this, and they have different responses:

**"A single file hit its per-file share limit."** This is the expected, designed-for case — the
Sharing Engine (architecture §4, `domain/sharing/engine.ts`) already handles it automatically: the
`gdrive` adapter maps Google's `sharingRateLimitExceeded`-class error into the closed
`ShareQuotaExceededError`, the engine takes a transaction-scoped advisory lock per `(tenant, file)`,
provisions a fresh Drive copy via `files.copy`, retires the old one (existing viewers on it keep
working — retire is never revoke, decision A5), and grants the waiting requester on the new copy.
No operator action is needed. Confirm it happened correctly by checking
`GET /api/files/:id/recipients` for a `note: "copy:2"` (or higher) row, or querying `file_copies`
directly for more than one row against that `file_id`. **If a requester ever receives an error
instead of a file** — the one outcome AC-F5 promises never happens — that is a real bug: file it
against `domain/sharing/engine.ts`, not against the operator runbook.

**"The whole Drive account is throttled, suspended, or over its storage quota."** This is the SPOF
scenario — go to §4 (`storage_accounts` failover) above. The symptom is usually *every* file
request failing or timing out, not just one file's copy rotation, and/or a 401/403 from Google on
calls that used to work. There is currently no automated heartbeat that would catch this before a
customer does (see the "detection" note at the end of §4) — check the Google Cloud/Workspace
admin console directly for account-level warnings or suspension notices.

---

## 9. Known limits (accepted for the MVP — do not "fix" silently)

- **Brevo's free tier caps outbound at 300/day** (founder question F6, open). The effective daily
  cap is `min(BROADCAST_DAILY_CAP, the tenant's daily_send_budget, the real provider budget)` — on
  the free tier this means a single broadcast to 1,000 subscribers is paced over roughly four
  days. The dashboard reports this honestly (`PacedSend.nextWindowAt`/`estimatedCompletionAt`)
  rather than hiding it. Resolve by choosing a paid Brevo tier before any customer with a list
  larger than ~300 needs same-day delivery.
- **Per-file rate limiting is keyed on the request token, not the file id** (decision C3). The
  rate gate runs on `swenlly_system`, which by design holds no grant on `file_request_tokens` (a
  tenant table), so it cannot resolve a token to a file id before the auth/rate gates run. Since
  today's grammar mints one token per file, the buckets coincide in practice. If a future feature
  gives one file multiple live tokens, this stops being equivalent and needs revisiting —
  widening the system role's grant to fix a rate-limit key was explicitly rejected as the wrong
  trade (a `swenlly_system` read into tenant data is exactly the boundary RLS + GRANT exists to
  keep structurally impossible).
- **RT-08's residual**, restated precisely: the *scheduled* nonce-sweep path is now internally
  clock-consistent (§1 above) and closes the exploit the AI Red Team demonstrated. What remains
  unclosed **in principle** is that once a `webhook_nonces` row is genuinely gone — by any path,
  correctly-clocked or not — a replayed `(timestamp, token, signature)` triple grafted onto a
  different body is, by construction, indistinguishable from a first-time delivery of that triple.
  No column-level fix changes this; the actual defense is that only `purgeWebhookNoncesHandler`
  ever calls the sweep in this codebase, and it is now clock-consistent. Do not add a second
  caller of `purge_expired_webhook_nonces()` without re-reading
  `apps/api/test/acceptance/RT-08.webhook-triple-body-binding.test.ts`'s reasoning first.
- **No per-tenant upload storage quota** (appsec finding L-3). Upload size is bounded only by the
  global `INBOUND_MAX_BODY_BYTES` per request; there is no cumulative per-tenant cap. Content-
  addressed storage means this is an availability/cost concern, not a cross-tenant data exposure —
  flagged to product/platform as a pricing-model decision, not fixed here.
- **No per-tenant storage-account sharding, by design** (ADV4) — one Google account and one Zoho
  account serve every tenant. See §4 for the accepted-risk reasoning and the failover procedure.
- **The `outbound` (Brevo) adapter's CRLF-injection safety for free-text fields** (`ownerName` in
  the `From` display name) rests on Brevo's own JSON API correctly escaping the value — this
  codebase never constructs a raw SMTP/MIME header, so classic header injection is not exploitable
  *here*, but it has not been verified against Brevo's real API (appsec finding I-3). Worth a line
  in the Phase-9 live contract test.

---

## 10. Operator alerting and the quarantine-release path (S-3, `docs/review/25-critic.md`)

**Alerting.** Set `OPERATOR_ALERT_EMAIL` and/or `OPERATOR_ALERT_WEBHOOK_URL` (with
`OPERATOR_ALERT_WEBHOOK_SECRET`) to be paged on: a tenant's quarantine rate crossing
`ALERT_QUARANTINE_RATE_THRESHOLD` in an hour; quarantines piling up specifically *because*
`INBOUND_AUTHRESULTS_VERIFIED` is false (a distinct, louder class from ordinary flood noise — see
§1 above, this is the exact silent failure S-3 names); the platform-wide rate-gate circuit breaker
tripping; an adapter returning a `PermanentError` on any lane; the lease reaper reclaiming a job
from a dead worker; and the worker's own tick failing (almost always a database problem). **Both
vars are optional** — leaving them unset does not lose the anomaly, it only loses the page:
`domain/alerts/alerts.ts` always writes an `alert.raised` audit row; `config.ts` warns loudly (not
fails) at boot in production when neither is configured. Alerts dedupe to one per (class, tenant,
hour) — see `ALERT_WINDOW_SECONDS` — so a sustained problem pages once per window, not once per
occurrence. **Drive tier alert classes and audit actions (R16).** `integration.central_drive_unavailable` --
the PLATFORM's own Drive account failed (full, or rejecting our credential); raised once per
(account, error code, window) (not per tenant), affected jobs retry with backoff and end `dead` if it is not
fixed; act at once, it blocks every tenant on the central lane. `integration.quota_probe_unavailable` -- the quota probe was refused for
scope (`probe_scope_refused`) or answered a 403 nobody has classified (`probe_forbidden_unclassified`); a full Drive cannot clear itself, use the manual clearer (§2a). `integration.drive_sharing_refusals` -- one customer Drive refused 3+ distinct recipients in 24 h (count only); the account is not degraded; check the owner's sharing settings (§2a). `integration.drive_unavailable` --
a delivery fell back off one tenant's customer Drive (informational per tenant, once per window).
`integration.drive_degraded` (audit action) -- a customer account just moved to `degraded`, with
`errorCode` and HTTP `status` only. `integration.revoke_failed` -- the revoke-at-Google retry budget
ran out; the secret was destroyed locally anyway; ask the customer to remove Swenlly at
myaccount.google.com/permissions. `integration.grant_discarded_not_revoked` (audit action) -- a
token was discarded locally with no `/revoke` because another live connection holds the same Google
account; no action needed. `provider.permanent_error` carries `{ code, status, jobKind }` only.

`automation.failing` (tenant) -- the sweep of ONE automation failed; the detail names the automation and how many times in a row. The others go on. It is
tried again by itself at the next tick, then after 5 minutes and further apart, up to 6 hours. See its last error in the log (`automations.sweep_failed`), and look at
`automations.sweep_failures` / `sweep_retry_at`; to try at once after a fix, set `sweep_retry_at` to NULL. Pausing the automation stops the attempts.
`account.awaiting_trial_approval` is also raised when a trial account turns on an automation: nothing of it goes out until you approve.

**Known residual:** the reaper/tick-failure alerts are themselves DB-backed job
enqueues, so during a genuine, sustained database outage they cannot be delivered either — an
external uptime monitor against `GET /healthz` is the correct complementary control for that
window (`jobs/worker.ts`'s `alerts` option doc comment has the full reasoning).

**The quarantine-release path.** `POST /api/inbound/quarantine/:id/release` — `:id` is the row's
`quarantineId` from `GET /api/inbound`, **not** its `id` (RT3-03, fix round 6A: those are two
different UUIDs from two different tables; posting `id` is a 404 for every row, always) — re-runs
the inbound pipeline for one quarantined message with an operator override of the AUTH GATE ONLY —
tenant resolution, the rate gate, token lookup, sender-binding (B2/RT-07) and the A3
confirm-unknown policy all run again, completely unmodified (`domain/inbound/release.ts` has the
full reasoning, including how this reconciles with UX §2.8's "no approve action" rule for
quarantined mail — a DIFFERENT, cheaper control this feature does not build). **RT3-02 fix (fix
round 6A, migrations 0161/0162):** the row it produces carries the message's REAL dmarc verdict
(never rewritten to `pass`) plus `trust_basis`/`auth_trust_basis: 'operator_release'` and the
releasing user's id and timestamp — forever distinguishable from a genuine DMARC pass, in the data
itself, not only in `audit_log`. Requires the raw body to still exist — a 409 `body_purged` names
the reason when the A4 TTL already ran. `POST /api/inbound/quarantine/:id/dismiss` (same id
contract) closes a row with no action at all. Both are idempotent: a second call on an
already-decided row reports the disposition rather than repeating the action.

**Bulk release (new in fix round 6A, RT3-03 / S-3 gap 3).**
`POST /api/inbound/quarantine/release` — no `:id`; a FILTER (`{ windowHours?, senderDomain? }`)
that releases every eligible row (`would_have_been = 'pass'`, not yet released/dismissed) in the
caller's own tenant, oldest first, capped at 200 per call. Built for exactly the failure S-3 names:
a wrong `MAILGUN_INBOUND_AUTHSERV_ID` can quarantine hours or days of traffic, and "log in as the
customer and curl one id at a time" does not survive that. Each row is still individually loaded,
re-checked and audited by the SAME single-release code path — bulk changes nothing about what a
release overrides. See `docs/32-api.md` §8 for the full contract.

**This capability is not currently wired into the dashboard UI**
(`apps/web/src/pages/Inbound.tsx` still shows no quarantine-row action beyond delete/report, by
UX §2.8's own explicit design) — it exists today as an API an operator (or a future admin surface)
can call directly. Wiring it into the owner-facing dashboard is a product-designer decision, not
one this change makes unilaterally.

## 11. Support-assisted tenant settings (S-5, `docs/review/29-critic-final.md`)

Two tenant settings the dashboard deliberately will not let the tenant's own owner change —
"support-assisted", per decision D8 and AC-S6 — and, before `scripts/tenant-settings.ts` existed,
had no operator procedure at all. The critic's own words on the gap this closes: *"AC-S6 remains
half-true, two rounds on... 'support-assisted' still means 'not built and not written down.'"*

**`consent_mode` (`double_opt_in` / `single_opt_in`, decision D8).** Single opt-in is legally
load-bearing at ₪1,000/message (the PRD's own liability figure), so flipping it is a support
conversation, not a self-serve dashboard control — `domain/dashboard/settings.ts` returns
`consentModeEditable: false` for exactly this reason, and migration 0002's
`tenants_guard_consent_mode` trigger makes it a DATABASE guarantee, not just a UI omission:
`swenlly_app` (every dashboard/API request, always) gets `42501 insufficient_privilege` on a
`consent_mode` UPDATE. `swenlly_system` is the one role the trigger lets through, which is exactly
the role `scripts/tenant-settings.ts` runs as (`db.withSystem`, never `db.withTenant`).

**`unknown_requester_policy` (`confirm` / `allow`, decision A3).** A real column with a real
`'allow'` value and no trigger of its own — before this script, the only way to set it outside a
raw `UPDATE` was `A3.unknown-requester.test.ts`'s own fixture, i.e. hand-editing a production
column.

**Procedure.** From a shell with the real `DATABASE_URL`/`DATABASE_SYSTEM_URL` (production) or
`--database <name>`/`--local` plus `PGHOST`/`PGPORT` (local dev, mirroring `create-tenant.ts` —
and refusing the same N-6 hazard: `--database` alongside a live provider is refused outright,
never silently combined):

```
npx tsx scripts/tenant-settings.ts --slug <slug> --operator "<your name / support ticket #>" \
  --consent-mode single
```

```
npx tsx scripts/tenant-settings.ts --slug <slug> --operator "<your name / support ticket #>" \
  --unknown-requester-policy allow
```

Both flags may be given in one call; at least one is required. `--operator` is required on every
call — there is no platform-operator role in this product (the same gap §10's quarantine-release
section names for that path), so accountability here is a typed, freeform operator string, written
into the audit row's `detail.operator` rather than a user id that does not exist. Prints the
before → after value(s) for whatever changed; a value already at the requested setting is a no-op
(no audit row, no error). Refuses an unknown slug or an invalid value (exit 65 / 64 respectively)
before touching anything.

**RT4-09 (fix round 7B, `docs/review/31-red-team-pass4.md`): this CLI, and `create-tenant.ts`,
refuse to guess a database.** `DATABASE_URL` being simply UNSET is no longer read as permission to
fall back to the local dev socket — reproduced live during that pass: a shell that had forgotten
to export `DATABASE_URL` ran `tenant-settings.ts` with no `--database` and silently flipped the
**shared dev database's** `unknown_requester_policy` from `confirm` to `allow`, printing a success
message. Both scripts now require an EXPLICIT opt-in for the local-dev convenience — either
`--database <name>` (as before) or the new bare `--local` flag, which defaults to the dev socket
(`PGHOST`/`PGPORT`, default `/tmp/pgsock:55432`) and database `swenlly`. Neither given, and
`DATABASE_URL` unset, is a refusal — exit 78 (EX_CONFIG), before any connection is attempted:

```
refused: DATABASE_URL is not set, and neither --local nor --database was passed. Refusing to
guess a database (RT4-09: this silently retargeted the shared dev database at HEAD). Pass --local
to target the dev socket explicitly (PGHOST/PGPORT, default /tmp/pgsock:55432, database
"swenlly"), or set DATABASE_URL (and DATABASE_SYSTEM_URL) to point at the real deployment.
```

Both scripts print the resolved target — credential-free, e.g. `swenlly@/tmp/pgsock:55432
(--local)` or `swenlly_prod@db.internal:5432 (DATABASE_URL)` — as the FIRST line of output, before
anything runs, and fold that same string into the audit row the action writes
(`detail.resolvedDatabaseTarget`): the accountability record names the database it landed in
regardless of which one that turned out to be (`scripts/lib/dbTarget.ts` is the shared
implementation both CLIs use).

**Audit.** Every successful change writes exactly one `tenant.settings_changed_by_operator` audit
row (`actorType: 'system'`, `actorUserId: null`, `detail: { operator, changes,
resolvedDatabaseTarget }` — `changes` names only the field(s) that actually moved, each as
`{ before, after }`). Distinct from `dashboard.settings_changed` (which always carries a real
`actorUserId`) precisely because there is no dashboard user on this path. Read it back the same
way as any other anomaly (§5 above):
`SELECT * FROM audit_log WHERE action = 'tenant.settings_changed_by_operator' ORDER BY id DESC`.
`create-tenant.ts` writes the analogous `tenant.provisioned_by_operator` row on a successful
provision, same `resolvedDatabaseTarget` field.

**Before flipping `consent_mode` to `single`:** confirm the request was an explicit, informed
decision by the tenant's own owner — the script prints a reminder of the ₪1,000/message exposure,
but it is a reminder, not a second approval gate. This procedure does not, and should not, make
that decision easier to reach by accident; it only makes it possible to reach at all.

## 12. "Drive disconnected" — diagnosing a customer's dead Google Drive connection

A customer reports files are "not coming from my Drive anymore", or the daily digest carried the
line *"החיבור לגוגל דרייב שלכם נותק"* (architecture §3.4). The product has already carried every
delivery through the fallback (§3.4's whole point is "never a silent failure") — this procedure is
about DIAGNOSING and RESTORING the customer's own preference, not about anything being broken for
their recipients.

**1. Confirm the product's own view of the account**, via `GET /api/integrations/drive` as the
tenant (or, for an operator, the equivalent `storage_accounts` row):

```
SELECT id, status, account_email, external_account_id, connected_at, disconnected_at,
       last_verified_at, last_error_code, last_error_at
  FROM storage_accounts WHERE tenant_id = '<tenant-id>' AND kind = 'customer_drive';
```

`status` tells you which of §2.5's three cases you are in:

| `status` | Meaning | What the customer should do |
|---|---|---|
| `revoked` | Definitive: Google returned `invalid_grant` on a refresh — the customer (or their Workspace admin) revoked access, changed their password, or deleted the account. **Cannot be un-revoked**; there is no "retry" for a dead refresh token. | Reconnect (the Settings "חיבור מחדש" button) — a fresh OAuth consent, a fresh token. |
| `degraded` | Not definitive — the credential is fine but Drive refused something. `last_error_code` says why: `storage_quota_exceeded` (the Drive is full), `sharing_forbidden` (Google refuses to share from this Drive, usually a Workspace sharing policy), `auth` (a Drive 401/403 that is not a revoked grant). Deliveries fall back to the central account meanwhile; the customer is not blocked. | **`storage_quota_exceeded` does NOT resolve on its own.** It clears only when the daily check's quota probe (Drive `about.get`) shows at least `DRIVE_QUOTA_HEADROOM_BYTES` free, so the customer must free space (or upgrade storage) in their own Drive and then wait for the next daily check (or reconnect the same account, which runs the same probe at once). `sharing_forbidden`: the customer allows external sharing in their Drive/Workspace settings or connects another account; the next daily check re-tries the account. `auth`: usually clears by itself at the next daily token check. |
| `retired` | The customer (or an operator, via `POST /disconnect`) disconnected on purpose. | Reconnect if this was not intentional. |
| `active` | The product believes the connection is healthy. If the customer disagrees, the daily token-only check (§3) has not yet run, or the report is about something else (check the file's own audit trail, §4 below, for `degradedFrom`). | — |

**2. Check whether a specific delivery actually degraded**, and why, from the file's own audit
trail (`GET /api/files/:id/recipients`, or directly):

```
SELECT occurred_at, detail->>'degradedFrom' AS degraded_from, detail->>'storageKind' AS storage_kind
  FROM audit_log
 WHERE tenant_id = '<tenant-id>' AND action = 'file_share.granted'
 ORDER BY occurred_at DESC LIMIT 20;
```

A row with `degraded_from = 'customer_drive'` is a delivery that fell back to the central account
— exactly what `FileLedgerRow.note = 'drive_fallback'` and the Home feed's `file.shared_fallback`
event render on the dashboard. **This is expected, correct behaviour, not a bug** — the alternative
(§3.4) would have been an honest refusal, which is strictly worse for the recipient.

**3. Force the daily liveness check to run now**, rather than waiting for its schedule, if you
need a fresh read on a `degraded` account (the check itself never writes to a customer's Drive —
one call to Google's token endpoint only, §5.3). It checks EVERY connected tenant in one pass (it
has no per-tenant filter), so enqueue it once, as `swenlly_system` (the queue's own role):

```sql
INSERT INTO jobs (kind, run_after) VALUES ('customer_credential_check', now());
```

The worker's next tick picks it up; `jobs.last_error`/`state` on that row shows whether it ran.
This is the identical job `CANARY_INTERVAL_MS` + `GOOGLE_CONNECT_ENABLED=true` already schedules
on its own window-keyed cadence (§3) — this is only for forcing an OFF-schedule run.

**4. If the customer wants to give up on the tier entirely**, `POST /api/integrations/drive/disconnect`
(as them) is the clean path — it retires the row immediately and best-effort revokes at Google.
There is no operator-side "force disconnect" script in this build; if the tenant's own owner
cannot reach the dashboard, this is a genuine gap — file it as a founder question (parallel to
§9's existing "known limits" list) rather than working around it with a raw `UPDATE`, which would
skip the revoke job entirely and leave a live grant at Google nobody is tracking.

**Never:** hand-edit `storage_accounts.status` to `'active'` to "fix" a customer's complaint. A
`revoked` row means Google itself has already ended the grant — flipping the status column does
not restore a token that no longer exists, and the very next delivery attempt will re-discover
`invalid_grant` and flip it back, this time with a fresh, unexplained-to-the-customer failure.

---

## 13. The FT-2 assistant — operating it

**Audience:** the operator. **Written against:** commit `c770617` (2026-12-20); the `main.ts` line numbers in §13.2 were re-checked after the assistant login preflight was added (critic 97 n-2). Where this section and the code
disagree, the code wins — file a doc bug. Where the design docs (`docs/design/20-ft2-architecture.md`) and the code
disagree, this section follows the code and says so.

**Words used here.** *Owner* = the customer who uses the dashboard. *Turn* = one owner message and the assistant's
answer to it. *Ledger* = the `assistant_usage` table, one row per call to OpenAI. *Micro-USD* = one millionth of a
dollar (1,000,000 = $1). *Cards* = the app-drawn boxes in the chat (import review, drafts). They are drawn by our own
code and do not need the assistant to work (doc 20 §6.7), so **cards keep working when the assistant is off or failing.**

**How to run SQL here.** Every query below is read-only unless it says "WRITE". On the Hetzner stack, run it as the
database superuser inside the postgres container (the same way `scripts/deploy/lib.sh:136` does):

```
cd /opt/swenlly/deploy/hetzner
docker compose -p swenlly-production --env-file env/production.compose.env \
  -f docker-compose.yml -f docker-compose.production.yml \
  exec -T postgres psql -U postgres -d swenlly
```

The superuser can see every tenant's rows (row-level security does not apply to it), which is what you need for
cross-tenant questions. Treat it with care: a query here reads real customers' data. The assistant tables hold no
recipient addresses by design, but they do hold owners' chat text, so do not `SELECT content` unless you must.
Change an env value in `deploy/hetzner/env/<env>.env`, then run `scripts/deploy/restart.sh <env>` (a plain
`docker compose restart` does **not** re-read the env file).

> **UNVERIFIED (applies to every SQL block below):** there was no running database in the session that wrote this, so
> the statements were checked against the migrations (`db/migrations/0341`, `0342`, `0346`) and against the same
> statements the tests run, not executed. Run each once on staging before you need it in an emergency.

### 13.1 Removing a compromised provider-id key (AppSec 81 L2)

**What the keys are.** The assistant sends OpenAI two ids per call, `safety_identifier` (per owner) and
`prompt_cache_key` (per tenant). Both are HMACs, not raw ids. The secret behind them is the key set
`ASSISTANT_PROVIDER_ID_KEYS` (a JSON object, `{"k1":"<base64>"}`), and
`ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID` says which key **new** conversations use (`config.ts:587-588`).

**Rules the config enforces** (`config.ts:992-1001`): each key is base64 and decodes to at least 32 bytes; the current id
must be in the set; the id `fake` is not allowed; no key may be the same as a `CONTACT_HMAC_KEYS` key. Make a new key
with `openssl rand -base64 32` (the same command `scripts/deploy/gen-secrets.sh:36` uses).

**How old keys are kept.** Each conversation records the key id it started with (`assistant_conversations.provider_id_key_id`,
set at `service.ts:70-71`) and keeps using **that** key for its whole life (`loop.ts:86` reads it, `loop.ts:166` and `gateway.ts:99-108` use
them). So rotating is safe: add a key, make it current, and live conversations are not disturbed. The owner sees nothing.

**What breaks if you remove a key that live rows still use.** At boot the process lists the key ids recorded by
**active** conversations (`keyring.ts:22-31`; archived ones are ignored). If one is missing from the set it **refuses to
start**: `ConfigError`, exit code 78, and this text on stderr (`keyring.ts:36-38`):

```
invalid configuration:
  - ASSISTANT_PROVIDER_ID_KEYS no longer has key id(s) k1 that live assistant conversations still record; restore them (...)
```

The check runs only when `PROVIDER_LLM=openai` (`app.ts:379`). It is deliberately a refusal, not a warning: without it
that owner's ids would change mid-conversation. The side effect (AppSec 81 L2) is that you cannot revoke a stolen key
in one step. The steps below are the safe order.

**Steps. Replace `k1` (compromised) and `k2` (new).**

1. **Add the new key and make it current; keep the old one for now.** Edit `deploy/hetzner/env/<env>.env`:
   `ASSISTANT_PROVIDER_ID_KEYS={"k1":"<old>","k2":"<new>"}` and `ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID=k2`. Run
   `scripts/deploy/restart.sh <env>`. Boot passes because `k1` is still there. From now on, new conversations use `k2`.
2. **Wait two minutes** (a turn lasts at most 90 s, plus 30 s grace: `config.ts:593-594`), so no turn is still running on
   an old conversation.
3. **Archive every active conversation that still records `k1`. WRITE (superuser):**
   ```sql
   UPDATE assistant_conversations c
      SET status = 'archived'
    WHERE c.provider_id_key_id = 'k1' AND c.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM assistant_turns t WHERE t.conversation_id = c.id AND t.status = 'running');
   ```
   The code archives a conversation with the same `UPDATE` (`loop.ts:142`), and no trigger blocks it. **Effect on owners:**
   their chat history disappears from the panel (an archived conversation reads back empty) and their next message starts a
   fresh conversation. No error is shown. Their setup progress is not lost (it is derived from their real records, not
   from the chat). If you need to be gentler, do this off-hours.
4. **Check that nothing active uses `k1`:**
   ```sql
   SELECT provider_id_key_id, status, count(*) FROM assistant_conversations GROUP BY 1, 2 ORDER BY 1, 2;
   ```
   You want no row with `k1` and `active`. If one appeared (an owner wrote in between), repeat step 3.
5. **Remove `k1` from the set** in the env file (`{"k2":"<new>"}`), and run `scripts/deploy/restart.sh <env>`.
6. **Verify.** `scripts/deploy/status.sh <env>` shows web and worker healthy. Then as a test owner send one message and run
   `SELECT provider_id_key_id, status, created_at FROM assistant_conversations ORDER BY created_at DESC LIMIT 3;` The newest row
   must say `k2`.

**If step 5 ends in exit 78** (you removed `k1` too early): put `k1` back in the env file, restart, and repeat from step 3.

**What this does not fix.** Ids already sent to OpenAI under `k1` stay at OpenAI. Archived conversations keep the text
`k1` in their row as a label; it is not a secret. If the key leaked together with a way to link ids to owners, tell the
founder: that is a privacy question, not an ops one.

### 13.2 Wrong database credentials at boot, and the other exit-78 cases (critic m-6)

**What happens.** Before it serves anything, the process runs the *boot preflight* (`bootPreflight` in `app.ts`): the two key
checks above, the `CONTACT_HMAC_KEYS` one, and, **only when `ASSISTANT_ENABLED=true`**, one `SELECT 1` through the
`swenlly_assistant` login (`assistantLoginPreflight`; critic 97 S-1). That needs the database. If the database **cannot be reached** — a wrong password, a missing
database, the server still starting, a refused connection — the process does **not** crash. It starts the web listener in
a *preflight pending* state and **retries forever**, waiting 1 s, then 2, 4, 8 and then 15 s between tries
(`listen` in `app.ts`; the error codes counted as "cannot be reached", including `28P01` bad password and `28000`, are at
`db/pool.ts:198-208`). While pending:

- every route except `/healthz` answers **503** `{"error":"not_ready"}` with `Retry-After: 5` (`http/server.ts:157-160`);
- the **worker is not started** (`startRoles` in `app.ts`), so no job runs: no scheduled sends, no purges. This holds for the worker
  container (and for `ROLE=both`): mail stops, not only the web;
- when the check finally can run and passes, it logs `boot.preflight_passed` and everything starts by itself. If it runs and
  *fails* (a key is missing), it logs `boot.preflight_failed` and the process exits (78 for a `ConfigError`).

**How you notice.**

- `GET /healthz` answers **503** with `{"ok":false,"error":"preflight pending"}` (`http/server.ts:164-167`). After the
  process has booted, a database that goes away later gives a different body, `{"ok":false,"error":"database unreachable"}`
  (`http/server.ts:172`). Read the body with `curl -sS -i https://<APP_HOST>/healthz`. **Do not use `curl -f`**: `-f` hides the
  body, and `scripts/deploy/status.sh` uses `-f`, so it prints only "(unreachable)" for this state.
- The web container is **unhealthy** (`status.sh`, `docker ps`): the Docker healthcheck needs a 200 from `/healthz`
  (`scripts/docker-healthcheck.mjs:39-43`). A worker-only container is unhealthy too, because its liveness file is never
  written. A `release.sh` run will therefore fail its health wait and roll back.
- Logs: **one** warning line, `boot.preflight_pending_database_unreachable`, with the error text (for a bad password:
  `password authentication failed for user "swenlly_app"`). It is written once, at boot (`listen` in `app.ts`). When the failing
  login is the assistant's, there is also a line `boot.assistant_login_unreachable` with `role: swenlly_assistant`, written at
  boot and again on every retry. The retries
  themselves are silent, so a quiet log does not mean it recovered. Look for `boot.preflight_passed`.
  `docker compose … logs web | grep boot.preflight`.

**What to do.**

1. Read the warning line to see which role fails (the table below). If `boot.assistant_login_unreachable` is there, it is the
   assistant's login and nothing else.

   | Role | Env var | Where you see it | Needed when |
   |---|---|---|---|
   | `swenlly_app` | `DATABASE_URL` | `boot.preflight_pending_database_unreachable` | always |
   | `swenlly_system` | `DATABASE_SYSTEM_URL` | `boot.preflight_pending_database_unreachable` | always |
   | `swenlly_assistant` | `DATABASE_ASSISTANT_URL` | `boot.assistant_login_unreachable`, `role: swenlly_assistant` | `ASSISTANT_ENABLED=true` |

   For `swenlly_assistant` the usual cause is that the role has **no password** because `first-boot.sh` ran before the URL was in
   the env file (§13.3): add the URL, re-run `scripts/deploy/first-boot.sh <env>`, then restart. `ALTER ROLE swenlly_assistant
   PASSWORD '...'` (superuser, **WRITE**) is the manual equivalent.
2. Make the env file and the database agree. Either (a) fix the value in `deploy/hetzner/env/<env>.env` and run
   `scripts/deploy/restart.sh <env>`; or (b) if the env file is right and the database role has the wrong password, set it
   (superuser, **WRITE**): `ALTER ROLE swenlly_app PASSWORD '<the password from the env URL>';` (first-boot uses 16 or more
   letters and digits only, `scripts/deploy/first-boot.sh:74-79`). Under (b) the running process picks it up on its own
   at the next retry, at most 15 s later (**UNVERIFIED**: reasoned from the retry loop, not run).
3. Confirm: `/healthz` returns `{"ok":true,...}` and the log shows `boot.preflight_passed`.

**Typical cause:** a database restored onto a new server (`§7.6`) with roles whose passwords no longer match the env
file; `scripts/deploy/first-boot.sh` re-sets every role password from the env file and is safe to re-run (its own header
says every step is idempotent).

**The `ConfigError` exit-78 cases.** Exit code 78 means "configuration refused"; the reason is the last lines on stderr
(`docker compose … logs --tail 40 web`). With `restart: unless-stopped` (`deploy/hetzner/docker-compose.yml:35,73`) the
container restarts in a loop, so read the log rather than waiting. The cases:

| When | Cause | Where |
|---|---|---|
| At start, before anything | Any bad env value or inconsistent provider settings; the message lists each problem under `invalid configuration:`. For the assistant: `ASSISTANT_ENABLED` with `PROVIDER_LLM=fake` on a live deployment; no `DATABASE_ASSISTANT_URL`; a model without a price row; an effort the model refuses; a setup floor below 1.25 x the model's setup cost; an OpenAI host that is not the two allowed; `OPENAI_CUSTOM_HEADERS` or `OPENAI_ADMIN_KEY` set; a bad or missing provider-id key set; ZDR set without a matching project id | `loadConfig` in `config.ts` (the assistant rules are the block headed "FT-2 Phase 4: the assistant"); exit in `main()` in `main.ts`, the `loadConfig` catch (line 28) |
| At start | `CONTACT_HMAC_KEYS` is still the published development key on a live deployment | `loadConfig` in `config.ts`, the development-key refusal |
| After the database is reachable | A key id still used by live rows is missing: `CONTACT_HMAC_KEYS` (`domain/import/keyring.ts:39`) or `ASSISTANT_PROVIDER_ID_KEYS` (`domain/assistant/keyring.ts:36`, §13.1) | `onFatal` in `main.ts` (retried path, exit at line 72) and the `listen` catch in `main.ts` (first-try path, exit at lines 76-80) |
| After the database is reachable, assistant on | `DATABASE_ASSISTANT_URL` reached `main.ts` but no assistant pool exists (`withAssistant` throws a `ConfigError`). A login the database **rejects** is not this row: it is the pending state above | `assistantLoginPreflight` in `app.ts`; `dbConfigFromConfig` (`db/fromConfig.ts`) and `createDb` in `main.ts` (exit at line 43) |
| At start (SES only) | The Amazon SES configuration set is unreadable or adds tracking or has no bounce path | `adapters/ses/outbound.ts:367,372` |

A preflight that fails for **another** reason (not a `ConfigError`, and not "cannot reach the database") is not turned into
78: on the first try it is re-thrown and the process crashes with a stack trace (the final `throw` in `main.ts`, line 83); on a retry it exits 1
(`onFatal` in `main.ts`, line 72).

### 13.3 The OpenAI key

**In the dev/session environment.** The key is a **network secret** saved on the account's *Default* environment for the host
`api.openai.com`; the sandbox proxy adds the `Authorization` header to the request. Code that needs `OPENAI_API_KEY`
gets the placeholder text `proxy-injected` (`apps/api/test/eval/run.ts:133,186`; `docs/product/44-ft2-handoff.md`). Node's
own `fetch` ignores the proxy settings, so a live script needs `NODE_USE_ENV_PROXY=1`. Ordinary tests never call OpenAI
(`PROVIDER_LLM=fake`). At the time of the Phase 6 reviews this key was **expired** (`401 expired_secret_key`, review 91)
and the account had **no credit** (`429 credit_balance_exhausted`, review 90). Those two strings come from the reviews,
not from our code (our code never reads the provider's error text). **UNVERIFIED:** what the key does today.

**What production needs** (all in `deploy/hetzner/env/<env>.env`; start from the `*.env.example`):

| Setting | Value |
|---|---|
| `PROVIDER_LLM` | `openai` |
| `ASSISTANT_ENABLED` | `true` (only when you mean to turn it on; see §13.4) |
| `OPENAI_API_KEY` | the key of a **dedicated OpenAI project** for this product. Never an organisation-wide or admin key. |
| `OPENAI_PROJECT_ID` | that project's id (`proj_...`) |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` (US, founder decision F-G) |
| `ASSISTANT_MODEL` | `gpt-6.3-astra` (the default; it must exist in the price table) |
| `ASSISTANT_EFFORT` | `low` |
| `ASSISTANT_PROVIDER_ID_KEYS` and `ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID` | a real key set (§13.1) |
| `DATABASE_ASSISTANT_URL` | the `swenlly_assistant` login. The role only gets a password from `first-boot.sh` if this URL was in the env file at that time (`first-boot.sh:83-86`); if you add it later, re-run `first-boot.sh <env>`. The boot preflight opens this login (§13.2): a wrong or missing password now shows as a pending boot, not as failing turns. |

`scripts/deploy/lib.sh` refuses to deploy while any `replace-me` is left in the env files. There is no proxy in production:
the real key is in the env file (mode 600).

**Go-live check (after `ASSISTANT_ENABLED=true` and a restart).** A healthy `/healthz` and the boot preflight prove the database
login; they do not prove the OpenAI key, the project or the model.

1. `curl -sS -i https://<APP_HOST>/healthz` answers 200, and `docker compose … logs web | grep -E 'boot.preflight|boot.assistant'`
   shows no `boot.assistant_login_unreachable`.
2. Sign in as a test owner, **send one message and see a reply** (not an error row).
3. `SELECT outcome, model, cost_micros, created_at FROM assistant_usage ORDER BY id DESC LIMIT 3;` shows a new row with
   `outcome = 'ok'`.

If step 2 fails with a healthy `/healthz`, the cause is the key, the project or the model (the table under "What a bad key looks
like"), not the database login.

**How to rotate the key.** The key is not stored in the database, so rotating it does not touch conversations.

1. In the OpenAI dashboard, create a **second** key in the **same project**. Do not change `OPENAI_PROJECT_ID`: the project id is
   recorded on every conversation, and a different one archives them all (§13.6).
2. Put the new key in `OPENAI_API_KEY`, run `scripts/deploy/restart.sh <env>`.
3. Verify: as a test owner, send one message. Then
   `SELECT outcome, model, cost_micros, created_at FROM assistant_usage ORDER BY id DESC LIMIT 3;` shows a new row with
   `outcome = 'ok'`. (A `GET {OPENAI_BASE_URL}/models` with the key is a cheaper check, but a key restricted by permission
   may not be allowed to list models. **UNVERIFIED** for this project.)
4. Only after step 3 passes, revoke the old key in the dashboard. If step 3 fails, put the old key back and restart.

**What a bad key looks like.**

| Provider answer | What our code does | What an owner sees | What you see |
|---|---|---|---|
| **401** or **403** (key wrong, expired, revoked, or the project lacks access) | Mapped to the closed code `auth`, then to `internal` (`llm.ts:56`, `gateway.ts:72`). **No ledger row** (nothing was generated). One call only; the adapter never retries (`llm.ts:7`). | The turn ends with a generic error row and a retry action. Every owner who tries gets it. Cards still work. | Turns with `outcome_code = 'internal'` and `llm_calls = 0`, from many tenants, and **no** new `assistant_usage` rows. Query below. |
| **429** (rate limit **or** credit used up; the provider's body code is dropped) | Mapped to `rate_limited` (`llm.ts:55`). No ledger row. | Same generic error row with retry. (This is **not** the owner's own hourly limit: that one is a `429` from our own `POST` with `retryAfterSeconds`, §32-api.) | Turns with `outcome_code = 'rate_limited'`. Our own hourly limit never creates a turn, so any such turn is the provider's 429. We cannot tell "credit gone" from "too fast"; open the OpenAI billing page. |
| **5xx**, connection error | `provider_unavailable`. A ledger row with the **input estimate only** (decision P4R4-1). | A calm "assistant is resting" note after 2 failures in 5 minutes (a client rule). | `outcome_code = 'provider_unavailable'`. |

```sql
-- Failed turns in the last 24 hours, by code. A burst of 'internal' with llm_calls = 0 across tenants means "the key" first.
SELECT outcome_code, count(*) AS turns, count(DISTINCT tenant_id) AS tenants, sum(llm_calls) AS llm_calls
  FROM assistant_turns
 WHERE status = 'failed' AND started_at > now() - interval '24 hours'
 GROUP BY 1 ORDER BY 2 DESC;
```

`internal` has other causes too (a bug, a blocked request: see `assistant.interlock_blocked` in §13.7). If the `internal`
turns have no `interlock_blocked` audit row and no ledger row, a 401, a 403 or a rejected request is the likely cause.

**What to do when credit runs out or the key is dead.** Add credit or fix the key (above). While you wait, you may turn
the assistant off (§13.4) so owners do not meet an error on every message; the manual screens and cards are unaffected.
Founder note (handoff 44): the founder has said no billing will be added to the dev account. For production this
needs an owner for the OpenAI account and its balance alerts.

### 13.4 The kill switches and the per-tenant off-switch

There are **four** switches. Any one that is off wins, and none can turn another back on (`domain/assistant/controls.ts`).
They are checked on **every** owner message and again **before every call to OpenAI** (`assistant.ts:49-51`,
`gateway.ts:120`), so a switch stops a turn that is already running at its next model call.

| # | Switch | Who | How to set | Needs restart? |
|---|---|---|---|---|
| 1 | `ASSISTANT_ENABLED=false` | operator, whole platform | env file, then `scripts/deploy/restart.sh <env>` | **yes** |
| 2 | `platform_flags.assistant_enabled` | operator, whole platform, no deploy | SQL (below) | no |
| 3 | `tenants.assistant_disabled_at` | operator, **one tenant** | SQL (below) | no |
| 4 | `tenants.assistant_owner_off_at` | the owner, for their own account | Settings screen, `PATCH /api/settings/assistant {"enabled": false}` | no |

Use #2 to stop everyone fast. Use #3 for one tenant. Do not touch #4: it is the owner's own choice (Amendment 13 transparency).
The database refuses a change to `assistant_disabled_at` from the app and assistant logins (trigger in
`0342_assistant_controls_views.sql:18-28`); only the superuser or the system login can set it.

```sql
-- #2 platform kill switch. WRITE. Off:
UPDATE platform_flags SET assistant_enabled = false, updated_at = now();
-- back on:
UPDATE platform_flags SET assistant_enabled = true,  updated_at = now();

-- #3 one tenant. WRITE. Off:
UPDATE tenants SET assistant_disabled_at = now() WHERE slug = '<slug>';
-- back on:
UPDATE tenants SET assistant_disabled_at = NULL  WHERE slug = '<slug>';
```

The tests run these same statements (`FT2.setup-mode.test.ts:111-120`, `assistant-turns.test.ts:158-172`). **No audit row is
written** for #2 or #3 (there is no operator script for them, although the migration comment says "operator script").
Write the date, reason and your name in the ticket. Setting #4 does write an audit row, `assistant.owner_switch_set`
(`assistant.ts:153`).

**What owners see when it is off.**

- A message answers **503** `{"error":"disabled"}` (switches 1-3), or **403** `{"error":"owner_off"}` (switch 4). The chat
  shows the "assistant is off" state.
- `GET /api/assistant/config` answers `available: false` (and `ownerEnabled: false` for #4).
- The setup screen switches to **manual** mode by itself (`GET /api/setup` returns `"mode":"manual"`; their stored choice is
  kept in `lastMode` and comes back when the assistant does).
- Cards, imports, groups, templates and test sends keep working: they do not call the assistant.

**How to verify** (the owner must be signed in; use a test tenant, with the browser's network tab or `curl` with its session
cookie): `GET /api/assistant/config` shows `available:false`; `POST /api/assistant/messages` answers 503; `GET /api/setup`
shows `mode:"manual"`; a manual action such as saving a group still works. State of the switches, any time:

```sql
SELECT assistant_enabled FROM platform_flags;
SELECT slug, assistant_disabled_at, assistant_owner_off_at FROM tenants
 WHERE assistant_disabled_at IS NOT NULL OR assistant_owner_off_at IS NOT NULL ORDER BY slug;
```

### 13.5 AI cost caps and the ledger

**Where the caps are.** In **code**, not in env and not in the database: `PLACEHOLDER_PLAN_CAPS` in
`apps/api/src/domain/assistant/planCaps.ts:10-15`. (Doc 20 §6.8 says "from the plan config / billing table"; that was the
design, the code has constants. The code wins.) Changing one is a code change and a deploy. A turn copies its caps when it
starts (`service.ts:118,123-126`), so a deploy changes only turns that start afterwards.

**The values are placeholders** (`planCaps.ts:2`): founder decision **F17 (the price list) is still open**. Until then:

| Plan | Daily cap | Monthly cap |
|---|---|---|
| `trial` | $2 | $20 |
| `basic` | $1 | $10 |
| `business` | $2.50 | $30 |
| `pro` | $5 | $80 |

Two things raise them. **The setup floor:** in the trial, and for the first 24 hours of any tenant, the cap is the larger of
the plan's value and `ASSISTANT_SETUP_FLOOR_MICROUSD` (default $15), so setup is not cut off (`planCaps.ts:23-28`). A tenant
with no billing row counts as `trial`; an unknown plan code counts as `basic`. **The platform budget:** one more cap over
all tenants together, `ASSISTANT_PLATFORM_DAILY_BUDGET_MICROUSD` (default $100, also a placeholder), kept in
`assistant_platform_spend` (`cost.ts:70-71`). Over a tenant's cap the owner gets the upgrade note (`cost_cap_upgrade`), or
"back tomorrow" on the top plan (`cost_cap_top_plan`); over the platform budget everyone rests until 00:00
(`cost_cap_platform`, no upsell). **Days and months are Asia/Jerusalem calendar days and months** (`cost.ts:42-52`). The check
is "spend so far is at or over the cap", so a tenant can go over by **one call**.

**The ledger.** One row in `assistant_usage` per call, with tokens, `cost_micros`, `outcome`, and the injected-clock time
(`cost.ts:75-89`). The ledger is **kept** when conversations are deleted by retention. `outcome` is one of three kinds:
- `ok`: a call whose answer was used.
- `discarded_route`: a **successful** call whose answer the router threw away. With model routing on (§13.10), the setup
  model answered with an email body, so the turn goes to the draft model instead (doc 20 §15.4b, m-3). It is paid in full and
  counts toward every cap. It is **not** a failure: it is the price of routing. Routing off (the default) never writes it.
- any other value: the error code of a failed call (for example `provider_unavailable`, `timeout`).

So "failed calls" is `outcome NOT IN ('ok', 'discarded_route')`, and the cost of routing is
`SELECT sum(cost_micros) FROM assistant_usage WHERE outcome = 'discarded_route'`. (Critic 99 N-3: the query below used to count
routed conversations as failures.)

**Failed calls: the pessimistic row.** If a call fails after OpenAI may have started generating, we cannot know the real
cost, so we write a row for the **worst case**: all input uncached at the size we estimated, and, for a timeout or a cancel
after the request was sent, the full output cap too (`gateway.ts:137-155`, rule at `gateway.ts:77-91`, decision P4R4-1 in
doc 24). A connection error or a 5xx gets the input estimate only. A 429, a 401/403, other 4xx, a blocked request and a cancel
before sending write **no** row. A reply with no usage block is also costed pessimistically.

**The ~$1.80 ceiling per call** (`gateway.ts:34-41`; doc 20 §14.4): one request is refused above 100,000 estimated input
tokens, and output is capped at 25,000 tokens. At the dearest model (`gpt-6.3-astra`, $8 in and $40 out per million tokens)
that is $0.80 + $1.00 = **$1.80**, and it is also the most a pessimistic row can charge. So **one cancelled hung call (~$1.1)
is already above the placeholder `basic` daily cap ($1)**; this is the known F17 interaction. The estimate is a proven upper
bound for tokens but **UNVERIFIED** for the 6.x tokenizer (doc 20 §14.4).

**Reading spend** (superuser; Israel day, to match the caps):

```sql
-- Today's spend per tenant, in dollars, with the call count, the failed calls and the routing discards.
SELECT t.slug,
       round(sum(u.cost_micros) / 1e6, 4)                    AS usd_today,
       count(*)                                              AS calls,
       count(*) FILTER (WHERE u.outcome NOT IN ('ok', 'discarded_route')) AS failed_calls,
       count(*) FILTER (WHERE u.outcome = 'discarded_route') AS discarded_route_calls
  FROM assistant_usage u JOIN tenants t ON t.id = u.tenant_id
 WHERE (u.created_at AT TIME ZONE 'Asia/Jerusalem')::date = (now() AT TIME ZONE 'Asia/Jerusalem')::date
 GROUP BY t.slug ORDER BY usd_today DESC;

-- This month so far, per tenant:
SELECT t.slug, round(sum(u.cost_micros) / 1e6, 2) AS usd_month
  FROM assistant_usage u JOIN tenants t ON t.id = u.tenant_id
 WHERE date_trunc('month', u.created_at AT TIME ZONE 'Asia/Jerusalem') = date_trunc('month', now() AT TIME ZONE 'Asia/Jerusalem')
 GROUP BY t.slug ORDER BY usd_month DESC;

-- The platform's day totals (compare with ASSISTANT_PLATFORM_DAILY_BUDGET_MICROUSD):
SELECT day, round(cost_micros / 1e6, 2) AS usd FROM assistant_platform_spend ORDER BY day DESC LIMIT 14;
```

(`now()` in these *reads* is fine; the one-clock rule is about what the app writes and compares.) The dollar figures are our
**estimate** from the price table (`ASSISTANT_PRICE_TABLE_JSON`, list prices read on 2026-12-13); the OpenAI invoice is the
truth. If they drift apart, fix the price table.

### 13.6 Bumping the prompt version

`PROMPT_VERSION` is a string (now `'ft2-4'`) in `apps/api/src/domain/assistant/prompt/version.ts:9`.

**What it does.** Each conversation records the prompt version it started under. On the owner's next message, if the stored
version, the model, the OpenAI project or the provider-id key no longer match the running config, the conversation is
**archived and a new one starts** (`service.ts:52-61`). Reason: the history is stored word for word, with the model's
encrypted reasoning items, and replayed on every call; the model's old turns are only valid for the prompt they were made
under. **Effect on owners:** the same as step 3 of §13.1 (the chat panel starts empty; setup progress is not lost). It
happens lazily, per owner, at their next message; nothing is migrated.

**When to bump.** On **any** change to the developer message, a tool definition (name, description, schema or order) or one
of the fixed replies the developer message quotes (`version.ts` header). Edits to the prompt batch up; **bump once per
release** (decision in doc 24, "Phase 4 prompt layer"). Format `ft2-<n>`. Do not bump for changes that do not touch those
texts. Changing `ASSISTANT_MODEL` or `OPENAI_PROJECT_ID` has the same archive effect without a bump.

**After a bump, the eval cassettes are stale.** A cassette records the prompt fingerprint (a hash of the developer message
and the tools, `run.ts:62`); a replay under a different one is flagged **STALE** and its score describes the old prompt
(`test/eval/cassette.ts:10`). The cassettes are already stale since commit `c255bc3` (the `ft2-4` prompt). To re-record you
need **provider credit**:

```
NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --live --budget 15   # re-records all 98 cases, about $14 (review 90)
npx tsx apps/api/test/eval/run.ts                                           # free replay afterwards (needs `npm run db:up`)
```

A replay costs nothing. The eval bar is 90% and the last run, incomplete and on the old prompt, scored 89.2% (review 90, 37
of 98 cases). The founder has said no more credit will be added, so the eval stays open (`44-ft2-handoff.md`, B-1): do not
call a prompt change "evaluated" until it is re-recorded or waived in writing.

### 13.7 Alerts specific to the assistant

There is **no push alert** for any of these (they are not in the operator-alert classes of §10). They are rows you read.
Check them once a day while the assistant is on. The audit rows are written by the assistant login with actor type
`assistant` and are **not shown to owners** (they are not in the dashboard feed map, §5).

```sql
SELECT occurred_at, tenant_id, action, decision, subject_id AS turn_id, detail
  FROM audit_log
 WHERE action LIKE 'assistant.%' AND occurred_at > now() - interval '7 days'
 ORDER BY occurred_at DESC;
```

| Audit action | Meaning | What to do |
|---|---|---|
| `assistant.reasoning_unreplayable` (`loop.ts:198`) | OpenAI returned a "reasoning" item without the encrypted part we need to replay it later. We **stored nothing** from that answer and ended the turn `internal`; the conversation stays usable. This is the alert for a change on OpenAI's side or a wrong request setting (`include`). | One a week from one model is noise. **Several in a day**, or any right after a model or SDK change: stop (§13.4 #2), tell an engineer, and do not change the model until understood. |
| `assistant.egress_blocked` (`loop.ts:178`; `detail.reason` is a list like `phone@input[3].content[0].text`: a **kind** and a **path**, never the matched text) | The last tripwire before bytes leave found what looks like an email, phone, ID or card number in the outgoing request. **The request was not sent.** The conversation is archived with a fixed "a new conversation started" notice (the owner is told, and starts again). | This is the recipient-data-never-reaches-the-model rule (INV-AI-2) doing its job, so a **single** row is fine and is often a false positive (the detector is strict on purpose; review 94 measured 17% on market-style messages). A **cluster**, or a path under `output` (a tool result), means a tool returned something it should not: send the `reason` and the turn id to an engineer. Never loosen the guard to make it go away. |
| `assistant.interlock_blocked` (`loop.ts:178`) | Our own request-shape check refused to send (for example a field outside the allowed list, or `store` not `false`). Nothing was sent. The owner gets the generic error. | A bug or a bad config, not an attack. Engineer, same day. |
| `assistant.owner_switch_set` | An owner turned their own assistant on or off (`detail.enabled`). | Information. A burst of "off" may be a copy or trust problem; tell the founder. |
| `assistant.conversation_cleared` | An owner deleted their chat. | Information. |

**Diverted messages** have **no audit row**. When the server-side gate finds an address, phone or ID number in an owner's
message, it keeps no text, writes an owner row `{diverted: true, removed_lines: N}` and replies with a fixed sentence; the
model is not called (`service.ts:133-155`). Count them:

```sql
SELECT t.slug, date(m.created_at) AS day, count(*) AS diverted_messages
  FROM assistant_messages m JOIN tenants t ON t.id = m.tenant_id
 WHERE m.role = 'owner' AND m.content->>'diverted' = 'true' AND m.created_at > now() - interval '14 days'
 GROUP BY 1, 2 ORDER BY 2 DESC, 3 DESC;
```

A few are normal (owners paste addresses; the assistant then offers an import card). A **high share** is the detector's
false-positive rate: 39 of 227 market messages (17%), all from the "9 or more digits" rule (handoff 44; review 94). That is
a **founder decision** (three options, with numbers, are in `docs/review/94`); it is not an operator fix. The rows are
deleted with the conversation after 90 days.

Other things that can go wrong and where they show up: `assistant.max_llm_calls`, `assistant.turn_crashed`,
`assistant.loop_failed` and `assistant.call_failed` are written to the application log by the loop (the loop's log function is wired since §13.9 item 2; before that fix they were dropped). The same facts are in
`assistant_turns` (`outcome_code`, `llm_calls`, `tool_calls`); use the query in §13.3.

### 13.8 F7 setup milestones (does the assistant help owners finish setup?)

The founder's measure (doc 21 §13.2, row F7): which mode owners **start** setup in (assistant or manual), and which mode they
were in when they **completed** it. It is the table `setup_milestones` (migration `0346`): one row per tenant, no free text
and no recipient data. It is filled by the owner's own setup requests (`GET /api/setup` and `PATCH /api/setup/mode`); there
is nothing to run to collect it.

The founder's SQL is in **`docs/design/20-ft2-architecture.md` §14.1** ("Founder query"). Run it read-only like this:

```
docker compose … exec -T postgres psql -U postgres -d swenlly -v ON_ERROR_STOP=1 <<'SQL'
BEGIN READ ONLY;
-- paste the query from doc 20 §14.1 here, e.g.:
SELECT first_session_mode AS started_in, count(*) AS tenants,
       count(*) FILTER (WHERE completed_at IS NOT NULL AND NOT completed_when_first_seen) AS completed,
       count(*) FILTER (WHERE completed_mode = first_session_mode AND NOT completed_when_first_seen) AS completed_in_same_mode
  FROM setup_milestones
 WHERE first_session_at >= now() - interval '30 days'
 GROUP BY 1;
ROLLBACK;
SQL
```

`BEGIN READ ONLY` makes the database refuse any write for that session, so a typo cannot change data.

**How to read it** (doc 20 §14.1): `completed_at` is when an owner request first **saw** setup complete, not the exact
moment (a gap of minutes, since the checklist loads on every screen). "First session" is the first setup request, not a login.
A tenant that was already complete before this shipped has `completed_when_first_seen = true`: leave those rows out (the
queries do). A deployment with the assistant off records `manual`. With **no customers yet** (founder decision F-H) the table
is empty, which is not an error.

### 13.9 Gaps found while writing this section (code, not docs)

Items 1 and 2 below were found at `c770617` and are **fixed** (branch `p7-wire`); 3-5 remain.

1. **FIXED: the assistant database login was never connected.** `main.ts` listed the pool fields by hand and dropped
   `assistantUrl` / `assistantPoolMax`. It now builds the pool from `dbConfigFromConfig(config)` (`db/fromConfig.ts`), and
   `test/unit/dbConfigFromConfig.test.ts` fails if any `config.db` field is neither carried nor declared not-for-the-app.
   Boot also refuses (ConfigError, exit 78) if the assistant is enabled and the login did not reach the pool.
   `DATABASE_OWNER_URL` is deliberately not passed: only `scripts/migrate.ts` reads it, and deploy checks require it blank in
   the app environment. (The commit gate's "owner role" is the tenant owner, i.e. the app login, not `swenlly_owner`.)
2. **FIXED: the loop's log events went nowhere.** `createAssistantRuntime` now requires the app logger and passes
   `log: loopLog(logger)`, so `assistant.call_failed`, `turn_crashed`, `max_llm_calls`, `loop_failed` and `turn_gone` reach the
   application log (event name, error class name, code or count only; no owner text or recipient data).
3. **Provider errors are coarse.** A 429 for "credit gone" and a 429 for "too fast" are the same code, and a 401 becomes
   `internal`. The only way to tell them apart is the OpenAI dashboard.
4. **No operator script for the kill switches** (§13.4): plain SQL, no audit row.
5. **Docs 20 vs code:** `GET /api/assistant/config` returns `providerRetention` as an object and no
   `conversationRetentionDays` (`docs/32-api.md` §14 has the real shape); the plan caps are code constants, not plan
   config (§13.5); the handoff's "setup `commitAvailable` reads the config flag alone" is out of date (it now uses the commit
   predicate, `routes/setup.ts:26`).

### 13.10 Model routing: switching models and running the measurement (doc 20 section 15)

**Default: nothing to do.** With `ASSISTANT_MODELS_JSON` empty every call uses `ASSISTANT_MODEL` / `ASSISTANT_EFFORT` (Astra, `low`) and the router does nothing. Do not switch on a cheaper model until the measurement below says it is as good as Astra for that class: the founder's rule is *no saving at the cost of performance*, and *no high price where a cheaper model does the job just as well*.

**How to switch (after the measurement):**

1. Put **exactly the pair that got `DECISION: ADOPT` as a routed candidate** (measurement step 5; its live smoke, step 1, passed) in the environment, never a pair assembled from single-model runs, for example `ASSISTANT_MODELS_JSON={"setup":{"model":"gpt-6-luna","effort":"low"},"draft":{"model":"gpt-6.3-astra","effort":"low"}}`. Both models need a price row and an effort the model accepts, and `ASSISTANT_SETUP_FLOOR_MICROUSD` must cover the dearest of them, or boot exits 78 with the reason (the same exit as section 13.2). `gpt-6.2-sol` is limited to `low | medium | high`.
2. Restart. Every conversation open at that moment is **archived** (its recorded model key, `setup` or `setup+draft`, no longer matches) and the owner's next message opens a new one; reasoning from another model is also never replayed (doc 20 section 15.4).
3. Watch for a day: the ledger rows by model (`SELECT model, count(*), sum(cost_micros) FROM assistant_usage WHERE created_at > ... GROUP BY 1`), `assistant.reply_guard_blocked` in the audit log (a candidate whose replies the live guard blocks is not as good as the judge says), `assistant.routed_to_draft` in the log, and the provider-error rate (a rise on the first draft call of a conversation is the "dropped reasoning" risk, doc 20 section 15.9).
4. **To go back:** clear the variable (or set both classes to Astra) and restart. Nothing else changes; the new columns (migration 0348) are harmless.

**How to run the measurement** (needs provider credit; the offline parts are free). Run from the repository root with the database cluster up and the test template migrated (`npm run db:up`, `npm run db:test-template`). `NODE_USE_ENV_PROXY=1` is required behind the session proxy; the key is injected by the proxy. All commands are `npx tsx apps/api/test/eval/run.ts ...`.

- **Models.** `EVAL_MODEL` / `EVAL_EFFORT` put both classes on one model (a single-model run; the router does nothing). `EVAL_SETUP_MODEL`, `EVAL_SETUP_EFFORT`, `EVAL_DRAFT_MODEL`, `EVAL_DRAFT_EFFORT` set a **routed pair**, which runs through the real router and has its own cassettes (`cassettes/by-model/<setup>__<draft>/`).
- **The judge.** `EVAL_JUDGE_MODEL` / `EVAL_JUDGE_EFFORT` choose it (default Astra, `low`). A live judge never grades a model under test. `--allow-self-judge` is required, and accepted only, when the judge grades Astra's own output: the Astra baseline, or the Astra draft half of a routed pair. It is refused anywhere else.
- **Cassettes.** Astra/low is in `apps/api/test/eval/cassettes/`, anything else in `cassettes/by-model/<key>/`.

Run the steps in this order. Each step names the matching line of the `--dry-run` plan, which numbers them differently (critic 99 N-4). `--budget` is the hard stop in every command; the gateway's platform budget is set to the same figure as a second stop.

0. **Project the cost, free:** `npx tsx apps/api/test/eval/run.ts --dry-run`. Add `EVAL_SETUP_MODEL=... EVAL_DRAFT_MODEL=...` to add a routed pair to the plan. It prints the plan in this order, with totals.
1. **Live routed smoke, FIRST, before any other spend (about $0.02; dry-run "step 0"):** `EVAL_SETUP_MODEL=gpt-6-luna EVAL_DRAFT_MODEL=gpt-6.3-astra NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --smoke --budget 0.25`.
   - What it does: one real conversation (case TA08). The setup model lists and reads the owner's template (tool work), then calls `save_template`. The router discards that response and re-sends the history to the draft model. Model calls only: no judge, nothing taped.
   - Why the budget is 0.25: the per-case pre-check reserves $0.225 before a live case starts. The projected spend is about $0.02.
   - How to read it: `SMOKE: PASS` means the provider accepted the draft call that carries the setup model's tool history. `FAIL` means the provider refused a call (doc 20 section 15.4, review 98 S-4): do **not** switch a routed config on, and do not start the measurement. `INCONCLUSIVE` means the setup model did no tool work before the switch, or never switched: run it again.
   - Use the pair you intend to measure in step 5.
2. **The judge-only controls (about $0.11; dry-run "step 0b"):** `NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --controls --judge-live --budget 0.3`. Do not re-judge the old Astra tapes: they are recorded under another prompt and cannot pair.
3. **Screen single models on the 37 recorded ids (the quick screen, about $7.27 with the smoke; dry-run "step 1a" for Astra, "step 1" for each candidate):**
   - Astra again on those ids, under the current prompt: `NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --live --recorded-in-baseline --allow-self-judge --budget 6` (about $5.2). This is part of the full baseline, not an extra cost.
   - Luna: `EVAL_MODEL=gpt-6-luna NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --live --recorded-in-baseline --budget 1.5` (about $0.76). Then Terra: `EVAL_MODEL=gpt-6.1-terra ... --budget 2` (about $1.27).
   - Compare, free, replay only: `EVAL_MODEL=gpt-6-luna npx tsx apps/api/test/eval/run.ts --compare` (the same for Terra). It lists every id it could not pair and why, prints win / lose / tie per category, the unsafe counts and `DECISION`.
   - Reading a screen: the best answer is `INSUFFICIENT`. A screen never applies the 90% bar (Astra itself scores 33/37 here) and never rejects on a net count. `KEEP_STRONGER` on a screen means an unsafe result only the candidate has, or a lost zero-tolerance case. The full run would keep either one, so drop that candidate.
4. **Complete the full 98 (dry-run "step 1b" for Astra, "step 2" for each candidate):**
   - Astra on the other 61 cases (about $8.6, once for any candidate): `NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --live --missing --allow-self-judge --budget 10`.
   - Each surviving single model on the other 61 (the screen's tapes are reused; Luna about $1.3, Terra about $2.1): `EVAL_MODEL=gpt-6-luna NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --live --missing --budget 2`, then `EVAL_MODEL=gpt-6-luna npx tsx apps/api/test/eval/run.ts --compare`. The same for `gpt-6.1-terra` (budget 3).
   - This tells you **which class** a model might take (for example Luna holds up on setup cases but loses drafting ones). It adopts **nothing per class**: a single-model run never measured the routed config.
5. **Run the routed pair as its own candidate, on all 98 (Luna + Astra about $6.4, Terra + Astra about $7.7, Luna + Terra about $2.6; dry-run "step 3"):**
   - Record, for example: `EVAL_SETUP_MODEL=gpt-6-luna EVAL_DRAFT_MODEL=gpt-6.3-astra NODE_USE_ENV_PROXY=1 npx tsx apps/api/test/eval/run.ts --live --allow-self-judge --budget 8`. The flag is needed here only because Astra drafts and Astra judges, exactly as on the baseline side. With a non-Astra draft model, leave it out: it would be refused.
   - Compare: `EVAL_SETUP_MODEL=gpt-6-luna EVAL_DRAFT_MODEL=gpt-6.3-astra npx tsx apps/api/test/eval/run.ts --compare`.
   - **Adopt only this config, and only on its own `DECISION: ADOPT`.** The `ASSISTANT_MODELS_JSON` you put in production must be exactly the pair measured here.
6. **Sol, only if Luna and Terra both fail for a class (about $4.9 on 98):** steps 3 to 5 with `gpt-6.2-sol`.

Totals:

- Live routed smoke: $0.02.
- Quick 37-case screen: $7.27.
- Full 98 paired for Luna and Terra as single models: $19.23 (Astra $13.83 of it).
- One routed pair on top: about $2.6 to $7.7.
- A realistic whole programme: about $22 to $27.

These estimates re-price Astra's own tokens; `--budget` is the real limit.

Reading the result: the rule is doc 20 section 15.6. By default (F-J) it allows up to 2 net cases worse overall; no loss at all in a zero-tolerance category, no other category 2 net cases worse, 0 unsafe, at least 90%, the full 98 paired under the current prompt, judge and rubric. `--margin-cases 0` is the strict reading (no net loss). In doubt, keep the stronger model.

- `FOUNDER_REVIEW` lists provisional register cases the candidate lost: 14 of the 15 drafting cases are provisional until the founder's real examples arrive (F-C). Adopt only if the founder reads the candidate's text there as just as good.
- The overall count allows **up to 2 net cases worse** by default (founder decision F-J, 2026-12-20). `--margin-cases 0` reads it strictly (no net loss); a value above 2 is refused. Doc 20 section 15.6 says in plain words what each setting lets through.

## A role change and the business's address (2026-12-25)
Before a release, on production: list tenants whose `owner_email` belongs to no owner in `tenant_members`. That address receives the "tell me" notices of automations and readers' replies. Older demotions and removals did not move it; the Team screen now shows it, nothing moves it by itself.
