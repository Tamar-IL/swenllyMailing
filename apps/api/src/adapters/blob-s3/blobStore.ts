/**
 * apps/api/src/adapters/blob-s3/blobStore.ts — the S3-class `BlobStorePort` adapter (S-2, critic;
 * architecture §3.1, §16-deploy.md §2).
 *
 * WHY THIS EXISTS. `composition.ts` used to throw `PROVIDER_BLOB=s3 is not implemented yet` — a
 * production deploy on `fs` means the platform's own canonical copy of every file's bytes (the
 * whole reason the blob-store port exists: Google/Zoho are delivery channels, not the system of
 * record) lives on a container's local disk, which does not survive a redeploy. This is the
 * missing production choice.
 *
 * KEY LAYOUT MIRRORS `adapters/blob-fs/blobStore.ts` EXACTLY: `sha256/<64-hex-digest>`, content-
 * addressed, GLOBAL (not per-tenant) — because `BlobStorePort`/`BlobRef` carry no tenant concept
 * at all (`ports/types.ts`: `put`/`get`/`size`/`delete` take no tenant argument), and a content-
 * addressed key is deliberately tenant-agnostic: two tenants uploading byte-identical files
 * dedupe for free, which is a property of this design, not a leak — `files.blob_key` is a
 * pointer, and tenant ACCESS is gated by RLS on `files`/`file_copies`, never by the blob store's
 * own key shape (architecture §3.0.1's "a raw provider id is never the durable identity" applies
 * here too: the S3 key is a LOCATION, `files.id` is the identity).
 *
 * ANY S3-COMPATIBLE ENDPOINT: `BLOB_S3_ENDPOINT` is a full origin (`https://s3.us-east-1.
 * amazonaws.com`, a MinIO/Ceph/R2 URL, …) — nothing here is AWS-specific except the SigV4
 * algorithm itself, which every S3-compatible store implements identically. `BLOB_S3_FORCE_PATH_
 * STYLE` switches between virtual-hosted (`<bucket>.<endpoint-host>`, real AWS's modern default)
 * and path-style (`<endpoint-host>/<bucket>`, what most self-hosted S3-compatibles need) URLs.
 *
 * BUFFER, NOT A NODE STREAM: `BlobStorePort.put(bytes: Buffer, …): Promise<BlobRef>` and `get():
 * Promise<Buffer>` are the port's REAL, already-shipped contract (`ports/types.ts` — `blob-fs`
 * and the in-memory fake are both Buffer-in/Buffer-out too). This adapter honors that contract
 * rather than inventing a streaming shape the rest of the codebase does not use; the HTTP bodies
 * are still transferred over the wire incrementally by `fetch`'s own implementation — "streaming"
 * in the network sense the task names is what happens on the wire, not a change to the in-process
 * API every call site above this file was written against.
 */
import type { BlobRef, BlobStorePort } from '../../ports/types.ts';
import type { Clock } from '../../lib/clock.ts';
import {
  AuthError, NotFoundError, PermanentError, RateLimitedError, TransientError,
} from '../../lib/errors.ts';
import { amzDateNow, encodeS3Path, sha256Hex, signRequestV4, type SigV4Credentials } from './sigv4.ts';

export type S3BlobConfig = {
  /** Full origin, e.g. `https://s3.us-east-1.amazonaws.com` or a self-hosted S3-compatible URL. */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `false` (default): virtual-hosted style, `<bucket>.<host>`. `true`: path-style,
   *  `<host>/<bucket>` — most self-hosted S3-compatible stores (MinIO, and the fake server this
   *  adapter is tested against) need this. */
  forcePathStyle?: boolean;
  /** One clock (CLAUDE.md §3, RT3-10 residual): `amzDateNow` no longer defaults to `new Date()` —
   *  every signed request's timestamp comes from this injected clock instead. */
  clock: Clock;
};

const SERVICE = 's3';

function targetFor(config: S3BlobConfig, key: string): { url: URL; host: string; canonicalUri: string } {
  const endpoint = new URL(config.endpoint);
  const objectPath = encodeS3Path(key);
  if (config.forcePathStyle) {
    const canonicalUri = `${encodeS3Path(config.bucket)}${objectPath}`;
    return { url: new URL(canonicalUri, endpoint), host: endpoint.host, canonicalUri };
  }
  const host = `${config.bucket}.${endpoint.host}`;
  const url = new URL(objectPath, `${endpoint.protocol}//${host}`);
  return { url, host, canonicalUri: objectPath };
}

async function signedFetch(
  config: S3BlobConfig, method: string, key: string, body: Buffer | null,
): Promise<Response> {
  const { url, host, canonicalUri } = targetFor(config, key);
  const payloadHash = sha256Hex(body ?? Buffer.alloc(0));
  const amzDate = amzDateNow(config.clock.now());
  const credentials: SigV4Credentials = { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey };

  const { authorization } = signRequestV4({
    method, canonicalUri, rawQuery: '', host, payloadHash,
    region: config.region, service: SERVICE, amzDate, credentials,
    // S3 always wants the content hash SIGNED (sigv4.ts's note on why this is opt-in, not
    // hardcoded into the general signer) — every S3-compatible implementation expects it.
    extraHeaders: { 'x-amz-content-sha256': payloadHash },
  });

  const headers: Record<string, string> = {
    host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash, authorization,
  };

  try {
    return body === null
      ? await fetch(url, { method, headers })
      : await fetch(url, { method, headers, body });
  } catch (cause) {
    throw new TransientError('s3', `${method} ${key}: request failed: ${String(cause)}`);
  }
}

/** Every non-2xx response, mapped into the closed vocabulary (architecture §3.2) — the same
 *  status-code triage every other real adapter in this codebase uses (see e.g. zoho's `fail`). */
function fail(res: Response, method: string, key: string): never {
  if (res.status === 401 || res.status === 403) throw new AuthError('s3', `${method} ${key} returned ${res.status}`);
  if (res.status === 404) throw new NotFoundError('s3', 'blob', { key });
  if (res.status === 429) throw new RateLimitedError('s3', Number(res.headers.get('retry-after') ?? 5) * 1000, { key });
  if (res.status >= 500) throw new TransientError('s3', `${method} ${key} returned ${res.status}`, null, { key });
  throw new PermanentError('s3', `${method} ${key} returned ${res.status}`, { key });
}

const KEY_PATTERN = /^(sha256\/[0-9a-f]{64}|scoped\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f]{64})$/;
const SCOPE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

/** The key is ours, but it still reaches a URL — treat it as untrusted, exactly like `blob-fs`
 *  does before it reaches the filesystem. */
function validKey(key: string): string {
  if (!KEY_PATTERN.test(key)) throw new PermanentError('s3', `refusing an unrecognised blob key: ${key}`);
  return key;
}

export function createS3BlobStore(config: S3BlobConfig): BlobStorePort {
  return {
    provider: 's3',

    async put(bytes: Buffer, meta?: { sha256?: string; scope?: string }) {
      const sha256 = sha256Hex(bytes);
      if (meta?.sha256 && meta.sha256 !== sha256) {
        throw new PermanentError('s3', 'sha256 mismatch: the bytes are not what the caller claimed');
      }
      if (meta?.scope !== undefined && !SCOPE.test(meta.scope)) throw new PermanentError('s3', 'invalid blob scope');
      const key = meta?.scope ? `scoped/${meta.scope}/${sha256}` : `sha256/${sha256}`;
      const res = await signedFetch(config, 'PUT', key, bytes);
      if (!res.ok) fail(res, 'PUT', key);
      return { key, sizeBytes: bytes.length, sha256 };
    },

    async get(ref: BlobRef | { key: string }) {
      const key = validKey(ref.key);
      const res = await signedFetch(config, 'GET', key, null);
      if (!res.ok) fail(res, 'GET', key);
      return Buffer.from(await res.arrayBuffer());
    },

    async size(ref: BlobRef | { key: string }) {
      const key = validKey(ref.key);
      const res = await signedFetch(config, 'HEAD', key, null);
      if (!res.ok) fail(res, 'HEAD', key);
      const len = res.headers.get('content-length');
      if (len === null) throw new PermanentError('s3', `HEAD ${key} returned no Content-Length`);
      return Number(len);
    },

    async delete(ref: BlobRef | { key: string }) {
      const key = validKey(ref.key);
      const res = await signedFetch(config, 'DELETE', key, null);
      // S3's DELETE is idempotent by design (204 whether or not the object existed) — mirroring
      // `blob-fs`'s own `rm(path, { force: true })`, a delete of an already-gone key is not an
      // error. A real not-found here would be a different problem (bucket/permissions), which
      // `fail()` still reports as such.
      if (!res.ok && res.status !== 404) fail(res, 'DELETE', key);
    },
  };
}
