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
import {
  RateLimitedError, ShareQuotaExceededError, StorageExhaustedError, type ProviderError,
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
