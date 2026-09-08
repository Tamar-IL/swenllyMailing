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

function parsePartHeaders(raw: string): { name: string | null; filename: string | null; contentType: string } {
  let name: string | null = null;
  let filename: string | null = null;
  let contentType = 'text/plain';
  for (const line of raw.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'content-disposition') {
      name = /;\s*name="([^"]*)"/i.exec(value)?.[1] ?? /;\s*name=([^;]+)/i.exec(value)?.[1]?.trim() ?? null;
      filename = /;\s*filename="([^"]*)"/i.exec(value)?.[1] ?? null;
    } else if (key === 'content-type') {
      contentType = value;
    }
  }
  return { name, filename, contentType };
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
