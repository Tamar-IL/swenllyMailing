/**
 * Contract tests for the two REAL storage adapters — Google Drive and Zoho WorkDrive.
 *
 * There are no credentials in this environment and no reachable provider, so what these tests
 * assert is the half that is ours: **the request we build**. A tiny loopback HTTP server stands
 * in for the provider, so the URL, the method, the headers and the body are checked as bytes
 * rather than by reading the adapter. That is the only part of the contract a wrong model cannot
 * hide, and it is exactly what Phase 9 will diff against a live recording.
 *
 * The three facts these tests exist to protect, each of which is easy to lose in a refactor and
 * silent when lost:
 *
 *   1. **`drive.file` and only `drive.file`** (ADV1, `docs/lessons.md` Advisor 2026-09-07). Never
 *      `drive`, never `drive.readonly`. The safe property is the SCOPE, not the fact that the
 *      account is ours — `drive.file` is non-sensitive, so no Google verification and no CASA.
 *   2. **Zoho's JSON:API `Accept` header** (`research/05 §2`): its JSON:API endpoints return 415
 *      without `application/vnd.api+json`. `scenarios.zohoRequiresJsonApiAccept` names the
 *      failure; this asserts the header is actually sent.
 *   3. **The upload host is a different host** for WorkDrive, and that one call must NOT send the
 *      JSON:API content type — it is `multipart/form-data`, and overriding the content type
 *      strips the boundary and produces a body the server cannot parse.
 *
 * WHAT THESE TESTS DO NOT PROVE, and QA must not claim: that Google or Zoho accept any of it.
 * The shapes are hand-built from `docs/research/05` and are UNVERIFIED until Phase 9.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createGDrivePrivateShare, DRIVE_SCOPE, SHARE_QUOTA_PATTERNS } from '../../src/adapters/gdrive/privateShare.ts';
import { createZohoPublicLink, ZOHO_JSON_API_ACCEPT } from '../../src/adapters/zoho/publicLink.ts';
import { AuthError, PermanentError, ShareQuotaExceededError } from '../../src/lib/errors.ts';

type Captured = {
  method: string; url: string; headers: Record<string, string | string[] | undefined>; body: Buffer;
};

/** A loopback provider. Each test sets `reply` to the status/body it wants back. */
function stubProvider() {
  const captured: Captured[] = [];
  let reply: { status: number; body: unknown } = { status: 200, body: {} };
  let server: Server;
  let base = '';

  return {
    captured,
    last: () => captured.at(-1)!,
    setReply: (status: number, body: unknown) => { reply = { status, body }; },
    base: () => base,
    async start() {
      server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          captured.push({
            method: req.method ?? '', url: req.url ?? '', headers: req.headers,
            body: Buffer.concat(chunks),
          });
          res.writeHead(reply.status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(reply.body));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    async stop() { await new Promise<void>((resolve) => server.close(() => resolve())); },
  };
}

const BLOB = { key: 'sha256/' + 'a'.repeat(64), sizeBytes: 11, sha256: 'a'.repeat(64) };
const BYTES = Buffer.from('hello world');
const ACCOUNT = { id: 'acct-1', rootFolderId: 'folder-xyz' };

describe('gdrive adapter: the scope is drive.file, and only drive.file', () => {
  it('exports exactly the non-sensitive scope (ADV1)', () => {
    assert.equal(DRIVE_SCOPE, 'https://www.googleapis.com/auth/drive.file');
    assert.ok(!DRIVE_SCOPE.endsWith('/drive'), 'never the full-Drive scope');
    assert.ok(!DRIVE_SCOPE.includes('readonly'), 'never drive.readonly');
  });

  it('the quota patterns match the error CLASS, never a share count we counted', () => {
    // `docs/lessons.md` 2026-09-07: "~350 is not a number". Every pattern must be about the
    // provider's own reason text; a pattern containing a digit would be counting.
    for (const p of SHARE_QUOTA_PATTERNS) {
      assert.ok(!/\d/.test(p.source), `${p} looks like a hard-coded threshold`);
    }
    assert.ok(SHARE_QUOTA_PATTERNS.some((p) => p.test('sharingRateLimitExceeded')));
  });

  it('refuses to do anything at all without credentials, rather than pretending', async () => {
    // A blob reader IS composed, so the refusal below is unambiguously about the CREDENTIALS.
    const adapter = createGDrivePrivateShare({
      clientId: null, clientSecret: null, refreshToken: null, readBlob: async () => BYTES,
    });
    await assert.rejects(() => adapter.copy({ storageAccountId: 'a', externalId: 'b' }, 'x'), AuthError);
    await assert.rejects(() => adapter.addViewer({ storageAccountId: 'a', externalId: 'b' }, 'x@y.z'), AuthError);
    await assert.rejects(
      () => adapter.upload({ blob: BLOB, name: 'n', folder: 'f', account: ACCOUNT }), AuthError);
  });
});

describe('gdrive adapter: the requests it builds', () => {
  const provider = stubProvider();
  before(() => provider.start());
  after(() => provider.stop());

  const adapter = () => createGDrivePrivateShare({
    clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh',
    tokenUrl: `${provider.base()}/token`,
    baseUrl: `${provider.base()}/drive/v3`,
    uploadUrl: `${provider.base()}/upload/drive/v3`,
    readBlob: async () => BYTES,
  });

  it('files.create uses uploadType=multipart and sends metadata + bytes in one body', async () => {
    provider.setReply(200, { access_token: 'tok', expires_in: 3600 });
    const a = adapter();
    // First call spends one request on the token endpoint; then the upload.
    provider.setReply(200, { access_token: 'tok', expires_in: 3600 });
    const pending = a.upload({ blob: BLOB, name: 'קובץ.pdf', folder: 'swenlly/t1', account: ACCOUNT });
    // The stub answers every request with the same reply, so set the upload response before the
    // upload lands: both requests tolerate the union body.
    provider.setReply(200, { access_token: 'tok', expires_in: 3600, id: 'drive-file-1' });
    const ref = await pending;

    assert.equal(ref.externalId, 'drive-file-1');
    assert.equal(ref.storageAccountId, ACCOUNT.id, 'ADV4: the ACCOUNT is the identity, not the id');

    const req = provider.last();
    assert.equal(req.method, 'POST');
    assert.ok(req.url.startsWith('/upload/drive/v3/files?'), `unexpected path ${req.url}`);
    assert.ok(req.url.includes('uploadType=multipart'), 'the documented single-request shape');
    assert.ok(String(req.headers['content-type']).startsWith('multipart/related; boundary='),
      `content-type was ${req.headers['content-type']}`);
    assert.equal(req.headers.authorization, 'Bearer tok');

    const body = req.body.toString('utf8');
    assert.ok(body.includes('"name":"קובץ.pdf"'), 'the metadata part carries the file name');
    assert.ok(body.includes('"parents":["folder-xyz"]'), 'parented in the ACCOUNT ROW\'s folder');
    assert.ok(body.includes('"swenllyFolder":"swenlly/t1"'), 'and tagged with the tenant folder');
    assert.ok(body.includes('hello world'), 'the bytes really are in the request');
  });

  it('permissions.create asks for a reader on the requester\'s own address', async () => {
    const a = adapter();
    provider.setReply(200, { access_token: 'tok', expires_in: 3600, id: 'perm-1' });
    const grant = await a.addViewer({ storageAccountId: 'acct-1', externalId: 'drive-file-1' }, 'reader@x.example');
    assert.equal(grant.permissionId, 'perm-1');

    const req = provider.last();
    assert.ok(req.url.startsWith('/drive/v3/files/drive-file-1/permissions?'), req.url);
    assert.ok(req.url.includes('sendNotificationEmail=true'),
      'UX §4.5 depends on Google sending its own notification — that is where the link lives');
    const body = JSON.parse(req.body.toString('utf8')) as Record<string, unknown>;
    assert.deepEqual(body, { role: 'reader', type: 'user', emailAddress: 'reader@x.example' });
  });

  it('maps the share-velocity error class to ShareQuotaExceededError, not to a 403 auth failure', async () => {
    const a = adapter();
    provider.setReply(200, { access_token: 'tok', expires_in: 3600 });
    await a.addViewer({ storageAccountId: 'a', externalId: 'f' }, 'warm@x.example').catch(() => {});

    provider.setReply(403, {
      error: { code: 403, message: 'Rate limit exceeded.', errors: [{ reason: 'sharingRateLimitExceeded' }] },
    });
    await assert.rejects(
      () => a.addViewer({ storageAccountId: 'a', externalId: 'f' }, 'x@y.z'),
      ShareQuotaExceededError,
      'THIS is the branch the Sharing Engine reacts to; an AuthError here would break AC-F5');
  });

  it('files.copy posts to the copy endpoint and returns the NEW id', async () => {
    const a = adapter();
    provider.setReply(200, { access_token: 'tok', expires_in: 3600, id: 'drive-file-2' });
    const ref = await a.copy({ storageAccountId: 'acct-1', externalId: 'drive-file-1' }, 'copy.pdf');
    assert.equal(ref.externalId, 'drive-file-2');
    const req = provider.last();
    assert.ok(req.url.startsWith('/drive/v3/files/drive-file-1/copy'), req.url);
    assert.deepEqual(JSON.parse(req.body.toString('utf8')), { name: 'copy.pdf' });
  });
});

describe('zoho adapter: the JSON:API header and the separate upload host', () => {
  const provider = stubProvider();
  before(() => provider.start());
  after(() => provider.stop());

  const adapter = () => createZohoPublicLink({
    clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh', teamFolderId: 'team-1',
    tokenUrl: `${provider.base()}/token`,
    baseUrl: `${provider.base()}/workdrive/api/v1`,
    uploadUrl: `${provider.base()}/upload`,
    readBlob: async () => BYTES,
  });

  it('links.create sends the JSON:API Accept header — without it every call is a 415', async () => {
    const a = adapter();
    provider.setReply(200, {
      access_token: 'tok', expires_in: 3600,
      data: { id: 'link-1', attributes: { link: 'https://workdrive.example/external/abc' } },
    });
    const link = await a.createPublicLink({ storageAccountId: 'acct', externalId: 'res-1' }, { allowDownload: true });
    assert.equal(link.linkId, 'link-1');
    assert.equal(link.url, 'https://workdrive.example/external/abc');

    const req = provider.last();
    assert.equal(req.headers.accept, ZOHO_JSON_API_ACCEPT);
    assert.equal(req.headers['content-type'], ZOHO_JSON_API_ACCEPT);
    assert.equal(req.headers.authorization, 'Zoho-oauthtoken tok');
    const body = JSON.parse(req.body.toString('utf8')) as { data: { attributes: Record<string, unknown> } };
    assert.equal(body.data.attributes.resource_id, 'res-1');
    assert.equal(body.data.attributes.allow_download, true);
  });

  it('a 415 is reported as exactly what it is, so the missing header is diagnosable', async () => {
    const a = adapter();
    provider.setReply(200, { access_token: 'tok', expires_in: 3600 });
    await a.createPublicLink({ storageAccountId: 'a', externalId: 'r' }, { allowDownload: true }).catch(() => {});
    provider.setReply(415, {});
    await assert.rejects(
      () => a.createPublicLink({ storageAccountId: 'a', externalId: 'r' }, { allowDownload: true }),
      (err: Error) => err instanceof PermanentError && err.message.includes(ZOHO_JSON_API_ACCEPT));
  });

  it('the upload goes to the SEPARATE host as multipart, and does NOT send the JSON:API content type', async () => {
    const a = adapter();
    provider.setReply(200, { access_token: 'tok', expires_in: 3600 });
    const pending = a.upload({ blob: BLOB, name: 'doc.pdf', folder: 'swenlly/t1', account: ACCOUNT });
    provider.setReply(200, {
      access_token: 'tok', expires_in: 3600,
      data: [{ attributes: { resource_id: 'res-9' } }],
    });
    const ref = await pending;
    assert.equal(ref.externalId, 'res-9');

    const req = provider.last();
    assert.equal(req.url, '/upload', 'uploads do not go to the JSON:API base');
    assert.ok(String(req.headers['content-type']).startsWith('multipart/form-data'),
      `content-type was ${req.headers['content-type']} — overriding it strips the boundary`);
    assert.equal(req.headers.accept, ZOHO_JSON_API_ACCEPT, 'the RESPONSE is still JSON:API shaped');
    const body = req.body.toString('utf8');
    assert.ok(body.includes('folder-xyz'), 'parented in the ACCOUNT ROW\'s folder (ADV4)');
    assert.ok(body.includes('hello world'), 'the bytes really are in the request');
  });

  it('refuses without credentials, and refuses without a parent folder', async () => {
    const bare = createZohoPublicLink({
      clientId: null, clientSecret: null, refreshToken: null, teamFolderId: null,
    });
    await assert.rejects(() => bare.createPublicLink({ storageAccountId: 'a', externalId: 'b' }, { allowDownload: true }), AuthError);

    const noFolder = createZohoPublicLink({
      clientId: 'i', clientSecret: 's', refreshToken: 'r', teamFolderId: null,
      readBlob: async () => BYTES,
    });
    await assert.rejects(
      () => noFolder.upload({ blob: BLOB, name: 'n', folder: 'f', account: { id: 'a', rootFolderId: null } }),
      PermanentError);
  });

  it('an adapter composed without a blob reader refuses rather than uploading an empty file', async () => {
    const noReader = createZohoPublicLink({
      clientId: 'i', clientSecret: 's', refreshToken: 'r', teamFolderId: 't',
    });
    await assert.rejects(
      () => noReader.upload({ blob: BLOB, name: 'n', folder: 'f', account: ACCOUNT }), PermanentError);

    const driveNoReader = createGDrivePrivateShare({
      clientId: 'i', clientSecret: 's', refreshToken: 'r',
    });
    await assert.rejects(
      () => driveNoReader.upload({ blob: BLOB, name: 'n', folder: 'f', account: ACCOUNT }), PermanentError);
  });
});
