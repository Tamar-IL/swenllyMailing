/**
 * ports/file-scanner.ts — "is this upload a file we are willing to parse at all?" (FT-2 section 2.3).
 *
 * A STRUCTURAL scan: magic bytes and container shape (a ZIP is listed, never inflated), no content
 * interpretation. Anything that is not plain delimited text or an XLSX package is refused with a closed error code before a parser ever sees it.
 */
export type ScanErrorCode = 'unsupported_type' | 'legacy_excel' | 'encrypted_file' | 'macro_file' | 'empty_file';
export type ScanVerdict = { ok: true; kind: 'csv' | 'xlsx' } | { ok: false; code: ScanErrorCode };

export interface FileScannerPort {
  scan(bytes: Buffer, filename: string | null): ScanVerdict;
}
