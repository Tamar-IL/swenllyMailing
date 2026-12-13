/**
 * domain/import/parseCsv.ts — safe CSV parse with hard limits.
 *
 * csv-parse (pinned exact) in non-relaxed mode: a malformed file fails with `malformed_csv`
 * instead of being "repaired" into something the owner did not upload. The parse is STREAMING and
 * the limits are enforced as records arrive (row count, column count, cell size), so a hostile
 * file is refused after `maxRows + 1` records instead of after it has all been allocated.
 * `parseCsvIsolated` runs it in a worker thread with a memory cap and a hard timeout: the worker
 * is terminated at the deadline, so no input can hold the API's event loop or heap (AppSec H-2).
 * Cells are plain strings, never evaluated.
 */
import { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { parse } from 'csv-parse';

export type ParseLimits = { maxRows: number; maxColumns: number; maxCellChars: number };
export type ParsedTable = { headers: string[]; rows: string[][]; delimiter: ',' | ';' | '\t'; headerless: boolean };
export type ParseErrorCode = 'malformed_csv' | 'too_many_rows' | 'too_many_columns' | 'cell_too_large' | 'empty_file' | 'parse_timeout';
export class ImportParseError extends Error {
  readonly code: ParseErrorCode;
  constructor(code: ParseErrorCode) { super(code); this.code = code; }
}

/** The most common delimiter on the first line, counting only delimiters OUTSIDE quotes. */
export function sniffDelimiter(text: string): ',' | ';' | '\t' {
  const c = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && (ch === ',' || ch === ';' || ch === '\t')) c[ch]++;
  }
  return (Object.entries(c).sort((a, b) => b[1] - a[1])[0]![0]) as ',' | ';' | '\t';
}

const LOOKS_LIKE_ADDRESS = /^[^\s@,;"]+@[^\s@,;"]+\.[^\s@,;"]+$/;
const columnLetter = (i: number): string => String.fromCharCode(65 + (i % 26)).repeat(Math.floor(i / 26) + 1);

export async function parseCsvText(text: string, limits: ParseLimits): Promise<ParsedTable> {
  if (text.trim().length === 0) throw new ImportParseError('empty_file');
  const delimiter = sniffDelimiter(text);
  const parser = Readable.from([text], { objectMode: false }).pipe(parse({
    delimiter, relax_column_count: true, skip_empty_lines: true, bom: false,
    max_record_size: limits.maxColumns * (limits.maxCellChars + 2) + 1024, trim: false, quote: '"',
  }));
  const records: string[][] = [];
  try {
    for await (const rec of parser as AsyncIterable<string[]>) {
      if (rec.length > limits.maxColumns) throw new ImportParseError('too_many_columns');
      for (const cell of rec) if (cell.length > limits.maxCellChars) throw new ImportParseError('cell_too_large');
      records.push(rec);
      if (records.length - 1 > limits.maxRows) throw new ImportParseError('too_many_rows');
    }
  } catch (err) {
    parser.destroy();
    if (err instanceof ImportParseError) throw err;
    throw new ImportParseError('malformed_csv');
  }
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

/** Run `parseCsvText` in a worker thread: memory-capped, killed at the deadline. */
export function parseCsvIsolated(text: string, limits: ParseLimits, timeoutMs: number): Promise<ParsedTable> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./parseCsv.worker.ts', import.meta.url), {
      workerData: { text, limits },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    });
    let settled = false;
    const done = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); void worker.terminate(); fn(); };
    const timer = setTimeout(() => done(() => reject(new ImportParseError('parse_timeout'))), timeoutMs);
    worker.once('message', (m: { ok: true; table: ParsedTable } | { ok: false; code: ParseErrorCode }) =>
      done(() => (m.ok ? resolve(m.table) : reject(new ImportParseError(m.code)))));
    worker.once('error', () => done(() => reject(new ImportParseError('malformed_csv'))));   // incl. out-of-memory
    worker.once('exit', () => done(() => reject(new ImportParseError('malformed_csv'))));
  });
}
