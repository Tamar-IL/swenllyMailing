/** Worker-thread entry for `parseCsvIsolated`: parse, then post the table or the refusal code. */
import { parentPort, workerData } from 'node:worker_threads';
import { parseCsvText } from './parseCsv.ts';
import { ImportParseError, type ParseLimits } from './parseTypes.ts';

const { text, limits } = workerData as { text: string; limits: ParseLimits };
parseCsvText(text, limits).then(
  (table) => parentPort!.postMessage({ ok: true, table }),
  (err: unknown) => parentPort!.postMessage({ ok: false, code: err instanceof ImportParseError ? err.code : 'malformed_csv' }),
);
