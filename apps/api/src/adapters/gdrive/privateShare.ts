/**
 * apps/api/src/adapters/gdrive/privateShare.ts — the real Google Drive adapter.
 *
 * NOT EXERCISED IN THIS ENVIRONMENT (no credentials, no reachable Google endpoint). It is thin
 * and honest: no method returns a plausible success without a real API response, and a missing
 * refresh token throws `AuthError` on the first call.
 *
 * Two facts from the decision record that this file must not get wrong (ADV1, `lessons.md`):
 *   - the identity is a real Google USER account via an OAuth refresh token, NEVER a service
 *     account (service accounts have had zero Drive storage quota since 2023-06-01);
 *   - the scope is `drive.file` and ONLY `drive.file` — non-sensitive, no verification, no CASA.
 *     It is sufficient because the platform creates every file it later copies and shares.
 *
 * `ShareQuotaExceededError` is raised for the share-velocity ERROR CLASS, matched on reason
 * codes and a configurable pattern list — never on a share count we counted ourselves
 * (`docs/lessons.md` 2026-09-07: "~350 is not a number").
 */
import { randomUUID } from 'node:crypto';
import { googleErrorTokens, type GoogleErrorBody } from './errorReasons.ts';
import type { BlobRef, ExternalRef, PrivateSharePort, StorageAccountRef } from '../../ports/types.ts';
import {
  AuthError, NotFoundError, PermanentError, RateLimitedError, ShareQuotaExceededError,
  StorageExhaustedError, TransientError,
} from '../../lib/errors.ts';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/** Reason codes / messages that mean "this object will take no more shares". UNVERIFIED shapes. */
export const SHARE_QUOTA_PATTERNS: RegExp[] = [
  /sharingRateLimitExceeded/i,
  /shareRateLimitExceeded/i,
  /you have reached the (sharing|share) limit/i,
  /too many (people|users) have been given access/i,
];

/**
 * RT5-05 / QA3-02: Google's OWN `reason` codes for "this specific object has taken too many
 * shares" — the share-VELOCITY condition the Sharing Engine reacts to by rotating to a fresh
 * copy. `userRateLimitExceeded` is grouped here deliberately (architecture's fix-round decision,
 * `docs/design/13-orchestrator-decisions.md` Round 14): both are per-object/per-call throttles a
 * rotation resolves, neither is "this account has no space left" — which is why `reason` is
 * checked EXACTLY, never by substring, against Google's own error `errors[].reason` field.
 */
const SHARE_QUOTA_REASONS = new Set(['sharingRateLimitExceeded', 'shareRateLimitExceeded', 'userRateLimitExceeded']);

/**
 * RT6-02 (`docs/review/35-red-team-drive-pass2.md`, R15-2 `docs/design/13-…md` Round 15): Google's
 * CURRENT unified error envelope for "this account's own storage is full" carries no `errors[]`
 * array at all — `{ error: { code: 403, message: "...storage quota has been exceeded...",
 * status: 'RESOURCE_EXHAUSTED' } }` — so a classifier that reads `errors[].reason` ONLY never
 * fires for it. The sibling share-quota branch below already matches Google's message TEXT as
 * well as its reason codes; the storage-quota branch must have the SAME breadth, or the condition
 * with the narrower detector is the one that silently regresses the next time Google changes its
 * error shape (which is exactly what happened here).
 */
const STORAGE_QUOTA_MESSAGE_PATTERNS: RegExp[] = [
  /storage quota/i,
  /no storage space left/i,
];
/** Corroborates (never decides) a classification — see `fail` (R16-3 / RT7-02). */
const STORAGE_QUOTA_STATUS = 'RESOURCE_EXHAUSTED';
/** Sharing-limit prose in the modern envelope, where there is no `errors[].reason` to match. */
const SHARING_TEXT = /sharing (rate )?(limit|quota)|user rate limit|too many (people|users)/i;

export type GDriveConfig = {
  clientId: string | null;
  clientSecret: string | null;
  refreshToken: string | null;
  /**
   * Resolve a `BlobRef` to its bytes. The port hands adapters a HANDLE, not a buffer
   * (`ports/types.ts`), so the adapter that actually needs the bytes is the one that reads them
   * — and nothing upstream has to hold a large file in memory to pass it along. Composed in
   * `composition.ts`; absent means `upload` refuses rather than inventing an empty file.
   */
  readBlob?: (ref: BlobRef) => Promise<Buffer>;
  baseUrl?: string;
  uploadUrl?: string;
  tokenUrl?: string;
  sharePatterns?: RegExp[];
  /**
   * ADV4 / architecture §2's credential resolver seam: when set, every call resolves its access
   * token PER STORAGE ACCOUNT ROW through this function instead of the single static
   * clientId/clientSecret/refreshToken flow below — `domain/integrations/driveCredentials.ts`'s
   * resolver is the real implementation, composed in `composition.ts`. Its own in-memory cache
   * and expiry live entirely on the OTHER side of this seam; this adapter caches nothing about a
   * token it did not mint itself. Omitted (every deployment before this tier, and the CENTRAL
   * account's own canary/lane-provisioning call sites that pass no per-call account), the
   * original single-account static flow is unchanged byte-for-byte — this is a strictly additive
   * change to an already-shipped adapter.
   */
  getAccessToken?: (storageAccountId: string) => Promise<string>;
};

type DriveError = GoogleErrorBody;

export function createGDrivePrivateShare(config: GDriveConfig): PrivateSharePort {
  const baseUrl = config.baseUrl ?? 'https://www.googleapis.com/drive/v3';
  const uploadUrl = config.uploadUrl ?? 'https://www.googleapis.com/upload/drive/v3';
  const tokenUrl = config.tokenUrl ?? 'https://oauth2.googleapis.com/token';
  const patterns = config.sharePatterns ?? SHARE_QUOTA_PATTERNS;

  let accessToken: { value: string; expiresAt: number } | null = null;

  async function token(storageAccountId: string): Promise<string> {
    // The multi-account seam: per-account resolution, its own cache and expiry (see the
    // `getAccessToken` doc comment on `GDriveConfig` above).
    if (config.getAccessToken) return config.getAccessToken(storageAccountId);

    if (!config.clientId || !config.clientSecret || !config.refreshToken) {
      throw new AuthError('gdrive', 'Google OAuth credentials are not configured (a USER account refresh token, scope drive.file)');
    }
    if (accessToken && accessToken.expiresAt > Date.now() + 30_000) return accessToken.value;

    let res: Response;
    try {
      res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.clientId, client_secret: config.clientSecret,
          refresh_token: config.refreshToken, grant_type: 'refresh_token',
        }),
      });
    } catch (cause) { throw new TransientError('gdrive', `token request failed: ${String(cause)}`); }

    if (!res.ok) throw new AuthError('gdrive', `token endpoint returned ${res.status}`);
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) throw new AuthError('gdrive', 'token endpoint returned no access_token');
    accessToken = { value: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
    return accessToken.value;
  }

  /**
   * Map one Drive failure into the closed vocabulary. Never maps to a success.
   *
   * Order (R16-3 / RT7-02, `docs/review/37-red-team-drive-pass3.md`; builds on RT5-05/QA3-02 and
   * RT6-02): (1) HTTP 429 is `RateLimitedError`, always, first; (2) Google's OWN exact
   * `errors[].reason` (never a substring regex: the regex RT5-05 replaced matched
   * `storageQuotaExceeded` as a throttle) -- sharing/user-rate reasons rotate, `storageQuotaExceeded`
   * is a full Drive; (3) the modern unified envelope, where a storage signal needs storage-quota
   * TEXT (a bare `RESOURCE_EXHAUSTED` is the status for EVERY exhausted quota and is only
   * corroboration); then auth. Every condition has a specific detector in BOTH envelopes
   * (`gdrive-oauth.contract.test.ts` carries the four-conditions-by-two-envelopes table).
   */
  async function fail(res: Response, what: string): Promise<never> {
    let body: DriveError = {};
    try { body = (await res.json()) as DriveError; } catch { /* body may be empty */ }
    const errorEntries = body.error?.errors ?? [];
    const reasonList = errorEntries.map((e) => e.reason ?? '').filter(Boolean);
    const reasons = errorEntries.map((e) => `${e.reason ?? ''} ${e.message ?? ''}`).join(' ');
    const text = `${body.error?.message ?? ''} ${reasons}`.trim();
    const status = body.error?.status;

    // R16-3 / RT7-02: the classification order is the contract. A generic, shared status
    // (`RESOURCE_EXHAUSTED`, which Google pairs with EVERY exhausted quota) may corroborate a
    // classification; it never overrides a specific reason and never turns a 429 into "full".
    //
    // 1. HTTP 429 is a throttle, always, first.
    if (res.status === 429) {
      throw new RateLimitedError('gdrive', Number(res.headers.get('retry-after') ?? 60) * 1000, { what, status: res.status });
    }
    // 2. Google's own EXACT reasons: the share-velocity ones rotate the copy (the Sharing Engine's
    //    mechanism); `storageQuotaExceeded` is a full Drive.
    if (reasonList.some((r) => SHARE_QUOTA_REASONS.has(r))) {
      throw new ShareQuotaExceededError('gdrive', { what, text, status: res.status });
    }
    if (reasonList.includes('storageQuotaExceeded')) {
      throw new StorageExhaustedError('gdrive', { what, text, status: res.status });
    }
    // 3. The modern envelope (no `errors[]`): a storage signal needs storage-quota TEXT; the bare
    //    status alone is never one. `RESOURCE_EXHAUSTED` with sharing text is a share limit;
    //    with neither it is a retryable throttle, never storage.
    const exhausted = status === STORAGE_QUOTA_STATUS;
    if ((exhausted || res.status === 403) && STORAGE_QUOTA_MESSAGE_PATTERNS.some((p) => p.test(text))) {
      throw new StorageExhaustedError('gdrive', { what, text, status: res.status });
    }
    if (patterns.some((p) => p.test(text)) || (exhausted && SHARING_TEXT.test(text))) {
      throw new ShareQuotaExceededError('gdrive', { what, text, status: res.status });
    }
    if (exhausted) {
      throw new RateLimitedError('gdrive', Number(res.headers.get('retry-after') ?? 60) * 1000, { what, status: res.status });
    }

    if (res.status === 404 || reasonList.includes('notFound')) throw new NotFoundError('gdrive', what);

    if (res.status === 401 || res.status === 403) {
      // 403 is overloaded on Drive: it also carries plain API throttling (never storage quota —
      // that reason was already claimed above, so nothing below can re-catch it as this).
      if (reasonList.includes('rateLimitExceeded')) throw new RateLimitedError('gdrive', 60_000, { what, text });
      // RT6-05 (`docs/review/35-red-team-drive-pass2.md`): `status` (an HTTP status code, never
      // provider prose) travels in `detail` so `engine.ts#recordAccountDegradation` can write it
      // to the audit trail WITHOUT re-serialising `text` — the provider's own, possibly
      // attacker-influenced, error body — into `audit_log.detail`. `text` stays in the
      // thrown error's `detail` (R16-4: NOT in its `message`, which `queue.fail` persists to
      // `jobs.last_error`) for debugging only; no sink renders `detail.text`.
      // R18-1 / R19-1: `reasons` is Google's own machine vocabulary from BOTH envelopes (`errors[].reason`,
      // `error.status`, `error.details[].reason`) (a short machine token, never
      // prose), so `engine.ts` can tell an account/domain-level 403 from a per-recipient one
      // WITHOUT reading `text`.
      throw new AuthError('gdrive', `${what} rejected (HTTP ${res.status})`, { what, status: res.status, text, reasons: googleErrorTokens(body) });
    }
    if (res.status >= 500) throw new TransientError('gdrive', `${what} returned ${res.status}`);
    throw new PermanentError('gdrive', `${what} returned HTTP ${res.status}`, { what, status: res.status, text }, { status: res.status });
  }

  return {
    provider: 'gdrive',

    /**
     * `files.create` with `uploadType=multipart` — the documented shape for "metadata + bytes in
     * one request" (`research/05 §1`). UNVERIFIED against a live account: there are no
     * credentials in this environment, so what is asserted below is that the REQUEST we build
     * matches the documented shape, never that Google accepted it. Phase 9 re-records it.
     *
     * `drive.file` is sufficient for this call precisely because we are CREATING the file
     * (ADV1): the scope grants access to files the app itself created, which is every file this
     * adapter will ever copy, share or delete.
     */
    async upload(input: { blob: BlobRef; name: string; folder: string; account: StorageAccountRef }) {
      if (!config.readBlob) {
        throw new PermanentError('gdrive', 'the gdrive adapter was composed without a blob reader');
      }
      const bearer = await token(input.account.id);
      const bytes = await config.readBlob(input.blob);

      // The parent is the storage ACCOUNT's root folder — resolved per account row (ADV4), never
      // from a global env var read down here.
      const metadata = {
        name: input.name,
        ...(input.account.rootFolderId ? { parents: [input.account.rootFolderId] } : {}),
        // Drive has no folder-per-tenant requirement of its own; the path is carried as an app
        // property so a human auditing the central account can see whose file this is.
        appProperties: { swenllyFolder: input.folder },
      };

      const boundary = `swenlly-${randomUUID()}`;
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`, 'utf8'),
        Buffer.from(JSON.stringify(metadata), 'utf8'),
        Buffer.from(`\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8'),
        bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
      ]);

      const res = await fetch(`${uploadUrl}/files?uploadType=multipart&supportsAllDrives=true`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': `multipart/related; boundary=${boundary}`,
        },
        body: new Blob([body as unknown as ArrayBuffer]),
      }).catch((cause: unknown) => { throw new TransientError('gdrive', `files.create failed: ${String(cause)}`); });

      if (!res.ok) await fail(res, 'files.create');
      const json = (await res.json()) as { id?: string };
      if (!json.id) throw new PermanentError('gdrive', 'files.create returned no id');
      return { storageAccountId: input.account.id, externalId: json.id };
    },

    async copy(ref: ExternalRef, name: string) {
      const bearer = await token(ref.storageAccountId);
      const res = await fetch(`${baseUrl}/files/${encodeURIComponent(ref.externalId)}/copy?supportsAllDrives=true`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      }).catch((cause: unknown) => { throw new TransientError('gdrive', `copy failed: ${String(cause)}`); });
      if (!res.ok) await fail(res, 'files.copy');
      const json = (await res.json()) as { id?: string };
      if (!json.id) throw new PermanentError('gdrive', 'files.copy returned no id');
      return { storageAccountId: ref.storageAccountId, externalId: json.id };
    },

    async addViewer(ref: ExternalRef, email: string) {
      const bearer = await token(ref.storageAccountId);
      const res = await fetch(
        `${baseUrl}/files/${encodeURIComponent(ref.externalId)}/permissions?sendNotificationEmail=true&supportsAllDrives=true`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
          body: JSON.stringify({ role: 'reader', type: 'user', emailAddress: email }),
        },
      ).catch((cause: unknown) => { throw new TransientError('gdrive', `permissions.create failed: ${String(cause)}`); });
      if (!res.ok) await fail(res, 'permissions.create');
      const json = (await res.json()) as { id?: string };
      if (!json.id) throw new PermanentError('gdrive', 'permissions.create returned no id');
      return { permissionId: json.id, openUrl: `https://drive.google.com/file/d/${ref.externalId}/view` };
    },

    async revokeViewer(ref: ExternalRef, permissionId: string) {
      const bearer = await token(ref.storageAccountId);
      const res = await fetch(
        `${baseUrl}/files/${encodeURIComponent(ref.externalId)}/permissions/${encodeURIComponent(permissionId)}`,
        { method: 'DELETE', headers: { authorization: `Bearer ${bearer}` } },
      ).catch((cause: unknown) => { throw new TransientError('gdrive', `permissions.delete failed: ${String(cause)}`); });
      if (!res.ok && res.status !== 404) await fail(res, 'permissions.delete');
    },

    async delete(ref: ExternalRef) {
      const bearer = await token(ref.storageAccountId);
      const res = await fetch(`${baseUrl}/files/${encodeURIComponent(ref.externalId)}`, {
        method: 'DELETE', headers: { authorization: `Bearer ${bearer}` },
      }).catch((cause: unknown) => { throw new TransientError('gdrive', `files.delete failed: ${String(cause)}`); });
      if (!res.ok && res.status !== 404) await fail(res, 'files.delete');
    },
  };
}
