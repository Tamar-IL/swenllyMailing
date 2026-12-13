/**
 * adapters/scan-structural/scanner.ts — magic-byte scan for contact-import uploads.
 *
 * Phase 1a accepts delimited TEXT only. The OOXML/ODF containers (zip), legacy .xls/.doc (OLE
 * compound file), PDFs and anything with NUL bytes are refused with a specific code so the owner
 * is told what to do ("save as CSV"); XLSX itself is Phase 1b behind IMPORT_XLSX_ENABLED.
 */
import type { FileScannerPort, ScanVerdict } from '../../ports/file-scanner.ts';

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export function createStructuralScanner(): FileScannerPort {
  return {
    scan(bytes: Buffer, filename: string | null): ScanVerdict {
      if (bytes.length === 0) return { ok: false, code: 'empty_file' };
      const head = bytes.subarray(0, 8);
      if (head.equals(OLE)) return { ok: false, code: 'legacy_excel' };
      if (bytes.subarray(0, 4).equals(ZIP)) {
        const name = (filename ?? '').toLowerCase();
        if (/\.(xlsm|xlsb|xltm)$/.test(name)) return { ok: false, code: 'macro_file' };
        return { ok: false, code: 'unsupported_type' };       // xlsx/ods: Phase 1b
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
