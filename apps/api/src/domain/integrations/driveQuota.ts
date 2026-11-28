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

export function hasQuotaHeadroom(quota: StorageQuota, headroomBytes: number): boolean {
  if (quota.limitBytes === null) return true;
  return quota.limitBytes - quota.usageBytes >= headroomBytes;
}
