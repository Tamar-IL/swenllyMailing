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
import { parse } from 'csv-parse';

import { ImportParseError, tableFromRecords, type ParsedTable, type ParseErrorCode, type ParseLimits } from './parseTypes.ts';
import { runParseWorker } from './parseIsolated.ts';
export { ImportParseError };
export type { ParsedTable, ParseErrorCode, ParseLimits };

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

/** Feed size for the parser. One whole-file chunk made csv-parse parse EVERY record before the loop
 *  below saw the first, so the row cap refused only after the file was fully materialised (the
 *  "early cap" timing test grew linearly with the file and was mistaken for a load flake). */
export const CSV_FEED_CHARS = 64 * 1024;

/** Slices of `text` of about `size` UTF-16 units, never ending between the halves of a surrogate pair. */
export function* feedSlices(text: string, size: number = CSV_FEED_CHARS): Generator<string> {
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + size, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;   // keep a high surrogate with its low half
    yield text.slice(i, end);
    i = end;
  }
}

export async function parseCsvText(text: string, limits: ParseLimits): Promise<ParsedTable> {
  if (text.trim().length === 0) throw new ImportParseError('empty_file');
  const delimiter = sniffDelimiter(text);
  const parser = Readable.from(feedSlices(text), { objectMode: false }).pipe(parse({
    delimiter, relax_column_count: true, skip_empty_lines: true, bom: false,
    max_record_size: limits.maxColumns * (limits.maxCellChars + 2) + 1024, trim: false, quote: '"', info: true,
  }));
  const records: string[][] = []; const lineNos: number[] = [];
  let lastLine = 0;
  try {
    for await (const { record: rec, info } of parser as AsyncIterable<{ record: string[]; info: { lines: number } }>) {
      if (rec.length > limits.maxColumns) throw new ImportParseError('too_many_columns');
      for (const cell of rec) if (cell.length > limits.maxCellChars) throw new ImportParseError('cell_too_large');
      // `info.lines` is the line the record ENDS on; its start is that minus the newlines inside its quoted cells.
      const inner = rec.reduce((n, c) => n + (c.match(/\r\n|\n|\r/g)?.length ?? 0), 0);
      lastLine = Math.max(lastLine + 1, info.lines - inner);
      records.push(rec); lineNos.push(lastLine);
      if (records.length - 1 > limits.maxRows) throw new ImportParseError('too_many_rows');
    }
  } catch (err) {
    parser.destroy();
    if (err instanceof ImportParseError) throw err;
    throw new ImportParseError('malformed_csv');
  }
  if (records.length === 0) throw new ImportParseError('empty_file');
  return tableFromRecords(records, lineNos, limits, delimiter);
}

/** Run `parseCsvText` in a worker thread: memory-capped, killed at the deadline. */
export function parseCsvIsolated(text: string, limits: ParseLimits, timeoutMs: number): Promise<ParsedTable> {
  return runParseWorker(new URL('./parseCsv.worker.ts', import.meta.url), { text, limits }, timeoutMs);
}
