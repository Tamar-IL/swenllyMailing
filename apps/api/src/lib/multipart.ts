/**
 * apps/api/src/lib/multipart.ts — a strict, allocation-bounded multipart/form-data reader.
 *
 * Originally the inbound webhook's own file (`adapters/mailgun/multipart.ts`) — moved to `lib/`
 * in the C2 integration step so the dashboard's file-upload route (`http/routes/dashboard.ts`)
 * could reuse it without violating `test/arch/imports.test.ts`'s "no file imports both
 * `adapters/**` and `domain|http/**`" rule: `dashboard.ts` already imports deep into `domain/**`,
 * so importing the parser from an adapter directly would have put both halves in one file. `lib/`
 * carries no such restriction, and a byte-level multipart reader has no adapter-specific logic in
 * it at all — it never belonged under `adapters/mailgun/` on its own merits, only on history.
 *
 * Why hand-rolled rather than `@fastify/multipart`: architecture §6.1 requires the raw bytes of
 * the INBOUND webhook to be captured and capped BEFORE anything parses them, and requires that
 * nothing is trusted or persisted until the signature verifies. A streaming multipart plugin
 * consumes the body as it arrives, which inverts that order. Buffering first and parsing from the
 * buffer keeps the two steps in the documented sequence and makes the whole path a pure function
 * of bytes — which is also what makes `test/contract/mailgun.contract.test.ts` possible without a
 * network. The dashboard upload route has no signature to verify first, but the same parser
 * — one already adversarially tested — is the right tool for it regardless.
 *
 * This parser is deliberately narrow. It handles what an RFC 7578 producer emits and refuses
 * everything else; a refusal is a 401-shaped "we could not read this" on the webhook path (a
 * 400 on the dashboard's session-authenticated one), never a best-effort guess.
 */

export type MultipartField = { name: string; value: string };
export type MultipartFile = { name: string; filename: string; contentType: string; content: Buffer };
export type MultipartBody = { fields: Map<string, string>; files: MultipartFile[] };

const CRLF = Buffer.from('\r\n');
const DASH = Buffer.from('--');

/** Pull the boundary out of a Content-Type header. Returns null when it is absent or malformed. */
export function boundaryOf(contentType: string | null | undefined): string | null {
  if (!contentType) return null;
  if (!/^multipart\/form-data\b/i.test(contentType.trim())) return null;
  const m = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const b = m?.[1] ?? m?.[2];
  return b && b.length > 0 && b.length <= 200 ? b : null;
}

/**
 * QA-03 (`docs/review/24-qa.md` §3): undo the WHATWG "multipart/form-data encoding algorithm"'s
 * escaping of the three bytes it guarantees to escape inside a `filename="..."` value — `"`
 * (0x22), CR (0x0D) and LF (0x0A). Every spec-compliant browser (and Node's own `fetch`/
 * `FormData`) percent-escapes exactly these three when they occur in a file name, so a Hebrew
 * גרשיים quote (`תשפ"ז`, `בע"מ` — completely ordinary in Hebrew business names) arrives on the
 * wire as `%22` and was, before this fix, stored literally.
 *
 * Deliberately NOT a full `decodeURIComponent`: the algorithm does not escape a bare `%`, so a
 * real file name that happens to contain one (`100% off.pdf`) would arrive UNESCAPED, and a
 * generic percent-decode would either corrupt it (a `%` followed by two hex digits it never
 * meant as an escape) or throw outright (a `%` not followed by valid hex — `decodeURIComponent`
 * raises `URIError: malformed URI sequence`, which would turn a harmless file name into a 500).
 * Decoding only the three sequences the spec actually produces is correct either way.
 */
function decodeFilenameEscapes(raw: string): string {
  return raw.replace(/%22/gi, '"').replace(/%0d/gi, '\r').replace(/%0a/gi, '\n');
}

/**
 * RFC 5987 extended parameter (`filename*=UTF-8''...`), the mechanism a producer uses to carry a
 * file name outside the 5987 "attr-char" set unambiguously rather than relying on the plain
 * `filename="..."` fallback's narrower escaping. Real percent-decoding is correct here — 5987
 * requires percent-encoding EVERY byte outside attr-char, so there is no bare, unescaped `%` to
 * misread — but a malformed or non-UTF-8 value is a malformed request, not a crash: fall back to
 * the plain `filename` parameter instead of 500ing on it.
 */
function decodeFilenameStar(raw: string): string | null {
  const m = /^([^']*)'([^']*)'(.*)$/.exec(raw.trim());
  if (!m) return null;
  const charset = m[1]!.trim().toLowerCase();
  if (charset !== '' && charset !== 'utf-8') return null;
  try {
    return decodeURIComponent(m[3]!);
  } catch {
    return null;
  }
}

function parsePartHeaders(raw: string): { name: string | null; filename: string | null; contentType: string } {
  let name: string | null = null;
  let filename: string | null = null;
  let filenameStar: string | null = null;
  let contentType = 'text/plain';
  for (const line of raw.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'content-disposition') {
      name = /;\s*name="([^"]*)"/i.exec(value)?.[1] ?? /;\s*name=([^;]+)/i.exec(value)?.[1]?.trim() ?? null;
      const rawFilename = /;\s*filename="([^"]*)"/i.exec(value)?.[1] ?? null;
      filename = rawFilename !== null ? decodeFilenameEscapes(rawFilename) : null;
      // `filename*`, when present, takes precedence over the plain `filename` fallback (RFC 5987
      // §3, RFC 6266 §4.3) — it is the producer's unambiguous version of the same name.
      const rawFilenameStar = /;\s*filename\*\s*=\s*([^;]+)/i.exec(value)?.[1] ?? null;
      filenameStar = rawFilenameStar !== null ? decodeFilenameStar(rawFilenameStar) : null;
    } else if (key === 'content-type') {
      contentType = value;
    }
  }
  return { name, filename: filenameStar ?? filename, contentType };
}

/**
 * Parse a complete multipart body. Throws on anything structurally wrong — the caller turns that
 * into a 401 with no side effects, never a 500 (§6.1 step 3: "a 500 tells an attacker they moved
 * the needle").
 *
 * `maxFields` and `maxFiles` bound the work an unauthenticated POST can make us do; the raw-body
 * cap upstream bounds the bytes.
 */
export function parseMultipart(
  body: Buffer,
  boundary: string,
  limits: { maxFields?: number; maxFiles?: number } = {},
): MultipartBody {
  const maxFields = limits.maxFields ?? 200;
  const maxFiles = limits.maxFiles ?? 20;

  const delimiter = Buffer.concat([CRLF, DASH, Buffer.from(boundary)]);
  // The first boundary has no leading CRLF; prefixing one makes every delimiter identical.
  const haystack = Buffer.concat([CRLF, body]);

  const fields = new Map<string, string>();
  const files: MultipartFile[] = [];

  let cursor = haystack.indexOf(delimiter);
  if (cursor === -1) throw new Error('multipart: opening boundary not found');

  for (;;) {
    const afterDelimiter = cursor + delimiter.length;
    // `--boundary--` closes the body.
    if (haystack.subarray(afterDelimiter, afterDelimiter + 2).equals(DASH)) break;

    const headerStart = haystack.indexOf(CRLF, afterDelimiter);
    if (headerStart === -1) throw new Error('multipart: truncated after boundary');

    const blankLine = haystack.indexOf(Buffer.from('\r\n\r\n'), headerStart);
    if (blankLine === -1) throw new Error('multipart: part headers are not terminated');

    const headerText = haystack.subarray(headerStart + 2, blankLine).toString('utf8');
    const contentStart = blankLine + 4;

    const next = haystack.indexOf(delimiter, contentStart);
    if (next === -1) throw new Error('multipart: closing boundary not found');

    const { name, filename, contentType } = parsePartHeaders(headerText);
    if (name !== null) {
      const content = haystack.subarray(contentStart, next);
      if (filename !== null) {
        if (files.length >= maxFiles) throw new Error('multipart: too many file parts');
        files.push({ name, filename, contentType, content: Buffer.from(content) });
      } else {
        if (fields.size >= maxFields) throw new Error('multipart: too many fields');
        // Last value wins — a duplicated field name is how a signature would be smuggled past a
        // first-wins parser, so the behaviour is stated rather than accidental.
        fields.set(name, content.toString('utf8'));
      }
    }

    cursor = next;
  }

  return { fields, files };
}

/** `application/x-www-form-urlencoded` — Mailgun's alternate encoding for small notifications. */
export function parseUrlEncoded(body: Buffer): MultipartBody {
  const fields = new Map<string, string>();
  const params = new URLSearchParams(body.toString('utf8'));
  for (const [k, v] of params) fields.set(k, v);
  return { fields, files: [] };
}

/**
 * Every value of one `application/x-www-form-urlencoded` field, as BYTES. `parseUrlEncoded` decodes
 * to a string, which replaces any byte that is not valid UTF-8 — harmless for an address, fatal for
 * a raw email, whose DKIM body hash is over the exact bytes the sender signed.
 */
export function urlEncodedFieldBytes(body: Buffer, name: string): Buffer[] {
  const out: Buffer[] = [];
  let start = 0;
  while (start <= body.length) {
    let end = body.indexOf(0x26 /* & */, start);
    if (end === -1) end = body.length;
    const eq = body.indexOf(0x3d /* = */, start);
    if (eq !== -1 && eq < end && percentDecode(body.subarray(start, eq)).toString('utf8') === name) {
      out.push(percentDecode(body.subarray(eq + 1, end)));
    }
    start = end + 1;
  }
  return out;
}

const hexDigit = (b: number | undefined): number => {
  if (b === undefined) return -1;
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  const lower = b | 0x20;
  return lower >= 0x61 && lower <= 0x66 ? lower - 0x57 : -1;
};

function percentDecode(input: Buffer): Buffer {
  const out = Buffer.allocUnsafe(input.length);
  let n = 0;
  for (let i = 0; i < input.length; i++) {
    const b = input[i]!;
    const hi = b === 0x25 ? hexDigit(input[i + 1]) : -1;
    const lo = b === 0x25 ? hexDigit(input[i + 2]) : -1;
    if (hi >= 0 && lo >= 0) { out[n++] = hi * 16 + lo; i += 2; }
    else out[n++] = b === 0x2b /* + */ ? 0x20 : b;
  }
  return out.subarray(0, n);
}
