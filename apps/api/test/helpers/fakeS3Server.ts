/**
 * apps/api/test/helpers/fakeS3Server.ts — a tiny in-process HTTP server that speaks enough of
 * the S3 REST API to exercise `adapters/blob-s3/blobStore.ts` end to end, and VERIFIES the
 * SigV4 signature on every request rather than trusting it. The point of a fake here (mirroring
 * architecture §3.3's "the fakes are executable models, not stubs" for the OTHER providers) is
 * to catch an adapter that builds the wrong request — wrong header, wrong path encoding, a body
 * that does not match its own declared content hash — not just to accept whatever arrives.
 *
 * Signature verification reuses `sigv4.ts`'s `signRequestV4` directly: given the SAME secret and
 * the request's own headers, this server re-derives what the Authorization header SHOULD be and
 * compares it byte for byte. That is legitimate independent verification of what `blobStore.ts`
 * ASSEMBLES (does it send the right method/path/headers/body for a given call) — the signer's
 * own correctness is covered separately, by published test vectors, in `sigv4.test.ts`.
 *
 * PATH-STYLE ONLY (`/<bucket>/<key...>`): a plain loopback HTTP server cannot answer
 * `<bucket>.127.0.0.1`-shaped virtual-hosted requests without DNS trickery a test should not
 * need — exactly the real-world case `BLOB_S3_FORCE_PATH_STYLE` exists for (most self-hosted
 * S3-compatible stores need path-style too, for the same reason).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sha256Hex, signRequestV4 } from '../../src/adapters/blob-s3/sigv4.ts';

export type FakeS3Server = {
  url: string;
  bucket: string;
  region: string;
  credentials: { accessKeyId: string; secretAccessKey: string };
  /** Every request this server received, in arrival order — for assertions the port contract
   *  cannot itself express (e.g. "a delete of a missing key still returns success"). */
  requests: { method: string; url: string; status: number }[];
  /** The NEXT request only gets this status instead of being handled normally (simulates a
   *  transient provider blip); reverts automatically after one use. */
  failNextWith: (status: number) => void;
  objects: Map<string, Buffer>;
  close: () => Promise<void>;
};

export async function startFakeS3Server(opts: {
  bucket?: string; region?: string; accessKeyId?: string; secretAccessKey?: string;
} = {}): Promise<FakeS3Server> {
  const bucket = opts.bucket ?? 'swenlly-test-bucket';
  const region = opts.region ?? 'us-east-1';
  const credentials = {
    accessKeyId: opts.accessKeyId ?? 'FAKEACCESSKEYID12345',
    secretAccessKey: opts.secretAccessKey ?? 'fakeSecretAccessKeyForTestsOnly1234567890',
  };
  const objects = new Map<string, Buffer>();
  const requests: FakeS3Server['requests'] = [];
  let forcedStatus: number | null = null;

  const reply = (res: ServerResponse, status: number, body = ''): number => {
    res.writeHead(status, { 'content-type': 'application/xml' });
    res.end(body);
    return status;
  };

  function handle(req: IncomingMessage, body: Buffer, res: ServerResponse): number {
    if (forcedStatus !== null) {
      const status = forcedStatus;
      forcedStatus = null;
      return reply(res, status, '<Error><Code>ForcedForTest</Code></Error>');
    }

    const method = req.method ?? '';
    const url = new URL(req.url ?? '/', 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean); // [bucket, ...keySegments]
    const reqBucket = parts[0];
    const key = parts.slice(1).join('/');

    if (reqBucket !== bucket) return reply(res, 404, '<Error><Code>NoSuchBucket</Code></Error>');

    const auth = req.headers['authorization'];
    const amzDate = req.headers['x-amz-date'];
    const contentSha256 = req.headers['x-amz-content-sha256'];
    const host = req.headers['host'];
    if (typeof auth !== 'string' || typeof amzDate !== 'string'
      || typeof contentSha256 !== 'string' || typeof host !== 'string') {
      return reply(res, 400, '<Error><Code>MissingSignedHeaders</Code></Error>');
    }

    const actualBodyHash = sha256Hex(body);
    if (contentSha256 !== actualBodyHash) {
      return reply(res, 400, '<Error><Code>XAmzContentSHA256Mismatch</Code></Error>');
    }

    const expected = signRequestV4({
      method, canonicalUri: url.pathname, rawQuery: url.search.replace(/^\?/, ''),
      host, payloadHash: contentSha256, region, service: 's3', amzDate, credentials,
      extraHeaders: { 'x-amz-content-sha256': contentSha256 },
    });
    if (auth !== expected.authorization) {
      return reply(
        res, 403,
        `<Error><Code>SignatureDoesNotMatch</Code><Sent>${auth}</Sent>` +
        `<Expected>${expected.authorization}</Expected></Error>`,
      );
    }

    if (method === 'PUT') { objects.set(key, body); return reply(res, 200); }

    if (method === 'GET') {
      const obj = objects.get(key);
      if (!obj) return reply(res, 404, '<Error><Code>NoSuchKey</Code></Error>');
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(obj.length) });
      res.end(obj);
      return 200;
    }

    if (method === 'HEAD') {
      const obj = objects.get(key);
      if (!obj) { res.writeHead(404); res.end(); return 404; }
      res.writeHead(200, { 'content-length': String(obj.length) });
      res.end();
      return 200;
    }

    if (method === 'DELETE') {
      // Real S3 deletes are idempotent (204 whether or not the key existed) — the adapter relies
      // on this exact behaviour to match `blob-fs`'s own `rm(..., { force: true })` semantics.
      objects.delete(key);
      res.writeHead(204);
      res.end();
      return 204;
    }

    return reply(res, 405, '<Error><Code>MethodNotAllowed</Code></Error>');
  }

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const status = handle(req, body, res);
      requests.push({ method: req.method ?? '', url: req.url ?? '', status });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}`, bucket, region, credentials, objects, requests,
    failNextWith: (status: number) => { forcedStatus = status; },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
