/**
 * apps/web/test/fixtures/driveStatus.ts -- R16-8 / QA4-01: the ONLY way a web test builds a
 * `GET /api/integrations/drive` payload.
 *
 * Why it exists: the web tests passed on fixtures the API can never produce (`('degraded', true)`),
 * which is how the degraded and reconnect states became unreachable without a red test. The
 * invariant that makes those pairs impossible lives HERE, once: `connected` means "status is
 * active" (`docs/32-api.md` §7a, Round 14 L1), so a builder that derives it from `status` cannot
 * emit `{ status: 'degraded', connected: true }`. A test that needs a different shape has to say so
 * by editing this file, in review.
 */
import type { DriveAccountStatus, DriveAccountType, DriveConnection } from '../../src/lib/api.ts';

/** Every `lastErrorCode` the API can send (`docs/32-api.md` §7a): the typed codes only, or `null`. */
export const API_LAST_ERROR_CODES = [
  'storage_quota_exceeded', 'share_quota_exceeded', 'sharing_forbidden', 'auth', 'credential_revoked',
] as const;
export type ApiLastErrorCode = (typeof API_LAST_ERROR_CODES)[number];

/** The error code the backend writes alongside each status (null for a healthy or retired row). */
const DEFAULT_CODE: Record<DriveAccountStatus, ApiLastErrorCode | null> = {
  active: null, degraded: 'storage_quota_exceeded', revoked: 'credential_revoked', retired: null,
};

export function driveStatusPayload(
  status: DriveAccountStatus | null,
  overrides: Partial<Omit<DriveConnection, 'status' | 'connected'>> & { lastErrorCode?: ApiLastErrorCode | null } = {},
): DriveConnection {
  const accountType: DriveAccountType | null = status === null ? null : 'personal';
  return {
    connected: status === 'active',
    status,
    accountEmail: status === null ? null : 'owner@example.com',
    accountType,
    connectedAt: status === null ? null : '2026-09-12T10:14:00.000Z',
    lastErrorCode: status === null ? null : DEFAULT_CODE[status],
    filesStillCentral: 0,
    ...overrides,
  };
}
