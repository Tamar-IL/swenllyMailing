/**
 * apps/api/src/config.ts — the ONLY reader of `process.env` in the codebase (architecture §7.2).
 *
 * One Zod schema, validated at boot; the process refuses to start on a violation. Three rules
 * beyond plain shape validation, each of which exists because getting it wrong is silent:
 *
 *   1. If a provider is set to a LIVE mode, its credentials must be present and non-empty.
 *      A live Mailgun with an empty signing key would verify nothing and accept everything.
 *   2. `NODE_ENV=test` REJECTS every live provider. A test run must pass with no network at all;
 *      a test that can reach a provider is a test that can charge money and send real mail.
 *   3. `NODE_ENV=production` rejects `PROVIDER_SCENARIO` outright — scenario injection is a
 *      test affordance and would be a remote-controlled failure injector in production.
 *
 * Config is read once into a frozen object and injected. Nothing below this file reads env.
 */
import { z } from 'zod';
import { ConfigError } from './lib/errors.ts';
import { SES_REGIONS, parseSnsTopicArn } from './lib/aws.ts';
import {
  EFFORT_VALUES, MODEL_EFFORTS, OPENAI_HOSTS, SDK_REFUSED_ENV, dearestPrice, parseModelRoutes, parsePriceTable, pessimisticSetupCostMicros,
  type ModelRoutes, type PriceTable,
} from './lib/assistantConfig.ts';

const bool = (dflt: boolean) =>
  z.union([z.boolean(), z.string()]).default(dflt).transform((v, ctx) => {
    if (typeof v === 'boolean') return v;
    const s = v.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(s)) return true;
    if (['0', 'false', 'no', 'off'].includes(s)) return false;
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `expected a boolean, got ${JSON.stringify(v)}` });
    return z.NEVER;
  });

const int = (dflt: number, min = 1) =>
  z.union([z.number(), z.string()]).default(dflt).transform((v, ctx) => {
    const n = typeof v === 'number' ? v : Number(v.trim());
    if (!Number.isInteger(n) || n < min) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `expected an integer >= ${min}, got ${JSON.stringify(v)}` });
      return z.NEVER;
    }
    return n;
  });

/** A decimal percentage (`0.3`), which `int` cannot carry (the import objection threshold). */
const pct = (dflt: number) =>
  z.union([z.number(), z.string()]).default(dflt).transform((v, ctx) => {
    const n = typeof v === 'number' ? v : Number(v.trim());
    if (!Number.isFinite(n) || n <= 0 || n > 100) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `expected a percentage in (0, 100], got ${JSON.stringify(v)}` });
      return z.NEVER;
    }
    return n;
  });

/** Optional boolean: blank/absent stays `undefined` so the caller can apply an env-dependent default. */
const optionalBool = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.union([z.boolean(), z.string()]).optional().transform((v, ctx) => {
    if (v === undefined || typeof v === 'boolean') return v;
    const s = v.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(s)) return true;
    if (['0', 'false', 'no', 'off'].includes(s)) return false;
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `expected a boolean, got ${JSON.stringify(v)}` });
    return z.NEVER;
  }),
);

const nonEmpty = z.string().trim().min(1);

/**
 * FT-2 Phase 1a: the development/test default HMAC key set (`lib/contactHmac.ts`). Never a secret,
 * and REFUSED on a live deployment (`crossFieldChecks`): a tombstone keyed by a published key proves
 * nothing, and re-invite suppression must not silently rest on it.
 */
export const DEV_CONTACT_HMAC_KEYS = '{"dev1":"ZGV2ZWxvcG1lbnQtY29udGFjdC1obWFjLWtleS0wMDE="}';

const CANARY_DEFAULT_RECIPIENT = 'canary@swenlly.invalid';

/** `KEY=` in an env file is the empty string; for an optional variable that means ABSENT. */
const blankAsUndefined = <T extends z.ZodTypeAny>(inner: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), inner);

/**
 * An optional URL-shaped variable. A blank value (`KEY=` in an env file, which the process
 * environment delivers as the empty string) is ABSENT, not an invalid URL: an example file that
 * does not boot verbatim is a false promise (docs/lessons.md). Anything non-blank must still be a
 * well-formed URL, and the liveness interlocks below still refuse a non-empty override.
 */
const optionalUrl = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().url().optional(),
);

/** The only Mailgun API origins we will send the account API key to (US and EU regions). */
export const MAILGUN_US_BASE_URL = 'https://api.mailgun.net/v3';
export const MAILGUN_API_HOSTS: readonly string[] = ['api.mailgun.net', 'api.eu.mailgun.net'];

/**
 * `MAILGUN_BASE_URL`: blank reads as the US default. Host-allowlisted, https only, path exactly
 * `/v3`, no credentials/port/query/fragment: the routes client sends `Authorization: Basic
 * api:<MAILGUN_API_KEY>` to this origin, so an arbitrary host here would be a credential
 * exfiltration / SSRF knob (the same class as AppSec H-1). Refused at config time.
 */
const mailgunBaseUrl = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().default(MAILGUN_US_BASE_URL),
).transform((v, ctx) => {
  let u: URL;
  try { u = new URL(v); } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'MAILGUN_BASE_URL must be a valid URL' });
    return z.NEVER;
  }
  const path = u.pathname.replace(/\/+$/, '');
  if (u.protocol !== 'https:' || !MAILGUN_API_HOSTS.includes(u.hostname) || u.port !== ''
    || u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '' || path !== '/v3') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `MAILGUN_BASE_URL must be https://${MAILGUN_API_HOSTS.join('/v3 or https://')}/v3 `
        + '(an arbitrary host would receive the Mailgun API key)',
    });
    return z.NEVER;
  }
  return `https://${u.hostname}/v3`;
});

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  ROLE: z.enum(['web', 'worker', 'both']).default('both'),
  // 0 is legal and means "an ephemeral port the OS picks" — what a test harness binds.
  PORT: int(3000, 0),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  APP_BASE_URL: z.string().url().default('http://localhost:3000'),
  PLATFORM_MAIL_DOMAIN: nonEmpty.default('mg.swenlly.com'),

  /**
   * AppSec M-2. Fastify's `trustProxy` makes it read `X-Forwarded-For`/`X-Forwarded-Proto` as the
   * client's real address instead of the socket's peer address. That is ONLY correct when every
   * hop between the internet and this process is a proxy WE control that OVERWRITES the header
   * rather than appending-and-forwarding whatever the client sent — otherwise a client can set
   * `X-Forwarded-For` itself and mint a fresh bucket on every request against `http/ipGate.ts`'s
   * per-IP throttle (the per-account/per-code counters, which are DB-resident, are unaffected
   * either way — see the deployment note at the top of `ipGate.ts`).
   *
   * DEFAULT OFF. The previous code hard-coded `trustProxy: true` unconditionally, which is only
   * safe behind a specific, verified deploy topology — baking that in as if it were always true
   * is exactly the assumption this flag now makes explicit and opt-in. Set `TRUST_PROXY=true`
   * ONLY once the process sits behind an LB/CDN that is known to overwrite the header (most
   * managed load balancers do; verify before flipping this in production).
   */
  TRUST_PROXY: bool(false),

  DATABASE_URL: nonEmpty,
  DATABASE_SYSTEM_URL: nonEmpty,
  DATABASE_OWNER_URL: z.string().trim().optional(),
  /** architecture §2.3: the fourth role, the token vault only. Required whenever
   *  GOOGLE_CONNECT_ENABLED=true (cross-field check below); optional otherwise so a deployment
   *  that never turns the tier on need not provision a fourth connection string at all. */
  DATABASE_SECRETS_URL: z.string().trim().optional(),

  PROVIDER_INBOUND: z.enum(['fake', 'mailgun']).default('fake'),
  PROVIDER_OUTBOUND: z.enum(['fake', 'brevo', 'ses']).default('fake'),
  PROVIDER_PRIVATE_SHARE: z.enum(['fake', 'gdrive']).default('fake'),
  PROVIDER_PUBLIC_LINK: z.enum(['fake', 'zoho']).default('fake'),
  PROVIDER_BLOB: z.enum(['memory', 'fs', 's3']).default('memory'),
  /** e.g. "dmarcFail,shareCap:3". Test/dev only — see rule 3 above. */
  PROVIDER_SCENARIO: z.string().trim().optional(),

  MAILGUN_WEBHOOK_SIGNING_KEY: z.string().optional(),
  MAILGUN_API_KEY: z.string().optional(),
  /** Mailgun API region: US default, EU is `https://api.eu.mailgun.net/v3`. Allowlisted (see above). */
  MAILGUN_BASE_URL: mailgunBaseUrl,
  MAILGUN_INBOUND_AUTHSERV_ID: nonEmpty.default('mx.mailgun.org'),
  /**
   * C-1 (critic, `docs/review/25-critic.md`), the RT-01 interlock. `readAuthResults`'s only
   * `pass`-granting path — the provider's structured `authentication-results` FIELD, with its own
   * embedded authserv-id matching ours — is, by construction, indistinguishable byte-for-byte from
   * a sender who writes the exact same (public, documented) authserv-id into their own message
   * (RT-01, `docs/review/22-red-team.md`). Whether Mailgun stamps/strips/ranks a sender-forged
   * `Authentication-Results` claiming its own id is a fact ONLY a captured LIVE payload can settle
   * (architecture §10.1) — so this flag, not a code guess, is what the safety story rests on.
   *
   * Set to `true` ONLY after the live verification procedure in `docs/30-runbook.md` has been
   * performed and its evidence filed. Default `false`: while false, `evaluateAuthGate` (§6.2)
   * refuses EVERY message regardless of its DMARC verdict — CLAUDE.md §3's "an unverified
   * assumption a security control rests on is a blocker, not a note" made literal as a fail-closed
   * interlock, not a doc caveat.
   */
  INBOUND_AUTHRESULTS_VERIFIED: bool(false),
  /**
   * The 32-byte random path segment of §6.1 step 7 (`/hooks/inbound/<random>`). Not in the
   * §7.2 table, which lists no name for it; added here because the control is specified and
   * needs a home. Required whenever the inbound provider is live.
   */
  INBOUND_WEBHOOK_PATH_SECRET: z.string().trim().default('dev-inbound-hook'),
  /** §6.1 step 4. Bounds the replay window; the nonce store makes each triple single-use. */
  INBOUND_SIGNATURE_MAX_SKEW_SECONDS: int(300),
  /** RT-08: the nonce's own life, on the SAME clock `seen_at` is written from for the scheduled
   *  sweep (`jobs/handlers/purge.ts`). Deliberately NOT an exact multiple of the skew window —
   *  see the cross-field check below — default 1500s = 5x the default 300s skew. */
  WEBHOOK_NONCE_RETENTION_SECONDS: int(1500),
  /** §6.1 step 1. Over-cap => 413, no parse, no job. */
  INBOUND_MAX_BODY_BYTES: int(30_000_000),

  BREVO_API_KEY: z.string().optional(),
  BREVO_WEBHOOK_TOKEN: z.string().optional(),
  // ---- Amazon SES (outbound; FD-3, R20-1..R20-7, docs/design/19-advisor-ses.md) ------------------
  /** Required when PROVIDER_OUTBOUND=ses. Allowlisted to real SES regions: the region fixes the
   *  DKIM records, the production-access grant and the quota, and the SNS host we trust. */
  SES_REGION: blankAsUndefined(z.string().trim().refine((v) => SES_REGIONS.includes(v), {
    message: `must be one of ${SES_REGIONS.join(', ')}`,
  }).optional()),
  /** The configuration set every send names. Checked at boot (R20-3): OPEN/CLICK or tracking => refuse. */
  SES_CONFIGURATION_SET: blankAsUndefined(z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'a configuration set name').optional()),
  /** The ONE topic whose messages we accept (pinned); must be an ARN in SES_REGION (cross-field check). */
  SES_SNS_TOPIC_ARN: blankAsUndefined(z.string().trim().optional()),
  /** SES's per-second send rate for this account (sandbox 1, production default 14): the minimum spacing between sends. */
  SES_MAX_SEND_RATE: blankAsUndefined(z.union([z.number(), z.string()]).optional()).transform((v, ctx) => {
    if (v === undefined) return undefined;
    const n = typeof v === 'number' ? v : Number(v.trim());
    if (!Number.isInteger(n) || n < 1 || n > 1000) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `expected an integer in 1..1000, got ${JSON.stringify(v)}` });
      return z.NEVER;
    }
    return n;
  }),
  /** SES's daily ceiling for the F6 pacer. Default 200 is the SANDBOX figure: safe until production access is granted. */
  SES_DAILY_QUOTA: int(200),
  /** Least-privilege IAM keys (ses:SendEmail on the identity + ses:GetConfigurationSet*). Read HERE and passed
   *  to the SDK explicitly, so the SDK's credential chain is never consulted. The ENDPOINT is pinned too (`lib/aws.ts#sesEndpoint`, R21-3): the SDK would otherwise read `AWS_ENDPOINT_URL*` itself. */
  AWS_ACCESS_KEY_ID: blankAsUndefined(z.string().trim().optional()),
  AWS_SECRET_ACCESS_KEY: blankAsUndefined(z.string().trim().optional()),
  /** The unguessable path segment of the delivery-event webhook, mirroring the inbound one. */
  DELIVERY_WEBHOOK_PATH_SECRET: z.string().trim().default('dev-delivery-hook'),

  GOOGLE_OAUTH_CLIENT_ID: z.string().optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().optional(),
  GOOGLE_OAUTH_REFRESH_TOKEN: z.string().optional(),
  GOOGLE_DRIVE_ROOT_FOLDER_ID: z.string().optional(),

  // ---- Customer-connected Google Drive (Round 13 FD-1; docs/design/17-…md, 13-…md R13-5) -------
  /** The connect/callback/disconnect/status routes 404 and the flag itself gates every piece of
   *  this tier (security review #11) while false — the default, so no customer can reach a
   *  Google consent screen the go-live checklist (G1-G6, docs/30-runbook.md §2) has not cleared. */
  GOOGLE_CONNECT_ENABLED: bool(false),
  /** §2.2: base64, must decode to exactly 32 bytes. Required whenever the tier is on (cross-field
   *  check below) — the local KMS adapter's AES-256-GCM key-encryption key. */
  TOKEN_KEK: z.string().optional(),
  /** §2.2: 'local' is a legitimate single-host MVP choice (a boot warning fires in production,
   *  productionWarnings below); 'awskms' is the documented, not-yet-built seam (§2.2's "later"). */
  PROVIDER_KMS: z.enum(['local', 'awskms']).default('local'),
  /** §1.3: how long an authorize-URL `state` may be redeemed before the callback refuses it. */
  OAUTH_STATE_TTL_SECONDS: int(600, 1),
  /** §1.5: derives the PKCE code_verifier as HMAC(secret, 'pkce:v1:'+state). Falls back to
   *  SESSION_SECRET — no second secret to provision for a deployment that does not want one. */
  OAUTH_PKCE_SECRET: z.string().optional(),
  /**
   * R16-1 / RT7-01: free space a customer Drive must report (`about.get` `storageQuota`: `limit -
   * usage`) before the daily check clears a `storage_quota_exceeded` degradation. 50 MB: roughly
   * one maximum-size attachment of slack, so a Drive that is "full minus a few bytes" does not flip
   * back to active and fail on the very next upload. An unlimited quota (no `limit`) always clears.
   */
  DRIVE_QUOTA_HEADROOM_BYTES: int(52_428_800, 0),
  /**
   * Test/dev-only endpoint overrides so the real OAuth client and the real gdrive adapter can be
   * pointed at `test/helpers/fakeGoogleServer.ts` end to end. Same rule, same reason, as
   * `PROVIDER_SCENARIO` (§7.2 rule 3 / architecture §6.1's SSRF control, security review #9): the
   * config schema below refuses to boot a production process with ANY of these five set.
   */
  GOOGLE_OAUTH_AUTHORIZE_URL: optionalUrl,
  GOOGLE_OAUTH_TOKEN_URL: optionalUrl,
  GOOGLE_OAUTH_REVOKE_URL: optionalUrl,
  GDRIVE_BASE_URL: optionalUrl,
  GDRIVE_UPLOAD_URL: optionalUrl,

  ZOHO_CLIENT_ID: z.string().optional(),
  ZOHO_CLIENT_SECRET: z.string().optional(),
  ZOHO_REFRESH_TOKEN: z.string().optional(),
  ZOHO_TEAM_FOLDER_ID: z.string().optional(),

  SESSION_SECRET: z.string().min(16).default('development-session-secret-not-for-production'),

  LANE_PUBLIC_LINK_ENABLED: bool(true),
  LANE_PRIVATE_SHARE_ENABLED: bool(true),
  LANE_ATTACHMENT_ENABLED: bool(true),

  ATTACHMENT_MAX_BYTES: int(15_000_000),      // A6: config, never a constant. NOT 20 MB.
  SHARE_SOFT_THRESHOLD: int(500),             // headroom, never a ceiling (§4.2)
  SHARE_PACE_PER_MINUTE: int(30),
  PENDING_SUBSCRIBER_TTL_DAYS: int(7),        // AC-S5
  // ---- Broadcast pacing and lint (F6, AC-B4). Not in the §7.2 table; every value below is a
  // number the design names in prose and that a build has to put somewhere. ----
  /** Fallback daily marketing cap when `tenants.daily_send_budget` is NULL (F6). */
  BROADCAST_DAILY_CAP: int(300),
  /** Part of the daily limit kept for confirmations, welcomes and notices, so a mailing cannot starve sign-ups. */
  BROADCAST_TRANSACTIONAL_RESERVE_PERCENT: int(5, 0),
  /** How often the worker looks for a mailing that says "sending" and has no job. 0 = never. */
  RESCUE_CHECK_INTERVAL_MS: int(300_000, 0),
  /** Israel-local hour at which a new daily send window opens (UX §2.5 'ימשיך מחר ב-08:00'). */
  BROADCAST_WINDOW_START_HOUR: int(8, 0),
  /** Recipients one `send_broadcast` job run will attempt before yielding the worker. */
  BROADCAST_SEND_BATCH: int(50),
  /** UX §2.4: the visible countdown before the first message leaves. A hard stop, not a hint. */
  BROADCAST_CANCEL_WINDOW_SECONDS: int(60, 0),
  /** A recipient stuck in `sending` this long is presumed crashed and may be retried once more. */
  BROADCAST_STALE_SENDING_MINUTES: int(15),
  /** Attempts per recipient before the row is marked failed rather than retried forever. */
  BROADCAST_MAX_SEND_ATTEMPTS: int(3),
  /** Broadcasts wait out Shabbat and the festivals, Jerusalem time (`lib/restTimes.ts`). Replies to a person's own mail do not. */
  BROADCAST_REST_PAUSE: bool(true),
  /** How often the worker looks for people due an automation step. `0` = never. */
  AUTOMATION_CHECK_INTERVAL_MS: int(60_000, 0),
  /** L-03: domains a broadcast may link to without a warning, comma-separated. */
  BROADCAST_LINK_ALLOWLIST: z.string().trim().default(''),
  /** AC-B5: how long a hard bounce suppresses an address. NOT permanent — see A7. */
  BOUNCE_SUPPRESSION_DAYS: int(365),
  RAW_INBOUND_TTL_DAYS: int(14),              // A4 short clock
  CONSENT_EVIDENCE_RETENTION_YEARS: int(7),   // F4 long clock

  BLOB_FS_ROOT: z.string().trim().default('.tmp/blobs'),

  // ---- S3-class blob store (S-2, critic; `docs/design/16-deploy.md` §2) — the production
  // choice. Any S3-compatible endpoint, not just AWS: `BLOB_S3_ENDPOINT` is a full origin. ----
  BLOB_S3_ENDPOINT: z.string().trim().optional(),
  BLOB_S3_REGION: z.string().trim().optional(),
  BLOB_S3_BUCKET: z.string().trim().optional(),
  BLOB_S3_ACCESS_KEY_ID: z.string().optional(),
  BLOB_S3_SECRET_ACCESS_KEY: z.string().optional(),
  /** Path-style (`<host>/<bucket>`) vs virtual-hosted (`<bucket>.<host>`, AWS's modern default).
   *  Most self-hosted S3-compatible stores (MinIO, and this build's own fake S3 server) need
   *  path-style; real AWS S3 works with either but prefers virtual-hosted for new buckets. */
  BLOB_S3_FORCE_PATH_STYLE: bool(false),

  // ---- Rate gate (architecture §6.3). Not enumerated in the §7.2 table; the scopes are named
  // there and each needs a limit, so they are config with the doc's own scope names. ----
  RATE_WINDOW_SECONDS: int(60),
  RATE_LIMIT_SENDER: int(20),
  RATE_LIMIT_TENANT: int(600),
  RATE_LIMIT_FILE: int(120),
  RATE_LIMIT_SENDER_TENANT: int(10),
  RATE_LIMIT_PLATFORM: int(5_000),
  /** RT-05: separate from RATE_LIMIT_SENDER on purpose — a domain aggregates many DIFFERENT
   *  legitimate senders, so its default must be generous enough not to throttle a tenant's own
   *  varied readership sharing a common webmail domain. */
  RATE_LIMIT_DOMAIN_TENANT: int(200),
  /**
   * `checkPreAuthRate`'s coarse, FIXED-HOUR counter on ALL pre-auth traffic for a (claimed
   * domain, tenant) pair — no exemption for a claimed `dmarc=pass` (cheaply forgeable, see that
   * function's doc comment). Default 200 = 10× `RATE_LIMIT_SENDER`'s default (20).
   *
   * RT3-04 (fix round 6A, `docs/review/28-red-team-pass3.md`): this is now an ALERT THRESHOLD,
   * not a drop ceiling — crossing it raises `inbound.preauth_volume_high` (paging an operator);
   * nothing at this stage is dropped any more. The variable name and default are kept unchanged
   * (a rename was the other option the finding named; this repo chose to keep the name and
   * document the meaning change here, in the one place `docs/30-runbook.md` says is the source of
   * truth for every value) — see `rateGate.ts`'s `checkPreAuthRate` and `pipeline.ts` stage ①.5
   * for the full reasoning.
   */
  RATE_PREAUTH_DOMAIN_PER_HOUR: int(200),
  /** RT-04: a per-tenant, per-window ceiling on how many `inbound_quarantine`/`audit_log` rows
   *  an unauthenticated (quarantine-path) flood may write before further hits are folded into
   *  the anomaly's `occurrences` count instead of new permanent rows. */
  QUARANTINE_AUDIT_CEILING: int(200),

  /** Worker loop: how many jobs one tick claims, and how long it idles between empty ticks. */
  WORKER_BATCH_SIZE: int(10),
  WORKER_IDLE_MS: int(250),
  /**
   * E2: the job LEASE. A `running` job whose `locked_at` is older than this is presumed to have
   * died with its process and is returned to `queued`. 15 minutes, deliberately matching
   * `BROADCAST_STALE_SENDING_MINUTES`: the two windows describe the same worst case (a worker
   * stuck on a provider that never answers), and a job lease shorter than the recipient-level
   * one would reclaim a broadcast whose own recipients are still off-limits, achieving nothing.
   * Too short costs a duplicate run of an idempotent handler; too long costs a wedged broadcast.
   */
  JOB_STALE_AFTER_MS: int(900_000, 1000),

  /**
   * C-2 (critic): the interval at which the worker's own tick (never a queued job — "a scheduler
   * that is itself a job cannot recover", `jobs/worker.ts`) enqueues the four retention purge
   * kinds. 1 hour by default: the retention windows themselves (§9, A4, E4) are measured in DAYS,
   * so an hourly cadence is far more than enough resolution and cheap even on an idle deployment.
   */
  PURGE_INTERVAL_MS: int(3_600_000, 1000),

  /**
   * Should-fix 2 (`docs/review/26-code-review-2.md`): a `ROLE=worker` container has no HTTP
   * listener at all (`app.ts`'s `listen()`), so the Dockerfile's `HEALTHCHECK` cannot use the
   * `/healthz` HTTP path there. The worker touches this file on every completed tick;
   * `scripts/docker-healthcheck.mjs` reads its mtime for `ROLE=worker` instead of making an HTTP
   * request. Irrelevant for `ROLE=web` (never written; the healthcheck script never reads it
   * there) and harmless for `ROLE=both` (written, but the healthcheck script still prefers the
   * HTTP path when a port is bound).
   */
  WORKER_LIVENESS_FILE_PATH: nonEmpty.default('/tmp/swenlly-worker-alive'),

  /**
   * D9: how often the worker's own tick checks "is any tenant due for today's owner digest"
   * (`domain/digest/schedule.ts`). 1 minute by default — unlike `PURGE_INTERVAL_MS` this is not
   * itself the scheduling window (that is per-tenant, `digest.hourLocal`), only the polling
   * granularity, so it can be short without the quarter-window re-enqueue risk migration 0100
   * fixed for the purge scheduler (see `jobs/worker.ts`'s `runDigestSchedule` comment).
   */
  /** `0` = disabled. The TEST HARNESS sets 0 by default (`test/helpers/app.ts`) for the same reason
   *  `CANARY_INTERVAL_MS` defaults off: a scheduler with real side effects (a digest mail) firing
   *  under a wall-clock-dependent condition (past the tenant's local 08:00) made ten unrelated
   *  suites flake after 08:00 Asia/Jerusalem. Production keeps the 60 s default. */
  DIGEST_CHECK_INTERVAL_MS: int(60_000, 0),

  // ---- Subscription billing (`docs/06-prd-subscription-billing.md`) --------------------------
  /**
   * The one billing switch. True (the default): the send gate enforces the account's billing
   * state and plan quota (§5.2, §5.3), uploads use the plan's storage limit, and the worker runs
   * the renewal scheduler that charges through `PAYMENT_PROVIDER`. False: none of that happens —
   * no enforcement AND no charges, so a deployment that is not ready to bill cannot half-bill.
   * A production process with this on and `PAYMENT_PROVIDER=fake` refuses to boot (below): it
   * would "charge" nobody while enforcing everything. The TEST HARNESS sets false for the
   * pre-billing suites (`test/helpers/app.ts`); the billing suites opt in.
   */
  BILLING_ENABLED: bool(true),
  /** §7.1. `upay` is the founder's chosen provider; its adapter waits on UPAY's developer docs. */
  PAYMENT_PROVIDER: z.enum(['fake', 'upay']).default('fake'),
  /** §4: VAT in basis points (1800 = 18%). Configuration, not code, so a rate change is a deploy. */
  BILLING_VAT_RATE_BP: int(1800, 0),
  /** How often the worker tick looks for accounts due a renewal/retry/state step. `0` = off. */
  BILLING_CHECK_INTERVAL_MS: int(15 * 60_000, 0),

  /**
   * E4: how long the `outbound_sends` log is kept BEFORE the consent-evidence rule is applied.
   * 400 days, not the 14 of raw inbound: this is the AC-S4 send log, and a year plus a margin is
   * the shortest window in which "prove what you sent this person" is still an answerable
   * question. The consent clock can only make a row live LONGER — see the purge function.
   */
  OUTBOUND_SENDS_TTL_DAYS: int(400),

  /**
   * Fix-round-4 follow-up (`docs/progress.md` 2026-09-08): the `jobs` table itself has no
   * retention — every completed/dead row (including the four purge kinds' own `window-*`
   * bookkeeping rows) accumulates forever. 30 days: long enough to debug "what did the worker do
   * last week" from the table itself, short enough that an idle deployment does not grow `jobs`
   * without bound. See `jobs/handlers/purgeJobs.ts` for the `window-*` safety horizon this value
   * also feeds (migration 0100's "claimed forever" index means a `window-*` row must never be
   * deleted while its window could still be recomputed).
   */
  JOBS_TTL_DAYS: int(30),

  /**
   * RT4-07 (fix round 7B, `docs/review/31-red-team-pass4.md`): `rate_counters` retention.
   * `checkPreAuthRate`'s fixed HOURLY window (`rateGate.ts`) is the longest-lived window any
   * scope in this schema uses, so 2h is comfortably past every live window's own close — never
   * purging a counter still being incremented — while still bounding the unauthenticated,
   * attacker-chosen-domain growth `purge_old_rate_counters` (migration 0009) was defined for and
   * nothing scheduled (migration 0140's own header disclosed this explicitly).
   */
  RATE_COUNTERS_TTL_HOURS: int(2),

  /**
   * AppSec L-3 (`docs/review/20-appsec.md`): "no explicit per-tenant storage quota on file
   * uploads... an authenticated-but-malicious tenant owner can upload an unbounded number of
   * files and fill the shared blob store". 2 GiB: generous for the Haredi small-business/kehilla
   * sender this product targets (PRD §1), cheap insurance against one compromised or malicious
   * account exhausting shared storage. A product decision, not a technical ceiling — raise it
   * per the founder's pricing model without a code change.
   */
  UPLOAD_QUOTA_BYTES_PER_TENANT: int(2 * 1024 ** 3),
  /** Same L-3 finding, the other axis: a flood of tiny files costs nothing in bytes but still
   *  costs a `files` row, a blob-store key and a dashboard list entry each. */
  UPLOAD_MAX_FILES_PER_TENANT: int(2_000),

  // ---- Delivery-lane canary (S-6 critic / advisor memo §5): "the delivery lane is pluggable"
  // is architectural readiness, not a fallback, until something exercises each lane end to end
  // on a schedule and says so. See `domain/delivery/canary.ts`. ----
  /** Where the private-share and attachment canaries address their probe message. MUST be a real,
   *  monitored inbox in staging/production — a canary nobody reads is a canary that cannot page
   *  anyone (`docs/30-runbook.md`). The default is deliberately not a real address. */
  /**
   * DEFAULT `0` (DISABLED) — deliberately, unlike `PURGE_INTERVAL_MS`. A purge sweep is silent
   * (it only deletes expired rows, so running it unconfigured in a test or a fresh deploy is
   * harmless); a canary performs REAL provider calls with observable side effects — mail sent, a
   * share granted, a link minted — every time it runs. An operator must deliberately turn this
   * on, the same "default off, explicitly enabled" contract `INBOUND_AUTHRESULTS_VERIFIED` and
   * `TRUST_PROXY` already use in this file. See `jobs/worker.ts`'s `canaryIntervalMs` for the
   * scheduling mechanism (identical window-key scheme to the purges, independent clock/switch).
   */
  CANARY_INTERVAL_MS: int(0, 0),
  CANARY_RECIPIENT_EMAIL: z.string().trim().email().default(CANARY_DEFAULT_RECIPIENT),
  /**
   * Advisor memo §5: "the canary catches [a silent host change] only if it uses a freshly
   * generated link every run — never a cached one," fetched "from an egress path actually
   * behind the filter." A proxy that represents that path. `null` (unset) means fetch the
   * public link directly — the honest degraded mode when no filtered-egress agent exists yet
   * (memo §5's "weakest-form fallback"), which is what every environment gets until one is wired.
   * When set, the canary requests `<CANARY_FETCH_PROXY_URL>?url=<encoded target>` instead of the
   * target directly — a thin, swappable contract rather than a specific proxy implementation.
   */
  CANARY_FETCH_PROXY_URL: optionalUrl,
  /** `research/06 §7.2`'s 100-250 KB/s floor for the filtered lane; conservative default so a
   *  slow-but-fine dev machine does not manufacture a false failure. */
  CANARY_THROUGHPUT_FLOOR_KBPS: int(5, 0),
  /** RT3-10 residual (`docs/review/28-red-team-pass3.md`): the SSRF hardening for the canary's
   *  outbound fetch — a comma-separated hostname allowlist, checked against whichever host the
   *  fetch actually reaches (the proxy's own host when `CANARY_FETCH_PROXY_URL` is set,
   *  otherwise the public-link URL's own host). Default is the two public-link providers this
   *  canary has ever been wired to fetch from. */
  CANARY_FETCH_ALLOWED_HOSTS: z.string().trim().default('workdrive.zoho.com,drive.google.com'),
  // ---- Operator alerting (S-3, `docs/review/25-critic.md`) --------------------------------------
  // "The most likely week-one production failure is silent, has no signal, and has no recovery
  // path." Both vars are OPTIONAL by design: when neither is set, `domain/alerts/alerts.ts` still
  // writes an audit row for every anomaly class below — nothing is lost — but nobody is PAGED,
  // which is precisely the gap this closes. See the production-warning check below.
  /** Plain-text alert destination. Sent through the existing outbound-mail port, never a second
   *  transport — see `jobs/handlers/sendOperatorAlert.ts`. */
  OPERATOR_ALERT_EMAIL: z.string().trim().optional(),
  /** Optional webhook sink. Thin (a JSON envelope), HMAC-signed, retried through the job queue —
   *  never fired inline from the code that detected the anomaly. */
  OPERATOR_ALERT_WEBHOOK_URL: optionalUrl,
  /** Required whenever the webhook URL is set (cross-field check below): a receiver cannot verify
   *  a signature this process never had a secret to make. */
  OPERATOR_ALERT_WEBHOOK_SECRET: z.string().trim().optional(),
  /** How many quarantine decisions in one tenant-hour trip the `inbound.quarantine_rate_high` /
   *  `inbound.authresults_unverified_volume` alert classes. Deliberately separate from
   *  `QUARANTINE_AUDIT_CEILING` (RT2-07): that ceiling bounds DASHBOARD anomaly rows and must
   *  never gate a forensic write; this bounds how many OPERATOR alerts one bad hour can cause,
   *  which is a different question with a different safe default. */
  ALERT_QUARANTINE_RATE_THRESHOLD: int(20),
  /** Stage ①.5 (RT3-04 / critic final pass S-3 gap 1): how many pre-auth counter hits in one
   *  tenant-hour trip `inbound.preauth_volume_high`. COORDINATION SEAM, fix round 6B: this var
   *  and the alert class it feeds exist so trust-safety's pre-auth-ceiling rework (Round 11) has
   *  a threshold to read the moment it wires the call site — nothing reads it yet. Same default
   *  order of magnitude as `RATE_PREAUTH_DOMAIN_PER_HOUR`'s own default (200), not
   *  `ALERT_QUARANTINE_RATE_THRESHOLD`'s: a pre-auth counter increments on EVERY unverified
   *  message for a claimed domain, not one per genuinely quarantined decision, so the honest
   *  organic rate is higher. */
  ALERT_PREAUTH_VOLUME_THRESHOLD: int(200),
  /** The alert dedupe window (S-3's "no alert storms"): one alert per (class, tenant, window) —
   *  see `domain/alerts/alerts.ts`'s reuse of migration 0100's `window-*` idempotency pattern. */
  ALERT_WINDOW_SECONDS: int(3600),

  // ---- FT-2 Phase 1a: the import pipeline (docs/design/20-ft2-architecture.md §2.2, §2.7, §8). ----
  /** Blank = the safe default for the environment: OFF in production until counsel answers the
   *  first-contact question (decision O15 / founder F-D), ON in development and test. */
  IMPORT_COMMIT_ENABLED: optionalBool,
  /** XLSX (Phase 1b) is AppSec-gated separately: off unless a deployment turns it on. */
  IMPORT_XLSX_ENABLED: bool(false),
  IMPORT_MAX_BYTES_CSV: int(5_000_000),
  IMPORT_MAX_BYTES_XLSX: int(10_000_000),
  IMPORT_MAX_ROWS: int(50_000),
  IMPORT_MAX_COLUMNS: int(50),
  IMPORT_MAX_CELL_CHARS: int(1_000),
  /** XLSX output ceiling: total characters in the parsed table. A 5 MB CSV is at most ~5M chars; XLSX may be 2x the file, so 10M. */
  IMPORT_MAX_TOTAL_CHARS: int(10_000_000),
  /** Upload attempts per tenant per hour (injected clock), a cheap brake on repeated 5-10 MB bodies. */
  IMPORT_UPLOADS_PER_HOUR: int(30),
  IMPORT_PARSE_TIMEOUT_MS: int(20_000),
  IMPORT_MAX_STAGED_PER_TENANT: int(3),
  /** Staged rows not yet reviewed (M12: the stricter 72 h). */
  IMPORT_STAGED_TTL_HOURS: int(72),
  /** A reviewed-and-held (`ready`) list: deleted this many days after the owner's save, with notice. */
  IMPORT_READY_TTL_DAYS: int(30),
  IMPORT_INVITES_PER_TENANT_PER_DAY: int(200),
  IMPORT_FIRST_WAVE_MAX: int(100),
  IMPORT_FIRST_WAVE_PCT: int(10),
  IMPORT_WAVE_HOLD_HOURS: int(24),
  IMPORT_BREAKER_BOUNCE_PCT: pct(3),
  IMPORT_BREAKER_BOUNCE_MIN_SENT: int(30),
  IMPORT_BREAKER_OBJECTION_PCT: pct(0.3),
  IMPORT_BREAKER_OBJECTION_MIN_EVENTS: int(3),
  IMPORT_LOW_CONFIRM_FLAG_PCT: int(20),
  IMPORT_MANUAL_PREVIEW_PER_HOUR: int(20),
  IMPORT_INVITE_GRACE_MINUTES: int(15),
  IMPORT_ROLE_LOCALPARTS: z.string().default(
    'info,admin,noreply,no-reply,postmaster,abuse,webmaster,hostmaster,sales,support,office,billing,mailer-daemon'),
  GROUP_RESERVED_WORDS: z.string().default('כל,כולם,הכל,all,everyone,כל הנרשמים'),
  /** JSON `{keyId: base64key}` for the contact HMAC (tombstones, platform block list). */
  CONTACT_HMAC_KEYS: z.string().default(DEV_CONTACT_HMAC_KEYS),
  CONTACT_HMAC_CURRENT_KEY_ID: z.string().default('dev1'),

  // ---- FT-2 Phase 4: the assistant (docs/design/20-ft2-architecture.md §6, §8; provider = OpenAI, founder F-E). ----
  /** The LLM provider switch. `fake` is the scripted, offline provider; `openai` is the Responses-API adapter and is
   *  refused under NODE_ENV=test (a test run must not be able to reach a provider). */
  PROVIDER_LLM: z.enum(['fake', 'openai']).default('fake'),
  /** The master switch: the assistant is off unless a deployment turns it on. A LIVE deployment with this on and
   *  PROVIDER_LLM=fake refuses to boot (the billing-fake lesson: a fake answering real owners is a silent lie). */
  ASSISTANT_ENABLED: bool(false),
  /** The `swenlly_assistant` login (db/roles). Required whenever ASSISTANT_ENABLED. */
  DATABASE_ASSISTANT_URL: z.string().trim().optional(),
  DATABASE_ASSISTANT_POOL_MAX: int(5),
  OPENAI_API_KEY: z.string().trim().optional(),
  OPENAI_PROJECT_ID: z.string().trim().optional(),
  OPENAI_ORG_ID: z.string().trim().optional(),
  OPENAI_BASE_URL: z.string().trim().default('https://api.openai.com/v1'),
  ASSISTANT_MODEL: z.string().trim().default('gpt-6.3-astra'),
  ASSISTANT_EFFORT: z.enum(EFFORT_VALUES).default('low'),
  /** Per-class models (doc 20 section 15): `{"setup":{"model","effort"},"draft":{"model","effort"}}`. Blank = both classes use ASSISTANT_MODEL / ASSISTANT_EFFORT (today's behaviour). */
  ASSISTANT_MODELS_JSON: z.string().trim().optional(),
  ASSISTANT_MAX_OUTPUT_TOKENS: int(25_000),
  ASSISTANT_PRICE_TABLE_JSON: z.string().trim().optional(),
  ASSISTANT_PROVIDER_ID_KEYS: z.string().trim().optional(),
  ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID: z.string().trim().optional(),
  ASSISTANT_PROVIDER_ZDR: bool(false),
  ASSISTANT_PROVIDER_ZDR_PROJECT_ID: z.string().trim().optional(),
  ASSISTANT_PLATFORM_DAILY_BUDGET_MICROUSD: int(100_000_000),
  ASSISTANT_SETUP_FLOOR_MICROUSD: int(15_000_000),
  ASSISTANT_TURN_DEADLINE_MS: int(90_000),
  ASSISTANT_WATCHDOG_GRACE_MS: int(30_000),
  ASSISTANT_OWNER_MESSAGE_MAX_CHARS: int(2_000),
  ASSISTANT_TURNS_PER_HOUR: int(30),
  ASSISTANT_CONVERSATION_RETENTION_DAYS: int(90),
});

export type Env = z.infer<typeof envSchema>;

export type Config = Readonly<{
  /** S-3: non-fatal boot-time observations (`productionWarnings` below) — never a reason to
   *  refuse to start, always worth `main.ts` logging once at boot. */
  warnings: readonly string[];
  env: Env['NODE_ENV'];
  role: Env['ROLE'];
  port: number;
  logLevel: Env['LOG_LEVEL'];
  appBaseUrl: string;
  platformMailDomain: string;
  /** AppSec M-2. See `TRUST_PROXY`'s schema comment above and the note atop `http/ipGate.ts`. */
  trustProxy: boolean;
  db: { appUrl: string; systemUrl: string; ownerUrl: string | null; secretsUrl: string | null; assistantUrl: string | null; assistantPoolMax: number };
  providers: {
    inbound: Env['PROVIDER_INBOUND'];
    outbound: Env['PROVIDER_OUTBOUND'];
    privateShare: Env['PROVIDER_PRIVATE_SHARE'];
    publicLink: Env['PROVIDER_PUBLIC_LINK'];
    blob: Env['PROVIDER_BLOB'];
    scenario: string | null;
    llm: Env['PROVIDER_LLM'];
  };
  inbound: {
    authservId: string;
    signingKey: string | null;
    webhookPathSecret: string;
    maxSkewSeconds: number;
    maxBodyBytes: number;
    webhookNonceRetentionSeconds: number;
    /** C-1: see `INBOUND_AUTHRESULTS_VERIFIED`'s schema comment above. */
    authresultsVerified: boolean;
    /** Mailgun API base (region), allowlisted at parse time; used by `ensureRoute` only. */
    mailgunApiBaseUrl: string;
    /** `MAILGUN_API_KEY`, for route provisioning; null when absent (the adapter then fails closed). */
    mailgunApiKey: string | null;
  };
  outbound: {
    brevoApiKey: string | null; brevoWebhookToken: string | null;
    sesRegion: string | null; sesConfigurationSet: string | null; sesSnsTopicArn: string | null;
    sesMaxSendRate: number | null; sesDailyQuota: number;
    awsAccessKeyId: string | null; awsSecretAccessKey: string | null;
    /**
     * R20-4: the providers OTHER than the active one whose delivery events this process still
     * accepts. DERIVED from credentials, not a flag: a Brevo token (or an SES region + topic) that
     * is present is exactly the ability to verify that provider's events, and a flag that could
     * disagree with it would either drop a consent event (flag off, token set) or promise a
     * provider it cannot verify (flag on, no token). Removing the credential is how an operator
     * retires a provider.
     */
    fallbackProviders: readonly ('brevo' | 'ses')[];
  };
  google: { clientId: string | null; clientSecret: string | null; refreshToken: string | null; rootFolderId: string | null };
  driveConnect: {
    enabled: boolean;
    tokenKek: string | null;
    kmsProvider: Env['PROVIDER_KMS'];
    stateTtlSeconds: number;
    /** R16-1: see `DRIVE_QUOTA_HEADROOM_BYTES` in the schema. */
    quotaHeadroomBytes: number;
    pkceSecret: string;
    /** Computed once, per environment (architecture §1.5) — never assembled at the call site. */
    redirectUri: string;
    /** Test/dev-only; refused outright in production (cross-field check below). */
    oauth: { authorizeUrl: string; tokenUrl: string; revokeUrl: string };
    gdrive: { baseUrl: string | null; uploadUrl: string | null };
  };
  zoho: { clientId: string | null; clientSecret: string | null; refreshToken: string | null; teamFolderId: string | null };
  sessionSecret: string;
  lanes: { publicLink: boolean; privateShare: boolean; attachment: boolean };
  limits: {
    attachmentMaxBytes: number;
    shareSoftThreshold: number;
    sharePacePerMinute: number;
    pendingSubscriberTtlDays: number;
    rawInboundTtlDays: number;
    outboundSendsTtlDays: number;
    consentRetentionYears: number;
    jobsTtlDays: number;
    rateCountersTtlHours: number;
    uploadQuotaBytesPerTenant: number;
    uploadMaxFilesPerTenant: number;
  };
  rate: {
    windowSeconds: number;
    sender: number;
    tenant: number;
    file: number;
    senderTenant: number;
    platform: number;
    domainTenant: number;
    quarantineAuditCeiling: number;
    preauthDomainPerHour: number;
  };
  blobFsRoot: string;
  worker: {
    batchSize: number; idleMs: number; staleAfterMs: number; purgeIntervalMs: number;
    digestCheckIntervalMs: number; livenessFilePath: string;
  };
  billing: {
    enabled: boolean;
    paymentProvider: Env['PAYMENT_PROVIDER'];
    vatRateBp: number;
    checkIntervalMs: number;
  };
  blobS3: {
    endpoint: string | null; region: string | null; bucket: string | null;
    accessKeyId: string | null; secretAccessKey: string | null; forcePathStyle: boolean;
  };
  broadcast: {
    dailyCap: number;
    reservePercent: number;
    rescueCheckIntervalMs: number;
    windowStartHour: number;
    sendBatch: number;
    cancelWindowSeconds: number;
    staleSendingMinutes: number;
    maxSendAttempts: number;
    linkAllowlist: readonly string[];
    bounceSuppressionDays: number;
    restPause: boolean;
    automationCheckIntervalMs: number;
  };
  delivery: { webhookPathSecret: string };
  canary: {
    /** `0` = disabled; see `CANARY_INTERVAL_MS`'s schema comment for why the default is off. */
    intervalMs: number;
    recipientEmail: string;
    fetchProxyUrl: string | null;
    throughputFloorKBps: number;
    /** RT3-10 residual: the canary fetch's SSRF host allowlist. */
    fetchAllowedHosts: readonly string[];
  };
  alerts: {
    operatorEmail: string | null;
    webhookUrl: string | null;
    webhookSecret: string | null;
    quarantineRateThreshold: number;
    /** Coordination seam (RT3-04 / S-3 gap 1, fix round 6B) — see `ALERT_PREAUTH_VOLUME_THRESHOLD`'s
     *  schema comment. Unread by anything until trust-safety wires the stage ①.5 call site. */
    preauthVolumeThreshold: number;
    windowSeconds: number;
  };
  /** FT-2 Phase 1a — see the schema comments above. */
  imports: {
    commitEnabled: boolean;
    xlsxEnabled: boolean;
    maxBytesCsv: number; maxBytesXlsx: number; maxRows: number; maxColumns: number; maxCellChars: number; maxTotalChars: number; uploadsPerHour: number;
    parseTimeoutMs: number; maxStagedPerTenant: number;
    stagedTtlHours: number; readyTtlDays: number;
    invitesPerTenantPerDay: number; firstWaveMax: number; firstWavePct: number; waveHoldHours: number;
    breaker: {
      bouncePct: number; bounceMinSent: number; objectionPct: number; objectionMinEvents: number;
    };
    lowConfirmFlagPct: number;
    manualPreviewPerHour: number;
    inviteGraceMinutes: number;
    roleLocalParts: readonly string[];
    groupReservedWords: readonly string[];
    contactHmac: { keys: Readonly<Record<string, string>>; currentKeyId: string };
  };
  /** FT-2 Phase 4 — the assistant (doc 20 §8). Nothing here reaches the web client except `providerZdr`, through `/api/assistant/config`. */
  assistant: {
    enabled: boolean;
    openai: { apiKey: string | null; projectId: string | null; orgId: string | null; baseUrl: string };
    model: string;
    effort: Env['ASSISTANT_EFFORT'];
    /** The model and effort per class of call; `model` and `effort` above are the `setup` class. Both classes equal = the router is a no-op. */
    models: ModelRoutes;
    maxOutputTokens: number;
    priceTable: PriceTable;
    providerIdKeys: Readonly<Record<string, string>>;
    providerIdCurrentKeyId: string | null;
    providerZdr: boolean;
    platformDailyBudgetMicros: number;
    setupFloorMicros: number;
    turnDeadlineMs: number;
    watchdogGraceMs: number;
    ownerMessageMaxChars: number;
    turnsPerHour: number;
    conversationRetentionDays: number;
  };
}>;

/**
 * Non-fatal configuration observations (S-3): unlike `crossFieldChecks`, a warning never refuses
 * to boot — it is CLAUDE.md §3's "warn loudly, not fail" for a condition that is legal but worth a
 * human's attention. `main.ts` logs these once, after the logger exists (there is none yet at
 * `parseConfig` time). Kept as plain strings, same shape as `problems`, so a future warning needs
 * no new plumbing.
 */
function productionWarnings(e: Env): string[] {
  const warnings: string[] = [];
  // Code-review-2 must-fix 1: gated on LIVENESS (`isLiveDeployment`), not the `NODE_ENV` literal
  // — see that function's doc comment (including why `NODE_ENV==='test'` is excluded) and
  // `crossFieldChecks`' identical widening below.
  const alertingIsLive = e.NODE_ENV === 'production' || (isLiveDeployment(e) && e.NODE_ENV !== 'test');
  if (alertingIsLive && !e.OPERATOR_ALERT_EMAIL && !e.OPERATOR_ALERT_WEBHOOK_URL) {
    warnings.push(
      'no operator alerting is configured (OPERATOR_ALERT_EMAIL / OPERATOR_ALERT_WEBHOOK_URL are '
      + 'both unset): anomalies (quarantine floods, an unconfigured auth interlock, a dead lane, a '
      + 'reaped job, a failed DB health check) will still be written to audit_log, but nobody will '
      + 'be paged (S-3, docs/review/25-critic.md)');
  }
  // architecture §2.2: "local key-wrapping is legitimate for a single-host MVP, and silently
  // legitimate is what we are avoiding" — a loud, non-fatal boot warning, not a refusal. Widened
  // past the bare `NODE_ENV === 'production'` literal to the same `isLiveDeployment` liveness
  // idiom as `alertingIsLive` just above (AppSec H-1's class of gap, applied here too per
  // CLAUDE.md §3's "a trust rule applies at every entrance" — this was another production-only
  // literal gate added with the Drive tier): an explicit NODE_ENV=development on a live,
  // publicly-reachable deploy deserves the same loud confirmation prompt as NODE_ENV=production.
  if (e.GOOGLE_CONNECT_ENABLED && e.PROVIDER_KMS === 'local' && alertingIsLive) {
    warnings.push(
      'GOOGLE_CONNECT_ENABLED=true with PROVIDER_KMS=local: the customer Drive token vault is '
      + 'wrapped by a key held on THIS process (TOKEN_KEK), not a cloud KMS — a legitimate choice '
      + 'for a single-host MVP, but confirm that is a deliberate decision, not an oversight '
      + '(architecture §2.2)');
  }
  return warnings;
}

/**
 * The attachment-lane canary sends a real message through the ACTIVE outbound provider. To a
 * `.invalid` address that is a hard bounce on every run, and on SES a bounce counts against the
 * account's 5% / 10% review lines. The SES mailbox simulator accepts the message, counts toward
 * neither bounce nor complaint metrics, and exercises the same send path (Raw MIME, configuration
 * set, attachment). So when SES is active and the operator did not name a recipient, the canary
 * goes to the simulator. An explicit `CANARY_RECIPIENT_EMAIL` always wins.
 */
export const SES_SIMULATOR_SUCCESS = 'success@simulator.amazonses.com';

/** Which env vars a live provider mode cannot start without. Rule 1, as data. */
export const LIVE_CREDENTIALS: Record<string, { when: (e: Env) => boolean; require: (keyof Env)[] }> = {
  mailgun: {
    when: (e) => e.PROVIDER_INBOUND === 'mailgun',
    require: ['MAILGUN_WEBHOOK_SIGNING_KEY', 'MAILGUN_API_KEY', 'MAILGUN_INBOUND_AUTHSERV_ID', 'INBOUND_WEBHOOK_PATH_SECRET'],
  },
  brevo: { when: (e) => e.PROVIDER_OUTBOUND === 'brevo', require: ['BREVO_API_KEY', 'BREVO_WEBHOOK_TOKEN'] },
  ses: {
    when: (e) => e.PROVIDER_OUTBOUND === 'ses',
    require: ['SES_REGION', 'SES_CONFIGURATION_SET', 'SES_SNS_TOPIC_ARN', 'SES_MAX_SEND_RATE',
      'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
  },
  gdrive: {
    when: (e) => e.PROVIDER_PRIVATE_SHARE === 'gdrive',
    require: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_REFRESH_TOKEN', 'GOOGLE_DRIVE_ROOT_FOLDER_ID'],
  },
  zoho: {
    when: (e) => e.PROVIDER_PUBLIC_LINK === 'zoho',
    require: ['ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET', 'ZOHO_REFRESH_TOKEN', 'ZOHO_TEAM_FOLDER_ID'],
  },
  // S-2 (critic): `PROVIDER_BLOB=s3` must fail fast with a clear message without these, exactly
  // like every other live provider mode — never silently fall back to `fs`.
  s3: {
    when: (e) => e.PROVIDER_BLOB === 's3',
    require: ['BLOB_S3_ENDPOINT', 'BLOB_S3_REGION', 'BLOB_S3_BUCKET', 'BLOB_S3_ACCESS_KEY_ID', 'BLOB_S3_SECRET_ACCESS_KEY'],
  },
  // Drive connection tier (R13-5): the OAuth client id/secret are needed for EVERY customer
  // connect flow regardless of which provider mode backs the central private-share lane, and the
  // vault needs its own connection string and key — GOOGLE_OAUTH_REFRESH_TOKEN is deliberately
  // NOT required here: that credential is the CENTRAL account's, gated by the separate `gdrive`
  // entry above, and a deployment may enable customer connections while the central fallback lane
  // is a fake/uninitialized account in a pre-production environment.
  // FT-2 Phase 4: the OpenAI adapter. The key must be that of the DEDICATED assistant project (addendum A.2), never an
  // organisation-wide or admin key, and the project id is sent on every call and recorded on every conversation.
  openai: {
    when: (e) => e.PROVIDER_LLM === 'openai',
    require: ['OPENAI_API_KEY', 'OPENAI_PROJECT_ID', 'ASSISTANT_PROVIDER_ID_KEYS', 'ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID'],
  },
  google_connect: {
    when: (e) => e.GOOGLE_CONNECT_ENABLED,
    require: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'DATABASE_SECRETS_URL', 'TOKEN_KEK'],
  },
};

const LIVE_MODES = ['mailgun', 'brevo', 'ses', 'gdrive', 'zoho', 's3', 'openai'];

/** Every provider field, paired with its configured mode — shared by the `test` check below and
 *  the new RT2-09 checks, so "which providers are live" is computed in exactly one place. */
function liveProviderEntries(e: Env): (readonly [string, string])[] {
  return ([
    ['PROVIDER_INBOUND', e.PROVIDER_INBOUND], ['PROVIDER_OUTBOUND', e.PROVIDER_OUTBOUND],
    ['PROVIDER_PRIVATE_SHARE', e.PROVIDER_PRIVATE_SHARE], ['PROVIDER_PUBLIC_LINK', e.PROVIDER_PUBLIC_LINK],
    ['PROVIDER_BLOB', e.PROVIDER_BLOB], ['PROVIDER_LLM', e.PROVIDER_LLM],
  ] as const).filter(([, v]) => LIVE_MODES.includes(v));
}

/**
 * N-6 (critic final pass, `docs/review/29-critic-final.md`): the SAME "is any provider live"
 * question `liveProviderEntries` answers pre-parse, asked of an already-built `Config['providers']`
 * — for a caller (`scripts/create-tenant.ts`) that only has the parsed config, not the raw env,
 * and needs the exact same definition of "live" the boot-time checks above use, not a
 * re-derivation of `LIVE_MODES` that could drift from it.
 */
export function isAnyProviderLive(providers: Config['providers']): boolean {
  return LIVE_MODES.includes(providers.inbound) || LIVE_MODES.includes(providers.outbound)
    || LIVE_MODES.includes(providers.privateShare) || LIVE_MODES.includes(providers.publicLink)
    || LIVE_MODES.includes(providers.blob) || LIVE_MODES.includes(providers.llm);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** RT2-09: is this URL's host one this process could only be reached at from the same machine? */
function isLoopbackUrl(url: string): boolean {
  try { return LOOPBACK_HOSTS.has(new URL(url).hostname); } catch { return false; }
}

/**
 * Code-review-2 must-fix 1 (`docs/review/26-code-review-2.md`): is this config actually
 * configured to talk to something real? True when ANY provider is LIVE, or when `APP_BASE_URL`
 * is not a loopback address. This is the SAME predicate the `nodeEnvUnset` check below already
 * computed inline for RT2-09 — hoisted here so every hardening check (session secret, both
 * webhook path secrets, `MAILGUN_INBOUND_AUTHSERV_ID`, the operator-alerting warning) can gate on
 * it too, not just the "NODE_ENV left unset" case.
 *
 * WHY THIS MATTERS (the gap RT2-09's own fix left open): `NODE_ENV` defaults to `'development'`,
 * a value a deployer can set EXPLICITLY (not merely leave unset) — copy-pasted from a framework's
 * own default, or simply never changed — while wiring in a live Mailgun/Brevo/S3 and a real
 * `APP_BASE_URL`. `nodeEnvUnset` only catches the raw env var being ABSENT; an explicit
 * `NODE_ENV=development` sailed straight through every `e.NODE_ENV === 'production'` check,
 * handing out the default `SESSION_SECRET` and both default webhook path secrets to anyone who
 * read this file. Liveness must be inferred from what the process is actually configured to talk
 * to, not from a label the deployer may not have set correctly — the file's own RT2-09 principle,
 * now applied everywhere it was supposed to already reach. `NODE_ENV === 'production'` remains an
 * ADDITIONAL trigger at every call site below (an operator who deliberately sets it gets the same
 * protection even on an otherwise-loopback, all-fake config), not the only one.
 *
 * EVERY CALL SITE ALSO EXCLUDES `NODE_ENV === 'test'` explicitly (`isLive && e.NODE_ENV !== 'test'`,
 * never bare `isLive`) — not a carve-out, a non-issue: `NODE_ENV=test` already, unconditionally,
 * refuses EVERY live provider a few lines above in `crossFieldChecks` (line ~514), so by the time
 * either widened check below runs, `NODE_ENV==='test'` implies `liveProviderEntries(e).length===0`
 * — `isLiveDeployment` can only still read `true` there via the non-loopback-`APP_BASE_URL` half,
 * which is this codebase's own test harness's real, load-bearing fixture value
 * (`https://app.swenlly.test`, needed for RFC 8058's one-click https requirement) and exposes
 * nothing: no live provider can ever be reached under `NODE_ENV=test`, so there is no secret here
 * worth protecting with a fail-fast in test runs.
 */
function isLiveDeployment(e: Env): boolean {
  return liveProviderEntries(e).length > 0 || !isLoopbackUrl(e.APP_BASE_URL);
}

/** The model and effort per class: `ASSISTANT_MODELS_JSON` when set, else both classes are `ASSISTANT_MODEL` / `ASSISTANT_EFFORT`. `null` for a malformed JSON. */
function assistantRoutes(e: Env): ModelRoutes | null {
  if (e.ASSISTANT_MODELS_JSON !== undefined && e.ASSISTANT_MODELS_JSON !== '') return parseModelRoutes(e.ASSISTANT_MODELS_JSON);
  const c = { model: e.ASSISTANT_MODEL, effort: e.ASSISTANT_EFFORT as string };
  return { setup: c, draft: c };
}

function crossFieldChecks(e: Env, raw: NodeJS.ProcessEnv | Record<string, unknown>): string[] {
  const problems: string[] = [];

  // FT-2 Phase 1a: the contact HMAC keys must parse and name the current key. The "not the
  // published development key on a live deployment" half is `assertContactHmacKeysNotDev`, called
  // from the boot entry point `loadConfig` (it needs the whole parsed config's liveness).
  // AppSec M-1: the commit flag never fails open. Unset means OFF, except in test/development with no
  // live provider; on a live deployment an unset flag is a boot refusal (say it out loud: true or false).
  if (e.IMPORT_COMMIT_ENABLED === undefined && e.NODE_ENV !== 'test' && isLiveDeployment(e)) {
    problems.push('IMPORT_COMMIT_ENABLED must be set explicitly (true or false) on a live deployment');
  }
  // ---- FT-2 Phase 4: the assistant (doc 20 §6.6, §6.8, §8). Each rule below was shown to fail in config.test.ts. ----
  const liveDeployment = e.NODE_ENV === 'production' || (isLiveDeployment(e) && e.NODE_ENV !== 'test');
  if (e.ASSISTANT_ENABLED && e.PROVIDER_LLM === 'fake' && liveDeployment) {
    problems.push(
      'ASSISTANT_ENABLED=true with PROVIDER_LLM=fake on a live deployment: the scripted fake would answer real owners as if it '
      + 'were the assistant. Set PROVIDER_LLM=openai (with its credentials), or ASSISTANT_ENABLED=false.');
  }
  if (e.ASSISTANT_ENABLED && !e.DATABASE_ASSISTANT_URL) {
    problems.push('DATABASE_ASSISTANT_URL must be set when ASSISTANT_ENABLED=true (the swenlly_assistant login, doc 20 §6.4)');
  }
  const prices = parsePriceTable(e.ASSISTANT_PRICE_TABLE_JSON);
  if (prices === null) {
    problems.push('ASSISTANT_PRICE_TABLE_JSON must be a JSON object of {model: {in, cached_in, cache_write_30m, cache_write_12h, out, residency_multiplier}} with non-negative numbers');
  } else {
    const routes = assistantRoutes(e);
    if (routes === null) {
      problems.push('ASSISTANT_MODELS_JSON must be {"setup":{"model":"...","effort":"..."},"draft":{"model":"...","effort":"..."}} and nothing else (doc 20 section 15)');
    } else {
      for (const cls of ['setup', 'draft'] as const) {
        const { model, effort } = routes[cls];
        const label = e.ASSISTANT_MODELS_JSON ? `ASSISTANT_MODELS_JSON ${cls}` : 'ASSISTANT_MODEL/ASSISTANT_EFFORT';
        if (!prices[model]) { problems.push(`${label}: model ${model} has no row in the price table: the ledger could not cost its calls`); continue; }
        const allowed = MODEL_EFFORTS[model];
        if (!allowed) problems.push(`${label}: model ${model} has no row in the per-model effort table (MODEL_EFFORTS): its accepted efforts are unknown, so none is sent`);
        else if (!allowed.includes(effort)) problems.push(`${label}: effort ${effort} is not accepted by ${model} (${allowed.join('|')})`);
      }
      // The setup floor is sized for the DEAREST configured model, whichever class it serves (a draft call on Astra costs what it costs).
      const dear = dearestPrice(routes, prices);
      if (dear) {
        const needed = Math.ceil(1.25 * pessimisticSetupCostMicros(dear.price));
        if (e.ASSISTANT_SETUP_FLOOR_MICROUSD < needed) {
          problems.push(
            `ASSISTANT_SETUP_FLOOR_MICROUSD=${e.ASSISTANT_SETUP_FLOOR_MICROUSD} is below 1.25 x the pessimistic setup cost of ${dear.model} (${needed}): `
            + 'the cap would trip during onboarding (doc 20 §6.8)');
        }
      }
      for (const m of new Set([routes.setup.model, routes.draft.model])) {
        const price = prices[m];
        if (price && e.OPENAI_BASE_URL.includes('://eu.api.openai.com') && price.residency_multiplier < 1.1) {
          problems.push(`OPENAI_BASE_URL is the EU host but the price-table residency_multiplier of ${m} is below 1.10: the ledger would under-count`);
        }
      }
    }
  }
  if (e.PROVIDER_LLM === 'openai') {
    let host = '';
    try { const u = new URL(e.OPENAI_BASE_URL); host = u.hostname; if (u.protocol !== 'https:') host = ''; } catch { host = ''; }
    if (!OPENAI_HOSTS.includes(host) && e.NODE_ENV !== 'test') {
      problems.push(`OPENAI_BASE_URL must be https on one of ${OPENAI_HOSTS.join(', ')}: the API key is sent there`);
    }
    // Two env vars the SDK reads that NO client option overrides (doc 20 §6.10): their presence refuses the boot.
    for (const name of SDK_REFUSED_ENV) {
      if (typeof raw[name] === 'string' && (raw[name] as string).trim() !== '') {
        problems.push(`${name} is set in the environment: the openai SDK reads it and no client option overrides it (doc 20 §6.10). Unset it.`);
      }
    }
    const ids = e.ASSISTANT_PROVIDER_ID_KEYS ? parseHmacKeys(e.ASSISTANT_PROVIDER_ID_KEYS) : null;
    if (e.ASSISTANT_PROVIDER_ID_KEYS && ids === null) {
      problems.push('ASSISTANT_PROVIDER_ID_KEYS must be a JSON object {"<keyId>":"<base64, at least 32 bytes>"}');
    } else if (ids !== null && (!e.ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID || !(e.ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID in ids))) {
      problems.push('ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID must name a key present in ASSISTANT_PROVIDER_ID_KEYS');
    }
    if (ids !== null && 'fake' in ids) problems.push("ASSISTANT_PROVIDER_ID_KEYS must not use the key id 'fake': it is what the scripted provider records, and the boot check ignores it");
    if (ids !== null && e.CONTACT_HMAC_KEYS && Object.values(parseHmacKeys(e.CONTACT_HMAC_KEYS) ?? {}).some((k) => Object.values(ids).includes(k))) {
      problems.push('ASSISTANT_PROVIDER_ID_KEYS must be dedicated keys, never CONTACT_HMAC_KEYS (doc 20 §6.6)');
    }
  }
  if (e.ASSISTANT_PROVIDER_ZDR) {
    // Narrow by design (doc 20 §6.8): this proves only that whoever set the flag NAMED the project it applies to. It cannot
    // prove ZDR is on: our side has no way to detect ZDR or MAM from the API.
    if (e.PROVIDER_LLM !== 'openai') problems.push('ASSISTANT_PROVIDER_ZDR=true requires PROVIDER_LLM=openai');
    if (!e.ASSISTANT_PROVIDER_ZDR_PROJECT_ID) problems.push('ASSISTANT_PROVIDER_ZDR=true requires ASSISTANT_PROVIDER_ZDR_PROJECT_ID (the project the approval names)');
    else if (e.ASSISTANT_PROVIDER_ZDR_PROJECT_ID !== e.OPENAI_PROJECT_ID) {
      problems.push('ASSISTANT_PROVIDER_ZDR_PROJECT_ID must equal OPENAI_PROJECT_ID: the ZDR approval does not carry to another project');
    }
  }

  const hmacKeys = parseHmacKeys(e.CONTACT_HMAC_KEYS);
  if (hmacKeys === null) {
    problems.push('CONTACT_HMAC_KEYS must be a JSON object {"<keyId>":"<base64, at least 32 bytes>"}');
  } else if (!(e.CONTACT_HMAC_CURRENT_KEY_ID in hmacKeys)) {
    problems.push('CONTACT_HMAC_CURRENT_KEY_ID must name a key present in CONTACT_HMAC_KEYS');
  }

  for (const [name, rule] of Object.entries(LIVE_CREDENTIALS)) {
    if (!rule.when(e)) continue;
    for (const key of rule.require) {
      const v = e[key] as unknown;
      if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
        problems.push(`${String(key)} must be set and non-empty when the ${name} provider is live`);
      }
    }
  }

  // SES: whenever ANY of region / topic is given (the active provider, or a fallback that only
  // RECEIVES events) the topic must be an SNS ARN in that region — the verifier pins the topic and
  // derives the one trusted SNS host from the region, so a mismatch would silently reject everything.
  if (e.SES_SNS_TOPIC_ARN !== undefined) {
    const arn = parseSnsTopicArn(e.SES_SNS_TOPIC_ARN);
    if (!arn) problems.push('SES_SNS_TOPIC_ARN must be an SNS topic ARN (arn:aws:sns:<region>:<12-digit account>:<name>)');
    else if (e.SES_REGION === undefined) problems.push('SES_SNS_TOPIC_ARN is set but SES_REGION is not');
    else if (arn.region !== e.SES_REGION) {
      problems.push(`SES_SNS_TOPIC_ARN is in ${arn.region} but SES_REGION is ${e.SES_REGION}: the topic must be in the SES region`);
    }
  }

  const live = liveProviderEntries(e);

  // Billing (§7.1). UPAY is the chosen provider, but its developer API is not public and has not
  // been integrated: refusing to boot is the honest state, not a stub that pretends to charge.
  if (e.PAYMENT_PROVIDER === 'upay') {
    problems.push(
      'PAYMENT_PROVIDER=upay: the UPAY adapter is not built yet — it waits on UPAY\'s developer API '
      + 'documentation (docs/06-prd-subscription-billing.md §7.1). Use BILLING_ENABLED=false until it ships.');
  }
  // A live deployment enforcing billing against the FAKE provider would block customers for
  // non-payment while charging nobody. Same liveness predicate as the guards below (RT2-09).
  if (e.BILLING_ENABLED && e.PAYMENT_PROVIDER === 'fake'
      && (e.NODE_ENV === 'production' || (live.length > 0 && e.NODE_ENV !== 'test'))) {
    problems.push(
      'BILLING_ENABLED=true with PAYMENT_PROVIDER=fake on a live deployment: it would enforce plans '
      + 'and suspend accounts while charging nobody. Set a real PAYMENT_PROVIDER, or BILLING_ENABLED=false.');
  }

  if (e.NODE_ENV === 'test') {
    for (const [k, v] of live) {
      problems.push(`${k}=${v} is a LIVE provider and NODE_ENV=test: a test run must not be able to reach a provider (§7.4)`);
    }
  }

  // RT2-09 (AI red team, pass 2, `docs/review/23-red-team-pass2.md`): `PROVIDER_SCENARIO` is a
  // test affordance (§7.2) — round 1 rejected it only under `NODE_ENV=production`, so a live
  // provider running under an unset or `development` NODE_ENV inherited it untouched.
  // `composition.ts` explicitly blesses a MIXED topology ("a live Mailgun run can still use a
  // fake Drive"), so a leftover scenario string alongside ANY live provider means real inbound
  // mail, real file requests, or real sends running next to a lane that silently does not work.
  // This check applies regardless of NODE_ENV — a scenario string has no legitimate reason to be
  // set next to a live provider in ANY environment.
  if (e.PROVIDER_SCENARIO && live.length > 0) {
    problems.push(
      `PROVIDER_SCENARIO=${JSON.stringify(e.PROVIDER_SCENARIO)} is set alongside a LIVE provider `
      + `(${live.map(([k, v]) => `${k}=${v}`).join(', ')}) — a test affordance must never run `
      + 'next to a live one, in any NODE_ENV (RT2-09)');
  }

  // RT2-09: liveness must be inferred from what the process is actually configured to TALK TO,
  // not from a label the deployer may not have set. `NODE_ENV` defaults to `development`, which
  // skips every check below gated on `NODE_ENV === 'production'` — including this file's own
  // RT-01/C-1 authserv-id requirement and the two webhook path-secret checks. A config talking to
  // a live provider, or serving a non-loopback `APP_BASE_URL`, is unambiguously NOT a laptop dev
  // loop and must say so explicitly before it may boot.
  const rawNodeEnv = (raw as Record<string, unknown>).NODE_ENV;
  const nodeEnvUnset = rawNodeEnv === undefined || rawNodeEnv === null || String(rawNodeEnv).trim() === '';
  // Code-review-2 must-fix 1: the SAME predicate `isLiveDeployment` names, reused below to widen
  // every `NODE_ENV === 'production'`-gated hardening check to fire on liveness too.
  const isLive = live.length > 0 || !isLoopbackUrl(e.APP_BASE_URL);
  if (nodeEnvUnset && isLive) {
    const why = live.length > 0
      ? `a LIVE provider (${live.map(([k, v]) => `${k}=${v}`).join(', ')})`
      : `a non-loopback APP_BASE_URL (${e.APP_BASE_URL})`;
    problems.push(
      `NODE_ENV is not set, and this config is configured to talk to something real: ${why}. `
      + 'NODE_ENV must be set explicitly (development/test/production) before this process may '
      + 'boot (RT2-09) — every production guard in this file (PROVIDER_SCENARIO, SESSION_SECRET, '
      + 'the webhook path secrets, MAILGUN_INBOUND_AUTHSERV_ID) is gated on it, and a silent '
      + 'default skips all of them at once');
  }

  if (e.NODE_ENV === 'production') {
    if (e.PROVIDER_SCENARIO) problems.push('PROVIDER_SCENARIO is a test affordance and is rejected in production (§7.2)');
  }

  // AppSec H-1 (`docs/review/32-appsec-drive.md`), security review #9: the Drive-connect
  // test/dev endpoint overrides used to be rejected only under `e.NODE_ENV === 'production'` —
  // the SAME class of gap Code-review-2 must-fix 1 / RT2-09 already fixed for SESSION_SECRET and
  // both webhook path secrets a few lines below, left un-widened here even though this block's
  // own original comment claimed parity with those. Verified exploit: NODE_ENV=development (set
  // explicitly, not left unset — `nodeEnvUnset` above doesn't catch this), a real public
  // APP_BASE_URL, GOOGLE_CONNECT_ENABLED=true, and all five override keys pointed at an
  // attacker's host — the process booted, and every connected customer's live Drive Bearer token
  // plus the OAuth client secret/authorization code/PKCE verifier would have gone straight to
  // that host. Widened to the SAME `isLive` idiom as every sibling hardening check in this file:
  // fires whenever the deployment is live (any live provider, or a non-loopback APP_BASE_URL),
  // in addition to the explicit `NODE_ENV==='production'` case, excluding `NODE_ENV==='test'`
  // for the same reason `isLiveDeployment`'s doc comment gives for every other call site (this
  // codebase's own test harness/`boot-check-drive.ts` legitimately point these overrides at the
  // fake Google server under NODE_ENV=test, and no live provider can coexist with NODE_ENV=test
  // by the time this line runs).
  if (e.NODE_ENV === 'production' || (isLive && e.NODE_ENV !== 'test')) {
    for (const key of [
      'GOOGLE_OAUTH_AUTHORIZE_URL', 'GOOGLE_OAUTH_TOKEN_URL', 'GOOGLE_OAUTH_REVOKE_URL',
      'GDRIVE_BASE_URL', 'GDRIVE_UPLOAD_URL',
    ] as const) {
      if (e[key]) {
        problems.push(`${key} is a test/dev affordance and is rejected on a live deployment `
          + '(architecture §6.1, AppSec H-1: NODE_ENV=production, a live provider, or a '
          + 'non-loopback APP_BASE_URL, excluding NODE_ENV=test)');
      }
    }
  }

  // architecture §1.5: a real https redirect_uri is required whenever the Google OAuth round trip
  // actually crosses the public internet — Google's own OAuth rules permit plain http ONLY for the
  // loopback form, and a customer's browser round-tripping an authorization code over plain http
  // on a publicly reachable origin is a live credential leaking in the clear. Widened past the bare
  // `NODE_ENV === 'production'` literal (same H-1 class of gap: an explicit NODE_ENV=development
  // sailed straight past it) to also fire on a non-loopback APP_BASE_URL. Deliberately narrower
  // than the bare `isLive` idiom used elsewhere in this file: `isLive` also trips when some OTHER
  // provider (e.g. Mailgun) is live while APP_BASE_URL is still loopback — a blessed mixed
  // topology (`composition.ts`: "a live Mailgun run can still use a fake Drive") for a developer
  // doing a real loopback OAuth round trip locally, where Google's own rules require plain http,
  // not https. Gating on "is this redirect_uri actually public" rather than "is anything at all
  // live" avoids failing that legitimate loopback case while still closing the same clear-text
  // leak on any real public origin, in any NODE_ENV except test.
  if (e.GOOGLE_CONNECT_ENABLED
    && (e.NODE_ENV === 'production' || (!isLoopbackUrl(e.APP_BASE_URL) && e.NODE_ENV !== 'test'))
    && !e.APP_BASE_URL.startsWith('https://')) {
    problems.push(
      'APP_BASE_URL must be https:// when GOOGLE_CONNECT_ENABLED=true on a live deployment '
      + '(architecture §1.5: NODE_ENV=production or a non-loopback APP_BASE_URL, excluding '
      + `NODE_ENV=test) — got ${JSON.stringify(e.APP_BASE_URL)}`);
  }

  // architecture §2.2: TOKEN_KEK, when set, must decode to exactly 32 bytes — checked regardless
  // of GOOGLE_CONNECT_ENABLED so a malformed key is caught the moment it is typed, not only once
  // the flag is flipped on.
  if (e.TOKEN_KEK !== undefined) {
    let decodedLength = -1;
    try { decodedLength = Buffer.from(e.TOKEN_KEK, 'base64').length; } catch { /* falls through */ }
    if (decodedLength !== 32) {
      problems.push(`TOKEN_KEK must be base64 for exactly 32 bytes (got ${decodedLength} byte(s) decoded)`);
    }
  }

  // Code-review-2 must-fix 1 (`docs/review/26-code-review-2.md`): every check below USED to be
  // gated on `e.NODE_ENV === 'production'` alone, which a deployer can sail straight past by
  // setting NODE_ENV=development EXPLICITLY (not merely leaving it unset — `nodeEnvUnset` above
  // already covers that case) while wiring in a live provider and a real APP_BASE_URL. Gated on
  // `isLive` (OR'd with the explicit `production` check, so an operator who does set it keeps the
  // same protection even on an otherwise-loopback/all-fake config), EXCLUDING `NODE_ENV==='test'`
  // — see `isLiveDeployment`'s doc comment for why that exclusion costs nothing (a live provider
  // and `NODE_ENV=test` cannot coexist by the time this line runs) and is required (this
  // codebase's own test harness uses a non-loopback `APP_BASE_URL` fixture under `NODE_ENV=test`
  // in every acceptance test).
  if (e.NODE_ENV === 'production' || (isLive && e.NODE_ENV !== 'test')) {
    if (e.SESSION_SECRET.startsWith('development-')) {
      problems.push('SESSION_SECRET must be set: this config is live (NODE_ENV=production, a live '
        + 'provider, or a non-loopback APP_BASE_URL) and must not boot with the default signing secret');
    }
    if (e.INBOUND_WEBHOOK_PATH_SECRET === 'dev-inbound-hook') {
      problems.push('INBOUND_WEBHOOK_PATH_SECRET must be set to a 32-byte random value: this config '
        + 'is live (§6.1 step 7) and must not boot with the default webhook path secret');
    }
    if (e.DELIVERY_WEBHOOK_PATH_SECRET === 'dev-delivery-hook') {
      problems.push('DELIVERY_WEBHOOK_PATH_SECRET must be set to a 32-byte random value: this config '
        + 'is live and must not boot with the default webhook path secret');
    }
    // AppSec M-2: deliberately NOT a fail-fast `problems.push` here. `TRUST_PROXY=true` is
    // correct in production behind a header-overwriting LB/CDN and wrong directly exposed —
    // this process cannot tell those two topologies apart from inside itself, so the honest
    // fail-fast contract (refuse a state we can PROVE is wrong) does not apply. What IS
    // documented, here and on `TRUST_PROXY`'s schema entry above: `TRUST_PROXY` defaults to
    // false, so the unsafe case is "silently vulnerable to a spoofed X-Forwarded-For" only if a
    // deployer flips it on without actually being behind such a proxy — the platform/devops
    // runbook, not this schema, is where that topology fact has to be verified once and stated.
    // RT-01 amendment: `MAILGUN_INBOUND_AUTHSERV_ID` carries a schema default ('mx.mailgun.org')
    // for dev/test convenience, which means the LIVE_CREDENTIALS check above can never observe
    // it as "missing" — the whole point of §6.2's authserv-id rule is decided by a value nobody
    // was ever forced to confirm. Require it to be present in the RAW env whenever this config is
    // live, regardless of the default: an operator must type it, not inherit it silently.
    if (e.PROVIDER_INBOUND === 'mailgun') {
      const rawValue = (raw as Record<string, unknown>).MAILGUN_INBOUND_AUTHSERV_ID;
      if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
        problems.push(
          'MAILGUN_INBOUND_AUTHSERV_ID must be explicitly set: this config is live (§6.2 amendment) '
          + 'and a silently-defaulted authserv-id is a guessable value, not a configured one');
      }
    }
  }

  // S-3: a webhook a receiver cannot verify the signature of is not a signed webhook — the same
  // "a live mode without its credential is a silent no-op" rule as LIVE_CREDENTIALS above, applied
  // to an optional feature rather than a provider mode.
  if (e.OPERATOR_ALERT_WEBHOOK_URL && !e.OPERATOR_ALERT_WEBHOOK_SECRET) {
    problems.push(
      'OPERATOR_ALERT_WEBHOOK_SECRET must be set when OPERATOR_ALERT_WEBHOOK_URL is set — an '
      + 'unsigned operator-alert webhook cannot be verified by its receiver');
  }

  // Critic final pass, S-3 gap 1 (`docs/review/29-critic-final.md`): "the same build turned an
  // unverified assumption into a fail-closed interlock [C-1] and left the paging path — the
  // control S-3 exists to create — as a log line." With ANY live provider wired, an anomaly (a
  // quarantine flood, the C-1 interlock left off, a dead delivery lane, a reaped job, a failed DB
  // health check) can be real customer impact TODAY, and `productionWarnings`' warning below is
  // only ever read by a human who is already looking at boot logs — exactly the silent-failure
  // shape S-3 was raised against. Fail fast instead, same class of check as `LIVE_CREDENTIALS`
  // above: a live mode without the config it needs to matter is refused, not logged.
  //
  // Deliberately narrower than `isLiveDeployment` (which also trips on a non-loopback
  // `APP_BASE_URL` with every provider still fake): a fakes-only deployment reachable at a public
  // origin has no live provider that could itself misbehave, so there is nothing yet for an
  // operator alert to be paged ABOUT beyond the generic dashboard anomalies already visible in
  // the product — `productionWarnings` keeps warning (not failing) for that case, unchanged.
  if (live.length > 0 && !e.OPERATOR_ALERT_EMAIL && !e.OPERATOR_ALERT_WEBHOOK_URL) {
    problems.push(
      'OPERATOR_ALERT_EMAIL or OPERATOR_ALERT_WEBHOOK_URL must be set: a live provider is '
      + `configured (${live.map(([k, v]) => `${k}=${v}`).join(', ')}) and an anomaly on it (a `
      + 'quarantine flood, the C-1 auth interlock left off, a dead delivery lane, a reaped job, a '
      + 'failed DB health check) must page someone, not only be logged (S-3, '
      + 'docs/review/29-critic-final.md gap 1)');
  }

  if (e.INBOUND_SIGNATURE_MAX_SKEW_SECONDS > 900) {
    problems.push('INBOUND_SIGNATURE_MAX_SKEW_SECONDS above 900 widens the replay window beyond what §6.1 accepts');
  }

  // RT-08: the two windows must never be sized to ABUT (the old 600s = 2x300s was exact, leaving
  // zero margin). Require real headroom, not just "not equal".
  if (e.WEBHOOK_NONCE_RETENTION_SECONDS <= e.INBOUND_SIGNATURE_MAX_SKEW_SECONDS) {
    problems.push(
      'WEBHOOK_NONCE_RETENTION_SECONDS must be strictly greater than INBOUND_SIGNATURE_MAX_SKEW_SECONDS (RT-08) — '
      + 'a nonce that can expire before its own signature does re-opens the replay window');
  }

  return problems;
}

const orNull = (v: string | undefined): string | null => (v && v.trim() !== '' ? v.trim() : null);

export function parseConfig(raw: NodeJS.ProcessEnv | Record<string, unknown>): Config {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new ConfigError(`invalid configuration:\n  - ${issues.join('\n  - ')}`, { issues });
  }
  const e = parsed.data;

  const problems = crossFieldChecks(e, raw);
  if (problems.length > 0) {
    throw new ConfigError(`invalid configuration:\n  - ${problems.join('\n  - ')}`, { issues: problems });
  }

  const routes0 = assistantRoutes(e)!;                       // crossFieldChecks has already refused a malformed ASSISTANT_MODELS_JSON
  return Object.freeze({
    warnings: Object.freeze(productionWarnings(e)),
    env: e.NODE_ENV,
    role: e.ROLE,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    appBaseUrl: e.APP_BASE_URL,
    platformMailDomain: e.PLATFORM_MAIL_DOMAIN,
    trustProxy: e.TRUST_PROXY,
    db: {
      appUrl: e.DATABASE_URL, systemUrl: e.DATABASE_SYSTEM_URL, ownerUrl: orNull(e.DATABASE_OWNER_URL),
      secretsUrl: orNull(e.DATABASE_SECRETS_URL),
      assistantUrl: orNull(e.DATABASE_ASSISTANT_URL), assistantPoolMax: e.DATABASE_ASSISTANT_POOL_MAX,
    },
    providers: {
      inbound: e.PROVIDER_INBOUND, outbound: e.PROVIDER_OUTBOUND,
      privateShare: e.PROVIDER_PRIVATE_SHARE, publicLink: e.PROVIDER_PUBLIC_LINK,
      blob: e.PROVIDER_BLOB, scenario: orNull(e.PROVIDER_SCENARIO), llm: e.PROVIDER_LLM,
    },
    inbound: {
      authservId: e.MAILGUN_INBOUND_AUTHSERV_ID,
      signingKey: orNull(e.MAILGUN_WEBHOOK_SIGNING_KEY),
      webhookPathSecret: e.INBOUND_WEBHOOK_PATH_SECRET,
      maxSkewSeconds: e.INBOUND_SIGNATURE_MAX_SKEW_SECONDS,
      maxBodyBytes: e.INBOUND_MAX_BODY_BYTES,
      webhookNonceRetentionSeconds: e.WEBHOOK_NONCE_RETENTION_SECONDS,
      authresultsVerified: e.INBOUND_AUTHRESULTS_VERIFIED,
      mailgunApiBaseUrl: e.MAILGUN_BASE_URL,
      mailgunApiKey: orNull(e.MAILGUN_API_KEY),
    },
    outbound: {
      brevoApiKey: orNull(e.BREVO_API_KEY), brevoWebhookToken: orNull(e.BREVO_WEBHOOK_TOKEN),
      sesRegion: e.SES_REGION ?? null, sesConfigurationSet: e.SES_CONFIGURATION_SET ?? null,
      sesSnsTopicArn: e.SES_SNS_TOPIC_ARN ?? null, sesMaxSendRate: e.SES_MAX_SEND_RATE ?? null,
      sesDailyQuota: e.SES_DAILY_QUOTA,
      awsAccessKeyId: e.AWS_ACCESS_KEY_ID ?? null, awsSecretAccessKey: e.AWS_SECRET_ACCESS_KEY ?? null,
      fallbackProviders: Object.freeze([
        // `fake` models Brevo's wire, so a non-brevo, non-ses active provider still lists neither twice.
        ...(e.PROVIDER_OUTBOUND !== 'brevo' && e.PROVIDER_OUTBOUND !== 'fake' && orNull(e.BREVO_WEBHOOK_TOKEN) ? ['brevo' as const] : []),
        ...(e.PROVIDER_OUTBOUND !== 'ses' && e.SES_REGION && e.SES_SNS_TOPIC_ARN ? ['ses' as const] : []),
      ]),
    },
    google: {
      clientId: orNull(e.GOOGLE_OAUTH_CLIENT_ID), clientSecret: orNull(e.GOOGLE_OAUTH_CLIENT_SECRET),
      refreshToken: orNull(e.GOOGLE_OAUTH_REFRESH_TOKEN), rootFolderId: orNull(e.GOOGLE_DRIVE_ROOT_FOLDER_ID),
    },
    zoho: {
      clientId: orNull(e.ZOHO_CLIENT_ID), clientSecret: orNull(e.ZOHO_CLIENT_SECRET),
      refreshToken: orNull(e.ZOHO_REFRESH_TOKEN), teamFolderId: orNull(e.ZOHO_TEAM_FOLDER_ID),
    },
    driveConnect: {
      enabled: e.GOOGLE_CONNECT_ENABLED,
      tokenKek: orNull(e.TOKEN_KEK),
      kmsProvider: e.PROVIDER_KMS,
      stateTtlSeconds: e.OAUTH_STATE_TTL_SECONDS,
      quotaHeadroomBytes: e.DRIVE_QUOTA_HEADROOM_BYTES,
      pkceSecret: e.OAUTH_PKCE_SECRET && e.OAUTH_PKCE_SECRET.trim() !== '' ? e.OAUTH_PKCE_SECRET : e.SESSION_SECRET,
      // architecture §1.5: computed ONCE, here — never assembled at the call site. https base URL
      // (production/staging/test, per that section's table) gets the ordinary form; a plain-http
      // base URL (local development only) gets Google's required LITERAL 127.0.0.1 loopback form.
      redirectUri: e.APP_BASE_URL.startsWith('https://')
        ? `${e.APP_BASE_URL}/api/integrations/drive/callback`
        : `http://127.0.0.1:${e.PORT}/api/integrations/drive/callback`,
      oauth: {
        authorizeUrl: orNull(e.GOOGLE_OAUTH_AUTHORIZE_URL) ?? 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: orNull(e.GOOGLE_OAUTH_TOKEN_URL) ?? 'https://oauth2.googleapis.com/token',
        revokeUrl: orNull(e.GOOGLE_OAUTH_REVOKE_URL) ?? 'https://oauth2.googleapis.com/revoke',
      },
      gdrive: { baseUrl: orNull(e.GDRIVE_BASE_URL), uploadUrl: orNull(e.GDRIVE_UPLOAD_URL) },
    },
    sessionSecret: e.SESSION_SECRET,
    lanes: {
      publicLink: e.LANE_PUBLIC_LINK_ENABLED,
      privateShare: e.LANE_PRIVATE_SHARE_ENABLED,
      attachment: e.LANE_ATTACHMENT_ENABLED,
    },
    limits: {
      attachmentMaxBytes: e.ATTACHMENT_MAX_BYTES,
      shareSoftThreshold: e.SHARE_SOFT_THRESHOLD,
      sharePacePerMinute: e.SHARE_PACE_PER_MINUTE,
      pendingSubscriberTtlDays: e.PENDING_SUBSCRIBER_TTL_DAYS,
      rawInboundTtlDays: e.RAW_INBOUND_TTL_DAYS,
      outboundSendsTtlDays: e.OUTBOUND_SENDS_TTL_DAYS,
      consentRetentionYears: e.CONSENT_EVIDENCE_RETENTION_YEARS,
      jobsTtlDays: e.JOBS_TTL_DAYS,
      rateCountersTtlHours: e.RATE_COUNTERS_TTL_HOURS,
      uploadQuotaBytesPerTenant: e.UPLOAD_QUOTA_BYTES_PER_TENANT,
      uploadMaxFilesPerTenant: e.UPLOAD_MAX_FILES_PER_TENANT,
    },
    rate: {
      windowSeconds: e.RATE_WINDOW_SECONDS,
      sender: e.RATE_LIMIT_SENDER,
      tenant: e.RATE_LIMIT_TENANT,
      file: e.RATE_LIMIT_FILE,
      senderTenant: e.RATE_LIMIT_SENDER_TENANT,
      platform: e.RATE_LIMIT_PLATFORM,
      domainTenant: e.RATE_LIMIT_DOMAIN_TENANT,
      quarantineAuditCeiling: e.QUARANTINE_AUDIT_CEILING,
      preauthDomainPerHour: e.RATE_PREAUTH_DOMAIN_PER_HOUR,
    },
    blobFsRoot: e.BLOB_FS_ROOT,
    blobS3: {
      endpoint: orNull(e.BLOB_S3_ENDPOINT), region: orNull(e.BLOB_S3_REGION), bucket: orNull(e.BLOB_S3_BUCKET),
      accessKeyId: orNull(e.BLOB_S3_ACCESS_KEY_ID), secretAccessKey: orNull(e.BLOB_S3_SECRET_ACCESS_KEY),
      forcePathStyle: e.BLOB_S3_FORCE_PATH_STYLE,
    },
    worker: {
      batchSize: e.WORKER_BATCH_SIZE, idleMs: e.WORKER_IDLE_MS, staleAfterMs: e.JOB_STALE_AFTER_MS,
      purgeIntervalMs: e.PURGE_INTERVAL_MS, digestCheckIntervalMs: e.DIGEST_CHECK_INTERVAL_MS,
      livenessFilePath: e.WORKER_LIVENESS_FILE_PATH,
    },
    billing: {
      enabled: e.BILLING_ENABLED,
      paymentProvider: e.PAYMENT_PROVIDER,
      vatRateBp: e.BILLING_VAT_RATE_BP,
      checkIntervalMs: e.BILLING_CHECK_INTERVAL_MS,
    },
    broadcast: {
      dailyCap: e.BROADCAST_DAILY_CAP,
      reservePercent: e.BROADCAST_TRANSACTIONAL_RESERVE_PERCENT,
      rescueCheckIntervalMs: e.RESCUE_CHECK_INTERVAL_MS,
      windowStartHour: e.BROADCAST_WINDOW_START_HOUR,
      sendBatch: e.BROADCAST_SEND_BATCH,
      cancelWindowSeconds: e.BROADCAST_CANCEL_WINDOW_SECONDS,
      staleSendingMinutes: e.BROADCAST_STALE_SENDING_MINUTES,
      maxSendAttempts: e.BROADCAST_MAX_SEND_ATTEMPTS,
      linkAllowlist: Object.freeze(
        e.BROADCAST_LINK_ALLOWLIST.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean)),
      bounceSuppressionDays: e.BOUNCE_SUPPRESSION_DAYS,
      restPause: e.BROADCAST_REST_PAUSE,
      automationCheckIntervalMs: e.AUTOMATION_CHECK_INTERVAL_MS,
    },
    delivery: { webhookPathSecret: e.DELIVERY_WEBHOOK_PATH_SECRET },
    canary: {
      intervalMs: e.CANARY_INTERVAL_MS,
      recipientEmail: e.PROVIDER_OUTBOUND === 'ses' && e.CANARY_RECIPIENT_EMAIL === CANARY_DEFAULT_RECIPIENT
        ? SES_SIMULATOR_SUCCESS : e.CANARY_RECIPIENT_EMAIL,
      fetchProxyUrl: orNull(e.CANARY_FETCH_PROXY_URL),
      throughputFloorKBps: e.CANARY_THROUGHPUT_FLOOR_KBPS,
      fetchAllowedHosts: Object.freeze(
        e.CANARY_FETCH_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter((h) => h.length > 0)),
    },
    alerts: {
      operatorEmail: orNull(e.OPERATOR_ALERT_EMAIL),
      webhookUrl: orNull(e.OPERATOR_ALERT_WEBHOOK_URL),
      webhookSecret: orNull(e.OPERATOR_ALERT_WEBHOOK_SECRET),
      quarantineRateThreshold: e.ALERT_QUARANTINE_RATE_THRESHOLD,
      preauthVolumeThreshold: e.ALERT_PREAUTH_VOLUME_THRESHOLD,
      windowSeconds: e.ALERT_WINDOW_SECONDS,
    },
    imports: {
      // O15: the first-contact mail to imported addresses stays OFF in production until counsel
      // answers. An explicit value always wins, so a deployment can still opt in deliberately.
      commitEnabled: e.IMPORT_COMMIT_ENABLED ?? (e.NODE_ENV === 'test' || (e.NODE_ENV === 'development' && !isLiveDeployment(e))),
      xlsxEnabled: e.IMPORT_XLSX_ENABLED,
      maxBytesCsv: e.IMPORT_MAX_BYTES_CSV, maxBytesXlsx: e.IMPORT_MAX_BYTES_XLSX,
      maxRows: e.IMPORT_MAX_ROWS, maxColumns: e.IMPORT_MAX_COLUMNS, maxCellChars: e.IMPORT_MAX_CELL_CHARS,
      maxTotalChars: e.IMPORT_MAX_TOTAL_CHARS, uploadsPerHour: e.IMPORT_UPLOADS_PER_HOUR,
      parseTimeoutMs: e.IMPORT_PARSE_TIMEOUT_MS, maxStagedPerTenant: e.IMPORT_MAX_STAGED_PER_TENANT,
      stagedTtlHours: e.IMPORT_STAGED_TTL_HOURS, readyTtlDays: e.IMPORT_READY_TTL_DAYS,
      invitesPerTenantPerDay: e.IMPORT_INVITES_PER_TENANT_PER_DAY,
      firstWaveMax: e.IMPORT_FIRST_WAVE_MAX, firstWavePct: e.IMPORT_FIRST_WAVE_PCT,
      waveHoldHours: e.IMPORT_WAVE_HOLD_HOURS,
      breaker: {
        bouncePct: e.IMPORT_BREAKER_BOUNCE_PCT, bounceMinSent: e.IMPORT_BREAKER_BOUNCE_MIN_SENT,
        objectionPct: e.IMPORT_BREAKER_OBJECTION_PCT, objectionMinEvents: e.IMPORT_BREAKER_OBJECTION_MIN_EVENTS,
      },
      lowConfirmFlagPct: e.IMPORT_LOW_CONFIRM_FLAG_PCT,
      manualPreviewPerHour: e.IMPORT_MANUAL_PREVIEW_PER_HOUR,
      inviteGraceMinutes: e.IMPORT_INVITE_GRACE_MINUTES,
      roleLocalParts: Object.freeze(splitList(e.IMPORT_ROLE_LOCALPARTS)),
      groupReservedWords: Object.freeze(splitList(e.GROUP_RESERVED_WORDS)),
      contactHmac: {
        keys: Object.freeze(parseHmacKeys(e.CONTACT_HMAC_KEYS) ?? {}),
        currentKeyId: e.CONTACT_HMAC_CURRENT_KEY_ID,
      },
    },
    assistant: {
      enabled: e.ASSISTANT_ENABLED,
      openai: { apiKey: orNull(e.OPENAI_API_KEY), projectId: orNull(e.OPENAI_PROJECT_ID), orgId: orNull(e.OPENAI_ORG_ID), baseUrl: e.OPENAI_BASE_URL },
      model: routes0.setup.model, effort: routes0.setup.effort as Env['ASSISTANT_EFFORT'], models: routes0, maxOutputTokens: e.ASSISTANT_MAX_OUTPUT_TOKENS,
      priceTable: Object.freeze(parsePriceTable(e.ASSISTANT_PRICE_TABLE_JSON) ?? {}),
      providerIdKeys: Object.freeze(e.ASSISTANT_PROVIDER_ID_KEYS ? parseHmacKeys(e.ASSISTANT_PROVIDER_ID_KEYS) ?? {} : {}),
      providerIdCurrentKeyId: orNull(e.ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID),
      providerZdr: e.ASSISTANT_PROVIDER_ZDR,
      platformDailyBudgetMicros: e.ASSISTANT_PLATFORM_DAILY_BUDGET_MICROUSD,
      setupFloorMicros: e.ASSISTANT_SETUP_FLOOR_MICROUSD,
      turnDeadlineMs: e.ASSISTANT_TURN_DEADLINE_MS, watchdogGraceMs: e.ASSISTANT_WATCHDOG_GRACE_MS,
      ownerMessageMaxChars: e.ASSISTANT_OWNER_MESSAGE_MAX_CHARS, turnsPerHour: e.ASSISTANT_TURNS_PER_HOUR,
      conversationRetentionDays: e.ASSISTANT_CONVERSATION_RETENTION_DAYS,
    },
  });
}

const splitList = (v: string): string[] => v.split(',').map((x) => x.trim()).filter((x) => x.length > 0);

/** `{keyId: base64}` with every key at least 32 bytes; `null` when the JSON is not of that shape. */
export function parseHmacKeys(json: string): Record<string, string> | null {
  try {
    const v = JSON.parse(json) as unknown;
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    const out: Record<string, string> = {};
    for (const [id, key] of Object.entries(v as Record<string, unknown>)) {
      if (id.trim() === '' || typeof key !== 'string' || Buffer.from(key, 'base64').length < 32) return null;
      out[id] = key;
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch { return null; }
}

/**
 * FT-2 Phase 1a: import re-invite suppression rests on the contact HMAC. A tombstone keyed by the
 * PUBLISHED development key proves nothing, so a live deployment (production, or any non-test
 * environment with a live provider or a public origin) is refused at boot rather than at the first
 * import. Kept out of `parseConfig` on purpose: the many fixtures that assemble a "good production
 * env" would each need the key, and the one process that must enforce it is the boot entry point.
 */
export function assertContactHmacKeysNotDev(env: NodeJS.ProcessEnv | Record<string, unknown>): void {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) return;            // parseConfig reports the real problem
  const e = parsed.data;
  const live = e.NODE_ENV === 'production' || (isLiveDeployment(e) && e.NODE_ENV !== 'test');
  if (live && e.CONTACT_HMAC_KEYS === DEV_CONTACT_HMAC_KEYS) {
    throw new ConfigError(
      'invalid configuration:\n  - CONTACT_HMAC_KEYS is the published development key: set a real key '
      + 'set on a live deployment (import re-invite suppression rests on it)', { issues: ['CONTACT_HMAC_KEYS'] });
  }
}

/** Boot entry point. The only call site is `main.ts`. */
export const loadConfig = (): Config => {
  const config = parseConfig(process.env);
  assertContactHmacKeysNotDev(process.env);
  return config;
};
