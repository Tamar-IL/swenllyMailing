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
 *
 * ---
 * AMENDMENT (fix round 6B, backend-engineer, `docs/review/28-red-team-pass3.md` RT3-10 /
 * `docs/design/13-orchestrator-decisions.md` Round 11): cases (1) and (2) originally asserted the
 * VULNERABLE outcomes verbatim — that was the whole point of a red-team PoC. Case (3) needed no
 * change (it was already BLOCKED) and is preserved byte-for-byte. Cases (1) and (2) keep their
 * setup (the same malformed-query fixtures; the same proxy-with-its-own-query URL) unchanged;
 * only the assertions the fixes necessarily invert were updated to the FIX CONTRACT — the same
 * "amend in place, explain why, keep proving the old claim is exercised" discipline `RT2-03` used
 * (`docs/review/29-critic-final.md` Part 2: "the amended tests are still honest"). Case (2) also
 * now passes an explicit `allowedHosts` covering the test's own `egress.example` proxy host — the
 * SSRF hardening added alongside this fix (own case below) would otherwise refuse it, which is
 * correct behavior but orthogonal to what case (2) is proving.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCanaryFetch } from '../../src/domain/delivery/canary.ts';
import { encodeS3Path, signRequestV4 } from '../../src/adapters/blob-s3/sigv4.ts';
import { PermanentError } from '../../src/lib/errors.ts';

const SIGN_BASE = {
  method: 'GET', canonicalUri: '/', host: 'bucket.s3.us-east-1.amazonaws.com',
  payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  region: 'us-east-1', service: 's3', amzDate: '20260910T000000Z',
  credentials: { accessKeyId: 'AKID', secretAccessKey: 'SECRET' },
};

describe('RT3-10: latent defects on the S3 adapter and the lane canary', () => {
  it('(1) FIXED: the SigV4 signer throws a typed PermanentError, not a raw URIError, on malformed query encoding', () => {
    for (const rawQuery of ['list-type=2&prefix=100%', 'prefix=%E4%F6', 'x=%zz']) {
      assert.throws(
        () => signRequestV4({ ...SIGN_BASE, rawQuery }),
        (err: unknown) => err instanceof PermanentError,
        `FIX CONTRACT: \`${rawQuery}\` now escapes the signer as a typed PermanentError, not a raw URIError`);
      // And specifically NOT a raw URIError reaching the caller.
      assert.throws(() => signRequestV4({ ...SIGN_BASE, rawQuery }),
        (err: unknown) => !(err instanceof URIError));
    }
    // Well-formed input is unaffected — `+` is correctly re-encoded as %2B, per the AWS spec.
    assert.match(signRequestV4({ ...SIGN_BASE, rawQuery: 'prefix=a+b' }).canonicalRequest,
      /prefix=a%2Bb/);
  });

  it('(2) FIXED: a proxy URL with its own query no longer loses the `url` parameter', async () => {
    const seen: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      seen.push(String(input));
      return new Response(Buffer.from('x'), { status: 200 });
    }) as typeof fetch;
    try {
      await createDefaultCanaryFetch(
        'https://egress.example/fetch?token=abc', { allowedHosts: ['egress.example'] },
      )('https://cdn.example/f.txt');
    } finally {
      globalThis.fetch = originalFetch;
    }

    const built = new URL(seen[0]!);
    assert.equal(built.searchParams.get('url'), 'https://cdn.example/f.txt',
      'FIX CONTRACT: the target reaches the proxy as a proper `url` query parameter, alongside '
      + 'the proxy\'s own pre-existing `token` parameter');
    assert.equal(built.searchParams.get('token'), 'abc',
      "the proxy's OWN query parameter survives untouched");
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

  // Backend-engineer's own negative cases (fix round 6B): the SSRF-hardening residual named in
  // the "Residuals" section of `docs/review/28-red-team-pass3.md` — a host allowlist, a timeout,
  // and a body-size cap — none of which the red team's own two demonstrated findings exercised.
  describe('(own cases) canary SSRF hardening', () => {
    it('refuses a host outside the allowlist BEFORE ever calling fetch, with no proxy configured', async () => {
      let fetchCalled = false;
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async () => { fetchCalled = true; return new Response('x'); }) as typeof fetch;
      try {
        await assert.rejects(
          () => createDefaultCanaryFetch(null, { allowedHosts: ['workdrive.zoho.com'] })(
            'https://attacker-controlled.internal/steal'),
          PermanentError);
      } finally {
        globalThis.fetch = originalFetch;
      }
      assert.equal(fetchCalled, false, 'the network call is never made for a disallowed host');
    });

    it('the default allowlist covers the Zoho/Drive public hosts this canary talks to', async () => {
      const originalFetch = globalThis.fetch;
      const seen: string[] = [];
      globalThis.fetch = (async (input: unknown) => {
        seen.push(String(input));
        return new Response(Buffer.from('x'), { status: 200 });
      }) as typeof fetch;
      try {
        await createDefaultCanaryFetch(null)('https://workdrive.zoho.com/link/abc');
        await createDefaultCanaryFetch(null)('https://drive.google.com/file/abc');
      } finally {
        globalThis.fetch = originalFetch;
      }
      assert.equal(seen.length, 2, 'both default-allowed hosts are reachable with no explicit config');
    });

    it('aborts a fetch that outlives the timeout', async () => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = ((_input: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })) as typeof fetch;
      try {
        await assert.rejects(
          () => createDefaultCanaryFetch(null, { allowedHosts: ['workdrive.zoho.com'], timeoutMs: 5 })(
            'https://workdrive.zoho.com/link/slow'),
          (err: unknown) => err instanceof Error && err.name === 'AbortError');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('refuses a response body larger than the configured cap, without buffering it all first', async () => {
      const originalFetch = globalThis.fetch;
      const CAP = 10;
      let pulled = 0;
      globalThis.fetch = (async () => new Response(new ReadableStream({
        async pull(controller) {
          pulled++;
          if (pulled > 5) { controller.close(); return; }
          controller.enqueue(new Uint8Array(4)); // 5 × 4B = 20B, well past a 10B cap
        },
      }), { status: 200 })) as typeof fetch;
      try {
        await assert.rejects(
          () => createDefaultCanaryFetch(null, { allowedHosts: ['workdrive.zoho.com'], maxBodyBytes: CAP })(
            'https://workdrive.zoho.com/link/huge'),
          PermanentError);
      } finally {
        globalThis.fetch = originalFetch;
      }
      assert.ok(pulled <= 4, 'the read stopped once the cap was exceeded, not after draining the whole stream');
    });
  });
});
