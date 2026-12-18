/**
 * domain/import/decode.ts — bytes to text for an uploaded contact file.
 *
 * Israeli spreadsheets are very often Windows-1255, not UTF-8. Order: BOM (UTF-8/16) -> strict
 * UTF-8 -> Windows-1255 fallback. The detected name is stored on the batch so the owner can see
 * it. Bidi and invisible formatting marks are stripped (they make two identical addresses compare
 * unequal and are the classic way to smuggle a lookalike), and text is NFC-normalised.
 */
/** NUL anywhere in decoded text: Postgres refuses it in jsonb/text and it is never in a contact list. */
export class NulInTextError extends Error { constructor() { super('nul_in_text'); } }
// C0 controls other than TAB/LF/CR, and DEL: stripped (they carry no contact data).
const CONTROLS = /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export type DecodedText = { text: string; encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1255'; exact: boolean };

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const BIDI_AND_INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\u061C\u180E\uFEFF]/g;   // zero-width, word joiner, LRM/RLM, ALM, embeddings and overrides, isolates, BOM

export function stripBidi(s: string): string { return s.replace(BIDI_AND_INVISIBLE, ''); }

export function decodeBytes(buf: Uint8Array): DecodedText {
  let raw: string; let encoding: DecodedText['encoding'];
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    raw = new TextDecoder('utf-8').decode(buf.subarray(3)); encoding = 'utf-8';
  } else if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    raw = new TextDecoder('utf-16le').decode(buf.subarray(2)); encoding = 'utf-16le';
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    raw = new TextDecoder('utf-16be').decode(buf.subarray(2)); encoding = 'utf-16be';
  } else {
    try { raw = new TextDecoder('utf-8', { fatal: true }).decode(buf); encoding = 'utf-8'; }
    catch { raw = new TextDecoder('windows-1255').decode(buf); encoding = 'windows-1255'; }
  }
  const text = normaliseText(raw);
  return { text, encoding, exact: text === raw };      // exact: normalisation changed nothing, so the bytes are recoverable from the text
}

/**
 * The ONE text rule for every import source (CSV bytes, XLSX cells): NUL refused, controls and bidi
 * stripped, NFC, and a lone UTF-16 surrogate (an XLSX `_xD800_` escape can make one; jsonb refuses it)
 * becomes U+FFFD so it can never fail an insert.
 */
export function normaliseText(raw: string): string {
  if (raw.includes('\u0000')) throw new NulInTextError();
  return stripBidi(raw).replace(CONTROLS, '').normalize('NFC').replace(LONE_SURROGATE, '\uFFFD');
}
