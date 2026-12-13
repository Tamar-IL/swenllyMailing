/**
 * QA4-PIN-A — pins each branch of the full-Drive classifier on its own. GREEN on the current tree.
 * Mutation M3a/M3b/M3c in docs/review/36-qa-drive-2.md removes one branch at a time and the whole
 * committed suite stays green, because every fake body carries ALL THREE signals (reason, status and
 * the words "storage quota"). Each body below carries exactly one.
 * Run from apps/api/test/contract/ (relative imports).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGDrivePrivateShare } from '../../src/adapters/gdrive/privateShare.ts';
import { StorageExhaustedError } from '../../src/lib/errors.ts';

function adapterAnswering(status: number, body: unknown) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  })) as typeof fetch;
  const drive = createGDrivePrivateShare({
    clientId: null, clientSecret: null, refreshToken: null,
    readBlob: async () => Buffer.from('x'), baseUrl: 'http://drive.test/drive/v3',
    uploadUrl: 'http://drive.test/upload/drive/v3', getAccessToken: async () => 'tok',
  });
  return { drive, restore: () => { globalThis.fetch = realFetch; } };
}
const upload = (d: ReturnType<typeof adapterAnswering>['drive']) => d.upload({
  blob: { key: 'k', sizeBytes: 1, sha256: 'x' }, name: 'f.pdf', folder: 't/1', account: { id: 'a', rootFolderId: null },
});

describe('QA4-PIN-A: each full-Drive signal alone classifies as StorageExhaustedError', () => {
  it('legacy errors[].reason only (no status, no recognisable message)', async () => {
    const { drive, restore } = adapterAnswering(403, { error: { code: 403, message: 'Forbidden', errors: [{ reason: 'storageQuotaExceeded', message: 'x' }] } });
    try { await assert.rejects(() => upload(drive), StorageExhaustedError); } finally { restore(); }
  });
  it('modern error.status only (no errors[], message without "storage quota")', async () => {
    const { drive, restore } = adapterAnswering(403, { error: { code: 403, message: 'The limit was reached', status: 'RESOURCE_EXHAUSTED' } });
    try { await assert.rejects(() => upload(drive), StorageExhaustedError); } finally { restore(); }
  });
  it('message text only (no errors[], no status)', async () => {
    const { drive, restore } = adapterAnswering(403, { error: { code: 403, message: 'The user has exceeded their Drive storage quota.' } });
    try { await assert.rejects(() => upload(drive), StorageExhaustedError); } finally { restore(); }
  });
});
