/**
 * adapters/scan-structural/scanner.ts — magic-byte scan for contact-import uploads.
 *
 * Accepts delimited TEXT and XLSX packages. The type is decided by magic bytes and zip CONTENTS (the
 * central directory is listed, nothing is inflated), never by the extension or Content-Type. Refused
 * with a specific code so the owner is told what to do ("save as CSV/XLSX"): legacy .xls/.doc (OLE),
 * encrypted OOXML (OLE magic under an .xlsx name, or an encrypted zip entry), macro workbooks, ODS and
 * other zips, PDFs and anything with NUL bytes. Whether XLSX is accepted at all is the service's
 * IMPORT_XLSX_ENABLED decision, not the scanner's.
 */
import { listZip, ZipError } from '../../lib/zipCentral.ts';
import type { FileScannerPort, ScanVerdict } from '../../ports/file-scanner.ts';

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export function createStructuralScanner(): FileScannerPort {
  return {
    scan(bytes: Buffer, filename: string | null): ScanVerdict {
      if (bytes.length === 0) return { ok: false, code: 'empty_file' };
      const head = bytes.subarray(0, 8);
      const name = (filename ?? '').toLowerCase();
      if (head.equals(OLE)) return { ok: false, code: /\.(xlsx|xlsm)$/.test(name) ? 'encrypted_file' : 'legacy_excel' };
      if (bytes.subarray(0, 4).equals(ZIP)) {
        if (/\.(xlsm|xlsb|xltm)$/.test(name)) return { ok: false, code: 'macro_file' };
        let entries;
        try { entries = listZip(bytes); } catch (err) { return { ok: false, code: err instanceof ZipError && err.code === 'zip_encrypted' ? 'encrypted_file' : 'unsupported_type' }; }
        if (entries.has('xl/vbaProject.bin')) return { ok: false, code: 'macro_file' };
        return entries.has('xl/workbook.xml') && entries.has('[Content_Types].xml') ? { ok: true, kind: 'xlsx' } : { ok: false, code: 'unsupported_type' };
      }
      if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return { ok: false, code: 'unsupported_type' };
      if (/\.(xls|doc|ppt)$/i.test(filename ?? '')) return { ok: false, code: 'legacy_excel' };
      // UTF-16 text legitimately contains NULs; a BOM says so. Without one, a NUL means binary.
      const bom16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
      if (!bom16 && bytes.subarray(0, 8192).includes(0)) return { ok: false, code: 'unsupported_type' };
      return { ok: true, kind: 'csv' };
    },
  };
}
