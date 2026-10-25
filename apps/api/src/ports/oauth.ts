/**
 * apps/api/src/ports/oauth.ts — the OAuth-client seam for the Drive connection tier (architecture
 * §1). `domain/integrations/driveConnect.ts` and `domain/integrations/driveCredentials.ts` depend
 * on this port only; `composition.ts` wires in `adapters/gdrive/oauthClient.ts`'s real client
 * (pinned to Google's endpoints, or to `test/helpers/fakeGoogleServer.ts` under a test override).
 */

export type IdTokenClaims = {
  sub: string;
  email: string | null;
  /** Present for a Google Workspace account, absent for personal Gmail — R13-2's Workspace signal. */
  hd: string | null;
  aud: string;
  iss: string;
};

export type GoogleTokenResponse = {
  accessToken: string;
  /** Present only when Google actually issued one this round (§1.6: `prompt=consent` forces it on
   *  first authorization; a bare refresh never returns one unless the `rotateRefreshToken`
   *  scenario is in play). `null`, never omitted, so a caller cannot forget to check. */
  refreshToken: string | null;
  expiresInSeconds: number;
  /** The GRANTED scope string, space-separated, exactly as Google returned it — never assumed to
   *  equal what was requested (§1.6's partial-grant / superset-grant table). */
  scope: string;
  /** Decoded (not signature-verified — see `oauthClient.ts`'s header for why that is a stated,
   *  deliberate choice) only when the response carried one and `aud`/`iss` matched. */
  idToken: IdTokenClaims | null;
};

export interface OAuthClientPort {
  readonly provider: 'google';
  /** The full authorize URL (§1.5) — byte-exact scope set, PKCE challenge, `access_type=offline`,
   *  `prompt=consent`. */
  authorizeUrl(params: { state: string; codeChallenge: string }): string;
  /** `grant_type=authorization_code`. Throws on a mismatched/foreign `id_token` (security review #7). */
  exchangeCode(params: { code: string; codeVerifier: string }): Promise<GoogleTokenResponse>;
  /** `grant_type=refresh_token`. Throws `CredentialRevokedError` (`lib/errors.ts`) on `invalid_grant`
   *  — architecture §2.5's definitive revocation signal, and the ONLY place that error is raised. */
  refresh(refreshToken: string): Promise<GoogleTokenResponse>;
  /** `POST /revoke`. Treats 200 and "already dead" as success (§2.5 step 2) — see the adapter. */
  revoke(token: string): Promise<void>;
}

export const DRIVE_OAUTH_SCOPE = 'openid email https://www.googleapis.com/auth/drive.file';
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
