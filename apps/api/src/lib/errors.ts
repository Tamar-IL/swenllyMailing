/**
 * apps/api/src/lib/errors.ts — the closed error vocabulary (architecture §3.2).
 *
 * Adapters map every provider-specific failure into ONE of these. The domain never sees an HTTP
 * status, a provider error code, or a raw `fetch` rejection: it sees a class it can branch on.
 * That is what makes the Sharing Engine's `ShareQuotaExceededError` branch (§4.2) testable
 * against a fake, and what stops "retry on 5xx" logic from leaking into business code.
 *
 * The rule for adapter authors: if you cannot map a failure confidently, map it to
 * `PermanentError` — never to a success, and never to `TransientError` (which would retry a
 * request that can never succeed).
 */

export type ProviderErrorCode =
  | 'auth'
  | 'credential_revoked'
  | 'rate_limited'
  | 'provider_suspended'
  | 'share_quota_exceeded'
  | 'storage_quota_exceeded'
  | 'not_found'
  | 'payload_too_large'
  | 'transient'
  | 'permanent';

/** Base class for everything this codebase throws deliberately. */
export class AppError extends Error {
  readonly code: string;
  readonly detail: Readonly<Record<string, unknown>>;
  constructor(code: string, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.detail = Object.freeze({ ...detail });
  }
}

/** A provider failure, normalized. `retryable` is what the job layer branches on. */
export class ProviderError extends AppError {
  readonly provider: string;
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;
  constructor(
    code: ProviderErrorCode,
    provider: string,
    message: string,
    opts: { retryable?: boolean; retryAfterMs?: number | null; detail?: Record<string, unknown> } = {},
  ) {
    super(code, message, opts.detail ?? {});
    this.provider = provider;
    this.retryable = opts.retryable ?? false;
    this.retryAfterMs = opts.retryAfterMs ?? null;
  }
}

/** Credentials are missing, wrong, or revoked. Never retried — retrying cannot fix it. */
export class AuthError extends ProviderError {
  constructor(provider: string, message = 'provider rejected our credentials', detail?: Record<string, unknown>) {
    super('auth', provider, message, { retryable: false, ...(detail ? { detail } : {}) });
  }
}

/**
 * architecture §2.5: raised by the OAuth client for `invalid_grant` on a REFRESH attempt, and by
 * nothing else — this is Google's definitive signal that a customer revoked/expired the grant, an
 * admin removed it, or the account itself was deleted. Deliberately NOT a subtype of `AuthError`:
 * "an `AuthError` must never be silently upgraded to a revocation" (the architecture's own words)
 * is a rule about two DIFFERENT classes, not two severities of the same one — an ordinary Drive
 * 401/403 (a transient auth blip, a single-object permission issue) stays `AuthError` and moves
 * the account to `degraded`, never `revoked`.
 */
export class CredentialRevokedError extends ProviderError {
  constructor(provider: string, message = 'the stored credential has been revoked', detail?: Record<string, unknown>) {
    super('credential_revoked', provider, message, { retryable: false, ...(detail ? { detail } : {}) });
  }
}

/** The provider asked us to slow down. `retryAfterMs` feeds `jobs.run_after` directly. */
export class RateLimitedError extends ProviderError {
  constructor(provider: string, retryAfterMs: number, detail?: Record<string, unknown>) {
    super('rate_limited', provider, `${provider} rate limited us`, {
      retryable: true, retryAfterMs, ...(detail ? { detail } : {}),
    });
  }
}

/**
 * R20-5: the provider paused sending for the WHOLE ACCOUNT (SES `SendingPausedException` /
 * `AccountSuspendedException`). This is not a recipient's failure and not a retry-with-backoff
 * condition: every later send will be refused the same way, so the broadcast dispatcher treats it
 * as a platform halt (release the claimed recipient, record the halt, page the operator once) and
 * never burns recipients into `failed`/`dead` one at a time. Retryable in the QUEUE sense — a job
 * that is not a broadcast backs off and tries again — because the operator may clear the pause.
 */
export class ProviderSuspendedError extends ProviderError {
  constructor(provider: string, detail?: Record<string, unknown>, retryAfterMs = 15 * 60_000) {
    super('provider_suspended', provider, `${provider} has paused sending for this account`, {
      retryable: true, retryAfterMs, ...(detail ? { detail } : {}),
    });
  }
}

/**
 * The one the Sharing Engine reacts to (§4.2). Raised for the provider's share-velocity
 * error CLASS — matched on reason codes, never on a share count we counted ourselves
 * (`docs/lessons.md`, 2026-09-07: "~350 is not a number").
 */
export class ShareQuotaExceededError extends ProviderError {
  constructor(provider: string, detail?: Record<string, unknown>) {
    super('share_quota_exceeded', provider, `${provider} refused a further share on this object`, {
      retryable: false, ...(detail ? { detail } : {}),
    });
  }
}

/**
 * RT5-05 / QA3-02 (`docs/design/17-drive-connection-architecture.md` §2.5's quota row): the
 * account's OWN storage is full (Google's `storageQuotaExceeded` reason on an upload) — this is
 * NOT an auth failure and NOT the share-velocity condition `ShareQuotaExceededError` names.
 * Retrying the identical upload can never succeed until the customer frees space, so the account
 * moves to `degraded` (never `revoked` — the credential itself is fine) and the caller must fall
 * back to a real delivery rather than retry the same account forever.
 *
 * The code is `storage_quota_exceeded`, not a shorter synonym: it is written verbatim to
 * `storage_accounts.last_error_code` (architecture §2.1), and the dashboard's own error-copy
 * lookup (`apps/web`) matches any code containing "quota" (case-insensitive) to render UX §6.5's
 * "הדרייב שלכם מלא" card — the string is part of that contract, not free text.
 */
export class StorageExhaustedError extends ProviderError {
  constructor(provider: string, detail?: Record<string, unknown>) {
    super('storage_quota_exceeded', provider, `${provider} reports no storage space left on this account`, {
      retryable: false, ...(detail ? { detail } : {}),
    });
  }
}

export class NotFoundError extends ProviderError {
  constructor(provider: string, what: string, detail?: Record<string, unknown>) {
    super('not_found', provider, `${provider} has no such ${what}`, {
      retryable: false, ...(detail ? { detail } : {}),
    });
  }
}

export class PayloadTooLargeError extends ProviderError {
  readonly limitBytes: number;
  constructor(provider: string, limitBytes: number, detail?: Record<string, unknown>) {
    super('payload_too_large', provider, `${provider} caps this request at ${limitBytes} bytes`, {
      retryable: false, ...(detail ? { detail } : {}),
    });
    this.limitBytes = limitBytes;
  }
}

/** Transport blips, 5xx, timeouts. The job layer retries these with backoff. */
export class TransientError extends ProviderError {
  constructor(provider: string, message: string, retryAfterMs: number | null = null, detail?: Record<string, unknown>) {
    super('transient', provider, message, { retryable: true, retryAfterMs, ...(detail ? { detail } : {}) });
  }
}

/**
 * A request that will never succeed as written (or a platform account that cannot serve it).
 *
 * WHAT THE JOB LAYER DOES WITH IT (R16-5, `docs/design/13-orchestrator-decisions.md` Round 16):
 * `queue.fail` does not special-case this class, so the job is RETRIED WITH BACKOFF until it
 * reaches `dead` -- deliberately, because a central Drive failure usually clears (space freed, a
 * credential fixed) and the evidence (RT7 pass) is that the held deliveries are then delivered.
 * What makes it *permanent* is the OPERATOR SIGNAL, not the retry: `jobs/worker.ts` raises
 * `provider.permanent_error` for it, unless a more specific alert already covered the same failure
 * (`alerted: true`).
 *
 * R16-4 / RT7-03: the typed `code` and HTTP `status` are what every sink (alert payload, audit
 * row, operator mail, webhook) may render. `message` is for in-process logs and must never carry
 * provider-authored text; adapters and the engine build it from typed fields only.
 */
export class PermanentError extends ProviderError {
  readonly status: number | null;
  /** True when a class-specific operator alert was already raised for this failure, so the
   *  worker's generic `provider.permanent_error` would only page the operator a second time. */
  readonly alerted: boolean;
  constructor(
    provider: string, message: string, detail?: Record<string, unknown>,
    typed: { code?: ProviderErrorCode; status?: number | null; alerted?: boolean } = {},
  ) {
    super(typed.code ?? 'permanent', provider, message, { retryable: false, ...(detail ? { detail } : {}) });
    this.status = typed.status ?? null;
    this.alerted = typed.alerted ?? false;
  }
}

// ---------------------------------------------------------------------------------------------
// Non-provider errors
// ---------------------------------------------------------------------------------------------

/** Thrown by `loadConfig()`. The process must not start; §7.2 "fail fast". */
export class ConfigError extends AppError {
  constructor(message: string, detail?: Record<string, unknown>) {
    super('config', message, detail ?? {});
  }
}

/**
 * A phase boundary, made loud on purpose. A classified intent with no handler must fail the job
 * visibly rather than look like a silent success — §0.3's "silently wrong success" is the
 * failure mode this whole product is built against.
 */
export class NotImplementedYetError extends AppError {
  constructor(what: string, phase: string) {
    super('not_implemented_yet', `${what} is not implemented yet (arrives in ${phase})`, { phase });
  }
}

export const isProviderError = (e: unknown): e is ProviderError => e instanceof ProviderError;
export const isRetryable = (e: unknown): boolean => isProviderError(e) && e.retryable;

/** Not a failure: this job has to wait until `until` (Shabbat, a festival). No attempt is spent. */
export class HeldUntil extends Error {
  readonly until: Date;
  constructor(until: Date) { super(`held until ${until.toISOString()}`); this.name = 'HeldUntil'; this.until = until; }
}
