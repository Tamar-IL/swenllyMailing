/**
 * apps/api/test/integration/upload-quota.test.ts — AppSec L-3 (`docs/review/20-appsec.md`):
 * "no explicit per-tenant storage quota on file uploads... an authenticated-but-malicious tenant
 * owner can upload an unbounded number of files and fill the shared blob store / disk."
 *
 * Driven through the REAL `POST /api/files` multipart route (not `uploadFile` directly) so the
 * 413/409 status codes and the machine-readable error codes are proven at the HTTP boundary a
 * client actually sees, and through `GET /api/files` for the additive usage field. The two limits
 * (bytes, file count) are tested in separate tenants so one boundary never masks the other.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';

function buildUpload(filename: string, sizeBytes: number, fill = 0x41): { boundary: string; body: Buffer } {
  const boundary = '----swenllyquota0000000000000000';
  const content = Buffer.alloc(sizeBytes, fill);
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`, 'utf8'),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);
  return { boundary, body };
}

async function upload(t: TestApp, session: Session, filename: string, sizeBytes: number) {
  const { boundary, body } = buildUpload(filename, sizeBytes);
  const res = await t.app.http.inject({
    method: 'POST', url: '/api/files',
    headers: {
      cookie: session.cookie, 'x-swenlly-csrf': session.csrfToken,
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  let parsed: unknown = res.body;
  try { parsed = JSON.parse(res.body); } catch { /* fine */ }
  return { status: res.statusCode, body: parsed as { error?: string; file?: { id: string } } };
}

type FilesUsage = { files: unknown[]; usage: { bytesUsed: number; bytesQuota: number; fileCount: number; fileCountLimit: number } };

describe('AppSec L-3: the BYTE quota, enforced at POST /api/files', () => {
  let t: TestApp;
  let shop: TestTenant;
  let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // Small enough to hit deliberately, in a readable test — the production default is 2 GiB.
    // A generous file-count ceiling here so this describe only ever exercises the byte gate.
    t = await createTestApp({
      label: 'uploadquotabytes',
      env: { UPLOAD_QUOTA_BYTES_PER_TENANT: '1000', UPLOAD_MAX_FILES_PER_TENANT: '100' },
    });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('a file well under the byte quota uploads normally', async () => {
    const res = await upload(t, session, 'a.bin', 200);
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  it('a refused upload leaves nothing on the disk', async () => {
    const stored = (t.app.ports.blobStore as unknown as { store: Map<string, Buffer> }).store.size;
    for (let i = 0; i < 3; i++) assert.equal((await upload(t, session, `big${i}.bin`, 1200 + i)).status, 413);
    assert.equal((t.app.ports.blobStore as unknown as { store: Map<string, Buffer> }).store.size, stored);
  });

  it('GET /api/files reports usage against the configured quota, additive to the file list', async () => {
    const res = await api<FilesUsage>(t, session, 'GET', '/api/files');
    assert.equal(res.status, 200);
    assert.equal(res.body.usage.bytesUsed, 200, 'usage must reflect the one file already uploaded');
    assert.equal(res.body.usage.bytesQuota, 1000);
    assert.equal(res.body.usage.fileCount, 1);
    assert.equal(res.body.usage.fileCountLimit, 100);
  });

  it('a file that would push usage OVER the byte quota is refused 413 upload_quota_exceeded, and nothing is stored', async () => {
    // 200 already used; +900 would reach 1100 > 1000.
    const res = await upload(t, session, 'toobig.bin', 900);
    assert.equal(res.status, 413, JSON.stringify(res.body));
    assert.equal(res.body.error, 'upload_quota_exceeded');

    const after1 = await api<FilesUsage>(t, session, 'GET', '/api/files');
    assert.equal(after1.body.usage.bytesUsed, 200, 'the refused upload must not have written any bytes into usage');
    assert.equal(after1.body.usage.fileCount, 1);
  });

  it('a file that fits the byte quota EXACTLY at the boundary is accepted (a strict >, not >=)', async () => {
    // 200 used; +800 = exactly 1000, the quota itself — must be accepted, not refused.
    const res = await upload(t, session, 'boundary.bin', 800);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const usage = await api<FilesUsage>(t, session, 'GET', '/api/files');
    assert.equal(usage.body.usage.bytesUsed, 1000);
  });

  it('one more byte over an already-exhausted quota is refused', async () => {
    const res = await upload(t, session, 'onemore.bin', 1);
    assert.equal(res.status, 413, JSON.stringify(res.body));
    assert.equal(res.body.error, 'upload_quota_exceeded');
  });
});

describe('AppSec L-3: the FILE-COUNT ceiling, independent of bytes', () => {
  let t: TestApp;
  let shop: TestTenant;
  let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // A generous byte quota here so this describe only ever exercises the count gate.
    t = await createTestApp({
      label: 'uploadquotacount',
      env: { UPLOAD_QUOTA_BYTES_PER_TENANT: '10000000', UPLOAD_MAX_FILES_PER_TENANT: '3' },
    });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('three small uploads reach the file-count ceiling without ever touching the byte quota', async () => {
    for (const name of ['f1.bin', 'f2.bin', 'f3.bin']) {
      const res = await upload(t, session, name, 100);
      assert.equal(res.status, 200, `${name}: ${JSON.stringify(res.body)}`);
    }
    const usage = await api<FilesUsage>(t, session, 'GET', '/api/files');
    assert.equal(usage.body.usage.fileCount, 3);
    assert.equal(usage.body.usage.bytesUsed, 300);
  });

  it('a FOURTH upload is refused 409 upload_file_limit_exceeded — even a 0-byte file, proving the gate is on COUNT, not bytes', async () => {
    const res = await upload(t, session, 'f4.bin', 0);
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error, 'upload_file_limit_exceeded');

    const usage = await api<FilesUsage>(t, session, 'GET', '/api/files');
    assert.equal(usage.body.usage.fileCount, 3, 'the refused 4th upload must not have been counted');
  });
});
