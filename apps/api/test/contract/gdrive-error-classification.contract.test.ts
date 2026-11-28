/**
 * apps/api/test/contract/gdrive-error-classification.contract.test.ts — R16-3 / RT7-02
 * (`docs/review/37-red-team-drive-pass3.md`): the four failure CONDITIONS Drive reports, each in
 * BOTH of Google's error envelopes (the legacy `errors[].reason` array and the unified
 * `error.status` shape), driven through the real adapter against a throwaway stub. A classifier
 * for a condition must be satisfiable in every envelope Google may use, and a generic shared
 * status (`RESOURCE_EXHAUSTED`) must never decide between conditions.
 *
 * UNVERIFIED against live Google (no credentials): the bodies are the documented shapes.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createGDrivePrivateShare } from '../../src/adapters/gdrive/privateShare.ts';
import { createGDriveQuotaProbe } from '../../src/adapters/gdrive/quota.ts';
import { classifyQuotaProbeRefusal, isQuotaProbeScopeRefusal } from '../../src/domain/integrations/driveQuota.ts';
import {
  AuthError, RateLimitedError, ShareQuotaExceededError, StorageExhaustedError, type ProviderError,
} from '../../src/lib/errors.ts';

type Body = { status: number; body: unknown };
type Case = { condition: string; envelope: 'legacy' | 'modern'; response: Body; expected: new (...a: never[]) => ProviderError };

const legacy = (httpStatus: number, reason: string, message: string): Body => ({
  status: httpStatus, body: { error: { code: httpStatus, message, errors: [{ domain: 'usageLimits', reason, message }] } },
});
const modern = (httpStatus: number, message: string): Body => ({
  status: httpStatus, body: { error: { code: httpStatus, message, status: 'RESOURCE_EXHAUSTED' } },
});

const CASES: Case[] = [
  { condition: 'storage full', envelope: 'legacy', expected: StorageExhaustedError,
    response: legacy(403, 'storageQuotaExceeded', 'The user has exceeded their Drive storage quota.') },
  { condition: 'storage full', envelope: 'modern', expected: StorageExhaustedError,
    response: modern(403, "The user's Drive storage quota has been exceeded.") },
  { condition: 'sharing velocity', envelope: 'legacy', expected: ShareQuotaExceededError,
    response: legacy(403, 'sharingRateLimitExceeded', 'Rate limit exceeded.') },
  { condition: 'sharing velocity', envelope: 'modern', expected: ShareQuotaExceededError,
    response: modern(403, 'Rate limit exceeded. User message: "Sorry, you have exceeded your sharing quota."') },
  { condition: 'per-user rate limit', envelope: 'legacy', expected: ShareQuotaExceededError,
    response: legacy(403, 'userRateLimitExceeded', 'User rate limit exceeded.') },
  { condition: 'per-user rate limit', envelope: 'modern', expected: RateLimitedError,
    response: modern(403, 'Quota exceeded for quota metric requests.') },
  { condition: '429 throttle', envelope: 'legacy', expected: RateLimitedError,
    response: legacy(429, 'rateLimitExceeded', 'Rate Limit Exceeded') },
  { condition: '429 throttle', envelope: 'modern', expected: RateLimitedError,
    response: modern(429, 'Rate Limit Exceeded') },
  // The over-match RT7-02 found: the generic status alongside Google's exact reason.
  { condition: 'sharing velocity + generic status', envelope: 'modern', expected: ShareQuotaExceededError,
    response: { status: 403, body: { error: { code: 403, status: 'RESOURCE_EXHAUSTED', message: 'Rate limit exceeded.',
      errors: [{ reason: 'sharingRateLimitExceeded', message: 'Rate limit exceeded.' }] } } } },
  { condition: 'storage full as a 429-looking body', envelope: 'modern', expected: RateLimitedError,
    response: modern(429, "The user's Drive storage quota has been exceeded.") },
];

let next: Body = { status: 500, body: {} };

describe('gdrive error classification: four conditions x both envelopes (R16-3 / RT7-02)', () => {
  let stub: Server; let baseUrl: string; let uploadUrl: string;
  before(async () => {
    stub = createServer((req, res) => {
      req.resume();
      req.on('end', () => { res.writeHead(next.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(next.body)); });
    });
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    const { port } = stub.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/drive/v3`; uploadUrl = `http://127.0.0.1:${port}/upload/drive/v3`;
  });
  after(async () => { await new Promise<void>((r) => stub.close(() => r())); });

  const adapter = () => createGDrivePrivateShare({
    clientId: null, clientSecret: null, refreshToken: null, readBlob: async () => Buffer.from('b'),
    baseUrl, uploadUrl, getAccessToken: async () => 'tok',
  });
  const ref = { storageAccountId: 'acct', externalId: 'obj' };

  for (const c of CASES) {
    it(`${c.condition} / ${c.envelope} envelope -> ${c.expected.name}`, async () => {
      next = c.response;
      for (const call of [
        () => adapter().addViewer(ref, 'r@example.com'),
        () => adapter().copy(ref, 'c.pdf'),
        () => adapter().upload({ blob: { key: 'k', sizeBytes: 1, sha256: 'x' }, name: 'a', folder: 'f', account: { id: 'acct', rootFolderId: null } }),
      ]) {
        const thrown = await call().then(() => null, (e: unknown) => e);
        assert.ok(thrown instanceof c.expected, `got ${(thrown as Error)?.name}: ${(thrown as Error)?.message}`);
      }
    });
  }

  it('a RESOURCE_EXHAUSTED throttle never carries provider prose in the typed error detail beyond what/status', async () => {
    next = modern(429, 'prose-that-must-not-be-persisted');
    const thrown = await adapter().addViewer(ref, 'r@example.com').then(() => null, (e: unknown) => e) as RateLimitedError;
    assert.deepEqual(Object.keys(thrown.detail).sort(), ['status', 'what']);
  });
});

describe('R19-1 / R19-3: a 403 carries the SAME machine tokens in both envelopes (detail.reasons)', () => {
  let stub: Server; let baseUrl: string;
  before(async () => {
    stub = createServer((req, res) => {
      req.resume();
      req.on('end', () => { res.writeHead(next.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(next.body)); });
    });
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}/drive/v3`;
  });
  after(async () => { await new Promise<void>((r) => stub.close(() => r())); });

  const share = () => createGDrivePrivateShare({
    clientId: null, clientSecret: null, refreshToken: null, readBlob: async () => Buffer.from('b'),
    baseUrl, uploadUrl: baseUrl, getAccessToken: async () => 'tok',
  }).addViewer({ storageAccountId: 'acct', externalId: 'obj' }, 'r@example.com').then(() => null, (e: unknown) => e);
  const probe = () => createGDriveQuotaProbe({ baseUrl }).getStorageQuota('tok').then(() => null, (e: unknown) => e);

  const LEGACY_SHARE = { status: 403, body: { error: { code: 403, message: 'm', errors: [{ reason: 'teamDrivesSharingRestrictionNotAllowed', message: 'm' }] } } };
  const MODERN_SHARE = { status: 403, body: { error: { code: 403, message: 'm', status: 'PERMISSION_DENIED',
    details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'teamDrivesSharingRestrictionNotAllowed', domain: 'googleapis.com' }] } } };

  it('share 403: errors[].reason (legacy) and details[].reason + status (modern) both reach detail.reasons', async () => {
    next = LEGACY_SHARE;
    const a = await share() as AuthError;
    assert.ok(a instanceof AuthError);
    assert.deepEqual(a.detail['reasons'], ['teamDrivesSharingRestrictionNotAllowed']);
    next = MODERN_SHARE;
    const b = await share() as AuthError;
    assert.ok(b instanceof AuthError);
    assert.deepEqual(b.detail['reasons'], ['PERMISSION_DENIED', 'teamDrivesSharingRestrictionNotAllowed']);
  });

  it('only identifier-shaped tokens travel: prose, an address or a long string in a reason is dropped', async () => {
    next = { status: 403, body: { error: { code: 403, status: 'PERMISSION_DENIED', errors: [{ reason: 'r@example.com' }, { reason: 'has space' }],
      details: [{ reason: 'x'.repeat(65) }, { reason: 42 }, { reason: 'SHARING_DISABLED_BY_ADMIN' }] } } };
    const e = await share() as AuthError;
    assert.deepEqual(e.detail['reasons'], ['PERMISSION_DENIED', 'SHARING_DISABLED_BY_ADMIN']);
  });

  const PROBE_CASES: [string, Body, string | null][] = [
    ['legacy insufficientPermissions', { status: 403, body: { error: { code: 403, errors: [{ reason: 'insufficientPermissions' }] } } }, 'probe_scope_refused'],
    ['modern PERMISSION_DENIED status alone', { status: 403, body: { error: { code: 403, status: 'PERMISSION_DENIED' } } }, 'probe_scope_refused'],
    ['modern ErrorInfo ACCESS_TOKEN_SCOPE_INSUFFICIENT', { status: 403, body: { error: { code: 403, details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } } }, 'probe_scope_refused'],
    ['legacy unknown reason', { status: 403, body: { error: { code: 403, errors: [{ reason: 'somethingNew' }] } } }, 'probe_forbidden_unclassified'],
    ['modern unknown status and reason', { status: 403, body: { error: { code: 403, status: 'SOMETHING_ELSE', details: [{ reason: 'NEW_REASON' }] } } }, 'probe_forbidden_unclassified'],
    ['403 with an empty body', { status: 403, body: {} }, 'probe_forbidden_unclassified'],
    ['429 throttle (could not answer, not a refusal)', { status: 429, body: {} }, null],
    ['503 (could not answer)', { status: 503, body: {} }, null],
  ];
  for (const [label, response, code] of PROBE_CASES) {
    it(`probe: ${label} -> ${code ?? 'no alert'}`, async () => {
      next = response;
      const err = await probe();
      assert.ok(err, 'the probe must fail');
      assert.equal(classifyQuotaProbeRefusal(err), code);
      assert.equal(isQuotaProbeScopeRefusal(err), code === 'probe_scope_refused');
    });
  }
});
