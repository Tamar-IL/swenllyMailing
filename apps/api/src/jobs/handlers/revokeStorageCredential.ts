/**
 * apps/api/src/jobs/handlers/revokeStorageCredential.ts — architecture §2.5 steps 2-4.
 *
 * Enqueued by `domain/integrations/driveConnect.ts#disconnect` the instant the row goes
 * `retired` (already true before this job ever runs — a customer's "disconnect" does not wait on
 * a network call). This job does the REMOTE half: revoke the refresh token at Google, then
 * destroy the local secret. 200 and 400 `invalid_token` (already dead) both count as revoked
 * (`adapters/gdrive/oauthClient.ts#revoke`'s own contract).
 *
 * RETRY-EXHAUSTION IS HANDLED HERE, NOT BY THE QUEUE: `queue.fail`'s ordinary "burn an attempt,
 * eventually land in `dead`" would leave the vault entry sitting there forever on a sustained
 * Google outage — keeping a crown-jewel credential we were TOLD to destroy. So on the LAST
 * attempt, a failure destroys the secret locally anyway and raises `integration.revoke_failed`
 * instead of re-throwing — the stated tradeoff: local destruction guaranteed, remote revocation
 * best-effort and alerted (the runbook's manual fallback: ask the customer to remove Swenlly at
 * myaccount.google.com/permissions).
 */
import type { JobHandler } from '../worker.ts';
import type { JobRecord, Queue } from '../queue.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import type { KeyManagementPort } from '../../ports/kms.ts';
import type { OAuthClientPort } from '../../ports/oauth.ts';
import { openSecret } from '../../lib/envelope.ts';
import {
  deleteSecret, getAccountIdentity, getExternalAccountId, getSecret, REFRESH_TOKEN_PURPOSE,
} from '../../db/repositories/secrets.ts';
import { audit } from '../../domain/audit/log.ts';
import { GRANT_SHARED_REASON, grantIsShared } from '../../domain/integrations/grantRevocation.ts';
import { raiseOperatorAlertStandalone } from '../../domain/alerts/alerts.ts';

export function revokeStorageCredentialHandler(deps: {
  db: Db; clock: Clock; logger: Logger; queue: Queue;
  kms: KeyManagementPort; oauth: OAuthClientPort; alertWindowSeconds: number;
}): JobHandler {
  return async (job: JobRecord) => {
    const storageAccountId = String(job.payload['storageAccountId'] ?? '');
    if (!storageAccountId) throw new Error('revoke_storage_credential: payload carries no storageAccountId');

    const identity = await deps.db.withSecrets((tx) => getAccountIdentity(tx, storageAccountId));
    const secretRow = await deps.db.withSecrets((tx) => getSecret(tx, storageAccountId));
    if (!secretRow) {
      // Already destroyed by a prior attempt (or the account was never sealed at all) — idempotent no-op.
      deps.logger.debug({ storageAccountId }, 'revoke_storage_credential.already_destroyed');
      return;
    }
    if (!identity) throw new Error(`revoke_storage_credential: no storage_accounts row for ${storageAccountId}`);
    // L4 (`docs/review/33-red-team-drive.md`): a trust rule applies at every entrance
    // (`CLAUDE.md` §3) — `job.tenantId` is the tenant the ENQUEUER claimed, `identity.tenantId`
    // is what the row itself is scoped to under `withSecrets`' cross-tenant grant. No path
    // reaches this handler with a mismatched pair today (every enqueue site resolves the account
    // from the SAME tenant it is acting as), but the vault pool has no RLS to catch a future one
    // that does, so this is a fail-closed interlock, not a caveat left in a doc.
    if (job.tenantId !== null && job.tenantId !== identity.tenantId) {
      throw new Error(
        `revoke_storage_credential: job tenant ${job.tenantId} does not match account ${storageAccountId}'s tenant ${identity.tenantId}`);
    }

    // R16-6 / RT7-04: a superseded or disconnected row's token belongs to the SAME Google grant a
    // live row (this tenant's fresh same-account reconnect, or another tenant) may still use.
    // Checked HERE, at run time, not when the job was enqueued: the swap enqueues this job before
    // its new row exists, and a disconnect can be followed by another tenant connecting the account.
    // Shared: destroy the secret locally, send no `/revoke`, say so in the audit trail.
    const externalAccountId = await deps.db.withSecrets((tx) => getExternalAccountId(tx, storageAccountId));
    if (await grantIsShared(deps.db, externalAccountId, storageAccountId)) {
      await deps.db.withSecrets((tx) => deleteSecret(tx, storageAccountId));
      await deps.db.withTenant(identity.tenantId, (tx) => audit(tx, {
        tenantId: identity.tenantId, action: 'integration.grant_discarded_not_revoked', decision: 'accepted',
        actorType: 'system', subjectType: 'storage_account', subjectId: storageAccountId,
        detail: { storageAccountId, reason: GRANT_SHARED_REASON },
      }));
      deps.logger.info({ storageAccountId }, 'revoke_storage_credential.discarded_grant_shared');
      return;
    }

    const refreshToken = await openSecret(
      deps.kms, { tenantId: identity.tenantId, storageAccountId, purpose: REFRESH_TOKEN_PURPOSE }, secretRow);

    try {
      await deps.oauth.revoke(refreshToken);
      await deps.db.withSecrets((tx) => deleteSecret(tx, storageAccountId));
      deps.logger.info({ storageAccountId }, 'revoke_storage_credential.revoked');
    } catch (err) {
      const exhausted = job.attempts >= job.maxAttempts;
      if (!exhausted) throw err;

      // §2.5 step 4: local destruction guaranteed, remote revocation best-effort.
      await deps.db.withSecrets((tx) => deleteSecret(tx, storageAccountId));
      deps.logger.warn(
        { storageAccountId, err: err instanceof Error ? err.message : String(err) },
        'revoke_storage_credential.exhausted_destroyed_locally');
      await raiseOperatorAlertStandalone(deps.queue, {
        class: 'integration.revoke_failed', tenantId: identity.tenantId,
        subject: `revoking the Drive credential at Google failed ${job.maxAttempts} time(s); destroyed locally`,
        detail: { storageAccountId },
      }, deps.clock.now(), deps.alertWindowSeconds).catch(() => {});
    }
  };
}
