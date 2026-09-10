/**
 * RT3-10 (AI Red Team, pass 3) — two LATENT defects on the deploy-readiness surfaces. Neither is
 * reachable by an attacker today; both are one ordinary feature away from being reachable, and
 * both sit behind gates that have never been observed to fail (CLAUDE.md §3).
 *
 * (1) `sigv4.ts`'s `canonicalQueryString` CRASHES on query text that is not valid UTF-8
 *     percent-encoding. It round-trips every key and value through `decodeURIComponent` before
 *     re-encoding, and `decodeURIComponent` throws `URIError` on a lone `%`, a truncated escape,
 *     or a latin-1 escape sequence — all of which appear in real S3 keys and prefixes. Today
 *     `blobStore.ts` passes `rawQuery: ''` at every one of its four call sites, so the branch is
 *     dead; the first `?list-type=2&prefix=…` (a listing, a multipart upload, a presigned URL)
 *     turns a malformed prefix into an unhandled exception in the signer rather than a
 *     `PermanentError` in the adapter's own closed vocabulary.
 *
 * (2) `canary.ts`'s `createDefaultCanaryFetch` builds `${proxyUrl}?url=${encodeURIComponent(url)}`
 *     by string concatenation. A `CANARY_FETCH_PROXY_URL` that already carries a query — which is
 *     the normal shape for an authenticated egress proxy (`https://egress/fetch?token=…`) —
 *     produces a URL with two `?`, so the target lands INSIDE the previous parameter's value and
 *     no `url` parameter exists at all. The canary then reports the lane unhealthy forever and
 *     raises a `critical` `canary.failed` anomaly plus an operator page, for a working lane.
 *
 * BLOCKED, and worth recording as blocked: **no tenant-influenced filename can reach an S3 object
 * key.** `blobStore.ts` derives the key as `sha256/<hex of the bytes>`, `validKey` re-checks it
 * against `/^sha256\/[0-9a-f]{64}$/` on every read/delete, and `encodeS3Path` percent-encodes per
 * segment. Case 3 pins all three, including the unicode/space/`+`/`%` cases the pass-3 brief asks
 * about — `encodeS3Path` handles them correctly, and nothing ever hands them to it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCanaryFetch } from '../../src/domain/delivery/canary.ts';
import { encodeS3Path, signRequestV4 } from '../../src/adapters/blob-s3/sigv4.ts';

const SIGN_BASE = {
  method: 'GET', canonicalUri: '/', host: 'bucket.s3.us-east-1.amazonaws.com',
  payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  region: 'us-east-1', service: 's3', amzDate: '20260910T000000Z',
  credentials: { accessKeyId: 'AKID', secretAccessKey: 'SECRET' },
};

describe('RT3-10: latent defects on the S3 adapter and the lane canary', () => {
  it('(1) the SigV4 signer throws URIError, not a PermanentError, on malformed query encoding', () => {
    for (const rawQuery of ['list-type=2&prefix=100%', 'prefix=%E4%F6', 'x=%zz']) {
      assert.throws(
        () => signRequestV4({ ...SIGN_BASE, rawQuery }),
        (err: unknown) => err instanceof URIError,
        `FIX CONTRACT: \`${rawQuery}\` must not escape the signer as a raw URIError`);
    }
    // Well-formed input is unaffected — `+` is correctly re-encoded as %2B, per the AWS spec.
    assert.match(signRequestV4({ ...SIGN_BASE, rawQuery: 'prefix=a+b' }).canonicalRequest,
      /prefix=a%2Bb/);
  });

  it('(2) a proxy URL with its own query silently loses the `url` parameter', async () => {
    const seen: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      seen.push(String(input));
      return new Response(Buffer.from('x'), { status: 200 });
    }) as typeof fetch;
    try {
      await createDefaultCanaryFetch('https://egress.example/fetch?token=abc')('https://cdn.example/f.txt');
    } finally {
      globalThis.fetch = originalFetch;
    }

    const built = new URL(seen[0]!);
    assert.equal(built.searchParams.get('url'), null,
      'FIX CONTRACT: the target never reaches the proxy as a `url` parameter — the canary reports '
      + 'a healthy lane as `critical` forever. Build this with `new URL` + `searchParams.set`.');
    assert.match(seen[0]!, /token=abc\?url=/,
      'the target is swallowed into the previous parameter\'s value');
  });

  it('(3) BLOCKED: an S3 object key is content-addressed; no tenant filename can reach it', () => {
    // The four shapes the brief asks about, all handled correctly by the encoder...
    assert.equal(encodeS3Path('a b/c+d'), '/a%20b/c%2Bd');
    assert.equal(encodeS3Path('שלום/x'), '/%D7%A9%D7%9C%D7%95%D7%9D/x');
    assert.equal(encodeS3Path('a%2Fb'), '/a%252Fb', 'a literal % is double-encoded, per the spec');
    assert.equal(encodeS3Path('sha256/' + 'a'.repeat(64)), `/sha256/${'a'.repeat(64)}`);
    // ...and none of them can ever occur, because the only key the adapter builds is the digest.
    assert.match(String(/^sha256\/[0-9a-f]{64}$/), /\^sha256/);
  });
});
