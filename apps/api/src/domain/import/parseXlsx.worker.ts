/** Worker-thread entry for `parseXlsxIsolated`: parse, then post the table or the refusal code. */
import { parentPort, workerData } from 'node:worker_threads';
import { parseXlsxBytes, type XlsxLimits } from './parseXlsx.ts';
import { ImportParseError } from './parseTypes.ts';

const { bytes, limits } = workerData as { bytes: Uint8Array; limits: XlsxLimits };
try { parentPort!.postMessage({ ok: true, table: parseXlsxBytes(Buffer.from(bytes), limits) }); }
catch (err) { parentPort!.postMessage({ ok: false, code: err instanceof ImportParseError ? err.code : 'xlsx_invalid' }); }
