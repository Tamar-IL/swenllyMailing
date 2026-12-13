/** domain/import/parseTypes.ts — what every contact-file parser returns or refuses with. */
export type ParseLimits = { maxRows: number; maxColumns: number; maxCellChars: number };
export type ParsedTable = { headers: string[]; rows: string[][]; delimiter: ',' | ';' | '\t' | null; headerless: boolean; sheetCount?: number };
export type ParseErrorCode =
  | 'malformed_csv' | 'too_many_rows' | 'too_many_columns' | 'cell_too_large' | 'empty_file' | 'parse_timeout'
  | 'xlsx_invalid' | 'xlsx_limit' | 'macro_file' | 'encrypted_file' | 'unsupported_type';
export class ImportParseError extends Error {
  readonly code: ParseErrorCode;
  constructor(code: ParseErrorCode) { super(code); this.code = code; }
}

const LOOKS_LIKE_ADDRESS = /^[^\s@,;"]+@[^\s@,;"]+\.[^\s@,;"]+$/;
const columnLetter = (i: number): string => String.fromCharCode(65 + (i % 26)).repeat(Math.floor(i / 26) + 1);

/** Records (first = candidate header) to a table; shared by CSV and XLSX so the header rule is one rule. */
export function tableFromRecords(records: string[][], limits: ParseLimits, delimiter: ParsedTable['delimiter']): ParsedTable {
  if (records.length === 0) throw new ImportParseError('empty_file');
  const first = records[0]!;
  // A file with no header row: its first line is an address. Keep it as DATA, never as the title.
  if (first.some((c) => LOOKS_LIKE_ADDRESS.test(c.trim()))) {
    if (records.length > limits.maxRows) throw new ImportParseError('too_many_rows');
    const width = Math.max(...records.map((r) => r.length));
    const headers = width === 1 ? ['email'] : Array.from({ length: width }, (_, i) => columnLetter(i));
    return { headers, rows: records, delimiter, headerless: true };
  }
  const [headers, ...rows] = records as [string[], ...string[][]];
  return { headers: headers.map((h) => h.trim()), rows, delimiter, headerless: false };
}
