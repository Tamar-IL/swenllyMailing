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
 *   npx tsx scripts/env-example.ts             # rewrite .env.example
 *
 * `render()` and `ENTRIES` are also exported so `apps/api/test/unit/env-example.test.ts` can
 * import this file as a pure module and compare its output against the checked-in file WITHOUT
 * triggering a write — the write below only runs when this file is executed directly, never on
 * import (guarded by the `import.meta.url` check at the bottom).
 */
import { writeFileSync } from 'node:fs';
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
  { key: 'PROVIDER_OUTBOUND', comment: 'fake | brevo' },
  { key: 'PROVIDER_PRIVATE_SHARE', comment: 'fake | gdrive' },
  { key: 'PROVIDER_PUBLIC_LINK', comment: 'fake | zoho' },
  { key: 'PROVIDER_BLOB', comment: 'memory | fs | s3 — memory loses every file on restart, never use it beyond a demo' },
  { key: 'PROVIDER_SCENARIO', comment: 'test/dev only; rejected outright in production. e.g. "dmarcFail,shareCap:3"' },

  { key: 'MAILGUN_WEBHOOK_SIGNING_KEY', section: 'Mailgun (inbound)', comment: 'verifies every inbound webhook POST — empty + live Mailgun verifies nothing and accepts everything', placeholder: 'replace-me' },
  { key: 'MAILGUN_API_KEY', comment: 'used for Mailgun Routes provisioning (ensureRoute)', placeholder: 'replace-me' },
  { key: 'MAILGUN_INBOUND_AUTHSERV_ID', comment: 'the single most important var when Mailgun is live (RT-01) — must be set explicitly in production, never inherited from this default' },
  { key: 'INBOUND_AUTHRESULTS_VERIFIED', comment: 'C-1 interlock — set true ONLY after the live verification procedure in docs/30-runbook.md has been performed' },
  { key: 'INBOUND_WEBHOOK_PATH_SECRET', comment: 'the unguessable path segment of /hooks/inbound/<this> — REQUIRED: a real 32-byte random value in production, this dev default is rejected there' },
  { key: 'INBOUND_SIGNATURE_MAX_SKEW_SECONDS', comment: 'bounds the webhook replay window; above 900 is refused outright' },
  { key: 'WEBHOOK_NONCE_RETENTION_SECONDS', comment: 'RT-08 — must stay strictly greater than INBOUND_SIGNATURE_MAX_SKEW_SECONDS' },
  { key: 'INBOUND_MAX_BODY_BYTES', comment: 'hard cap on the raw inbound webhook body before any parse' },

  { key: 'BREVO_API_KEY', section: 'Brevo (outbound)', comment: 'used for every outbound send', placeholder: 'replace-me' },
  { key: 'BREVO_WEBHOOK_TOKEN', comment: 'verifies the Brevo delivery-event webhook (shared-secret comparison)', placeholder: 'replace-me' },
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
  { key: 'BROADCAST_WINDOW_START_HOUR', comment: 'Israel-local hour a new daily send window opens (UX §2.5)' },
  { key: 'BROADCAST_SEND_BATCH', comment: 'recipients one send_broadcast job run attempts before yielding the worker' },
  { key: 'BROADCAST_CANCEL_WINDOW_SECONDS', comment: 'UX §2.4 — the visible countdown before the first message leaves; a hard stop, not a hint' },
  { key: 'BROADCAST_STALE_SENDING_MINUTES', comment: 'a recipient stuck in "sending" this long is presumed crashed and may be retried once more' },
  { key: 'BROADCAST_MAX_SEND_ATTEMPTS', comment: 'attempts per recipient before the row is marked failed rather than retried forever' },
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
  { key: 'CANARY_RECIPIENT_EMAIL', comment: 'where the private-share/attachment canaries address their probe — MUST be a real monitored inbox outside development' },
  { key: 'CANARY_FETCH_PROXY_URL', comment: 'unset = fetch the public-link canary URL directly; set = represents a filtered-egress path (docs/30-runbook.md)' },
  { key: 'CANARY_THROUGHPUT_FLOOR_KBPS', comment: 'research/06 §7.2\'s filtered-lane floor; a fetch slower than this fails the canary' },
  { key: 'CANARY_FETCH_ALLOWED_HOSTS', comment: 'RT3-10 SSRF hardening — comma-separated host allowlist for the canary\'s outbound fetch; default the Zoho/Drive public hosts' },

  { key: 'OPERATOR_ALERT_EMAIL', section: 'operator alerting (S-3, docs/review/25-critic.md)', comment: 'optional — plain-text alert destination; unset means anomalies are audit rows only' },
  { key: 'OPERATOR_ALERT_WEBHOOK_URL', comment: 'optional — thin, HMAC-signed JSON POST; requires OPERATOR_ALERT_WEBHOOK_SECRET' },
  { key: 'OPERATOR_ALERT_WEBHOOK_SECRET', comment: 'required when OPERATOR_ALERT_WEBHOOK_URL is set — signs the webhook body' },
  { key: 'ALERT_QUARANTINE_RATE_THRESHOLD', comment: 'quarantine decisions in one tenant-hour before an operator alert fires' },
  { key: 'ALERT_PREAUTH_VOLUME_THRESHOLD', comment: 'coordination seam (RT3-04/S-3 gap 1) — stage ①.5 pre-auth counter threshold for inbound.preauth_volume_high; not yet raised from anywhere' },
  { key: 'ALERT_WINDOW_SECONDS', comment: 'dedupe window — one alert per (class, tenant, window)' },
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

// Only write when this file is the process entry point — importing it for `render`/`ENTRIES`
// (the drift test does exactly that) must never have the side effect of rewriting the file.
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  writeFileSync(outFile, render(), 'utf8');
  process.stdout.write(`wrote ${outFile}\n`);
}

export { render, ENTRIES };
