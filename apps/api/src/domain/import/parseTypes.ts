/** domain/import/parseTypes.ts — what every contact-file parser returns or refuses with. */
export type ParseLimits = { maxRows: number; maxColumns: number; maxCellChars: number };
/** `rowNumbers[i]` is the spreadsheet's own row (line) number of `rows[i]`, blank lines counted, so the owner can find it in their file. */
export type ParsedTable = { headers: string[]; rows: string[][]; rowNumbers: number[]; delimiter: ',' | ';' | '\t' | null; headerless: boolean; sheetCount?: number };
export type ParseErrorCode =
  | 'malformed_csv' | 'too_many_rows' | 'too_many_columns' | 'cell_too_large' | 'empty_file' | 'parse_timeout'
  | 'xlsx_invalid' | 'xlsx_limit' | 'macro_file' | 'encrypted_file' | 'unsupported_type';
export class ImportParseError extends Error {
  readonly code: ParseErrorCode;
  constructor(code: ParseErrorCode) { super(code); this.code = code; }
}

const LOOKS_LIKE_ADDRESS = /^[^\s@,;"]+@[^\s@,;"]+\.[^\s@,;"]+$/;
/** 0 -> A, 25 -> Z, 26 -> AA, 27 -> AB (spreadsheet column names). */
export const columnLetter = (i: number): string => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

/** Records (first = candidate header) to a table; shared by CSV and XLSX so the header rule is one rule. */
export function tableFromRecords(records: string[][], lineNos: number[], limits: ParseLimits, delimiter: ParsedTable['delimiter']): ParsedTable {
  if (records.length === 0) throw new ImportParseError('empty_file');
  const first = records[0]!;
  // A file with no header row: its first line is an address. Keep it as DATA, never as the title.
  if (first.some((c) => LOOKS_LIKE_ADDRESS.test(c.trim()))) {
    if (records.length > limits.maxRows) throw new ImportParseError('too_many_rows');
    const width = Math.max(...records.map((r) => r.length));
    const headers = width === 1 ? ['email'] : Array.from({ length: width }, (_, i) => columnLetter(i));
    return { headers, rows: records, rowNumbers: lineNos, delimiter, headerless: true };
  }
  const [headers, ...rows] = records as [string[], ...string[][]];
  return { headers: headers.map((h) => h.trim()), rows, rowNumbers: lineNos.slice(1), delimiter, headerless: false };
}
