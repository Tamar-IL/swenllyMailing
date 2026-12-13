/**
 * apps/api/src/adapters/gdrive/oauthClient.ts — the real Google OAuth client (architecture §1).
 *
 * NOT EXERCISED AGAINST A LIVE GOOGLE ACCOUNT IN THIS ENVIRONMENT (no credentials) — it is
 * exercised end to end against `test/helpers/fakeGoogleServer.ts`, which verifies the REQUEST
 * shape (redirect_uri byte-exact, the frozen scope set, real S256 PKCE recomputation, single-use
 * codes) rather than accepting whatever arrives (`test/helpers/fakeS3Server.ts`'s own precedent).
 *
 * §2.4's discipline, extended to the one request that carries a secret in its BODY (the code/
 * verifier/refresh-token exchange): every failure path below carries a STATUS CODE and Google's
 * own `error` field only, never the raw request or response body.
 *
 * ID-TOKEN VERIFICATION (security review #7): the `id_token` JWT's SIGNATURE is not verified here
 * — a deliberate, stated choice, not an oversight. It arrives over the TOKEN endpoint (a direct,
 * TLS-authenticated server-to-server call this process made itself, pinned to `tokenUrl`), not
 * from the authorization redirect an attacker's browser could have tampered with — the same trust
 * boundary that lets an OAuth confidential client skip introspecting its OWN token endpoint's TLS
 * certificate chain on every call. What IS checked, because it costs nothing and closes the one
 * realistic mix-up (a token minted by a DIFFERENT client or a DIFFERENT issuer reaching this code
 * some other way — a proxy misconfiguration, a copy-pasted response in a future refactor): `aud`
 * must equal our own client id and `iss` must be one of Google's documented issuer strings.
 */
import { AuthError, CredentialRevokedError, PermanentError, TransientError } from '../../lib/errors.ts';
import type { GoogleTokenResponse, IdTokenClaims, OAuthClientPort } from '../../ports/oauth.ts';
import { DRIVE_OAUTH_SCOPE } from '../../ports/oauth.ts';

export type GoogleOAuthConfig = {
  clientId: string | null;
  clientSecret: string | null;
  redirectUri: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  revokeUrl?: string;
};

const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

function base64UrlDecode(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded, 'base64');
}

/** Decode (never verify the signature of — see the file header) an id_token's payload segment. */
function decodeIdToken(idToken: string, expectedClientId: string): IdTokenClaims | null {
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(base64UrlDecode(parts[1]!).toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
  const aud = typeof payload['aud'] === 'string' ? payload['aud'] : '';
  const iss = typeof payload['iss'] === 'string' ? payload['iss'] : '';
  const sub = typeof payload['sub'] === 'string' ? payload['sub'] : '';
  if (!sub) return null;
  // security review #7: a foreign aud/iss refuses the WHOLE connection — see driveConnect.ts's
  // caller, which throws rather than proceeding with an unverifiable identity.
  if (aud !== expectedClientId || !GOOGLE_ISSUERS.has(iss)) {
    throw new PermanentError('google-oauth',
      `id_token failed issuer/audience check (aud=${JSON.stringify(aud)}, iss=${JSON.stringify(iss)})`);
  }
  return {
    sub,
    email: typeof payload['email'] === 'string' ? payload['email'] : null,
    hd: typeof payload['hd'] === 'string' ? payload['hd'] : null,
    aud, iss,
  };
}

type TokenErrorBody = { error?: string; error_description?: string };

export function createGoogleOAuthClient(config: GoogleOAuthConfig): OAuthClientPort {
  const authorizeUrl = config.authorizeUrl ?? 'https://accounts.google.com/o/oauth2/v2/auth';
  const tokenUrl = config.tokenUrl ?? 'https://oauth2.googleapis.com/token';
  const revokeUrl = config.revokeUrl ?? 'https://oauth2.googleapis.com/revoke';

  function requireCredentials(): { clientId: string; clientSecret: string } {
    if (!config.clientId || !config.clientSecret) {
      throw new AuthError('google-oauth', 'GOOGLE_OAUTH_CLIENT_ID/SECRET are not configured');
    }
    return { clientId: config.clientId, clientSecret: config.clientSecret };
  }

  async function tokenRequest(
    body: URLSearchParams, refreshAttempt: boolean,
  ): Promise<GoogleTokenResponse> {
    const { clientId } = requireCredentials();
    let res: Response;
    try {
      res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
    } catch (cause) {
      throw new TransientError('google-oauth', `token request failed: ${String(cause)}`);
    }

    if (!res.ok) {
      let errBody: TokenErrorBody = {};
      try { errBody = (await res.json()) as TokenErrorBody; } catch { /* body may be unparsable */ }
      // architecture §2.5: `invalid_grant` on a REFRESH attempt, and ONLY on a refresh attempt, is
      // Google's definitive revocation signal. The identical error string on the FIRST exchange
      // (an already-used or expired authorization code) is an ordinary, retryless failure — never
      // a revocation, because there was never a live grant to revoke yet.
      if (refreshAttempt && errBody.error === 'invalid_grant') {
        throw new CredentialRevokedError('google-oauth', 'refresh_token was rejected: invalid_grant');
      }
      if (res.status >= 500) throw new TransientError('google-oauth', `token endpoint returned ${res.status}`);
      throw new PermanentError('google-oauth', `token endpoint returned ${res.status}: ${errBody.error ?? 'unknown_error'}`);
    }

    const json = (await res.json()) as {
      access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string;
    };
    if (!json.access_token) throw new PermanentError('google-oauth', 'token endpoint returned no access_token');

    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? null,
      expiresInSeconds: json.expires_in ?? 3600,
      scope: json.scope ?? '',
      idToken: json.id_token ? decodeIdToken(json.id_token, clientId) : null,
    };
  }

  return {
    provider: 'google',

    authorizeUrl({ state, codeChallenge }) {
      const { clientId } = requireCredentials();
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        scope: DRIVE_OAUTH_SCOPE,
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      return `${authorizeUrl}?${params.toString()}`;
    },

    exchangeCode({ code, codeVerifier }) {
      const { clientId, clientSecret } = requireCredentials();
      return tokenRequest(new URLSearchParams({
        grant_type: 'authorization_code',
        code, client_id: clientId, client_secret: clientSecret,
        redirect_uri: config.redirectUri, code_verifier: codeVerifier,
      }), false);
    },

    refresh(refreshToken) {
      const { clientId, clientSecret } = requireCredentials();
      return tokenRequest(new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret,
      }), true);
    },

    async revoke(token) {
      let res: Response;
      try {
        // L3 (`docs/review/33-red-team-drive.md`): the refresh token travels in the form-encoded
        // BODY, never the URL query string — a URL is the most log-prone place a secret can
        // travel (proxies, access logs, error strings that echo a request line). Google documents
        // both forms; this is the one every other token-bearing call in this adapter already uses.
        res = await fetch(revokeUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token }),
        });
      } catch (cause) {
        throw new TransientError('google-oauth', `revoke request failed: ${String(cause)}`);
      }
      // §2.5 step 2: 200 AND 400 invalid_token (already dead) both mean "not held any more".
      if (res.ok) return;
      if (res.status === 400) {
        let body: TokenErrorBody = {};
        try { body = (await res.json()) as TokenErrorBody; } catch { /* ignore */ }
        if (body.error === 'invalid_token') return;
      }
      if (res.status >= 500) throw new TransientError('google-oauth', `revoke endpoint returned ${res.status}`);
      throw new PermanentError('google-oauth', `revoke endpoint returned ${res.status}`);
    },
  };
}
