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
import type { BlobRef, ExternalRef, PrivateSharePort, StorageAccountRef } from '../../ports/types.ts';
import {
  AuthError, NotFoundError, PermanentError, RateLimitedError, ShareQuotaExceededError, TransientError,
} from '../../lib/errors.ts';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/** Reason codes / messages that mean "this object will take no more shares". UNVERIFIED shapes. */
export const SHARE_QUOTA_PATTERNS: RegExp[] = [
  /sharingRateLimitExceeded/i,
  /shareRateLimitExceeded/i,
  /you have reached the (sharing|share) limit/i,
  /too many (people|users) have been given access/i,
];

export type GDriveConfig = {
  clientId: string | null;
  clientSecret: string | null;
  refreshToken: string | null;
  baseUrl?: string;
  tokenUrl?: string;
  sharePatterns?: RegExp[];
};

type DriveError = { error?: { code?: number; message?: string; errors?: { reason?: string; message?: string }[] } };

export function createGDrivePrivateShare(config: GDriveConfig): PrivateSharePort {
  const baseUrl = config.baseUrl ?? 'https://www.googleapis.com/drive/v3';
  const uploadUrl = 'https://www.googleapis.com/upload/drive/v3';
  const tokenUrl = config.tokenUrl ?? 'https://oauth2.googleapis.com/token';
  const patterns = config.sharePatterns ?? SHARE_QUOTA_PATTERNS;

  let accessToken: { value: string; expiresAt: number } | null = null;

  async function token(): Promise<string> {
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

  /** Map one Drive failure into the closed vocabulary. Never maps to a success. */
  async function fail(res: Response, what: string): Promise<never> {
    let body: DriveError = {};
    try { body = (await res.json()) as DriveError; } catch { /* body may be empty */ }
    const reasons = (body.error?.errors ?? []).map((e) => `${e.reason ?? ''} ${e.message ?? ''}`).join(' ');
    const text = `${body.error?.message ?? ''} ${reasons}`.trim();

    if (patterns.some((p) => p.test(text))) throw new ShareQuotaExceededError('gdrive', { what, text });
    if (res.status === 401 || res.status === 403) {
      // 403 is overloaded on Drive: it carries both auth failures and rate limits.
      if (/rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(text)) {
        throw new RateLimitedError('gdrive', 60_000, { what, text });
      }
      throw new AuthError('gdrive', `${what}: ${text || res.status}`);
    }
    if (res.status === 404) throw new NotFoundError('gdrive', what);
    if (res.status === 429) throw new RateLimitedError('gdrive', Number(res.headers.get('retry-after') ?? 60) * 1000);
    if (res.status >= 500) throw new TransientError('gdrive', `${what} returned ${res.status}`);
    throw new PermanentError('gdrive', `${what} returned ${res.status}: ${text}`);
  }

  return {
    provider: 'gdrive',

    async upload(_input: { blob: BlobRef; name: string; folder: string; account: StorageAccountRef }) {
      // Phase 5 (files & lanes) wires the blob bytes through the documented
      // `uploadType=multipart` shape. There are no credentials to exercise it here, and an
      // adapter that returned a plausible ExternalRef without a real API response would be
      // exactly the "silently wrong success" this codebase is built against.
      await token();
      throw new PermanentError('gdrive', 'files.create upload is wired in Phase 5; not implemented here');
    },

    async copy(ref: ExternalRef, name: string) {
      const bearer = await token();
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
      const bearer = await token();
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
      const bearer = await token();
      const res = await fetch(
        `${baseUrl}/files/${encodeURIComponent(ref.externalId)}/permissions/${encodeURIComponent(permissionId)}`,
        { method: 'DELETE', headers: { authorization: `Bearer ${bearer}` } },
      ).catch((cause: unknown) => { throw new TransientError('gdrive', `permissions.delete failed: ${String(cause)}`); });
      if (!res.ok && res.status !== 404) await fail(res, 'permissions.delete');
    },

    async delete(ref: ExternalRef) {
      const bearer = await token();
      const res = await fetch(`${baseUrl}/files/${encodeURIComponent(ref.externalId)}`, {
        method: 'DELETE', headers: { authorization: `Bearer ${bearer}` },
      }).catch((cause: unknown) => { throw new TransientError('gdrive', `files.delete failed: ${String(cause)}`); });
      if (!res.ok && res.status !== 404) await fail(res, 'files.delete');
    },
  };
}
