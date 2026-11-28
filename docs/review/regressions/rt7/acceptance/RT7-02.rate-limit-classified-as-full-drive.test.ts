/**
 * RT7-02 (AI Red Team, pass 7 — **High**) — *the mirror image of RT6-02. R15-2 made
 * `error.status === 'RESOURCE_EXHAUSTED'` sufficient, on its own, to classify a Drive failure as
 * `StorageExhaustedError`, and checks it FIRST. But `RESOURCE_EXHAUSTED` is not a storage code: in
 * Google's unified error model (google.rpc.Code 8, the status every Google API pairs with HTTP 429)
 * it is the status for EVERY exhausted quota — per-user rate limits, per-project rate limits, and
 * the sharing-velocity limit this product's whole Sharing Engine rotates on.*
 *
 * So, in Google's current envelope:
 *   - an ordinary **429 throttle** becomes "your Drive is full": a customer Drive is degraded with
 *     `storage_quota_exceeded` — and since R15-1 that degradation is cleared ONLY by a successful
 *     write, which `resolvePrivateShareAccount` never again sends to a degraded account — and the
 *     owner is told to go delete files; on the CENTRAL account the same throttle now raises
 *     `integration.central_drive_unavailable` and is rethrown as a PermanentError;
 *   - a **sharing-velocity 403** that carries Google's own exact reason
 *     (`errors[].reason = 'sharingRateLimitExceeded'`, matched exactly one branch below) is
 *     overridden by the generic status and also becomes "your Drive is full", instead of the
 *     rotation the engine exists to perform.
 *
 * Breadth was the right instinct for RT6-02; the wrong field was made sufficient. Property that
 * would make it a non-issue: **a generic, shared status code may corroborate a classification but
 * must never override a specific reason, and never classify a 429 as storage exhaustion.**
 *
 * Driven at the real adapter boundary (`createGDrivePrivateShare`) against a throwaway local stub,
 * exactly like RT6-02. UNVERIFIED against live Google (no credentials): the bodies below are the
 * unified-envelope shape R15-2 itself asserts Google sends, with the status Google's own error
 * model assigns to these conditions.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createGDrivePrivateShare } from '../../src/adapters/gdrive/privateShare.ts';
import { RateLimitedError, ShareQuotaExceededError, StorageExhaustedError } from '../../src/lib/errors.ts';

let nextResponse: { status: number; body: unknown } = { status: 500, body: {} };

describe('RT7-02: a rate limit is never classified as a full Drive', () => {
  let stub: Server; let baseUrl: string; let uploadUrl: string;

  before(async () => {
    stub = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(nextResponse.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(nextResponse.body));
      });
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    const { port } = stub.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/drive/v3`;
    uploadUrl = `http://127.0.0.1:${port}/upload/drive/v3`;
  });
  after(async () => { await new Promise<void>((resolve) => stub.close(() => resolve())); });

  const adapter = () => createGDrivePrivateShare({
    clientId: null, clientSecret: null, refreshToken: null,
    readBlob: async () => Buffer.from('bytes'), baseUrl, uploadUrl,
    getAccessToken: async () => 'an-access-token',
  });
  const name = (e: unknown) => (e as { name?: string })?.name ?? String(e);

  it('a 429 throttle in the unified envelope (status RESOURCE_EXHAUSTED) on files.create is a RateLimitedError', async () => {
    nextResponse = { status: 429, body: { error: { code: 429, message: 'Rate Limit Exceeded', status: 'RESOURCE_EXHAUSTED' } } };
    let thrown: unknown;
    try {
      await adapter().upload({ blob: { key: 'k', sizeBytes: 5, sha256: 'x' }, name: 'a.pdf', folder: 'swenlly/t', account: { id: 'acct', rootFolderId: null } });
    } catch (err) { thrown = err; }
    assert.ok(!(thrown instanceof StorageExhaustedError),
      'an HTTP 429 "Rate Limit Exceeded" was classified as StorageExhaustedError purely because '
      + 'error.status === "RESOURCE_EXHAUSTED" — the status Google pairs with EVERY 429. On a '
      + 'customer Drive this writes last_error_code=storage_quota_exceeded (cleared only by a write '
      + 'the resolver never again sends there) and shows the owner "your Drive is full"; on the '
      + 'central account it raises central_drive_unavailable and a PermanentError for a throttle.');
    assert.ok(thrown instanceof RateLimitedError, `expected RateLimitedError, got ${name(thrown)}`);
  });

  it('a sharing-velocity 403 carrying Google\'s exact reason is a ShareQuotaExceededError even when status is RESOURCE_EXHAUSTED', async () => {
    nextResponse = { status: 403, body: { error: {
      code: 403, status: 'RESOURCE_EXHAUSTED',
      message: 'Rate limit exceeded. User message: "Sorry, you have exceeded your sharing quota."',
      errors: [{ domain: 'usageLimits', reason: 'sharingRateLimitExceeded', message: 'Rate limit exceeded.' }],
    } } };
    let thrown: unknown;
    try { await adapter().addViewer({ storageAccountId: 'acct', externalId: 'obj' }, 'reader@example.com'); }
    catch (err) { thrown = err; }
    assert.ok(thrown instanceof ShareQuotaExceededError,
      `got ${name(thrown)}: Google's own exact reason 'sharingRateLimitExceeded' — matched exactly by `
      + 'SHARE_QUOTA_REASONS one branch later — was overridden by the generic status check that '
      + 'privateShare.ts#fail runs FIRST. The engine degrades the account as "full" instead of rotating.');
  });

  it('a per-user rate limit (userRateLimitExceeded) in the same envelope is not storage exhaustion', async () => {
    nextResponse = { status: 403, body: { error: {
      code: 403, status: 'RESOURCE_EXHAUSTED', message: 'User rate limit exceeded.',
      errors: [{ domain: 'usageLimits', reason: 'userRateLimitExceeded', message: 'User rate limit exceeded.' }],
    } } };
    let thrown: unknown;
    try { await adapter().copy({ storageAccountId: 'acct', externalId: 'obj' }, 'copy.pdf'); }
    catch (err) { thrown = err; }
    assert.ok(!(thrown instanceof StorageExhaustedError),
      `userRateLimitExceeded + RESOURCE_EXHAUSTED was classified as ${name(thrown)} — a velocity limit is not a full Drive`);
  });
});
