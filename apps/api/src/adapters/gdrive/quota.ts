/**
 * apps/api/src/adapters/gdrive/quota.ts -- the Drive storage-quota probe (R16-1 / RT7-01,
 * `docs/design/13-orchestrator-decisions.md` Round 16).
 *
 * `about.get?fields=storageQuota` is the ONLY call that can show a degraded customer Drive has
 * room again without writing bytes into it. Its answer is `{ limit?, usage, usageInDrive,
 * usageInDriveTrash }` with every number a decimal STRING; `limit` is ABSENT for an unlimited
 * quota (a Workspace pooled plan), which the caller treats as "has room".
 *
 * Scope: the `drive.file` scope is among the scopes Drive's reference lists for `about.get`.
 * UNVERIFIED against live Google (no credentials in this environment) -- if a real account answers
 * 403 `insufficientPermissions` here, the daily check treats that as "probe failed", the account
 * stays `degraded`, and the failure mode is the SAFE one (never clears), which `docs/30-runbook.md`
 * §2a says to verify during the live go-live check.
 *
 * Provider prose never leaves this file: every failure is a typed error carrying the HTTP status.
 */
import type { DriveQuotaPort, StorageQuota } from '../../ports/types.ts';
import { googleErrorTokens, type GoogleErrorBody } from './errorReasons.ts';
import { AuthError, PermanentError, RateLimitedError, TransientError } from '../../lib/errors.ts';

export function createGDriveQuotaProbe(config: { baseUrl?: string } = {}): DriveQuotaPort {
  const baseUrl = config.baseUrl ?? 'https://www.googleapis.com/drive/v3';
  return {
    provider: 'gdrive',
    async getStorageQuota(accessToken: string): Promise<StorageQuota> {
      const res = await fetch(`${baseUrl}/about?fields=storageQuota`, {
        headers: { authorization: `Bearer ${accessToken}` },
      }).catch((cause: unknown) => { throw new TransientError('gdrive', `about.get failed: ${String(cause)}`); });

      if (res.status === 401 || res.status === 403) {
        // R18-2 / R19-3: Google's own machine tokens (never prose) travel in `detail.reasons` so the
        // caller can tell "refused for scope" from "could not answer". Read from BOTH envelopes:
        // `errors[].reason`, `error.status` and `error.details[].reason` (RT9-03).
        const body = (await res.json().catch(() => ({}))) as GoogleErrorBody;
        const reasons = googleErrorTokens(body);
        throw new AuthError('gdrive', `about.get rejected (HTTP ${res.status})`, { what: 'about.get', status: res.status, reasons });
      }
      if (res.status === 429) {
        throw new RateLimitedError('gdrive', Number(res.headers.get('retry-after') ?? 60) * 1000, { what: 'about.get', status: 429 });
      }
      if (res.status >= 500) throw new TransientError('gdrive', `about.get returned ${res.status}`);
      if (!res.ok) throw new PermanentError('gdrive', `about.get returned HTTP ${res.status}`, { what: 'about.get' }, { status: res.status });

      const json = (await res.json().catch(() => ({}))) as { storageQuota?: { limit?: string; usage?: string } };
      const quota = json.storageQuota;
      // A response with no `storageQuota` at all is NOT "unlimited" -- that would clear a degraded
      // account on a malformed body. Only a present `usage` with an absent `limit` is unlimited.
      const usage = toBytes(quota?.usage);
      if (!quota || usage === null) {
        throw new PermanentError('gdrive', 'about.get returned no storageQuota.usage', { what: 'about.get' }, { status: res.status });
      }
      const limit = quota.limit === undefined ? null : toBytes(quota.limit);
      if (quota.limit !== undefined && limit === null) {
        throw new PermanentError('gdrive', 'about.get returned an unparseable storageQuota.limit', { what: 'about.get' }, { status: res.status });
      }
      return { usageBytes: usage, limitBytes: limit };
    },
  };
}

function toBytes(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{1,18}$/.test(v)) return null;
  return Number(v);
}
