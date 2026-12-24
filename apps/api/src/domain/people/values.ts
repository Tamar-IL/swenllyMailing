/**
 * apps/api/src/domain/people/values.ts — one field value: what the owner or a file typed, to its canonical text, to what is shown.
 *
 * Canonical forms: text as cleaned, a number as plain digits (`12.5`), a date as `YYYY-MM-DD`. Every reader (the list, the
 * profile, the export, a rule, a message) starts from these, so a value cannot mean two things in two places.
 */
export type FieldKind = 'text' | 'number' | 'date';
export const FIELD_KINDS: readonly FieldKind[] = ['text', 'number', 'date'];
export const VALUE_TEXT_MAX = 200;

export type ParsedValue = { ok: true; value: string | null } | { ok: false; problem: 'too_long' | 'not_a_number' | 'not_a_date' };

const clean = (raw: string): string =>
  raw.normalize('NFC').replace(/\p{Cf}/gu, '').replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim();

function parseNumber(s: string): string | null {
  const t = s.replace(/[\s₪]/g, '');
  if (!/^[+-]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(t)) return null;
  const n = Number(t.replace(/,/g, ''));
  if (!Number.isFinite(n) || Math.abs(n) >= 1e13) return null;
  const fixed = n.toFixed(4).replace(/\.?0+$/, '');
  return fixed === '-0' ? '0' : fixed;
}

const iso = (y: number, m: number, d: number): string | null => {
  if (y < 1900 || y > 2199) return null;
  const at = new Date(Date.UTC(y, m - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/**
 * Day before month, as it is written here: 5.3.1990 is the fifth of March. A two-digit year is 19xx from 40 on.
 * `serial`: a spreadsheet keeps a date as a count of days (29221 = 1 January 1980); only a cell from one is read that way.
 */
function parseDate(s: string, serial: boolean): string | null {
  const a = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]\d{2}:\d{2}.*)?$/.exec(s);
  if (a) return iso(Number(a[1]), Number(a[2]), Number(a[3]));
  const b = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})$/.exec(s);
  if (b) { const y = Number(b[3]); return iso(b[3]!.length === 4 ? y : y >= 40 ? 1900 + y : 2000 + y, Number(b[2]), Number(b[1])); }
  if (serial && /^\d{1,6}(\.\d+)?$/.test(s)) {
    const at = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86_400_000);
    return iso(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
  }
  return null;
}

/** `null` = nothing there, which clears the field. Anything else must read as the field's kind. */
export function parseFieldValue(kind: FieldKind, raw: unknown, opts: { serial?: boolean } = {}): ParsedValue {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  const s = clean(String(typeof raw === 'string' || typeof raw === 'number' ? raw : ''));
  if (s === '') return { ok: true, value: null };
  if (kind === 'number') { const n = parseNumber(s); return n === null ? { ok: false, problem: 'not_a_number' } : { ok: true, value: n }; }
  if (kind === 'date') { const d = parseDate(s, opts.serial === true); return d === null ? { ok: false, problem: 'not_a_date' } : { ok: true, value: d }; }
  return s.length > VALUE_TEXT_MAX ? { ok: false, problem: 'too_long' } : { ok: true, value: s };
}

/** As a reader sees it inside a message: a date the way it is written here. */
export function shownValue(kind: FieldKind, value: string | null): string | null {
  if (value === null || kind !== 'date') return value;
  const [y, m, d] = value.split('-').map(Number);
  return `${d}.${m}.${y}`;
}
