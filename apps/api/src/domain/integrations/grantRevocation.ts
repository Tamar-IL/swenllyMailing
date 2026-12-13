/**
 * apps/api/src/domain/integrations/grantRevocation.ts -- R16-6 / RT7-04: never revoke at Google a
 * grant that a live connection still depends on.
 *
 * WHY. Google's `/revoke` takes ONE token but acts on the authorization behind it. Its token-
 * revocation documentation
 * (https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke, fetched for
 * this change) says: "If the token is an access token and it has a corresponding refresh token,
 * the refresh token will also be revoked." What that page does NOT spell out is that every refresh
 * token issued to this client for one Google user hangs off the same grant, so revoking one kills
 * the others -- that is the red-team's reading (`docs/review/37-red-team-drive-pass3.md` RT7-04,
 * from Google's "Remove access" per-app model and Google-staff statements), UNVERIFIED against a
 * live account. We act on the cautious reading: the cost of wrongly SKIPPING a revoke is a token we
 * already destroyed locally plus a grant the owner can remove at myaccount.google.com/permissions
 * (runbook §2a); the cost of wrongly SENDING one is disconnecting another tenant, or the owner's
 * own fresh reconnect.
 *
 * RULE. Before any `/revoke` (refusal paths, swap, disconnect, the `revoke_storage_credential`
 * job) look for a live row, in ANY tenant, on the same `(gdrive, external_account_id)`. Found:
 * discard the token locally, audit `integration.grant_discarded_not_revoked { reason }`, send
 * nothing. Not found: revoke as before.
 *
 * RESIDUAL (stated, not hidden): check-then-revoke is not atomic against a connect that commits
 * between the two. The window is one Google round trip; the failure is the pre-existing one
 * (that tenant sees `invalid_grant`, goes `revoked`, falls back to central, and gets a reconnect
 * card), not a new one.
 */
import type { Db } from '../../db/pool.ts';
import type { OAuthClientPort } from '../../ports/oauth.ts';
import { countLiveRowsForGoogleAccount } from '../../db/repositories/secrets.ts';

export const GRANT_SHARED_REASON = 'live_connection_shares_google_grant';

/** True when another live row (any tenant) holds the same Google account. */
export async function grantIsShared(
  db: Db, externalAccountId: string | null, excludeStorageAccountId: string | null,
): Promise<boolean> {
  if (externalAccountId === null) return false; // identity unknown: nothing to compare, revoke as before
  return (await db.withSecrets((tx) => countLiveRowsForGoogleAccount(tx, externalAccountId, excludeStorageAccountId))) > 0;
}

/**
 * Revoke each token at Google unless the grant is shared. Returns `'discarded'` when it sent
 * nothing (the caller audits), `'revoked'` otherwise. Revoke failures are best-effort, as before.
 */
export async function revokeTokensUnlessShared(
  deps: { db: Db; oauth: OAuthClientPort },
  input: { externalAccountId: string | null; excludeStorageAccountId: string | null; tokens: (string | null)[] },
): Promise<'revoked' | 'discarded'> {
  if (await grantIsShared(deps.db, input.externalAccountId, input.excludeStorageAccountId)) return 'discarded';
  for (const token of input.tokens) {
    if (token) await deps.oauth.revoke(token).catch(() => { /* best-effort */ });
  }
  return 'revoked';
}
