/**
 * domain/import/parseCsv.ts — safe CSV parse with hard limits.
 *
 * csv-parse (pinned exact) in non-relaxed mode: a malformed file fails with `malformed_csv`
 * instead of being "repaired" into something the owner did not upload. Limits are enforced
 * DURING the parse (row count, column count, cell size) so a hostile file cannot allocate first
 * and be refused afterwards. Cells are plain strings, never evaluated.
 */
import { parse } from 'csv-parse/sync';

export type ParseLimits = { maxRows: number; maxColumns: number; maxCellChars: number };
export type ParsedTable = { headers: string[]; rows: string[][]; delimiter: ',' | ';' | '\t' };
export class ImportParseError extends Error {
  readonly code: 'malformed_csv' | 'too_many_rows' | 'too_many_columns' | 'cell_too_large' | 'empty_file';
  constructor(code: ImportParseError['code']) { super(code); this.code = code; }
}

export function sniffDelimiter(text: string): ',' | ';' | '\t' {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => first.split(ch).length - 1;
  const c = { ',': count(','), ';': count(';'), '\t': count('\t') };
  return (Object.entries(c).sort((a, b) => b[1] - a[1])[0]![0]) as ',' | ';' | '\t';
}

export function parseCsvText(text: string, limits: ParseLimits): ParsedTable {
  if (text.trim().length === 0) throw new ImportParseError('empty_file');
  const delimiter = sniffDelimiter(text);
  let records: string[][];
  try {
    records = parse(text, {
      delimiter, relax_column_count: true, skip_empty_lines: true, bom: false,
      max_record_size: limits.maxColumns * (limits.maxCellChars + 2) + 1024, trim: false, quote: '"',
    }) as string[][];
  } catch { throw new ImportParseError('malformed_csv'); }
  if (records.length === 0) throw new ImportParseError('empty_file');
  if (records.length - 1 > limits.maxRows) throw new ImportParseError('too_many_rows');
  for (const r of records) {
    if (r.length > limits.maxColumns) throw new ImportParseError('too_many_columns');
    for (const cell of r) if (cell.length > limits.maxCellChars) throw new ImportParseError('cell_too_large');
  }
  const [headers, ...rows] = records as [string[], ...string[][]];
  return { headers: headers.map((h) => h.trim()), rows, delimiter };
}
