/**
 * apps/api/src/domain/integrations/driveQuota.ts -- the one decision both quota probes share
 * (R16-1: the daily credential check; R16-2: a same-account reconnect).
 *
 * "Has room" means free space of AT LEAST `headroomBytes`, never merely "usage < limit": a Drive
 * that is full minus a few bytes would flip back to `active`, take the next upload and fail again
 * (the flip-flop RT6-01 described). An UNLIMITED quota (`limitBytes === null`, Google omits
 * `limit`) always has room.
 */
import type { StorageQuota } from '../../ports/types.ts';
import { AuthError } from '../../lib/errors.ts';

export function hasQuotaHeadroom(quota: StorageQuota, headroomBytes: number): boolean {
  if (quota.limitBytes === null) return true;
  return quota.limitBytes - quota.usageBytes >= headroomBytes;
}

/**
 * R18-2: the probe was REFUSED FOR SCOPE (403 with a scope/permission-shaped reason), as opposed to
 * "could not answer" (throttle, 5xx, malformed). `about.get` under `drive.file` is unverified live;
 * if Google refuses it, no probe will ever clear a full Drive, so the operator is told once per
 * account per window (`integration.quota_probe_unavailable`) and has the audited manual clearer.
 */
export function isQuotaProbeScopeRefusal(err: unknown): boolean {
  if (!(err instanceof AuthError) || err.detail['status'] !== 403) return false;
  const reasons = err.detail['reasons'];
  return Array.isArray(reasons) && reasons.some((r) => typeof r === 'string' && SCOPE_REFUSAL_REASONS.has(r));
}
const SCOPE_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  'insufficientPermissions', 'insufficientScopes', 'accessNotConfigured', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
]);
