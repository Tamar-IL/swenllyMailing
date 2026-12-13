/**
 * domain/import/parseIsolated.ts — run a contact-file parser in a worker thread: memory-capped and
 * terminated at the deadline, so no input can hold the API's event loop or heap (AppSec H-2).
 * The worker answers `{ok:true, table}` or `{ok:false, code}`; anything else (crash, out of memory,
 * silent exit) is a refusal, never a hang.
 */
import { Worker } from 'node:worker_threads';
import { ImportParseError, type ParsedTable, type ParseErrorCode } from './parseTypes.ts';

export function runParseWorker(file: URL, workerData: unknown, timeoutMs: number, crashCode: ParseErrorCode = 'malformed_csv'): Promise<ParsedTable> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(file, { workerData, resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 } });
    let settled = false;
    const done = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); void worker.terminate(); fn(); };
    const timer = setTimeout(() => done(() => reject(new ImportParseError('parse_timeout'))), timeoutMs);
    worker.once('message', (m: { ok: true; table: ParsedTable } | { ok: false; code: ParseErrorCode }) =>
      done(() => (m.ok ? resolve(m.table) : reject(new ImportParseError(m.code)))));
    worker.once('error', () => done(() => reject(new ImportParseError(crashCode))));   // incl. out-of-memory
    worker.once('exit', () => done(() => reject(new ImportParseError(crashCode))));
  });
}
