/**
 * apps/api/src/adapters/zoho/publicLink.ts — the real Zoho WorkDrive adapter.
 *
 * NOT EXERCISED IN THIS ENVIRONMENT (no credentials). Thin and honest: no method returns a
 * plausible link without a real API response.
 *
 * The one quirk worth encoding now, from `research/05 §2`: WorkDrive's JSON:API endpoints return
 * **415 unless `Accept: application/vnd.api+json`** is sent. `scenarios.zohoRequiresJsonApiAccept`
 * exists to keep that header from being dropped in a refactor; the contract test asserts it.
 *
 * ADV3: the URL this returns is a LANE ARTIFACT, never the file's identity. Nothing upstream may
 * store it as the contract — `public_links` carries it and the lane registry resolves it.
 */
import type { BlobRef, ExternalRef, PublicLinkPort, StorageAccountRef } from '../../ports/types.ts';
import {
  AuthError, NotFoundError, PermanentError, RateLimitedError, TransientError,
} from '../../lib/errors.ts';

export const ZOHO_JSON_API_ACCEPT = 'application/vnd.api+json';

export type ZohoConfig = {
  clientId: string | null;
  clientSecret: string | null;
  refreshToken: string | null;
  teamFolderId: string | null;
  /** Resolve a `BlobRef` to its bytes; see the same field on the gdrive adapter for why. */
  readBlob?: (ref: BlobRef) => Promise<Buffer>;
  baseUrl?: string;
  /** WorkDrive uploads go to a SEPARATE host from the JSON:API endpoints (`research/05 §2`). */
  uploadUrl?: string;
  tokenUrl?: string;
};

export function createZohoPublicLink(config: ZohoConfig): PublicLinkPort {
  const baseUrl = config.baseUrl ?? 'https://www.zohoapis.com/workdrive/api/v1';
  const uploadUrl = config.uploadUrl ?? 'https://upload.zoho.com/workdrive-api/v1/upload';
  const tokenUrl = config.tokenUrl ?? 'https://accounts.zoho.com/oauth/v2/token';
  let accessToken: { value: string; expiresAt: number } | null = null;

  async function token(): Promise<string> {
    if (!config.clientId || !config.clientSecret || !config.refreshToken) {
      throw new AuthError('zoho', 'Zoho OAuth credentials are not configured');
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
    } catch (cause) { throw new TransientError('zoho', `token request failed: ${String(cause)}`); }
    if (!res.ok) throw new AuthError('zoho', `token endpoint returned ${res.status}`);
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) throw new AuthError('zoho', 'token endpoint returned no access_token');
    accessToken = { value: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
    return accessToken.value;
  }

  const headers = (bearer: string) => ({
    authorization: `Zoho-oauthtoken ${bearer}`,
    accept: ZOHO_JSON_API_ACCEPT,          // research/05 §2: omit this and every call is a 415
    'content-type': ZOHO_JSON_API_ACCEPT,
  });

  function fail(res: Response, what: string): never {
    if (res.status === 401 || res.status === 403) throw new AuthError('zoho', `${what} returned ${res.status}`);
    if (res.status === 404) throw new NotFoundError('zoho', what);
    if (res.status === 415) throw new PermanentError('zoho', `${what} returned 415 — the ${ZOHO_JSON_API_ACCEPT} Accept header is missing`);
    if (res.status === 429) throw new RateLimitedError('zoho', Number(res.headers.get('retry-after') ?? 60) * 1000);
    if (res.status >= 500) throw new TransientError('zoho', `${what} returned ${res.status}`);
    throw new PermanentError('zoho', `${what} returned ${res.status}`);
  }

  return {
    provider: 'zoho_workdrive',

    /**
     * WorkDrive upload (`research/05 §2`). Two documented facts this call depends on, both
     * UNVERIFIED here because there are no credentials in this environment:
     *
     *   - uploads go to a SEPARATE host (`upload.zoho.com`), not the JSON:API base, and they are
     *     `multipart/form-data` — so this is the ONE WorkDrive call that must NOT send
     *     `Content-Type: application/vnd.api+json`. The `Accept` header stays, because the
     *     RESPONSE is still JSON:API-shaped;
     *   - the destination is `parent_id`, which is the storage ACCOUNT's folder resolved per
     *     account row (ADV4) with the configured team folder as the fallback.
     *
     * Phase 9 re-records this against a live account and diffs it.
     */
    async upload(input: { blob: BlobRef; name: string; folder: string; account: StorageAccountRef }) {
      if (!config.readBlob) {
        throw new PermanentError('zoho', 'the zoho adapter was composed without a blob reader');
      }
      const parentId = input.account.rootFolderId ?? config.teamFolderId;
      if (!parentId) throw new PermanentError('zoho', 'no WorkDrive parent folder is configured for this account');

      const bearer = await token();
      const bytes = await config.readBlob(input.blob);

      const form = new FormData();
      form.append('parent_id', parentId);
      form.append('override-name-exist', 'false');
      form.append('content', new Blob([bytes as unknown as ArrayBuffer]), input.name);

      const res = await fetch(uploadUrl, {
        method: 'POST',
        // No `content-type`: `fetch` sets the multipart boundary itself, and overriding it here
        // produces a body the server cannot parse — a classic silent 400.
        headers: { authorization: `Zoho-oauthtoken ${bearer}`, accept: ZOHO_JSON_API_ACCEPT },
        body: form,
      }).catch((cause: unknown) => { throw new TransientError('zoho', `upload failed: ${String(cause)}`); });

      if (!res.ok) fail(res, 'files.upload');
      const json = (await res.json()) as {
        data?: { attributes?: { resource_id?: string; Permalink?: string } }[] | { id?: string };
      };
      // The documented response wraps a single-element array; a bare object is accepted too so a
      // shape change surfaces as a mapped PermanentError rather than a TypeError.
      const externalId = Array.isArray(json.data)
        ? json.data[0]?.attributes?.resource_id
        : (json.data as { id?: string } | undefined)?.id;
      if (!externalId) throw new PermanentError('zoho', 'upload returned no resource id');
      return { storageAccountId: input.account.id, externalId };
    },

    async createPublicLink(ref: ExternalRef, opts: { allowDownload: boolean }) {
      const bearer = await token();
      const res = await fetch(`${baseUrl}/links`, {
        method: 'POST',
        headers: headers(bearer),
        body: JSON.stringify({
          data: {
            type: 'links',
            attributes: {
              resource_id: ref.externalId,
              // UNVERIFIED (`research/05 §2`): the role_id -> permission mapping. Phase 9 confirms
              // it against a live account before Button A is claimed to work.
              role_id: '34',
              link_name: 'swenlly',
              allow_download: opts.allowDownload,
            },
          },
        }),
      }).catch((cause: unknown) => { throw new TransientError('zoho', `links.create failed: ${String(cause)}`); });
      if (!res.ok) fail(res, 'links.create');
      const json = (await res.json()) as { data?: { id?: string; attributes?: { link?: string; permalink?: string } } };
      const linkId = json.data?.id;
      const url = json.data?.attributes?.link ?? json.data?.attributes?.permalink;
      if (!linkId || !url) throw new PermanentError('zoho', 'links.create returned no link');
      return { linkId, url };
    },

    async revokeLink(linkId: string) {
      const bearer = await token();
      const res = await fetch(`${baseUrl}/links/${encodeURIComponent(linkId)}`, {
        method: 'DELETE', headers: headers(bearer),
      }).catch((cause: unknown) => { throw new TransientError('zoho', `links.delete failed: ${String(cause)}`); });
      if (!res.ok && res.status !== 404) fail(res, 'links.delete');
    },
  };
}
