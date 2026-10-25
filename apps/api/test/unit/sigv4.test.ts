/**
 * apps/api/test/unit/sigv4.test.ts — the SigV4 signer, against published test vectors.
 *
 * `sigv4.ts`'s header explains why these three vectors are hard-coded here rather than fetched
 * or copied from a single source: they are cross-derived by hand from the documented algorithm
 * AND cross-checked against `aws4` (the long-established third-party reference signer), and only
 * values both agreed on are used — which caught a corrupted third-party mirror of the classic
 * "get-vanilla" fixture during this task's own research. The first two vectors below are the
 * textbook `service`-scoped examples every SigV4 test suite in the ecosystem is built from
 * (`get-vanilla` and a query-string-ordering variant); the third is a real S3 PUT with a
 * non-empty body, which is the actual shape `blobStore.ts` sends.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { amzDateNow, encodeS3Path, sha256Hex, signRequestV4 } from '../../src/adapters/blob-s3/sigv4.ts';

const CREDS = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

describe('SigV4 test vector 1 — "get-vanilla": GET /, no query, empty body', () => {
  const result = signRequestV4({
    method: 'GET', canonicalUri: '/', rawQuery: '', host: 'example.amazonaws.com',
    payloadHash: EMPTY_SHA256, region: 'us-east-1', service: 'service',
    amzDate: '20150830T123600Z', credentials: CREDS,
  });

  it('builds the exact documented canonical request', () => {
    assert.equal(
      result.canonicalRequest,
      'GET\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\n' +
      'host;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('hashes the canonical request to the exact documented value', () => {
    assert.equal(
      sha256Hex(result.canonicalRequest),
      'bb579772317eb040ac9ed261061d46c1f17a8133879d6129b6e1c25292927e63',
    );
  });

  it('builds the exact documented string to sign', () => {
    assert.equal(
      result.stringToSign,
      'AWS4-HMAC-SHA256\n20150830T123600Z\n20150830/us-east-1/service/aws4_request\n' +
      'bb579772317eb040ac9ed261061d46c1f17a8133879d6129b6e1c25292927e63',
    );
  });

  it('produces the exact documented signature and Authorization header', () => {
    assert.equal(
      result.authorization,
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
      'SignedHeaders=host;x-amz-date, ' +
      'Signature=ea21d6f05e96a897f6000a1a293f0a5bf0f92a00343409e820dce329ca6365ea',
    );
  });
});

describe('SigV4 test vector 2 — query-string canonicalization: unsorted params must be re-sorted by key', () => {
  const result = signRequestV4({
    method: 'GET', canonicalUri: '/', rawQuery: 'b=foo&a=foo', host: 'example.amazonaws.com',
    payloadHash: EMPTY_SHA256, region: 'us-east-1', service: 'service',
    amzDate: '20150830T123600Z', credentials: CREDS,
  });

  it('reorders the query string to a=foo&b=foo in the canonical request', () => {
    assert.equal(
      result.canonicalRequest,
      'GET\n/\na=foo&b=foo\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\n' +
      'host;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('produces the exact documented signature for the reordered query', () => {
    assert.equal(
      result.authorization,
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
      'SignedHeaders=host;x-amz-date, ' +
      'Signature=7b82b5c3981c41f31d8ae00e16f4bcc0fc949f13ba5805d2bf56abb52305997b',
    );
  });

  it('the two vectors above prove sorting is BY KEY: an unsorted and a pre-sorted query sign identically', () => {
    const preSorted = signRequestV4({
      method: 'GET', canonicalUri: '/', rawQuery: 'a=foo&b=foo', host: 'example.amazonaws.com',
      payloadHash: EMPTY_SHA256, region: 'us-east-1', service: 'service',
      amzDate: '20150830T123600Z', credentials: CREDS,
    });
    assert.equal(preSorted.authorization, result.authorization);
  });
});

describe('SigV4 test vector 3 — a real S3 PUT with a non-empty body (the shape blobStore.ts sends)', () => {
  const bodyHash = sha256Hex('hello world');

  it('the body hash matches the well-known SHA-256 of "hello world"', () => {
    assert.equal(bodyHash, 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
  });

  const result = signRequestV4({
    method: 'PUT', canonicalUri: '/test.txt', rawQuery: '', host: 'examplebucket.s3.amazonaws.com',
    payloadHash: bodyHash, region: 'us-east-1', service: 's3',
    amzDate: '20130524T000000Z',
    // S3 always wants x-amz-content-sha256 SIGNED, unlike the generic vectors above — see
    // sigv4.ts's note on why this is opt-in via extraHeaders, not hardcoded into the signer.
    extraHeaders: { 'x-amz-content-sha256': bodyHash },
    credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
  });

  it('signs host, x-amz-content-sha256 and x-amz-date, in that sorted order', () => {
    assert.equal(result.signedHeaders, 'host;x-amz-content-sha256;x-amz-date');
  });

  it('produces the exact documented canonical request for an S3 PUT', () => {
    assert.equal(
      result.canonicalRequest,
      'PUT\n/test.txt\n\n' +
      'host:examplebucket.s3.amazonaws.com\n' +
      'x-amz-content-sha256:b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9\n' +
      'x-amz-date:20130524T000000Z\n\n' +
      'host;x-amz-content-sha256;x-amz-date\n' +
      'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
    );
  });

  it('produces the exact documented signature and Authorization header', () => {
    assert.equal(
      result.authorization,
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
      'SignedHeaders=host;x-amz-content-sha256;x-amz-date, ' +
      'Signature=6d11420d67b6e465a6635d1e97da1481f6170c814883cf1302c05d29bf67e558',
    );
  });
});

describe('encodeS3Path', () => {
  it('leaves an ordinary content-addressed key untouched (our real keys are always this shape)', () => {
    assert.equal(encodeS3Path(`sha256/${'a'.repeat(64)}`), `/sha256/${'a'.repeat(64)}`);
  });

  it('encodes each path segment independently and never touches the separating slash', () => {
    assert.equal(encodeS3Path('a b/c#d'), '/a%20b/c%23d');
  });

  it('encodes a UTF-8 multi-byte character as multiple %XX triples', () => {
    // 'א' (Hebrew alef) is U+05D0, UTF-8 bytes 0xD7 0x90.
    assert.equal(encodeS3Path('א'), '/%D7%90');
  });
});

describe('amzDateNow', () => {
  it('formats a Date as YYYYMMDDTHHMMSSZ, always in UTC', () => {
    assert.equal(amzDateNow(new Date('2026-09-10T12:34:56.789Z')), '20260910T123456Z');
  });
});
