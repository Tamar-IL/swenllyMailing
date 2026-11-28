/**
 * RT9-03 (AI Red Team pass 9, Low) -- R18-2's "a probe refused for scope pages the operator, who has
 * the manual clearer" rests on `isQuotaProbeScopeRefusal` recognising the refusal. `quota.ts` reads
 * reasons ONLY from the legacy `error.errors[].reason` array. Google's current error model puts the
 * machine reason in `error.details[]` (`google.rpc.ErrorInfo`, e.g. `ACCESS_TOKEN_SCOPE_INSUFFICIENT`)
 * with `status: 'PERMISSION_DENIED'`, and RT6-02 already caught Google dropping `errors[]` for
 * storage quota. In that envelope reasons=[]: no `integration.quota_probe_unavailable` alert, the
 * account stays `degraded` forever, every delivery of the tenant goes to the central account at the
 * platform's cost, and nobody is told the manual clearer is needed. The set entry
 * `ACCESS_TOKEN_SCOPE_INSUFFICIENT` is unreachable as written: that token is an ErrorInfo reason,
 * never an `errors[].reason` (CLAUDE.md §3, "implemented is not wired" -- a value nothing produces).
 *
 * PROPERTY. A scope refusal is recognised in BOTH envelopes (the RT6-02 rule: every condition has a
 * detector in both shapes).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createGDriveQuotaProbe } from '../../../../../apps/api/src/adapters/gdrive/quota.ts';
import { isQuotaProbeScopeRefusal } from '../../../../../apps/api/src/domain/integrations/driveQuota.ts';

const MODERN_SCOPE_REFUSAL = {
  error: {
    code: 403, message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED',
    details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
      domain: 'googleapis.com', metadata: { service: 'drive.googleapis.com', method: 'google.apps.drive.v3.DriveAbout.Get' } }],
  },
};

describe('RT9-03: a quota probe refused for scope is recognised in the modern error envelope', () => {
  let server: Server; let baseUrl = '';
  before(async () => {
    server = createServer((_req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify(MODERN_SCOPE_REFUSAL));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/drive/v3`;
  });
  after(async () => { await new Promise<void>((r) => server.close(() => r())); });

  it('PERMISSION_DENIED + ErrorInfo ACCESS_TOKEN_SCOPE_INSUFFICIENT (no errors[]) is a scope refusal', async () => {
    const probe = createGDriveQuotaProbe({ baseUrl });
    const err = await probe.getStorageQuota('token').then(() => null, (e: unknown) => e);
    assert.ok(err, 'the probe must fail on a 403');
    assert.equal(isQuotaProbeScopeRefusal(err), true,
      `the 403 was not recognised as a scope refusal (detail.reasons=${JSON.stringify((err as { detail?: { reasons?: unknown } }).detail?.reasons)}): `
      + 'quota.ts reads only error.errors[].reason, so no integration.quota_probe_unavailable alert is ever raised and the full-Drive '
      + 'degradation is permanent and silent');
  });
});
