/**
 * QA4-01 (QA follow-up gate, **High**) — *the owner-facing "degraded" and "reconnect needed" states
 * are unreachable end to end: Round 14 made `GET /api/integrations/drive` report `connected:false`
 * for every non-`active` account (L1), but every web predicate that renders those states still
 * requires `connected === true`.*
 *
 * Real API payloads (captured from the running app, `createDriveTestApp`, 2026-11 QA run):
 *   full Drive : { connected:false, status:'degraded', lastErrorCode:'storage_quota_exceeded', ... }
 *   revoked    : { connected:false, status:'revoked',  lastErrorCode:'credential_revoked',    ... }
 * Consequences:
 *   - Home: `driveHomeCardKind(status, connected)` returns null — no banner for either state.
 *   - Settings: `drive.data && !drive.data.connected` renders `DriveNotConnectedCard` ("connect your
 *     Drive") for a degraded or revoked account; the connected-card branch (which carries the
 *     `lastErrorCode` explanation) and the reconnect-card branch (`connected && revoked`) are both
 *     unreachable (`apps/web/src/pages/Settings.tsx` ~371/375/387).
 *   - The web unit tests pass because they feed the impossible pairs `('degraded', true)` /
 *     `('revoked', true)`.
 * The QA3 complaint ("dashboard reports a healthy connection for a full Drive") has become
 * "dashboard reports NOT CONNECTED", which is still not the truth the owner needs (UX §3.3/§6.5).
 *
 * Run from the web lane: TSX_TSCONFIG_PATH=apps/web/tsconfig.json node --test --import tsx <file>
 * after copying into apps/web/test/ (relative imports below).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { driveHomeCardKind } from '../src/components/drive.tsx';

// AMENDED 2026-11-28 (R16-8, backend/frontend fix round 4): the payloads come from the shared
// fixture builder (which cannot emit an impossible pair) and `driveHomeCardKind` now takes `status`
// alone -- the second argument WAS the defect. The requirement asserted is unchanged.
import { driveStatusPayload } from './fixtures/driveStatus.ts';
const FULL_DRIVE_PAYLOAD = driveStatusPayload('degraded');
const REVOKED_PAYLOAD = driveStatusPayload('revoked');

describe('QA4-01: the Home card is chosen from the status the API really sends', () => {
  it('a degraded (full-Drive) account shows the degraded card', () => {
    assert.equal(driveHomeCardKind(FULL_DRIVE_PAYLOAD.status), 'degraded',
      'no Home card for a full Drive: the API says connected:false for status degraded, the predicate requires connected');
  });
  it('a revoked account shows the reconnect card', () => {
    assert.equal(driveHomeCardKind(REVOKED_PAYLOAD.status), 'reconnect',
      'no Home card for a revoked account for the same reason');
  });
});

describe('QA4-01: Settings does not tell a degraded/revoked owner they are "not connected"', () => {
  it('the not-connected card is gated on more than !connected', () => {
    const src = readFileSync(join(process.cwd(), 'apps/web/src/pages/settings/Connections.tsx'), 'utf8');
    const at = src.indexOf('<DriveNotConnectedCard');
    assert.ok(at > 0, 'DriveNotConnectedCard is no longer rendered by Settings — update this gate');
    const guard = src.slice(Math.max(0, at - 160), at);
    assert.match(guard, /degraded|revoked|status/,
      'Settings renders the "connect your Drive" card for every `!connected` account, which the API now '
      + 'reports for degraded and revoked ones; the card that explains a full Drive is behind `connected && …`');
  });
});
