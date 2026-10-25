/**
 * apps/api/test/contract/blob-store.contract.test.ts — ONE behavioral contract, run against
 * THREE adapters: `adapters/blob-fs` (dev/staging), the in-memory fake (`adapters/fakes/
 * fakeBlob.ts`, what every other test in this tree runs against), and `adapters/blob-s3` (S-2,
 * critic — the production choice), backed by `test/helpers/fakeS3Server.ts`.
 *
 * Before this file, `createFsBlobStore` had ZERO test coverage anywhere in this tree (verified:
 * `grep -rln createFsBlobStore apps/api/test` found nothing) — a config-schema round-trip
 * (`config.test.ts`) is the only place `PROVIDER_BLOB=fs` was even named. This file is therefore
 * also the first real test of the filesystem adapter, not only the new S3 one.
 *
 * The suite is intentionally about the PORT, not any one provider's quirks: every assertion here
 * is something `domain/**` is entitled to rely on regardless of which `BlobStorePort` composition
 * wired in, which is the entire reason the port exists (architecture §3.1).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { BlobStorePort } from '../../src/ports/types.ts';
import { createFsBlobStore } from '../../src/adapters/blob-fs/blobStore.ts';
import { createFakeBlobStore } from '../../src/adapters/fakes/fakeBlob.ts';
import { createS3BlobStore } from '../../src/adapters/blob-s3/blobStore.ts';
import { NotFoundError, PermanentError } from '../../src/lib/errors.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { startFakeS3Server, type FakeS3Server } from '../helpers/fakeS3Server.ts';

type Adapter = { name: string; store: BlobStorePort; teardown: () => Promise<void> };

async function makeFsAdapter(): Promise<Adapter> {
  const root = await mkdtemp(join(tmpdir(), 'swenlly-blob-fs-'));
  return { name: 'fs', store: createFsBlobStore(root), teardown: () => rm(root, { recursive: true, force: true }) };
}

function makeMemoryAdapter(): Adapter {
  return { name: 'memory', store: createFakeBlobStore(), teardown: async () => {} };
}

async function makeS3Adapter(): Promise<Adapter & { server: FakeS3Server }> {
  const server = await startFakeS3Server();
  const store = createS3BlobStore({
    endpoint: server.url, region: server.region, bucket: server.bucket,
    accessKeyId: server.credentials.accessKeyId, secretAccessKey: server.credentials.secretAccessKey,
    forcePathStyle: true, // see fakeS3Server.ts's header: a loopback server cannot be virtual-hosted
    clock: manualClock(),
  });
  return { name: 's3 (fake server)', store, server, teardown: () => server.close() };
}

/** The one contract every adapter must satisfy, run three times below. */
function runBlobStoreContract(makeAdapter: () => Promise<Adapter>) {
  let adapter: Adapter;
  before(async () => { adapter = await makeAdapter(); });
  after(async () => { await adapter.teardown(); });

  it('put() returns a content-addressed BlobRef, and get() returns the EXACT same bytes back', async () => {
    const bytes = Buffer.from('hello from the blob-store contract suite');
    const ref = await adapter.store.put(bytes);
    assert.equal(ref.key, `sha256/${createHash('sha256').update(bytes).digest('hex')}`);
    assert.equal(ref.sizeBytes, bytes.length);
    assert.equal(ref.sha256, createHash('sha256').update(bytes).digest('hex'));

    const got = await adapter.store.get(ref);
    assert.ok(got.equals(bytes), 'get() must return byte-identical content');
  });

  it('size() reports the exact byte length', async () => {
    const bytes = Buffer.from('a'.repeat(12345));
    const ref = await adapter.store.put(bytes);
    assert.equal(await adapter.store.size(ref), 12345);
  });

  it('put() is idempotent: uploading the same bytes twice yields the SAME key (content-addressing)', async () => {
    const bytes = Buffer.from('deterministic content');
    const first = await adapter.store.put(bytes);
    const second = await adapter.store.put(bytes);
    assert.equal(first.key, second.key);
    assert.equal(first.sha256, second.sha256);
  });

  it('a claimed sha256 that does not match the bytes is refused — PermanentError, never silently accepted', async () => {
    const bytes = Buffer.from('real content');
    await assert.rejects(
      () => adapter.store.put(bytes, { sha256: 'f'.repeat(64) }),
      PermanentError,
    );
  });

  it('get() of a key that was never put() throws NotFoundError', async () => {
    const neverPut = { key: `sha256/${'0'.repeat(64)}`, sizeBytes: 0, sha256: '0'.repeat(64) };
    await assert.rejects(() => adapter.store.get(neverPut), NotFoundError);
  });

  it('size() of a missing key ALSO throws NotFoundError (not a bare 0)', async () => {
    const neverPut = { key: `sha256/${'1'.repeat(64)}`, sizeBytes: 0, sha256: '1'.repeat(64) };
    await assert.rejects(() => adapter.store.size(neverPut), NotFoundError);
  });

  it('delete() actually removes the object — a subsequent get() throws NotFoundError', async () => {
    const bytes = Buffer.from('to be deleted');
    const ref = await adapter.store.put(bytes);
    await adapter.store.delete(ref);
    await assert.rejects(() => adapter.store.get(ref), NotFoundError);
  });

  it('delete() of an already-deleted (or never-existing) key is a NO-OP, not an error', async () => {
    const neverPut = { key: `sha256/${'2'.repeat(64)}`, sizeBytes: 0, sha256: '2'.repeat(64) };
    await adapter.store.delete(neverPut); // must not throw
    await adapter.store.delete(neverPut); // and deleting it again must ALSO not throw
  });

  it('an empty buffer round-trips correctly (the boundary case every content-hash scheme must get right)', async () => {
    const ref = await adapter.store.put(Buffer.alloc(0));
    assert.equal(ref.sizeBytes, 0);
    const got = await adapter.store.get(ref);
    assert.equal(got.length, 0);
  });

  it('a key containing this adapter\'s own key format survives a round trip with binary (non-UTF8-safe) bytes', async () => {
    const bytes = Buffer.from([0x00, 0xff, 0x10, 0x80, 0x7f, 0x00, 0xde, 0xad, 0xbe, 0xef]);
    const ref = await adapter.store.put(bytes);
    const got = await adapter.store.get(ref);
    assert.ok(got.equals(bytes), 'binary bytes must survive byte-for-byte, not be corrupted by any text-mode transfer');
  });
}

describe('blob-store contract: adapters/blob-fs (dev/staging)', () => {
  runBlobStoreContract(makeFsAdapter);
});

describe('blob-store contract: adapters/fakes/fakeBlob (in-memory, what every other test runs against)', () => {
  runBlobStoreContract(async () => makeMemoryAdapter());
});

describe('blob-store contract: adapters/blob-s3 (S-2, critic — the production choice)', () => {
  runBlobStoreContract(makeS3Adapter);
});

describe('adapters/blob-s3: behaviour the shared contract above cannot express', () => {
  let s3: Adapter & { server: FakeS3Server };
  before(async () => { s3 = await makeS3Adapter(); });
  after(async () => { await s3.teardown(); });

  it('every request the adapter sent was SIGNED and the fake server VERIFIED it (never a bare 403 slipping through as success)', async () => {
    await s3.store.put(Buffer.from('signed and verified'));
    assert.ok(s3.server.requests.length > 0, 'the fake server must have seen at least one request');
    for (const r of s3.server.requests) {
      assert.notEqual(r.status, 403, `a request was rejected as a bad signature: ${JSON.stringify(r)}`);
    }
  });

  it('a tampered credential produces a SignatureDoesNotMatch 403, mapped to AuthError', async () => {
    const wrongCreds = createS3BlobStore({
      endpoint: s3.server.url, region: s3.server.region, bucket: s3.server.bucket,
      accessKeyId: s3.server.credentials.accessKeyId, secretAccessKey: 'the-wrong-secret-entirely',
      forcePathStyle: true,
      clock: manualClock(),
    });
    const { AuthError } = await import('../../src/lib/errors.ts');
    await assert.rejects(() => wrongCreds.put(Buffer.from('should be refused')), AuthError);
  });

  it('a transient 500 from the provider maps to TransientError (retryable), not PermanentError', async () => {
    s3.server.failNextWith(500);
    const { TransientError } = await import('../../src/lib/errors.ts');
    await assert.rejects(() => s3.store.put(Buffer.from('provider is having a bad moment')), TransientError);
  });

  it('a 429 from the provider maps to RateLimitedError, so the job layer backs off instead of burning attempts', async () => {
    s3.server.failNextWith(429);
    const { RateLimitedError } = await import('../../src/lib/errors.ts');
    await assert.rejects(() => s3.store.get({ key: `sha256/${'3'.repeat(64)}`, sizeBytes: 0, sha256: '3'.repeat(64) }), RateLimitedError);
  });

  it('refuses an unrecognised key shape before it ever reaches the network — untrusted input, even though it is "our own" key', async () => {
    await assert.rejects(
      () => s3.store.get({ key: '../../etc/passwd', sizeBytes: 0, sha256: '' }),
      PermanentError,
    );
  });
});
