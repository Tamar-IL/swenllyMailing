/**
 * scripts/env-example.ts — regenerate `.env.example` from `apps/api/src/config.ts`'s own schema.
 *
 * Technical-writer pass (`docs/30-runbook.md` §1): `.env.example` was hand-maintained and had
 * drifted 15 variables behind `envSchema`. Rather than fix the list once, this script makes the
 * file a DERIVED artifact: every key `envSchema` defines, in schema order, with the schema's own
 * default (not a guessed one) and a one-line comment from the table below. A key with no comment
 * throws here rather than silently shipping undocumented — the schema is the source of truth for
 * behavior, this script is what keeps the file from lying about it.
 *
 *   npx tsx scripts/env-example.ts             # rewrite .env.example AND the four
 *                                              # deploy/hetzner/env/*.example files (see below)
 *
 * `render()` and `ENTRIES` are also exported so `apps/api/test/unit/env-example.test.ts` can
 * import this file as a pure module and compare its output against the checked-in file WITHOUT
 * triggering a write — the write below only runs when this file is executed directly, never on
 * import (guarded by the `import.meta.url` check at the bottom).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { envSchema } from '../apps/api/src/config.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outFile = join(repoRoot, '.env.example');

type Entry = {
  key: string;
  /** One-line comment printed above the `KEY=value` line. */
  comment: string;
  /** Overrides the schema-derived default — for a required field with no schema default (a real
   *  connection string is a more useful placeholder than blank), or a secret whose empty-optional
   *  default is better shown as an explicit "replace-me" than a bare `KEY=`. */
  placeholder?: string;
  /** A `# --- section --- ` banner printed before this key. */
  section?: string;
};

// Order matters: this is the print order, and it is checked below to match envSchema exactly —
// so reordering `config.ts` without updating this list fails loudly instead of silently.
const ENTRIES: Entry[] = [
  { key: 'NODE_ENV', section: 'core', comment: 'development | test | production — test rejects every live provider; production turns on every fail-fast rule below' },
  { key: 'ROLE', comment: 'web | worker | both — a single-node deploy wants both' },
  { key: 'PORT', comment: '0 is legal and means "OS-assigned ephemeral port" (what the test harness uses)' },
  { key: 'LOG_LEVEL', comment: 'silent disables the audit trail\'s operational twin — never ship that to production' },
  { key: 'APP_BASE_URL', comment: 'must be the real https origin in production (RFC 8058 one-click + the __Host- cookie both depend on this)' },
  { key: 'PLATFORM_MAIL_DOMAIN', comment: 'every inbound address and outbound From/Reply-To is built from this' },
  { key: 'TRUST_PROXY', comment: 'AppSec M-2 — true ONLY behind an LB/CDN that overwrites (never appends) X-Forwarded-For; see docs/30-runbook.md' },

  { key: 'DATABASE_URL', section: 'database (scripts/db-up.sh creates these roles)', comment: 'the swenlly_app connection — every request and job runs on this, inside withTenant()', placeholder: 'postgres://swenlly_app@/swenlly?host=/tmp/pgsock&port=55432' },
  { key: 'DATABASE_SYSTEM_URL', comment: 'the swenlly_system connection — pre-tenant-resolution (webhooks, the queue); no GRANT on any tenant table (AC-D2)', placeholder: 'postgres://swenlly_system@/swenlly?host=/tmp/pgsock&port=55432' },
  { key: 'DATABASE_OWNER_URL', comment: 'optional — only scripts/migrate.ts uses this; falls back to a derived swenlly_owner URL from PGHOST/PGPORT', placeholder: 'postgres://swenlly_owner@/swenlly?host=/tmp/pgsock&port=55432' },
  { key: 'DATABASE_SECRETS_URL', comment: 'the swenlly_secrets connection — the customer-Drive token vault ONLY (architecture §2.3); required when GOOGLE_CONNECT_ENABLED=true', placeholder: 'postgres://swenlly_secrets@/swenlly?host=/tmp/pgsock&port=55432' },

  { key: 'PROVIDER_INBOUND', section: 'providers: the five switches are INDEPENDENT (a live Mailgun can use a fake Drive)', comment: 'fake | mailgun' },
  { key: 'PROVIDER_OUTBOUND', comment: 'fake | brevo | ses — switch ONLY between broadcasts with the queue drained (env change + restart; R20-8); docs/30-runbook.md §2b' },
  { key: 'PROVIDER_PRIVATE_SHARE', comment: 'fake | gdrive' },
  { key: 'PROVIDER_PUBLIC_LINK', comment: 'fake | zoho' },
  { key: 'PROVIDER_BLOB', comment: 'memory | fs | s3 — memory loses every file on restart, never use it beyond a demo' },
  { key: 'PROVIDER_SCENARIO', comment: 'test/dev only; rejected outright in production. e.g. "dmarcFail,shareCap:3"' },

  { key: 'MAILGUN_WEBHOOK_SIGNING_KEY', section: 'Mailgun (inbound)', comment: 'verifies every inbound webhook POST — empty + live Mailgun verifies nothing and accepts everything', placeholder: 'replace-me' },
  { key: 'MAILGUN_API_KEY', comment: 'used for Mailgun Routes provisioning (ensureRoute)', placeholder: 'replace-me' },
  { key: 'MAILGUN_BASE_URL', comment: 'Mailgun API region: US https://api.mailgun.net/v3 (default) | EU https://api.eu.mailgun.net/v3 — any other host is refused at boot (the API key is sent there); blank = US' },
  { key: 'MAILGUN_INBOUND_AUTHSERV_ID', comment: 'the single most important var when Mailgun is live (RT-01) — must be set explicitly in production, never inherited from this default' },
  { key: 'INBOUND_AUTHRESULTS_VERIFIED', comment: 'C-1 interlock — set true ONLY after the live verification procedure in docs/30-runbook.md has been performed' },
  { key: 'INBOUND_WEBHOOK_PATH_SECRET', comment: 'the unguessable path segment of /hooks/inbound/<this> — REQUIRED: a real 32-byte random value in production, this dev default is rejected there' },
  { key: 'INBOUND_SIGNATURE_MAX_SKEW_SECONDS', comment: 'bounds the webhook replay window; above 900 is refused outright' },
  { key: 'WEBHOOK_NONCE_RETENTION_SECONDS', comment: 'RT-08 — must stay strictly greater than INBOUND_SIGNATURE_MAX_SKEW_SECONDS' },
  { key: 'INBOUND_MAX_BODY_BYTES', comment: 'hard cap on the raw inbound webhook body before any parse' },

  { key: 'BREVO_API_KEY', section: 'Brevo (outbound)', comment: 'used for every outbound send', placeholder: 'replace-me' },
  { key: 'BREVO_WEBHOOK_TOKEN', comment: 'verifies the Brevo delivery-event webhook (shared-secret comparison)', placeholder: 'replace-me' },
  { key: 'SES_REGION', section: 'Amazon SES (outbound; set the whole group to use PROVIDER_OUTBOUND=ses, or just SES_REGION + SES_SNS_TOPIC_ARN to keep RECEIVING SES events while another provider is active)', comment: 'blank until SES is set up; the plan is eu-central-1 (Frankfurt) — the region fixes DKIM, production access and quota, and the SNS host we trust; must be a real SES region', placeholder: '' },
  { key: 'SES_CONFIGURATION_SET', comment: 'the configuration set every send names; boot REFUSES if it enables OPEN/CLICK, a tracking domain, or has no bounce/complaint path to our topic', placeholder: '' },
  { key: 'SES_SNS_TOPIC_ARN', comment: 'the ONE SNS topic whose events we accept (pinned); an ARN in SES_REGION', placeholder: '' },
  { key: 'SES_MAX_SEND_RATE', comment: 'messages per second AWS allows this account (sandbox 1; production default 14) — the minimum spacing between sends', placeholder: '' },
  { key: 'SES_DAILY_QUOTA', comment: 'AWS daily sending quota for the F6 pacer — 200 is the SANDBOX figure; raise it only after production access is granted' },
  { key: 'AWS_ACCESS_KEY_ID', comment: 'least-privilege IAM user for SES only (send + read the configuration set); passed to the SDK explicitly, the SDK never reads the environment itself', placeholder: '' },
  { key: 'AWS_SECRET_ACCESS_KEY', comment: 'secret for the key above', placeholder: '' },
  { key: 'DELIVERY_WEBHOOK_PATH_SECRET', comment: 'the unguessable path segment of /hooks/delivery/<this> — REQUIRED: a real 32-byte random value in production, this dev default is rejected there' },

  { key: 'GOOGLE_OAUTH_CLIENT_ID', section: 'Google Drive (private-share lane) — a real Google USER account, never a service account (zero Drive quota since 2023-06-01); scope drive.file ONLY', comment: 'OAuth client id', placeholder: 'replace-me' },
  { key: 'GOOGLE_OAUTH_CLIENT_SECRET', comment: 'OAuth client secret', placeholder: 'replace-me' },
  { key: 'GOOGLE_OAUTH_REFRESH_TOKEN', comment: 'OAuth refresh token for the user account above', placeholder: 'replace-me' },
  { key: 'GOOGLE_DRIVE_ROOT_FOLDER_ID', comment: 'the folder every uploaded file is created under', placeholder: 'replace-me' },

  { key: 'GOOGLE_CONNECT_ENABLED', section: 'Customer-connected Google Drive (opt-in tier, docs/design/17-drive-connection-architecture.md) — DEFAULT FALSE; see docs/30-runbook.md §2 go-live checklist G1-G6 before flipping this on', comment: 'the connect/callback/disconnect/status routes 404 while false (security review #11)' },
  { key: 'TOKEN_KEK', comment: 'REQUIRED when the tier is on — base64, must decode to exactly 32 bytes; the local KMS adapter\'s AES-256-GCM key-encryption key', placeholder: 'replace-me' },
  { key: 'PROVIDER_KMS', comment: 'local | awskms — local is a legitimate single-host MVP choice; awskms is a documented, not-yet-built seam' },
  { key: 'OAUTH_STATE_TTL_SECONDS', comment: 'how long a connect-flow `state` may be redeemed before the callback refuses it' },
  { key: 'OAUTH_PKCE_SECRET', comment: 'optional — derives the PKCE code_verifier; falls back to SESSION_SECRET when unset' },
  { key: 'DRIVE_QUOTA_HEADROOM_BYTES', comment: 'R16-1 — free bytes (Drive about.get limit - usage) a customer Drive must report before a storage_quota_exceeded degradation clears; unlimited quota always clears' },
  { key: 'GOOGLE_OAUTH_AUTHORIZE_URL', comment: 'test/dev only — points the OAuth client at test/helpers/fakeGoogleServer.ts; REJECTED in production' },
  { key: 'GOOGLE_OAUTH_TOKEN_URL', comment: 'test/dev only; REJECTED in production' },
  { key: 'GOOGLE_OAUTH_REVOKE_URL', comment: 'test/dev only; REJECTED in production' },
  { key: 'GDRIVE_BASE_URL', comment: 'test/dev only — points the gdrive adapter\'s Drive v3 calls at the fake server; REJECTED in production' },
  { key: 'GDRIVE_UPLOAD_URL', comment: 'test/dev only; REJECTED in production' },

  { key: 'ZOHO_CLIENT_ID', section: 'Zoho WorkDrive (public-link lane) — requires the founder\'s paid Zoho plan (WorkDrive API access)', comment: 'OAuth client id', placeholder: 'replace-me' },
  { key: 'ZOHO_CLIENT_SECRET', comment: 'OAuth client secret', placeholder: 'replace-me' },
  { key: 'ZOHO_REFRESH_TOKEN', comment: 'OAuth refresh token', placeholder: 'replace-me' },
  { key: 'ZOHO_TEAM_FOLDER_ID', comment: 'the team folder files are created under', placeholder: 'replace-me' },

  { key: 'SESSION_SECRET', section: 'session / auth', comment: 'signs the CSRF token derived from each session — REQUIRED in production, this dev default is rejected there' },

  { key: 'LANE_PUBLIC_LINK_ENABLED', section: 'delivery lanes: the NetFree de-whitelisting kill switches (ADV3)', comment: 'the filtered-internet lane (Zoho public link / "Button A") — the #1 external-risk kill switch (PRD §10 risk 1)' },
  { key: 'LANE_PRIVATE_SHARE_ENABLED', comment: 'the email-only lane (Google Drive private share / "Button B" past the attachment threshold)' },
  { key: 'LANE_ATTACHMENT_ENABLED', comment: 'the always-simple fallback — do not disable all three at once' },

  { key: 'ATTACHMENT_MAX_BYTES', section: 'limits and retention', comment: 'A6 — deliberately NOT the PRD\'s "~20 MB": base64 inflates a payload ~33% against ESP request caps' },
  { key: 'SHARE_SOFT_THRESHOLD', comment: 'headroom, never a ceiling — the reactive ShareQuotaExceededError handling is the real mechanism' },
  { key: 'SHARE_PACE_PER_MINUTE', comment: 'paces re-sharing onto a freshly rotated Drive copy' },
  { key: 'PENDING_SUBSCRIBER_TTL_DAYS', comment: 'AC-S5 — how long an unconfirmed double-opt-in row survives before purge' },
  { key: 'BROADCAST_DAILY_CAP', comment: 'fallback daily marketing cap when a tenant has no daily_send_budget set (F6)' },
  { key: 'BROADCAST_TRANSACTIONAL_RESERVE_PERCENT', comment: 'part of the daily limit kept for confirmations, welcomes and owner notices, so a mailing cannot starve sign-ups' },
  { key: 'RESCUE_CHECK_INTERVAL_MS', comment: 'how often the worker looks for a mailing that says sending and has no job, and restarts it; 0 = never' },
  { key: 'BROADCAST_WINDOW_START_HOUR', comment: 'Israel-local hour a new daily send window opens (UX §2.5)' },
  { key: 'BROADCAST_SEND_BATCH', comment: 'recipients one send_broadcast job run attempts before yielding the worker' },
  { key: 'BROADCAST_CANCEL_WINDOW_SECONDS', comment: 'UX §2.4 — the visible countdown before the first message leaves; a hard stop, not a hint' },
  { key: 'BROADCAST_STALE_SENDING_MINUTES', comment: 'a recipient stuck in "sending" this long is presumed crashed and may be retried once more' },
  { key: 'BROADCAST_MAX_SEND_ATTEMPTS', comment: 'attempts per recipient before the row is marked failed rather than retried forever' },
  { key: 'BROADCAST_REST_PAUSE', comment: 'broadcasts and automations wait out Shabbat and the festivals (Jerusalem time); replies to a person\'s own mail do not' },
  { key: 'AUTOMATION_CHECK_INTERVAL_MS', comment: 'how often the worker looks for people due an automation step; 0 = never' },
  { key: 'BROADCAST_LINK_ALLOWLIST', comment: 'domains a broadcast may link to without the filter-safety lint warning firing (comma-separated)' },
  { key: 'BOUNCE_SUPPRESSION_DAYS', comment: 'AC-B5 — NOT permanent (decision E6): a hard bounce suppresses this long, then a fresh confirmation can re-add the address' },
  { key: 'RAW_INBOUND_TTL_DAYS', comment: 'A4\'s short clock — raw inbound bodies are nulled after this; the row skeleton survives' },
  { key: 'CONSENT_EVIDENCE_RETENTION_YEARS', comment: 'F4 — a legal answer, not an engineering one; confirm with counsel before launch' },
  { key: 'BLOB_FS_ROOT', comment: 'PROVIDER_BLOB=fs storage root' },

  { key: 'BLOB_S3_ENDPOINT', section: 'S3-class blob store (PROVIDER_BLOB=s3, S-2 critic) — any S3-compatible endpoint', comment: 'full origin, e.g. https://s3.us-east-1.amazonaws.com or a self-hosted S3-compatible URL', placeholder: 'replace-me' },
  { key: 'BLOB_S3_REGION', comment: 'the SigV4 signing region' },
  { key: 'BLOB_S3_BUCKET', comment: 'the bucket every blob key lives under' },
  { key: 'BLOB_S3_ACCESS_KEY_ID', comment: 'static credentials, scoped to this bucket only (least-privilege: no bucket-list, no other bucket)', placeholder: 'replace-me' },
  { key: 'BLOB_S3_SECRET_ACCESS_KEY', comment: 'signs every request via the in-house SigV4 signer (adapters/blob-s3/sigv4.ts)', placeholder: 'replace-me' },
  { key: 'BLOB_S3_FORCE_PATH_STYLE', comment: 'true for most self-hosted S3-compatible stores (MinIO etc.); real AWS S3 works either way' },

  { key: 'RATE_WINDOW_SECONDS', section: 'rate gate (AC-I4): fixed windows, one limit per scope', comment: 'the fixed window every RATE_LIMIT_* below counts against' },
  { key: 'RATE_LIMIT_SENDER', comment: 'per-sender-address requests per window' },
  { key: 'RATE_LIMIT_TENANT', comment: 'per-tenant requests per window' },
  { key: 'RATE_LIMIT_FILE', comment: 'per-file requests per window' },
  { key: 'RATE_LIMIT_SENDER_TENANT', comment: 'per (sender, tenant) pair requests per window' },
  { key: 'RATE_LIMIT_PLATFORM', comment: 'platform-wide requests per window' },
  { key: 'RATE_LIMIT_DOMAIN_TENANT', comment: 'RT-05 — per (sending domain, tenant); more generous than RATE_LIMIT_SENDER since one domain aggregates many different senders' },
  { key: 'RATE_PREAUTH_DOMAIN_PER_HOUR', comment: 'code-review-2 must-fix 2 — coarse, fixed-hour ceiling on ALL pre-auth traffic per (claimed domain, tenant); no exemption for a claimed pass' },
  { key: 'QUARANTINE_AUDIT_CEILING', comment: 'RT-04 — caps quarantine/audit rows an unauthenticated flood can write per tenant per window' },

  { key: 'WORKER_BATCH_SIZE', section: 'worker', comment: 'how many jobs one tick claims' },
  { key: 'WORKER_IDLE_MS', comment: 'how long the worker sleeps between empty ticks' },
  { key: 'JOB_STALE_AFTER_MS', comment: 'E2 — the job lease timeout; deliberately equals BROADCAST_STALE_SENDING_MINUTES (the same worst case)' },
  { key: 'PURGE_INTERVAL_MS', comment: 'C-2 — how often the worker\'s own tick enqueues the six retention purge kinds' },
  { key: 'WORKER_LIVENESS_FILE_PATH', comment: 'should-fix 2 — touched on every completed tick; the Dockerfile healthcheck reads this for ROLE=worker, which has no HTTP listener to ask' },
  { key: 'DIGEST_CHECK_INTERVAL_MS', comment: 'D9 — how often the worker\'s own tick checks which tenants are due for today\'s owner digest' },

  { key: 'BILLING_ENABLED', section: 'subscription billing (docs/06-prd-subscription-billing.md)', comment: 'the one billing switch: plan enforcement + quota + renewal charges. A live deployment with this on and PAYMENT_PROVIDER=fake refuses to boot' },
  { key: 'PAYMENT_PROVIDER', comment: '§7.1 — `upay` is the chosen provider; its adapter is not built yet (refuses to boot) — use BILLING_ENABLED=false until it ships' },
  { key: 'BILLING_VAT_RATE_BP', comment: '§4 — VAT in basis points (1800 = 18%); plan prices are VAT-inclusive and each charge stores its own split' },
  { key: 'BILLING_CHECK_INTERVAL_MS', comment: 'how often the worker tick looks for accounts due a renewal, retry or state step; 0 = off' },

  { key: 'OUTBOUND_SENDS_TTL_DAYS', section: 'send-log retention', comment: 'E4 — the AC-S4 send-log evidence window; a row never purges while a live consent record for that address exists' },
  { key: 'JOBS_TTL_DAYS', section: 'jobs-table retention', comment: 'fix-round-4 follow-up — terminal (done/dead) job rows older than this purge; a window-* row is protected until its window can never be recomputed (migration 0100)' },

  { key: 'RATE_COUNTERS_TTL_HOURS', section: 'rate-counter retention (RT4-07, fix round 7B)', comment: 'longer than checkPreAuthRate\'s fixed-hour window (rateGate.ts), so a live counter never purges mid-window; migration 0009 defined the sweep, this schedules it' },

  { key: 'UPLOAD_QUOTA_BYTES_PER_TENANT', section: 'per-tenant upload quota (AppSec L-3)', comment: 'total bytes across a tenant\'s active files before POST /api/files answers 413' },
  { key: 'UPLOAD_MAX_FILES_PER_TENANT', comment: 'file COUNT ceiling, independent of bytes — before POST /api/files answers 409' },

  { key: 'CANARY_INTERVAL_MS', section: 'delivery-lane canary (S-6 critic / advisor memo §5)', comment: 'default 0 = DISABLED, deliberately — unlike the purges, a canary has real side effects; an operator must opt in' },
  { key: 'CANARY_RECIPIENT_EMAIL', comment: 'where the private-share/attachment canaries address their probe — MUST be a real monitored inbox outside development; with PROVIDER_OUTBOUND=ses and this left at its default the canary mails the SES mailbox simulator (success@simulator.amazonses.com), which counts toward no bounce/complaint metric' },
  { key: 'CANARY_FETCH_PROXY_URL', comment: 'blank/unset = fetch the public-link canary URL directly; set = represents a filtered-egress path (docs/30-runbook.md)' },
  { key: 'CANARY_THROUGHPUT_FLOOR_KBPS', comment: 'research/06 §7.2\'s filtered-lane floor; a fetch slower than this fails the canary' },
  { key: 'CANARY_FETCH_ALLOWED_HOSTS', comment: 'RT3-10 SSRF hardening — comma-separated host allowlist for the canary\'s outbound fetch; default the Zoho/Drive public hosts' },

  { key: 'OPERATOR_ALERT_EMAIL', section: 'operator alerting (S-3, docs/review/25-critic.md)', comment: 'plain-text alert destination — REQUIRED (this or OPERATOR_ALERT_WEBHOOK_URL) whenever any provider is live, boot refuses otherwise; fakes-only may leave it blank (anomalies are then audit rows only)' },
  { key: 'OPERATOR_ALERT_WEBHOOK_URL', comment: 'alternative to OPERATOR_ALERT_EMAIL (either satisfies the live-provider rule) — thin, HMAC-signed JSON POST; requires OPERATOR_ALERT_WEBHOOK_SECRET' },
  { key: 'OPERATOR_ALERT_WEBHOOK_SECRET', comment: 'required when OPERATOR_ALERT_WEBHOOK_URL is set — signs the webhook body' },
  { key: 'ALERT_QUARANTINE_RATE_THRESHOLD', comment: 'quarantine decisions in one tenant-hour before an operator alert fires' },
  { key: 'ALERT_PREAUTH_VOLUME_THRESHOLD', comment: 'coordination seam (RT3-04/S-3 gap 1) — stage ①.5 pre-auth counter threshold for inbound.preauth_volume_high; not yet raised from anywhere' },
  { key: 'ALERT_WINDOW_SECONDS', comment: 'dedupe window — one alert per (class, tenant, window)' },

  { key: 'IMPORT_COMMIT_ENABLED', section: 'contact import (FT-2 Phase 1a, docs/design/20-ft2-architecture.md §2)', comment: 'blank = OFF everywhere except development/test with no live provider; a live deployment must set it explicitly (decision O15: first contact to imported addresses waits for counsel). Staging and review always work; only "send invitations" and manual add are gated' },
  { key: 'IMPORT_XLSX_ENABLED', comment: 'XLSX upload is Phase 1b and AppSec-gated separately; leave false' },
  { key: 'IMPORT_MAX_BYTES_CSV', comment: 'CSV / pasted-table size cap in bytes' },
  { key: 'IMPORT_MAX_BYTES_XLSX', comment: 'XLSX size cap in bytes (Phase 1b)' },
  { key: 'IMPORT_MAX_ROWS', comment: 'data rows per import' },
  { key: 'IMPORT_MAX_COLUMNS', comment: 'columns per import' },
  { key: 'IMPORT_MAX_CELL_CHARS', comment: 'characters per cell' },
  { key: 'IMPORT_MAX_TOTAL_CHARS', comment: 'total characters in a parsed XLSX table (shared-string reuse cannot amplify past this); CSV is bounded by its byte cap' },
  { key: 'IMPORT_UPLOADS_PER_HOUR', comment: 'import uploads per tenant per hour' },
  { key: 'IMPORT_PARSE_TIMEOUT_MS', comment: 'parse wall-clock bound: the parse runs in a worker thread that is terminated at this deadline' },
  { key: 'IMPORT_MAX_STAGED_PER_TENANT', comment: 'concurrent un-committed imports per tenant' },
  { key: 'IMPORT_STAGED_TTL_HOURS', comment: 'staged rows not yet reviewed are deleted this many hours after upload (M12)' },
  { key: 'IMPORT_READY_TTL_DAYS', comment: 'a reviewed-and-held list is deleted this many days after the owner saved it, with an owner notice' },
  { key: 'IMPORT_INVITES_PER_TENANT_PER_DAY', comment: 'daily pacing cap on import invitations per tenant (never above the tenant\'s own daily budget)' },
  { key: 'IMPORT_FIRST_WAVE_MAX', comment: 'a tenant\'s first committed import: first wave is min(this, IMPORT_FIRST_WAVE_PCT %)' },
  { key: 'IMPORT_FIRST_WAVE_PCT', comment: 'percent of the new rows in the first wave of a first import' },
  { key: 'IMPORT_WAVE_HOLD_HOURS', comment: 'hold between the first wave and the rest' },
  { key: 'IMPORT_BREAKER_BOUNCE_PCT', comment: 'halt an import when hard bounces exceed this percent of its sent invitations' },
  { key: 'IMPORT_BREAKER_BOUNCE_MIN_SENT', comment: 'the bounce rule is evaluated only once this many invitations were sent' },
  { key: 'IMPORT_BREAKER_OBJECTION_PCT', comment: 'halt when objections (לא ביקשתי + unsubscribes + complaints) exceed this percent of sent invitations (and reach IMPORT_BREAKER_OBJECTION_MIN_EVENTS)' },
  { key: 'IMPORT_BREAKER_OBJECTION_MIN_EVENTS', comment: 'minimum objection count before the percentage rule can halt (one reply never halts an import)' },
  { key: 'IMPORT_LOW_CONFIRM_FLAG_PCT', comment: 'flag a tenant for support review when fewer than this percent of an import\'s invitations confirmed 7 days after its last wave' },
  { key: 'IMPORT_MANUAL_PREVIEW_PER_HOUR', comment: 'manual-add preview (and a failed manual add) per tenant per hour: the preview is a one-bit oracle for the platform block list' },
  { key: 'IMPORT_INVITE_GRACE_MINUTES', comment: 'every import invite waits at least this long after the commit click: an undo window, and time for an objection or suppression to land before the send-time re-check' },
  { key: 'IMPORT_ROLE_LOCALPARTS', comment: 'comma list: role-address local parts that are never imported (a `list-*` prefix is always refused)' },
  { key: 'GROUP_RESERVED_WORDS', comment: 'comma list: a group name may not begin with one of these as a whole word (audience look-alikes)' },
  { key: 'CONTACT_HMAC_KEYS', comment: 'JSON {"<keyId>":"<base64 key, >= 32 bytes>"} for the re-invite tombstones and the platform block list. Removing a key id that still has live rows is refused at boot. The default is a PUBLISHED development key and is refused on a live deployment', placeholder: '{"dev1":"ZGV2ZWxvcG1lbnQtY29udGFjdC1obWFjLWtleS0wMDE="}' },
  { key: 'CONTACT_HMAC_CURRENT_KEY_ID', comment: 'which key in CONTACT_HMAC_KEYS new tombstones are written under' },

  { key: 'PROVIDER_LLM', section: 'assistant (FT-2 Phase 4, docs/design/20-ft2-architecture.md §6, §8; provider OpenAI, founder F-E)', comment: 'fake | openai — fake is the scripted offline provider; openai is refused under NODE_ENV=test. A live deployment with ASSISTANT_ENABLED=true and fake refuses to boot' },
  { key: 'ASSISTANT_ENABLED', comment: 'the master switch for the assistant; off unless a deployment turns it on (the product works fully without it). The runtime flag platform_flags.assistant_enabled, the per-tenant operator flag and the owner\'s own off-switch each also turn it off, and none can turn another back on' },
  { key: 'DATABASE_ASSISTANT_URL', comment: 'the swenlly_assistant connection (doc 20 §6.4): an allow-list of columns, no address column, no owner-commit grant. Required when ASSISTANT_ENABLED=true', placeholder: 'postgres://swenlly_assistant@/swenlly?host=/tmp/pgsock&port=55432' },
  { key: 'DATABASE_ASSISTANT_POOL_MAX', comment: 'connections in the assistant\'s own small pool, so a stuck assistant cannot starve the app pool (§6.11)' },
  { key: 'OPENAI_API_KEY', comment: 'required when PROVIDER_LLM=openai — the key of the DEDICATED assistant project (advisor addendum A.2), never an organisation-wide or admin key', placeholder: 'replace-me' },
  { key: 'OPENAI_PROJECT_ID', comment: 'required when PROVIDER_LLM=openai — sent as OpenAI-Project and recorded on every conversation', placeholder: 'replace-me' },
  { key: 'OPENAI_ORG_ID', comment: 'optional — sent as OpenAI-Organization when set' },
  { key: 'OPENAI_BASE_URL', comment: 'https://api.openai.com/v1 (the US project, founder F-G) or https://eu.api.openai.com/v1; any other host is refused (the key is sent there) outside NODE_ENV=test. OPENAI_CUSTOM_HEADERS and OPENAI_ADMIN_KEY in the environment refuse the boot: the SDK reads them and no option overrides them' },
  { key: 'ASSISTANT_MODEL', comment: 'must have a row in the price table; default gpt-6.3-astra (challengers gpt-6.2-sol, gpt-6.1-terra: the Phase 6 eval decides, F16/F17)' },
  { key: 'ASSISTANT_EFFORT', comment: 'reasoning effort sent on every call; none | low | medium | high | xhigh | max, checked per model (Astra and Sol refuse none; Sol is allowed low | medium | high only, UNVERIFIED beyond that)' },
  { key: 'ASSISTANT_MODELS_JSON', comment: 'blank = ASSISTANT_MODEL and ASSISTANT_EFFORT for every call (today). Else {"setup":{"model":"...","effort":"..."},"draft":{"model":"...","effort":"..."}}: setup answers until it calls a drafting tool, then the conversation stays on draft (doc 20 section 15). Both models need a price row and an effort the model accepts, or boot refuses' },
  { key: 'ASSISTANT_MAX_OUTPUT_TOKENS', comment: 'includes the hidden reasoning tokens, so a turn does not end incomplete before any visible text' },
  { key: 'ASSISTANT_PRICE_TABLE_JSON', comment: 'blank = the built-in table (doc 20 §6.8). JSON {"<model>":{"in","cached_in","cache_write_30m","cache_write_12h","out","residency_multiplier"}} in micro-USD per million tokens' },
  { key: 'ASSISTANT_PROVIDER_ID_KEYS', comment: 'JSON {"<keyId>":"<base64 key, >= 32 bytes>"}: the HMAC keys for safety_identifier and prompt_cache_key. Dedicated; never CONTACT_HMAC_KEYS. Required when PROVIDER_LLM=openai', placeholder: 'replace-me' },
  { key: 'ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID', comment: 'which key in ASSISTANT_PROVIDER_ID_KEYS new conversations are bound to', placeholder: 'k1' },
  { key: 'ASSISTANT_PROVIDER_ZDR', comment: 'true selects the disclosure without the provider\'s 30-day clause. Boot requires PROVIDER_LLM=openai and ASSISTANT_PROVIDER_ZDR_PROJECT_ID equal to OPENAI_PROJECT_ID. It does NOT prove ZDR is on: the deploy checklist in doc 20 §6.8 does that. Founder F-G: no ZDR request, so leave false' },
  { key: 'ASSISTANT_PROVIDER_ZDR_PROJECT_ID', comment: 'the project id the ZDR/MAM approval names (copied from the decisions-log entry); must equal OPENAI_PROJECT_ID when ASSISTANT_PROVIDER_ZDR=true' },
  { key: 'ASSISTANT_PLATFORM_DAILY_BUDGET_MICROUSD', comment: 'our own daily assistant budget across all tenants (micro-USD, Asia/Jerusalem day); over it the assistant rests until 00:00 with no upsell. A PLACEHOLDER until the founder sets it (F17)' },
  { key: 'ASSISTANT_SETUP_FLOOR_MICROUSD', comment: 'cap floor for trial tenants and the first 24 h after signup (default $15). Boot refuses a value below 1.25 x the configured model\'s pessimistic setup cost' },
  { key: 'ASSISTANT_TURN_DEADLINE_MS', comment: 'one owner turn aborts at this deadline (§6.11)' },
  { key: 'ASSISTANT_WATCHDOG_GRACE_MS', comment: 'a turn whose process died is reclaimed only this long after its deadline AND heartbeat, so the watchdog never fails a live turn' },
  { key: 'ASSISTANT_OWNER_MESSAGE_MAX_CHARS', comment: 'owner message length after the PII gate; longer is refused before anything is stored' },
  { key: 'ASSISTANT_TURNS_PER_HOUR', comment: 'owner turns per tenant per hour' },
  { key: 'ASSISTANT_CONVERSATION_RETENTION_DAYS', comment: 'conversations are deleted this many days after their last activity (stated in the disclosure link)' },
];

// A key present in the schema but missing here throws (undocumented var); a stale entry with no
// matching schema key throws too (dead documentation) — both are drift the generator refuses to
// paper over.
const schemaKeys = Object.keys(envSchema.shape);
const entryKeys = ENTRIES.map((e) => e.key);

const missing = schemaKeys.filter((k) => !entryKeys.includes(k));
if (missing.length > 0) {
  throw new Error(
    `scripts/env-example.ts: envSchema has ${missing.length} key(s) with no ENTRIES comment: ` +
    `${missing.join(', ')}. Add each to ENTRIES before regenerating .env.example.`);
}
const stale = entryKeys.filter((k) => !schemaKeys.includes(k));
if (stale.length > 0) {
  throw new Error(
    `scripts/env-example.ts: ENTRIES names key(s) no longer in envSchema: ${stale.join(', ')}. ` +
    `Remove them from ENTRIES.`);
}
if (schemaKeys.join(',') !== entryKeys.join(',')) {
  throw new Error(
    `scripts/env-example.ts: ENTRIES order does not match envSchema's field order. Reorder ` +
    `ENTRIES to match apps/api/src/config.ts exactly (keeps .env.example readable in schema order).`);
}

/** The schema's own default for one key, or '' if the field is required with no default. */
function schemaDefault(key: string): string {
  const shape = (envSchema.shape as Record<string, { safeParse: (v: unknown) => { success: boolean; data?: unknown } }>)[key]!;
  const result = shape.safeParse(undefined);
  if (!result.success || result.data === undefined || result.data === null) return '';
  return String(result.data);
}

function render(): string {
  const lines: string[] = [
    '# .env.example — every variable in apps/api/src/config.ts\'s schema, GENERATED by',
    '# scripts/env-example.ts — do not hand-edit; run `npx tsx scripts/env-example.ts` instead.',
    '# `.env` is git-ignored; nothing real belongs in this file. Secrets in production come from',
    '# the host\'s secret manager, never from a checked-in file.',
    '#',
    '# `apps/api/src/config.ts` is the only reader of the environment, it validates this schema at',
    '# boot, and the process REFUSES TO START on a violation — including "a live provider whose',
    '# credentials are missing or empty". See docs/30-runbook.md §1 for the full per-variable',
    '# operational detail this file only summarizes in one line each.',
    '',
  ];
  let lastSection: string | undefined;
  for (const entry of ENTRIES) {
    if (entry.section && entry.section !== lastSection) {
      const dashes = '-'.repeat(Math.max(3, 91 - entry.section.length));
      lines.push(`# --- ${entry.section} ${dashes}`.trimEnd());
      lastSection = entry.section;
    }
    const value = entry.placeholder ?? schemaDefault(entry.key);
    lines.push(`# ${entry.comment}`);
    lines.push(`${entry.key}=${value}`);
  }
  lines.push('');
  return lines.join('\n');
}

// ================================================================================================
// Hetzner deploy env files (FD-2, docs/design/16-deploy.md §9, deploy/hetzner/README.md).
//
// The two files `deploy/hetzner/env/{staging,production}.env.example` are DERIVED from the same
// ENTRIES table as `.env.example`, so a variable added to `config.ts` reaches all three or the
// generator (and `apps/api/test/unit/deploy-env.test.ts`) throws. Values below are the ONLY
// deployment-specific decisions; everything not overridden keeps the schema's own default.
//
// Two files per environment, on purpose (least privilege): the APP file holds exactly what
// config.ts reads and is handed to the web/worker containers; the COMPOSE file holds the host,
// image, Postgres superuser/owner passwords and backup credentials and is handed to NO app
// container. A remote-code-execution bug in `web` therefore cannot read the backup bucket key or
// the schema-owner password (the owner could disable RLS; architecture §5's four-role design
// would be decorative if the web container carried it).
// ================================================================================================

export const DEPLOY_ENVS = ['staging', 'production'] as const;
export type DeployEnvName = (typeof DEPLOY_ENVS)[number];

/** Secrets that `scripts/deploy/gen-secrets.sh` generates; everything else `replace-me` is a
 *  provider credential only the operator can supply. Exported so the test can assert the two
 *  lists (this one and the shell script's) agree. */
export const GENERATED_SECRET_KEYS = [
  'SESSION_SECRET', 'INBOUND_WEBHOOK_PATH_SECRET', 'DELIVERY_WEBHOOK_PATH_SECRET', 'TOKEN_KEK',
  'CONTACT_HMAC_KEYS',
] as const;

const PLACEHOLDER = 'replace-me';

const DEPLOY_COMMON: Record<string, string> = {
  NODE_ENV: 'production',
  // Compose overrides ROLE per service (web / worker); this line only has to exist and be valid.
  ROLE: 'web',
  PORT: '3000',
  LOG_LEVEL: 'info',
  // Caddy (same host, the only published ports) overwrites X-Forwarded-For — see README §TRUST_PROXY.
  TRUST_PROXY: 'true',
  DATABASE_URL: `postgres://swenlly_app:${PLACEHOLDER}@postgres:5432/swenlly`,
  DATABASE_SYSTEM_URL: `postgres://swenlly_system:${PLACEHOLDER}@postgres:5432/swenlly`,
  // Deliberately blank: the schema-owner URL is given ONLY to the one-shot `migrate` container
  // (docker-compose.yml builds it from the compose file's DB_OWNER_PASSWORD). The web and worker
  // containers must not be able to alter schema or RLS.
  DATABASE_OWNER_URL: '',
  DATABASE_SECRETS_URL: `postgres://swenlly_secrets:${PLACEHOLDER}@postgres:5432/swenlly`,
  // FT-2 Phase 4: the assistant ships OFF. Its login exists (db/roles/roles.sql) but holds no password until an operator
  // turns the assistant on; PROVIDER_LLM stays `fake` and ASSISTANT_ENABLED=false (a live deployment may not enable the fake).
  DATABASE_ASSISTANT_URL: `postgres://swenlly_assistant:${PLACEHOLDER}@postgres:5432/swenlly`,
  ASSISTANT_ENABLED: 'false',
  PROVIDER_INBOUND: 'mailgun',
  PROVIDER_OUTBOUND: 'brevo',
  PROVIDER_PRIVATE_SHARE: 'gdrive',
  PROVIDER_PUBLIC_LINK: 'zoho',
  PROVIDER_BLOB: 's3',
  PROVIDER_SCENARIO: '',
  MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
  INBOUND_AUTHRESULTS_VERIFIED: 'false',
  GOOGLE_CONNECT_ENABLED: 'false',
  // FT-2: first contact to imported addresses stays OFF in production until counsel answers (O15).
  // Pinned explicitly (not left to the NODE_ENV default) so the file says what the deployment does.
  IMPORT_COMMIT_ENABLED: 'false',
  // Operator-supplied: a real key set, `{"k1":"<base64 of 32 random bytes>"}`; config.ts refuses the
  // published development key on a live deployment.
  CONTACT_HMAC_KEYS: PLACEHOLDER,
  CONTACT_HMAC_CURRENT_KEY_ID: 'k1',
  // Billing stays off until the upay adapter ships: config.ts refuses to boot a live deployment with
  // BILLING_ENABLED=true and PAYMENT_PROVIDER=fake (docs/06-prd-subscription-billing.md §7.1).
  BILLING_ENABLED: 'false',
  PAYMENT_PROVIDER: 'fake',
  // config.ts refuses to boot a live deployment with neither an alert e-mail nor an alert webhook
  // (S-3): an anomaly on a live provider must page someone. Operator-supplied, never generated.
  OPERATOR_ALERT_EMAIL: PLACEHOLDER,
  SESSION_SECRET: PLACEHOLDER,
  INBOUND_WEBHOOK_PATH_SECRET: PLACEHOLDER,
  DELIVERY_WEBHOOK_PATH_SECRET: PLACEHOLDER,
  TOKEN_KEK: PLACEHOLDER,
  // Hetzner Object Storage (S3-compatible). ASSUMED endpoint shape: https://<location>.your-objectstorage.com
  // with the location code (fsn1 | nbg1 | hel1) as the SigV4 region, path-style addressing.
  // Verified on first boot by scripts/deploy/blob-probe.ts, not here.
  BLOB_S3_ENDPOINT: 'https://fsn1.your-objectstorage.com',
  BLOB_S3_REGION: 'fsn1',
  BLOB_S3_FORCE_PATH_STYLE: 'true',
  BLOB_S3_ACCESS_KEY_ID: PLACEHOLDER,
  BLOB_S3_SECRET_ACCESS_KEY: PLACEHOLDER,
};

const DEPLOY_PER_ENV: Record<DeployEnvName, Record<string, string>> = {
  staging: {
    APP_BASE_URL: 'https://staging.swenlly.com',
    PLATFORM_MAIL_DOMAIN: 'mg-staging.swenlly.com',
    BLOB_S3_BUCKET: 'swenlly-staging-blobs',
  },
  production: {
    APP_BASE_URL: 'https://app.swenlly.com',
    PLATFORM_MAIL_DOMAIN: 'mg.swenlly.com',
    BLOB_S3_BUCKET: 'swenlly-prod-blobs',
  },
};

/** Extra one-line operator notes printed under a key's own comment in the deploy files. */
const DEPLOY_NOTES: Record<string, string> = {
  NODE_ENV: 'Staging is a production-mode deployment (every fail-fast interlock on) with different providers/domains.',
  ROLE: 'Overridden per service by docker-compose.yml (web | worker). Do not change here.',
  TRUST_PROXY: 'true is correct ONLY because web publishes no port and Caddy is the sole ingress (README, "TRUST_PROXY").',
  DATABASE_URL: 'Host `postgres` is the compose service. The password here is read by first-boot.sh to set the role password: change both by re-running it.',
  DATABASE_OWNER_URL: 'Leave blank. Only the one-shot migrate container receives the owner URL (see docker-compose.yml).',
  OPERATOR_ALERT_EMAIL: 'config.ts refuses to boot with any live provider unless this OR OPERATOR_ALERT_WEBHOOK_URL is set (S-3): a monitored inbox that pages you, not a mailbox nobody reads.',
  MAILGUN_BASE_URL: 'US region by default. For an EU-region Mailgun account set https://api.eu.mailgun.net/v3 (the only other value accepted).',
  MAILGUN_INBOUND_AUTHSERV_ID: 'Must be explicit in production (RT-01). The Mailgun value is UNVERIFIED until the runbook §2 capture confirms it.',
  INBOUND_AUTHRESULTS_VERIFIED: 'Keep false until docs/30-runbook.md §2 step 4 (a-f, including the forged-header experiment) is done and filed. Every inbound quarantines while false: that is correct.',
  BILLING_ENABLED: 'Keep false until a real PAYMENT_PROVIDER adapter exists (upay, §7.1); true with fake refuses to boot.',
  GOOGLE_CONNECT_ENABLED: 'Keep false until docs/30-runbook.md §2a G1-G6 is cleared; then also set TOKEN_KEK/DATABASE_SECRETS_URL (already generated).',
  TOKEN_KEK: 'Generated by gen-secrets.sh (base64, 32 bytes). Losing it makes stored customer Drive tokens unreadable: it is in the backup passphrase class of secret, store it off-host.',
  BLOB_S3_ENDPOINT: 'Hetzner Object Storage, pick the location that matches the bucket: fsn1 | nbg1 | hel1.',
  BLOB_S3_REGION: 'Hetzner uses the location code as the region string.',
  BLOB_S3_FORCE_PATH_STYLE: 'ASSUMPTION: path-style works on Hetzner Object Storage; virtual-hosted needs wildcard DNS for the bucket. scripts/deploy/blob-probe.ts checks this on first boot.',
  BLOB_S3_BUCKET: 'Globally unique within the location: rename if taken. Keep this bucket SEPARATE from the backup bucket.',
};

/** Compose-level variables (docker compose interpolation + the backup/postgres containers). NOT
 *  read by config.ts, and kept out of the app file so no app container receives them. */
type ComposeEntry = { key: string; comment: string; section?: string; value: (env: DeployEnvName) => string };
const COMPOSE_ENTRIES: ComposeEntry[] = [
  { key: 'APP_HOST', section: 'edge (Caddy)', comment: 'public hostname Caddy serves and gets a Let\'s Encrypt certificate for; must equal the host of APP_BASE_URL in the app env file',
    value: (e) => (e === 'staging' ? 'staging.swenlly.com' : 'app.swenlly.com') },
  { key: 'ACME_EMAIL', comment: 'Let\'s Encrypt account/expiry-notice address', value: () => 'ops@example.com' },
  { key: 'IMAGE', section: 'image', comment: 'the image the CI `publish-image` job pushes on a v* tag (ghcr.io/<github-owner>/swenlly, lowercase)', value: () => 'ghcr.io/tamar-il/swenlly' },
  { key: 'IMAGE_TAG', comment: 'the release tag to run; scripts/deploy/release.sh sets this and records the previous one for rollback', value: () => 'v0.0.0' },
  { key: 'DB_NAME', section: 'postgres (container on this host)', comment: 'database name; must match the database in the three role URLs in the app env file', value: () => 'swenlly' },
  { key: 'POSTGRES_PASSWORD', comment: 'cluster superuser password; used by first-boot/backup/restore only, never by an app container', value: () => PLACEHOLDER },
  { key: 'DB_OWNER_PASSWORD', comment: 'swenlly_owner password; only the one-shot migrate container receives it (as DATABASE_OWNER_URL)', value: () => PLACEHOLDER },
  { key: 'PG_MAX_CONNECTIONS', comment: 'web and worker each open up to 20 app + 10 system + 5 secrets pooled connections (db/pool.ts) = 70 worst case, plus migrate/backup/CLI headroom', value: () => '120' },
  { key: 'PG_SHARED_BUFFERS', comment: '~25% of the postgres container memory limit in the overlay', value: (e) => (e === 'staging' ? '384MB' : '1GB') },
  { key: 'PG_EFFECTIVE_CACHE_SIZE', comment: '~65% of the postgres container memory limit', value: (e) => (e === 'staging' ? '1GB' : '3GB') },
  { key: 'BACKUP_S3_ENDPOINT', section: 'backups (Hetzner Object Storage, a DIFFERENT bucket from BLOB_S3_BUCKET)', comment: 'S3 endpoint for the backup bucket', value: () => 'https://fsn1.your-objectstorage.com' },
  { key: 'BACKUP_S3_REGION', comment: 'location code of the backup bucket', value: () => 'fsn1' },
  { key: 'BACKUP_S3_BUCKET', comment: 'backup bucket (never public)', value: (e) => (e === 'staging' ? 'swenlly-staging-backups' : 'swenlly-prod-backups') },
  { key: 'BACKUP_S3_PREFIX', comment: 'key prefix inside the bucket', value: (e) => `${e}/postgres` },
  { key: 'BACKUP_S3_ACCESS_KEY_ID', comment: 'Object Storage access key (Hetzner keys are project-wide, not bucket-scoped: use a separate Hetzner project for production if that matters to you)', value: () => PLACEHOLDER },
  { key: 'BACKUP_S3_SECRET_ACCESS_KEY', comment: 'Object Storage secret key', value: () => PLACEHOLDER },
  { key: 'BACKUP_RETENTION_COUNT', comment: 'how many daily dumps to keep; older ones are deleted after each successful upload', value: () => '14' },
  { key: 'BACKUP_HOUR_UTC', comment: 'hour (UTC, 0-23) the nightly dump runs; 01 UTC is the small hours in Israel', value: () => '1' },
  { key: 'BACKUP_PASSPHRASE', comment: 'dumps hold consent records and subscriber addresses: they are encrypted client-side (openssl AES-256, pbkdf2) with this before upload. LOSE IT AND THE BACKUPS ARE UNREADABLE: keep a copy off this host', value: () => PLACEHOLDER },
];

function renderLines(header: string[], lines: string[]): string { return [...header, ...lines, ''].join('\n'); }

/** The APP env file: every key config.ts reads, nothing else. */
function renderDeployApp(env: DeployEnvName): string {
  const overrides = { ...DEPLOY_COMMON, ...DEPLOY_PER_ENV[env] };
  const unknown = Object.keys(overrides).filter((k) => !schemaKeys.includes(k));
  if (unknown.length > 0) throw new Error(`scripts/env-example.ts: deploy override(s) for key(s) not in envSchema: ${unknown.join(', ')}`);
  const notesUnknown = Object.keys(DEPLOY_NOTES).filter((k) => !schemaKeys.includes(k));
  if (notesUnknown.length > 0) throw new Error(`scripts/env-example.ts: DEPLOY_NOTES for key(s) not in envSchema: ${notesUnknown.join(', ')}`);

  const out: string[] = [];
  let lastSection: string | undefined;
  for (const entry of ENTRIES) {
    if (entry.section && entry.section !== lastSection) {
      const dashes = '-'.repeat(Math.max(3, 91 - entry.section.length));
      out.push(`# --- ${entry.section} ${dashes}`.trimEnd());
      lastSection = entry.section;
    }
    // A deploy file never inherits a dev-only default for a secret or a provider credential: a
    // key that is a placeholder in .env.example stays a placeholder, a dev default is overridden.
    const value = overrides[entry.key] ?? entry.placeholder ?? schemaDefault(entry.key);
    out.push(`# ${entry.comment}`);
    const note = DEPLOY_NOTES[entry.key];
    if (note) out.push(`# DEPLOY: ${note}`);
    out.push(`${entry.key}=${value}`);
  }
  return renderLines([
    `# deploy/hetzner/env/${env}.env.example — APP configuration for the ${env} environment.`,
    '# GENERATED by scripts/env-example.ts from apps/api/src/config.ts — do not hand-edit; run',
    '# `npx tsx scripts/env-example.ts`. Copy to deploy/hetzner/env/' + env + '.env, run',
    '# `scripts/deploy/gen-secrets.sh ' + env + '` to fill the generated secrets, then replace every',
    '# remaining `replace-me` with a real provider credential. The real file is git-ignored.',
    '# Handed to the web and worker containers ONLY. Host/image/Postgres-superuser/backup values',
    '# live in ' + env + '.compose.env (a different file, on purpose).',
    '',
  ], out);
}

/** The COMPOSE env file: values compose interpolates and the postgres/backup/caddy containers need. */
function renderDeployCompose(env: DeployEnvName): string {
  const out: string[] = [];
  let lastSection: string | undefined;
  for (const entry of COMPOSE_ENTRIES) {
    if (entry.section && entry.section !== lastSection) {
      const dashes = '-'.repeat(Math.max(3, 91 - entry.section.length));
      out.push(`# --- ${entry.section} ${dashes}`.trimEnd());
      lastSection = entry.section;
    }
    out.push(`# ${entry.comment}`);
    out.push(`${entry.key}=${entry.value(env)}`);
  }
  return renderLines([
    `# deploy/hetzner/env/${env}.compose.env.example — COMPOSE-level configuration for ${env}.`,
    '# GENERATED by scripts/env-example.ts — do not hand-edit. NOT read by config.ts and NOT passed',
    '# to the web/worker containers (see the note in scripts/env-example.ts). Copy to',
    '# deploy/hetzner/env/' + env + '.compose.env (git-ignored) and run scripts/deploy/gen-secrets.sh.',
    '',
  ], out);
}

export const deployFileNames = (env: DeployEnvName) => ({
  app: join(repoRoot, 'deploy', 'hetzner', 'env', `${env}.env.example`),
  compose: join(repoRoot, 'deploy', 'hetzner', 'env', `${env}.compose.env.example`),
});

export { renderDeployApp, renderDeployCompose, COMPOSE_ENTRIES };

// Only write when this file is the process entry point — importing it for `render`/`ENTRIES`
// (the drift test does exactly that) must never have the side effect of rewriting the file.
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  writeFileSync(outFile, render(), 'utf8');
  process.stdout.write(`wrote ${outFile}\n`);
  mkdirSync(join(repoRoot, 'deploy', 'hetzner', 'env'), { recursive: true });
  for (const env of DEPLOY_ENVS) {
    const f = deployFileNames(env);
    writeFileSync(f.app, renderDeployApp(env), 'utf8');
    writeFileSync(f.compose, renderDeployCompose(env), 'utf8');
    process.stdout.write(`wrote ${f.app}\nwrote ${f.compose}\n`);
  }
}

export { render, ENTRIES };
