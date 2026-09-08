/**
 * The multipart reader that stands between an unauthenticated POST and everything else — also
 * the one the dashboard's (session-authenticated) file-upload route reuses. It lives in `lib/`
 * (moved from `adapters/mailgun/` in the C2 integration step; see the header of
 * `lib/multipart.ts`) because §6.1 requires the raw bytes to be captured and capped BEFORE
 * anything parses them, which a streaming plugin inverts. That makes this parser attack surface,
 * so it gets its own adversarial cases: a duplicated field name (how a signature would be
 * smuggled past a first-wins parser), a missing closing boundary, and part counts.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { boundaryOf, parseMultipart } from '../../src/lib/multipart.ts';

const B = 'xYzBoundary';
const body = (parts: string[]): Buffer => Buffer.from(parts.join(''), 'utf8');
const field = (name: string, value: string): string =>
  `--${B}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
const file = (name: string, filename: string, value: string): string =>
  `--${B}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\n` +
  `Content-Type: application/pdf\r\n\r\n${value}\r\n`;
const close = `--${B}--\r\n`;

describe('boundary extraction', () => {
  it('reads a bare and a quoted boundary', () => {
    assert.equal(boundaryOf(`multipart/form-data; boundary=${B}`), B);
    assert.equal(boundaryOf(`multipart/form-data; boundary="${B}"`), B);
  });

  it('refuses a non-multipart or boundary-less content type', () => {
    assert.equal(boundaryOf('application/json'), null);
    assert.equal(boundaryOf('multipart/form-data'), null);
    assert.equal(boundaryOf(null), null);
  });
});

describe('parsing', () => {
  it('reads fields and files', () => {
    const parsed = parseMultipart(body([field('recipient', 'cust-shop@mg.test'), file('attachment-1', 'a.pdf', 'PDFBYTES'), close]), B);
    assert.equal(parsed.fields.get('recipient'), 'cust-shop@mg.test');
    assert.equal(parsed.files.length, 1);
    assert.equal(parsed.files[0]?.filename, 'a.pdf');
    assert.equal(parsed.files[0]?.content.toString(), 'PDFBYTES');
  });

  it('preserves a value containing newlines and the boundary text as a substring', () => {
    const value = `line one\r\nline two --${B}x still the same field`;
    const parsed = parseMultipart(body([field('body-plain', value), close]), B);
    assert.equal(parsed.fields.get('body-plain'), value);
  });

  it('preserves UTF-8 Hebrew exactly', () => {
    const parsed = parseMultipart(body([field('body-plain', 'כן, תודה רבה'), close]), B);
    assert.equal(parsed.fields.get('body-plain'), 'כן, תודה רבה');
  });

  it('LAST value wins on a duplicated field name, and the behaviour is deliberate', () => {
    // A first-wins parser plus a last-wins signer (or the reverse) is how a valid signature gets
    // paired with a different payload. Whatever the rule is, it must be one rule, stated.
    const parsed = parseMultipart(body([field('token', 'aaa'), field('token', 'bbb'), close]), B);
    assert.equal(parsed.fields.get('token'), 'bbb');
  });

  it('throws — never returns a partial body — when the closing boundary is missing', () => {
    assert.throws(() => parseMultipart(body([field('a', 'b')]), B), /closing boundary/);
  });

  it('throws on a body with no opening boundary at all', () => {
    assert.throws(() => parseMultipart(Buffer.from('not multipart'), B), /opening boundary/);
  });

  it('bounds the number of parts an unauthenticated POST can make us allocate', () => {
    const many = Array.from({ length: 30 }, (_, i) => field(`f${i}`, 'x'));
    assert.throws(() => parseMultipart(body([...many, close]), B, { maxFields: 10 }), /too many fields/);
  });
});

describe('QA-03: filename escaping (`docs/review/24-qa.md` §3)', () => {
  it('percent-decodes %22, %0D, %0A — the three bytes the WHATWG algorithm actually escapes', () => {
    // A Hebrew גרשיים quote, exactly as a real browser (and Node's own fetch/FormData) puts it on
    // the wire for `תשפ"ז.pdf`.
    const parsed = parseMultipart(body([file('file', 'תשפ%22ז.pdf', 'bytes'), close]), B);
    assert.equal(parsed.files[0]?.filename, 'תשפ"ז.pdf');
  });

  it('a literal, UNESCAPED "%" in a real file name is left alone — never corrupted, never throws', () => {
    // The algorithm does not escape a bare "%", so a name like this arrives on the wire verbatim.
    // A naive `decodeURIComponent` on the whole value would throw here ("%2" is not valid hex).
    const parsed = parseMultipart(body([file('file', '100% off.pdf', 'bytes'), close]), B);
    assert.equal(parsed.files[0]?.filename, '100% off.pdf');
  });

  it('`filename*` (RFC 5987) takes precedence over the plain `filename` fallback', () => {
    const part =
      `--${B}\r\nContent-Disposition: form-data; name="file"; filename="fallback.pdf"; ` +
      `filename*=UTF-8''%D7%AA%D7%A9%D7%A4%22%D7%96.pdf\r\n` +
      `Content-Type: application/pdf\r\n\r\nbytes\r\n`;
    const parsed = parseMultipart(body([part, close]), B);
    assert.equal(parsed.files[0]?.filename, 'תשפ"ז.pdf');
  });

  it('a malformed `filename*` falls back to the plain `filename` rather than throwing', () => {
    const part =
      `--${B}\r\nContent-Disposition: form-data; name="file"; filename="fallback.pdf"; ` +
      `filename*=UTF-8''%\r\n` +
      `Content-Type: application/pdf\r\n\r\nbytes\r\n`;
    const parsed = parseMultipart(body([part, close]), B);
    assert.equal(parsed.files[0]?.filename, 'fallback.pdf');
  });
});
