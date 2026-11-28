/**
 * apps/api/test/helpers/fakeGoogleServer.ts — an in-process Google that CHECKS our work
 * (architecture §6.1), built on `test/helpers/fakeS3Server.ts`'s precedent: a fake is an
 * executable model that VERIFIES the request, not a stub that accepts anything.
 *
 * Hosts, on one `node:http` loopback server: the OAuth authorize/token/revoke endpoints AND the
 * Drive v3 surface the real adapters (`adapters/gdrive/oauthClient.ts`,
 * `adapters/gdrive/privateShare.ts`) are pointed at via the `GOOGLE_OAUTH_*_URL`/`GDRIVE_*_URL`
 * test overrides. `drive.file` semantics are modelled: any Drive operation on a file id this
 * server did not mint FOR THE CALLING ACCOUNT'S ACCESS TOKEN 404s — that is what proves the
 * adapter never assumes wider visibility than the scope actually grants.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type GoogleScenario = {
  accessDenied?: boolean;
  /** Google's documented error code for a Workspace admin blocking third-party app access
   *  (architecture §1.6's `admin_policy_enforced` row) — modelled the same way as `accessDenied`. */
  adminPolicyEnforced?: boolean;
  /** Omits drive.file from the granted scope on the authorize redirect. */
  partialGrant?: boolean;
  /** Adds an extra, unrequested scope to the granted set. */
  supersetGrant?: boolean;
  /** The token endpoint omits refresh_token on the FIRST exchange (§1.6's "no prompt=consent"
   *  failure mode — modelled here as a scenario since PKCE fidelity is exercised separately). */
  missingRefreshToken?: boolean;
  /** A REFRESH returns a fresh, DIFFERENT refresh_token too — drives the version-guarded rotation. */
  rotateRefreshToken?: boolean;
  /** A REFRESH returns 400 invalid_grant — drives the revocation-detection rule. */
  revokedGrant?: boolean;
  /** /revoke returns 503 this many times before succeeding. */
  revokeFails?: number;
  /** permissions.create on ANY one file succeeds this many times, then 403 sharingRateLimitExceeded. */
  shareCap?: number;
  /**
   * files.create (upload) fails with `storageQuotaExceeded`. `true` affects every account on this
   * server; an array of account KEYS (the same key passed to `nextAccount`/`seedAccount`) scopes
   * it to those accounts only — needed once a test seeds a WORKING central fallback account
   * (`createDriveTestApp`'s own default since the QA gate fix, `docs/review/34-qa-drive.md` §4)
   * alongside a customer account whose Drive is full: without scoping, "the customer's Drive is
   * full" would also make the fake CENTRAL account's own uploads fail, which is not what any test
   * of the §3.4 fallback means to model.
   */
  storageQuotaExceeded?: boolean | string[];
  /**
   * RT6-02 (`docs/review/35-red-team-drive-pass2.md`): which JSON envelope the storage-quota
   * failure above is emitted in. `'legacy'` (the default, unchanged) is Google's `errors[].reason`
   * array shape; `'modern'` is Google's CURRENT unified envelope — `error.status ===
   * 'RESOURCE_EXHAUSTED'`, no `errors[]` at all — the shape that revealed
   * `privateShare.ts#fail`'s classifier only ever read the legacy field for THIS condition while
   * its sibling share-quota branch already read the message text too. A selectable variant so a
   * committed acceptance test can drive the modern shape through the real HTTP boundary, not only
   * through `gdrive-oauth.contract.test.ts`'s throwaway local stub.
   */
  storageQuotaEnvelope?: 'legacy' | 'modern';
  /**
   * R16-1: what `about.get?fields=storageQuota` reports for an account with no explicit
   * `setStorageQuota` state. Unset (the default) DERIVES it from `storageQuotaExceeded` -- an
   * account that fails uploads with "full" also reports a full Drive, and any other reports free
   * space -- so a test that fills a Drive needs no second switch. `'full'`/`'free'`/`'unlimited'`
   * force it for every account regardless.
   */
  aboutQuota?: 'full' | 'free' | 'unlimited';
  /** R16-1/R16-2: `about.get` answers this HTTP status with an error body instead of the quota (probe failure). */
  aboutStatus?: number;
  /**
   * R18-1 / RT8-02: `permissions.create` answers 403 (reason `forbidden`, the generic one) for these
   * RECIPIENT addresses only -- a per-recipient refusal (the recipient's own domain refusing shares
   * from outside, etc.). Every other recipient is served normally.
   */
  forbiddenRecipients?: string[];
  /** R18-1: `permissions.create` answers 403 with the ACCOUNT-level reason `domainPolicy` for EVERY
   *  recipient (the owner's Workspace admin forbids external sharing -- QA4-02's real case). */
  domainPolicyForbidden?: boolean;
  /** R19-2: `permissions.create` answers 403 with exactly this Google reason for EVERY recipient (e.g. an
   *  account-level reason such as `teamDrivesSharingRestrictionNotAllowed`). */
  shareForbiddenReason?: string;
  /** R18-2: `about.get` answers 403 `insufficientPermissions` (refused for SCOPE under `drive.file`). */
  aboutScopeRefused?: boolean;
  /** R19-3: which error envelope the `aboutScopeRefused` 403 uses. `legacy` (default) is
   *  `errors[].reason`; `modern` is `status: PERMISSION_DENIED` + `details[].reason` with NO `errors[]`;
   *  `unclassified` is a 403 whose tokens match nothing the detector knows. */
  aboutScopeRefusedEnvelope?: 'legacy' | 'modern' | 'unclassified';
  /** A foreign aud/iss id_token — security review #7. */
  foreignIdToken?: boolean;
};

export type FakeGoogleServer = {
  url: string;
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  driveBaseUrl: string;
  driveUploadUrl: string;
  requests: { method: string; url: string; status: number }[];
  setScenario: (patch: GoogleScenario) => void;
  resetScenario: () => void;
  /** The account key the NEXT `/o/oauth2/v2/auth` hit will mint tokens for. A fresh uuid unless
   *  a test names one (to simulate re-connecting the SAME Google account, or to keep two
   *  connects deterministically distinct). */
  nextAccount: (key: string, opts?: { email?: string; hd?: string | null }) => void;
  /**
   * Mint a refresh token for `accountKey` directly, bypassing the browser-redirect dance — for
   * tests that only need a PRE-CONNECTED account (lane-resolution, rotation, fallback tests).
   *
   * `exemptFromAccountScenarios`: this account's Drive surface never fails a boolean-`true`
   * scenario that models ONE customer's account behaving badly (currently `storageQuotaExceeded`)
   * — only an explicit `[accountKey, ...]` targets it. `createDriveTestApp`'s own default central
   * fallback account (QA gate fix, `docs/review/34-qa-drive.md` §4) is seeded with this set, so
   * "the CUSTOMER's Drive is full" (`storageQuotaExceeded: true`) does not also mean "the
   * PLATFORM's own central Drive is full" — the two are different Google accounts in reality, and
   * a test asserting the §3.4 fallback works needs the fallback account to still be healthy.
   */
  seedAccount: (
    accountKey: string, opts?: { email?: string; hd?: string | null; exemptFromAccountScenarios?: boolean },
  ) => { refreshToken: string };
  /**
   * R16-1: an explicit, per-account `storageQuota` as `about.get` reports it (decimal strings on
   * the wire). `limitBytes: null` models an UNLIMITED quota (Google omits `limit`). `null` clears
   * the explicit state, falling back to the scenario-derived default.
   */
  setStorageQuota: (accountKey: string, quota: { usageBytes: number; limitBytes: number | null } | null) => void;
  /** Every file id minted, by account — for a test that wants to assert cross-account 404s
   *  directly rather than only through the adapter. */
  filesOf: (accountKey: string) => string[];
  close: () => Promise<void>;
};

type AuthCode = { codeChallenge: string; redirectUri: string; scope: string; accountKey: string; used: boolean };
type RefreshTokenRow = { accountKey: string; scope: string };
type AccessTokenRow = { accountKey: string; expiresAt: number };
type DriveFile = { accountKey: string; name: string; bytes: Buffer; permissions: Map<string, string> };

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const REQUESTED_SCOPES = new Set(['openid', 'email', DRIVE_FILE_SCOPE]);

function base64UrlSha256(input: string): string {
  return createHash('sha256').update(input).digest('base64url');
}

function jsonBody(res: ServerResponse, status: number, body: unknown): number {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(text);
  return status;
}

function mintFakeIdToken(clientId: string, sub: string, email: string, hd: string | null, foreignAud: boolean): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub, email, ...(hd ? { hd } : {}),
    aud: foreignAud ? 'not-our-client-id.apps.googleusercontent.com' : clientId,
    iss: 'https://accounts.google.com',
  })).toString('base64url');
  // No real signature — the adapter deliberately does not verify one (see its own file header);
  // this fake mirrors that trust boundary rather than pretending to sign anything.
  return `${header}.${payload}.unsigned`;
}

export async function startFakeGoogleServer(opts: {
  clientId?: string; clientSecret?: string; redirectUri: string;
} = { redirectUri: '' }): Promise<FakeGoogleServer> {
  const clientId = opts.clientId ?? 'fake-client-id.apps.googleusercontent.com';
  const clientSecret = opts.clientSecret ?? 'fake-client-secret';
  const redirectUri = opts.redirectUri;

  let scenario: GoogleScenario = {};
  const requests: FakeGoogleServer['requests'] = [];
  const scenarioExemptAccounts = new Set<string>();

  const authCodes = new Map<string, AuthCode>();
  const refreshTokens = new Map<string, RefreshTokenRow>();
  const accessTokens = new Map<string, AccessTokenRow>();
  const files = new Map<string, Map<string, DriveFile>>();
  const shareCounts = new Map<string, number>();
  const accountEmails = new Map<string, { email: string; hd: string | null }>();
  const storageQuotas = new Map<string, { usageBytes: number; limitBytes: number | null }>();
  let revokeFailuresLeft = 0;
  let pendingAccountKey: string | null = null;

  function accountFilesOf(accountKey: string): Map<string, DriveFile> {
    let m = files.get(accountKey);
    if (!m) { m = new Map(); files.set(accountKey, m); }
    return m;
  }

  function mintTokensFor(accountKey: string, scope: string): { refreshToken: string; accessToken: string } {
    const refreshToken = `rt_${randomUUID()}`;
    const accessToken = `at_${randomUUID()}`;
    refreshTokens.set(refreshToken, { accountKey, scope });
    accessTokens.set(accessToken, { accountKey, expiresAt: Date.now() + 3600_000 });
    return { refreshToken, accessToken };
  }

  function reply(res: ServerResponse, status: number, body = ''): number {
    res.writeHead(status, { 'content-type': 'text/plain' });
    res.end(body);
    return status;
  }

  function requireBearer(req: IncomingMessage): AccessTokenRow | null {
    const h = req.headers['authorization'];
    const token = typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : null;
    return token ? accessTokens.get(token) ?? null : null;
  }

  function handleAuthorize(url: URL, res: ServerResponse): number {
    const q = url.searchParams;
    const errors: string[] = [];
    if (q.get('response_type') !== 'code') errors.push('response_type must be code');
    if (q.get('client_id') !== clientId) errors.push('client_id mismatch');
    if (q.get('redirect_uri') !== redirectUri) errors.push('redirect_uri does not match byte-for-byte');
    if (q.get('access_type') !== 'offline') errors.push('access_type must be offline');
    if (q.get('prompt') !== 'consent') errors.push('prompt must be consent');
    if (q.get('code_challenge_method') !== 'S256') errors.push('code_challenge_method must be S256');
    const challenge = q.get('code_challenge') ?? '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) errors.push('code_challenge must be 43 base64url characters');
    const state = q.get('state');
    if (!state) errors.push('state is required');
    const scopeParam = q.get('scope') ?? '';
    const scopes = new Set(scopeParam.split(/\s+/).filter(Boolean));
    const scopesOk = scopes.size === REQUESTED_SCOPES.size
      && [...REQUESTED_SCOPES].every((s) => scopes.has(s));
    if (!scopesOk) errors.push(`scope set must be exactly ${[...REQUESTED_SCOPES].join(' ')}`);

    if (errors.length > 0) return jsonBody(res, 400, { error: 'invalid_request', errors });

    const accountKey = pendingAccountKey ?? randomUUID();
    pendingAccountKey = null;

    if (scenario.accessDenied) {
      res.writeHead(302, { location: `${redirectUri}?error=access_denied&state=${encodeURIComponent(state!)}` });
      res.end();
      return 302;
    }
    if (scenario.adminPolicyEnforced) {
      res.writeHead(302, { location: `${redirectUri}?error=admin_policy_enforced&state=${encodeURIComponent(state!)}` });
      res.end();
      return 302;
    }

    let granted = new Set(scopes);
    if (scenario.partialGrant) granted = new Set([...granted].filter((s) => s !== DRIVE_FILE_SCOPE));
    if (scenario.supersetGrant) granted.add('https://www.googleapis.com/auth/drive.metadata.readonly');

    const code = `code_${randomUUID()}`;
    authCodes.set(code, {
      codeChallenge: challenge, redirectUri: q.get('redirect_uri')!,
      scope: [...granted].join(' '), accountKey, used: false,
    });

    const location = `${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state!)}`
      + `&scope=${encodeURIComponent([...granted].join(' '))}`;
    res.writeHead(302, { location });
    res.end();
    return 302;
  }

  async function handleToken(req: IncomingMessage, body: Buffer, res: ServerResponse): Promise<number> {
    const params = new URLSearchParams(body.toString('utf8'));
    if (params.get('client_id') !== clientId || params.get('client_secret') !== clientSecret) {
      return jsonBody(res, 401, { error: 'invalid_client' });
    }

    if (params.get('grant_type') === 'authorization_code') {
      const code = params.get('code') ?? '';
      const entry = authCodes.get(code);
      if (!entry || entry.used) return jsonBody(res, 400, { error: 'invalid_grant', error_description: 'code unknown or already used' });
      if (entry.redirectUri !== params.get('redirect_uri')) {
        return jsonBody(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' });
      }
      const verifier = params.get('code_verifier') ?? '';
      if (base64UrlSha256(verifier) !== entry.codeChallenge) {
        return jsonBody(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
      }
      entry.used = true; // single-use, enforced server-side too (security review #4's other half)

      const { refreshToken, accessToken } = mintTokensFor(entry.accountKey, entry.scope);
      const emailInfo = accountEmails.get(entry.accountKey) ?? { email: `${entry.accountKey}@gmail.com`, hd: null };
      const grantedScopes = new Set(entry.scope.split(' '));
      const idToken = grantedScopes.has('openid')
        ? mintFakeIdToken(clientId, entry.accountKey, emailInfo.email, emailInfo.hd, !!scenario.foreignIdToken)
        : undefined;

      return jsonBody(res, 200, {
        access_token: accessToken,
        ...(scenario.missingRefreshToken ? {} : { refresh_token: refreshToken }),
        expires_in: 3600, scope: entry.scope,
        ...(idToken ? { id_token: idToken } : {}),
      });
    }

    if (params.get('grant_type') === 'refresh_token') {
      const rt = params.get('refresh_token') ?? '';
      if (scenario.revokedGrant) return jsonBody(res, 400, { error: 'invalid_grant' });
      const row = refreshTokens.get(rt);
      if (!row) return jsonBody(res, 400, { error: 'invalid_grant', error_description: 'refresh token unknown' });
      const accessToken = `at_${randomUUID()}`;
      accessTokens.set(accessToken, { accountKey: row.accountKey, expiresAt: Date.now() + 3600_000 });
      let newRefresh: string | undefined;
      if (scenario.rotateRefreshToken) {
        newRefresh = `rt_${randomUUID()}`;
        refreshTokens.delete(rt);
        refreshTokens.set(newRefresh, row);
      }
      return jsonBody(res, 200, {
        access_token: accessToken, expires_in: 3600, scope: row.scope,
        ...(newRefresh ? { refresh_token: newRefresh } : {}),
      });
    }

    return jsonBody(res, 400, { error: 'unsupported_grant_type' });
  }

  function handleRevoke(url: URL, body: Buffer, res: ServerResponse): number {
    if (revokeFailuresLeft > 0) { revokeFailuresLeft -= 1; return reply(res, 503, 'temporarily unavailable'); }
    // L3 (`docs/review/33-red-team-drive.md`): the real client now sends the token in a
    // form-encoded BODY, never the URL query string — read the body first and fall back to the
    // query string only for a caller that has not made that change (there should be none left).
    const bodyParams = new URLSearchParams(body.toString('utf8'));
    const token = bodyParams.get('token') ?? url.searchParams.get('token') ?? '';
    // R16-6 / RT7-04: Google revokes per GRANT (user x client), not per token -- "If the token is
    // an access token and it has a corresponding refresh token, the refresh token will also be
    // revoked" (https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke),
    // and every refresh token issued to this client for this user hangs off the same grant. Model
    // it: revoking ANY known token of an account invalidates every token this fake ever minted
    // for that account. A fake that kills one token is kinder than the provider, and is why the
    // suite could not see RT7-04.
    const owner = refreshTokens.get(token)?.accountKey ?? accessTokens.get(token)?.accountKey ?? null;
    if (owner !== null) {
      for (const [k, v] of [...refreshTokens]) if (v.accountKey === owner) refreshTokens.delete(k);
      for (const [k, v] of [...accessTokens]) if (v.accountKey === owner) accessTokens.delete(k);
      return reply(res, 200);
    }
    return jsonBody(res, 400, { error: 'invalid_token' });
  }

  // ---- Drive v3 surface ------------------------------------------------------------------------

  function parseMultipartRelated(contentType: string, body: Buffer): { metadata: Record<string, unknown>; bytes: Buffer } | null {
    const m = /boundary=([^;]+)/i.exec(contentType);
    if (!m) return null;
    const boundary = Buffer.from(`--${m[1]}`);
    const text = body;
    const parts: Buffer[] = [];
    let start = text.indexOf(boundary);
    while (start !== -1) {
      const next = text.indexOf(boundary, start + boundary.length);
      if (next === -1) break;
      parts.push(text.subarray(start + boundary.length, next));
      start = next;
    }
    if (parts.length < 2) return null;
    const metaPart = parts[0]!;
    const filePart = parts[1]!;
    const metaSplit = metaPart.indexOf(Buffer.from('\r\n\r\n'));
    const fileSplit = filePart.indexOf(Buffer.from('\r\n\r\n'));
    if (metaSplit === -1 || fileSplit === -1) return null;
    let metadata: Record<string, unknown>;
    try { metadata = JSON.parse(metaPart.subarray(metaSplit + 4).toString('utf8')); } catch { return null; }
    const bytes = filePart.subarray(fileSplit + 4, filePart.length - 2); // trailing \r\n before next boundary
    return { metadata, bytes };
  }

  /** RT6-02's selectable envelope: the legacy `errors[].reason` array, or Google's current
   *  unified `error.status` shape (no `errors[]` at all). See `GoogleScenario.storageQuotaEnvelope`. */
  function storageQuotaExceededBody(): unknown {
    if (scenario.storageQuotaEnvelope === 'modern') {
      return { error: { code: 403, message: "The user's Drive storage quota has been exceeded.", status: 'RESOURCE_EXHAUSTED' } };
    }
    return { error: { code: 403, errors: [{ reason: 'storageQuotaExceeded', message: 'The user has exceeded their Drive storage quota.' }] } };
  }

  const GIB = 1024 ** 3;
  function isQuotaScenarioFor(accountKey: string): boolean {
    const q = scenario.storageQuotaExceeded;
    return (q === true && !scenarioExemptAccounts.has(accountKey)) || (Array.isArray(q) && q.includes(accountKey));
  }
  /** What `about.get` reports: explicit state, else the `aboutQuota` scenario, else derived from
   *  whether this account is one the `storageQuotaExceeded` scenario fails uploads for. */
  function storageQuotaOf(accountKey: string): { usageBytes: number; limitBytes: number | null } {
    const explicit = storageQuotas.get(accountKey);
    if (explicit) return explicit;
    const mode = scenario.aboutQuota ?? (isQuotaScenarioFor(accountKey) ? 'full' : 'free');
    if (mode === 'unlimited') return { usageBytes: 3 * GIB, limitBytes: null };
    if (mode === 'full') return { usageBytes: 15 * GIB, limitBytes: 15 * GIB };
    return { usageBytes: 1 * GIB, limitBytes: 15 * GIB };
  }

  function handleDrive(req: IncomingMessage, url: URL, body: Buffer, res: ServerResponse): number {
    const bearer = requireBearer(req);
    if (!bearer) return jsonBody(res, 401, { error: { code: 401, message: 'no valid bearer token' } });
    const accountKey = bearer.accountKey;

    if (req.method === 'POST' && url.pathname === '/upload/drive/v3/files') {
      const quotaScenario = scenario.storageQuotaExceeded;
      const quotaExceeded = (quotaScenario === true && !scenarioExemptAccounts.has(accountKey))
        || (Array.isArray(quotaScenario) && quotaScenario.includes(accountKey));
      if (quotaExceeded) {
        return jsonBody(res, 403, storageQuotaExceededBody());
      }
      const contentType = req.headers['content-type'] ?? '';
      const parsed = parseMultipartRelated(String(contentType), body);
      if (!parsed) return jsonBody(res, 400, { error: { code: 400, message: 'malformed multipart/related body' } });
      const id = randomUUID();
      accountFilesOf(accountKey).set(id, {
        accountKey, name: String(parsed.metadata['name'] ?? 'unnamed'), bytes: parsed.bytes, permissions: new Map(),
      });
      return jsonBody(res, 200, { id });
    }

    if (req.method === 'GET' && url.pathname === '/drive/v3/about') {
      if (scenario.aboutScopeRefused) {
        const env = scenario.aboutScopeRefusedEnvelope ?? 'legacy';
        if (env === 'modern') return jsonBody(res, 403, { error: { code: 403, message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', domain: 'googleapis.com' }] } });
        if (env === 'unclassified') return jsonBody(res, 403, { error: { code: 403, message: 'Forbidden', errors: [{ reason: 'somethingNew', domain: 'global' }] } });
        return jsonBody(res, 403, { error: { code: 403, message: 'Insufficient Permission', errors: [{ reason: 'insufficientPermissions', domain: 'global' }] } });
      }
      if (scenario.aboutStatus) return jsonBody(res, scenario.aboutStatus, { error: { code: scenario.aboutStatus, message: 'about.get is down' } });
      const quota = storageQuotaOf(accountKey);
      return jsonBody(res, 200, { storageQuota: {
        ...(quota.limitBytes === null ? {} : { limit: String(quota.limitBytes) }),
        usage: String(quota.usageBytes), usageInDrive: String(quota.usageBytes), usageInDriveTrash: '0',
      } });
    }

    const copyMatch = /^\/drive\/v3\/files\/([^/]+)\/copy$/.exec(url.pathname);
    if (req.method === 'POST' && copyMatch) {
      // RT6-02: the rotation path (`files.copy`) hits the identical quota condition an upload
      // does — modelled here too so a test can drive "the account was already degraded and a
      // ROTATION also hits a full Drive", not only the first-upload case.
      const copyQuotaScenario = scenario.storageQuotaExceeded;
      const copyQuotaExceeded = (copyQuotaScenario === true && !scenarioExemptAccounts.has(accountKey))
        || (Array.isArray(copyQuotaScenario) && copyQuotaScenario.includes(accountKey));
      if (copyQuotaExceeded) return jsonBody(res, 403, storageQuotaExceededBody());

      const sourceId = decodeURIComponent(copyMatch[1]!);
      const source = accountFilesOf(accountKey).get(sourceId);
      if (!source) return jsonBody(res, 404, { error: { code: 404, message: 'File not found' } });
      let name = String(source.name);
      try { name = String((JSON.parse(body.toString('utf8') || '{}') as { name?: string }).name ?? name); } catch { /* keep default */ }
      const id = randomUUID();
      accountFilesOf(accountKey).set(id, { accountKey, name, bytes: source.bytes, permissions: new Map() });
      return jsonBody(res, 200, { id });
    }

    const permMatch = /^\/drive\/v3\/files\/([^/]+)\/permissions$/.exec(url.pathname);
    if (req.method === 'POST' && permMatch) {
      const fileId = decodeURIComponent(permMatch[1]!);
      const file = accountFilesOf(accountKey).get(fileId);
      if (!file) return jsonBody(res, 404, { error: { code: 404, message: 'File not found' } });
      const cap = scenario.shareCap;
      const count = shareCounts.get(fileId) ?? 0;
      if (cap !== undefined && count >= cap) {
        return jsonBody(res, 403, { error: { code: 403, errors: [{ reason: 'sharingRateLimitExceeded', message: 'Too many users have been granted access to this file.' }] } });
      }
      let email = 'recipient@example.com';
      try { email = String((JSON.parse(body.toString('utf8') || '{}') as { emailAddress?: string }).emailAddress ?? email); } catch { /* keep default */ }
      if (scenario.domainPolicyForbidden) {
        return jsonBody(res, 403, { error: { code: 403, message: 'The domain administrator forbids sharing outside the domain.', errors: [{ reason: 'domainPolicy', domain: 'global', message: 'The domain administrator forbids sharing outside the domain.' }] } });
      }
      if (scenario.shareForbiddenReason) {
        return jsonBody(res, 403, { error: { code: 403, message: 'Sharing is not permitted.', errors: [{ reason: scenario.shareForbiddenReason, domain: 'global', message: 'Sharing is not permitted.' }] } });
      }
      if (scenario.forbiddenRecipients?.includes(email.toLowerCase())) {
        return jsonBody(res, 403, { error: { code: 403, message: 'The recipient does not accept shares.', errors: [{ reason: 'forbidden', domain: 'global' }] } });
      }
      shareCounts.set(fileId, count + 1);
      const permId = randomUUID();
      file.permissions.set(permId, email);
      return jsonBody(res, 200, { id: permId });
    }

    const permDeleteMatch = /^\/drive\/v3\/files\/([^/]+)\/permissions\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'DELETE' && permDeleteMatch) {
      const fileId = decodeURIComponent(permDeleteMatch[1]!);
      const file = accountFilesOf(accountKey).get(fileId);
      if (!file) return jsonBody(res, 404, { error: { code: 404, message: 'File not found' } });
      file.permissions.delete(decodeURIComponent(permDeleteMatch[2]!));
      res.writeHead(204); res.end(); return 204;
    }

    const fileDeleteMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'DELETE' && fileDeleteMatch) {
      const fileId = decodeURIComponent(fileDeleteMatch[1]!);
      if (!accountFilesOf(accountKey).delete(fileId)) return jsonBody(res, 404, { error: { code: 404, message: 'File not found' } });
      res.writeHead(204); res.end(); return 204;
    }

    return jsonBody(res, 404, { error: { code: 404, message: 'no such Drive route' } });
  }

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url ?? '/', 'http://localhost');
      let status: number;
      if (req.method === 'GET' && url.pathname === '/o/oauth2/v2/auth') status = handleAuthorize(url, res);
      else if (req.method === 'POST' && url.pathname === '/token') {
        handleToken(req, body, res).then((s) => {
          requests.push({ method: req.method ?? '', url: req.url ?? '', status: s });
        }).catch(() => { reply(res, 500, 'internal'); requests.push({ method: req.method ?? '', url: req.url ?? '', status: 500 }); });
        return;
      } else if (req.method === 'POST' && url.pathname === '/revoke') status = handleRevoke(url, body, res);
      else status = handleDrive(req, url, body, res);
      requests.push({ method: req.method ?? '', url: req.url ?? '', status });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  return {
    url: base,
    clientId, clientSecret,
    authorizeUrl: `${base}/o/oauth2/v2/auth`,
    tokenUrl: `${base}/token`,
    revokeUrl: `${base}/revoke`,
    driveBaseUrl: `${base}/drive/v3`,
    driveUploadUrl: `${base}/upload/drive/v3`,
    requests,
    setScenario: (patch) => { scenario = { ...scenario, ...patch }; if (patch.revokeFails !== undefined) revokeFailuresLeft = patch.revokeFails; },
    resetScenario: () => { scenario = {}; revokeFailuresLeft = 0; },
    nextAccount: (key, accOpts) => {
      pendingAccountKey = key;
      if (accOpts) accountEmails.set(key, { email: accOpts.email ?? `${key}@gmail.com`, hd: accOpts.hd ?? null });
    },
    seedAccount: (accountKey, accOpts) => {
      if (accOpts) accountEmails.set(accountKey, { email: accOpts.email ?? `${accountKey}@gmail.com`, hd: accOpts.hd ?? null });
      if (accOpts?.exemptFromAccountScenarios) scenarioExemptAccounts.add(accountKey);
      const { refreshToken } = mintTokensFor(accountKey, [...REQUESTED_SCOPES].join(' '));
      return { refreshToken };
    },
    setStorageQuota: (accountKey, quota) => { if (quota) storageQuotas.set(accountKey, quota); else storageQuotas.delete(accountKey); },
    filesOf: (accountKey) => [...accountFilesOf(accountKey).keys()],
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
