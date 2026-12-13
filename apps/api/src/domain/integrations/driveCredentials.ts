/**
 * apps/api/src/domain/integrations/driveCredentials.ts — the credential resolver behind the
 * `PrivateSharePort` (architecture §2.1/§2.5): "unwrap → access token, in-memory only".
 *
 * §2.4 mechanism 1 ("unreachable by type"): the plaintext refresh token exists ONLY as a local
 * inside `resolveAccessToken` below — nowhere in this file's exported types does a `refreshToken`
 * field appear, so a caller cannot log what it cannot name.
 *
 * This is the ONE function `adapters/gdrive/privateShare.ts`'s `getAccessToken` seam calls
 * (composed in `composition.ts`), and it serves BOTH kinds of row:
 *   - a platform (central) account: the single static refresh token from config, unchanged
 *     behaviour from before this tier existed;
 *   - a `customer_drive` account: unwrap the vault, refresh, rotate on a new refresh_token with
 *     the version guard (security review #13), and translate `invalid_grant` into the revocation
 *     rule (§2.5) — never a silent AuthError.
 *
 * Both branches share one in-memory access-token cache, keyed by storage account id, with a
 * 30-second early-expiry margin — exactly the existing single-account adapter's own cache shape.
 */
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { KeyManagementPort } from '../../ports/kms.ts';
import type { OAuthClientPort } from '../../ports/oauth.ts';
import { AuthError, CredentialRevokedError, NotFoundError } from '../../lib/errors.ts';
import { openSecret, sealSecret } from '../../lib/envelope.ts';
import {
  deleteSecret, getAccountIdentity, getSecret, insertSecret, REFRESH_TOKEN_PURPOSE, rotateSecret,
} from '../../db/repositories/secrets.ts';
import { markAccountRevoked } from '../../db/repositories/storageAccounts.ts';
import { audit } from '../audit/log.ts';

export type DriveTokenProviderDeps = {
  db: Db;
  clock: Clock;
  kms: KeyManagementPort;
  oauth: OAuthClientPort;
  /** The platform's own central account — unset means "no central Google account configured",
   *  which is a legitimate all-fake/all-test topology; a request against it fails loudly. */
  central: { refreshToken: string } | null;
  /** R16-10: where a zero-row (illegal-source-state) status write is reported. */
  logger?: import('../../lib/logger.ts').Logger;
};

type CachedToken = { value: string; expiresAt: number };

const EARLY_EXPIRY_MARGIN_MS = 30_000;
/** §2.5 security review #13's own bound: a rotation retried against a version another worker
 *  just wrote converges in at most this many re-reads before giving up honestly. */
const MAX_ROTATION_ATTEMPTS = 4;

export function createDriveTokenProvider(deps: DriveTokenProviderDeps): (storageAccountId: string) => Promise<string> {
  const cache = new Map<string, CachedToken>();

  async function refreshCentral(): Promise<string> {
    if (!deps.central) throw new AuthError('gdrive', 'no central Google account is configured');
    const resp = await deps.oauth.refresh(deps.central.refreshToken);
    return resp.accessToken;
  }

  /**
   * Unwrap, refresh, and — on a NEW refresh_token — rotate the vault row under the optimistic
   * version guard. `invalid_grant` on the refresh call is translated into §2.5's revocation rule
   * BEFORE anything about rotation is attempted (there is nothing left to rotate).
   */
  async function refreshCustomer(storageAccountId: string, tenantId: string): Promise<string> {
    let secretRow = await deps.db.withSecrets((tx) => getSecret(tx, storageAccountId));
    if (!secretRow) {
      // RT5-02 (`docs/review/33-red-team-drive.md`): a vault entry that has vanished for an
      // account the identity check just found `active`/`degraded` is functionally identical to
      // Google's own revocation signal — there is no path back to a working credential either
      // way. Treat it the SAME way (mark `revoked`, audit, throw `CredentialRevokedError`) rather
      // than a bare `AuthError`, so the engine's fallback fires instead of the request retrying
      // an account that can never succeed again.
      const at = deps.clock.now();
      await deps.db.withTenant(tenantId, async (tx) => {
        if (!(await markAccountRevoked(tx, tenantId, storageAccountId, at))) {
          deps.logger?.warn({ storageAccountId }, 'storage_account.revoke_skipped_illegal_source_state');
        }
        await audit(tx, {
          tenantId, action: 'integration.revoked_by_provider', decision: 'accepted', actorType: 'system',
          subjectType: 'storage_account', subjectId: storageAccountId,
          detail: { storageAccountId, reason: 'vault_entry_missing' },
        });
      });
      throw new CredentialRevokedError('gdrive', `no vault entry for storage account ${storageAccountId}`);
    }

    const refreshToken = await openSecret(
      deps.kms, { tenantId, storageAccountId, purpose: REFRESH_TOKEN_PURPOSE }, secretRow);

    let resp;
    try {
      resp = await deps.oauth.refresh(refreshToken);
    } catch (err) {
      if (err instanceof CredentialRevokedError) {
        const at = deps.clock.now();
        await deps.db.withTenant(tenantId, async (tx) => {
          if (!(await markAccountRevoked(tx, tenantId, storageAccountId, at))) {
          deps.logger?.warn({ storageAccountId }, 'storage_account.revoke_skipped_illegal_source_state');
        }
          await audit(tx, {
            tenantId, action: 'integration.revoked_by_provider', decision: 'accepted', actorType: 'system',
            subjectType: 'storage_account', subjectId: storageAccountId,
            detail: { storageAccountId },
          });
        });
        await deps.db.withSecrets((tx) => deleteSecret(tx, storageAccountId));
      }
      throw err;
    }

    if (resp.refreshToken) {
      for (let attempt = 0; attempt < MAX_ROTATION_ATTEMPTS; attempt++) {
        const sealed = await sealSecret(
          deps.kms, { tenantId, storageAccountId, purpose: REFRESH_TOKEN_PURPOSE }, resp.refreshToken);
        const rotatedAt = deps.clock.now();
        const ok = await deps.db.withSecrets((tx) => rotateSecret(tx, {
          storageAccountId, expectedVersion: secretRow!.version, kekId: sealed.kekId,
          wrappedDek: sealed.wrappedDek, dekWrapNonce: sealed.dekWrapNonce,
          ciphertext: sealed.ciphertext, nonce: sealed.nonce, rotatedAt,
        }));
        if (ok) {
          await deps.db.withTenant(tenantId, (tx) => audit(tx, {
            tenantId, action: 'integration.token_rotated', decision: 'accepted', actorType: 'system',
            subjectType: 'storage_account', subjectId: storageAccountId,
            detail: { storageAccountId, version: secretRow!.version + 1 },
          }));
          break;
        }
        // Someone else rotated (or disconnected) between our read and our write. Re-read and
        // retry with the NEW version — never blindly overwrite (security review #13).
        const fresh = await deps.db.withSecrets((tx) => getSecret(tx, storageAccountId));
        if (!fresh) break; // disconnected meanwhile: our freshly-minted access token still works
        // this once; there is nothing left to persist.
        secretRow = fresh;
      }
    }

    return resp.accessToken;
  }

  return async function resolveAccessToken(storageAccountId: string): Promise<string> {
    // RT5-01/03 (shared root, `docs/review/33-red-team-drive.md`): the identity/status check runs
    // on EVERY call, even one the 45-minute cache would otherwise answer — a trust rule applies
    // at every entrance (`CLAUDE.md` §3), and "retired"/"revoked" is a fact about the credential,
    // not only about which lane selects the account. This is deliberately RE-VALIDATION-ON-READ
    // rather than an evict-on-write hook: an evict hook would need every writer of
    // `storage_accounts.status` (disconnect, the swap branch, the revocation-detection job, a
    // future operator tool) to remember to call it, in every process that holds this closure's
    // cache — exactly the kind of "a control that depends on every caller remembering" this
    // codebase's own culture rule warns against. A single indexed point-select per call, paid
    // even on a cache hit, buys "impossible to forget" instead. `getAccountIdentity` is on the
    // `swenlly_secrets` pool already, so this costs one more query on a role already dedicated to
    // exactly this kind of lookup.
    const identity = await deps.db.withSecrets((tx) => getAccountIdentity(tx, storageAccountId));
    if (!identity) throw new NotFoundError('gdrive', `storage account ${storageAccountId}`);

    if (identity.kind === 'customer_drive' && identity.status !== 'active' && identity.status !== 'degraded') {
      // A retired/revoked account never mints a token, however fresh the cache still is for it —
      // drop the stale entry so a later call (this account can never come back to life without a
      // brand-new connect, which mints a brand-new id) does not even pay for this check forever.
      cache.delete(storageAccountId);
      throw new CredentialRevokedError(
        'gdrive', `storage account ${storageAccountId} is ${identity.status}, not active`);
    }

    const cached = cache.get(storageAccountId);
    if (cached && cached.expiresAt > deps.clock.epochMs() + EARLY_EXPIRY_MARGIN_MS) return cached.value;

    const accessToken = identity.kind === 'customer_drive'
      ? await refreshCustomer(storageAccountId, identity.tenantId)
      : await refreshCentral();

    // A conservative, provider-agnostic expiry: the OAuth response's own `expires_in` is not
    // threaded back out of `refresh*` above (both return only the access token, by design — §2.4
    // mechanism 1's "unreachable by type" applies here too, one field narrower), so this cache
    // re-checks with Google every 45 minutes rather than trusting a self-reported TTL it never saw.
    cache.set(storageAccountId, { value: accessToken, expiresAt: deps.clock.epochMs() + 45 * 60_000 });
    return accessToken;
  };
}
