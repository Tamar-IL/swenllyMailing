/**
 * apps/api/src/jobs/handlers/customerCredentialCheck.ts — architecture §5.3: "a daily,
 * token-only liveness check per connected customer account... one call to Google's token
 * endpoint, no Drive write, no quota, no velocity — and it detects the failure that actually
 * matters (a revoked or expired grant) a day before a customer's file request would have hit it."
 *
 * Runs on `db.withSecrets`, NOT `db.withSystem` — deliberately: `swenlly_system`'s own
 * `system_access` policy on `storage_accounts` is scoped to `tenant_id IS NULL` (architecture
 * §5.1), so it is structurally incapable of seeing a customer row at all. This check's whole job
 * is to enumerate EVERY tenant's customer_drive account, which is exactly what `swenlly_secrets`'
 * cross-tenant identity-column grant exists for (§2.3) — the same role the credential resolver
 * itself uses, not a new privilege carved out for this job.
 *
 * KNOWN RESIDUAL, stated rather than silently absent: architecture §5.3 also asks for "a dead-
 * man's switch (the advisor's 'the heartbeat not running at all' alert class)" on the scheduler
 * itself — NOT built in this pass (see the backend report). This handler is correct and safe to
 * schedule; the separate "is this job's own scheduler still ticking" monitor is a follow-up.
 */
import type { JobHandler } from '../worker.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import type { Queue } from '../queue.ts';
import type { KeyManagementPort } from '../../ports/kms.ts';
import type { OAuthClientPort } from '../../ports/oauth.ts';
import { CredentialRevokedError } from '../../lib/errors.ts';
import { openSecret } from '../../lib/envelope.ts';
import { deleteSecret, getSecret, REFRESH_TOKEN_PURPOSE } from '../../db/repositories/secrets.ts';
import { markAccountRevoked, markAccountVerified } from '../../db/repositories/storageAccounts.ts';
import { audit } from '../../domain/audit/log.ts';

export function customerCredentialCheckHandler(deps: {
  db: Db; clock: Clock; logger: Logger; queue: Queue; kms: KeyManagementPort; oauth: OAuthClientPort;
}): JobHandler {
  return async () => {
    // `swenlly_secrets`'s own column-level grant on `storage_accounts` (`db/policies/rls.sql`)
    // deliberately stops at `status` — never `last_error_code` ("this role never sees a
    // customer's ... last_error text"). Whether a `degraded` account actually clears is decided
    // entirely SERVER-SIDE, inside `markAccountVerified`'s own UPDATE (which runs on `withTenant`
    // — `swenlly_app`, which DOES hold that column) — never by reading the reason here first.
    const accounts = await deps.db.withSecrets((tx) => tx.query<{ id: string; tenant_id: string; status: string }>(
      `SELECT id, tenant_id, status::text AS status FROM storage_accounts
        WHERE kind = 'customer_drive' AND status IN ('active', 'degraded')`));

    let checked = 0; let revoked = 0; let stillDegraded = 0; let recovered = 0;
    for (const row of accounts.rows) {
      checked += 1;
      const secretRow = await deps.db.withSecrets((tx) => getSecret(tx, row.id));
      if (!secretRow) continue; // disconnected between the enumeration query and this check
      const at = deps.clock.now();
      try {
        const refreshToken = await openSecret(
          deps.kms, { tenantId: row.tenant_id, storageAccountId: row.id, purpose: REFRESH_TOKEN_PURPOSE }, secretRow);
        await deps.oauth.refresh(refreshToken);
        const verified = await deps.db.withTenant(row.tenant_id, (tx) => markAccountVerified(tx, row.tenant_id, row.id, at));
        // RT6-01/R15-1: a `storage_quota_exceeded` degradation is NOT cleared by this call — a
        // full Drive with a perfectly valid refresh token stays `degraded`. `verified.status` is
        // the row's OWN post-update value (read back via the same `swenlly_app` connection that
        // just wrote it), so this counter reflects what actually happened, not what was assumed.
        if (row.status === 'degraded' && verified?.status === 'active') recovered += 1;
        else if (row.status === 'degraded') stillDegraded += 1;
      } catch (err) {
        if (err instanceof CredentialRevokedError) {
          revoked += 1;
          await deps.db.withTenant(row.tenant_id, async (tx) => {
            await markAccountRevoked(tx, row.tenant_id, row.id, at);
            await audit(tx, {
              tenantId: row.tenant_id, action: 'integration.revoked_by_provider', decision: 'accepted',
              actorType: 'system', subjectType: 'storage_account', subjectId: row.id,
              detail: { storageAccountId: row.id, source: 'customer_credential_check' },
            });
          });
          await deps.db.withSecrets((tx) => deleteSecret(tx, row.id));
        } else {
          stillDegraded += 1;
          deps.logger.debug(
            { storageAccountId: row.id, err: err instanceof Error ? err.message : String(err) },
            'customer_credential_check.transient_failure');
        }
      }
    }
    deps.logger.info({ checked, revoked, recovered, stillDegraded }, 'customer_credential_check.done');
  };
}
