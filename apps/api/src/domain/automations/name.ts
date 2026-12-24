/** apps/api/src/domain/automations/name.ts — a short label the owner typed: normalised, one line, 1 to 60 characters. */
import { NulInTextError, normaliseText } from '../import/decode.ts';

export function cleanLabel(raw: unknown, max = 60): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const s = normaliseText(raw).replace(/\s+/g, ' ').trim();
    return s === '' || [...s].length > max ? null : s;
  } catch (err) { if (err instanceof NulInTextError) return null; throw err; }
}
