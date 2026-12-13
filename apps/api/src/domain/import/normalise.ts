/**
 * domain/import/normalise.ts — one cell to a canonical address, and the syntactic verdict.
 *
 * Deliberately conservative: a plain dot-atom local part and an ASCII (punycode) domain with a
 * dot. Quoted local parts, IP literals and comments are refused as invalid_syntax — an address a
 * Haredi-filter-era mailbox would never have, and a classic injection carrier.
 */
import { stripBidi } from './decode.ts';

const LOCAL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export type Normalised = { ok: true; email: string } | { ok: false };

export function normaliseEmail(cell: string): Normalised {
  let s = stripBidi(cell).normalize('NFC').trim();
  s = s.replace(/^mailto:/i, '').replace(/^<(.*)>$/, '$1').trim().toLowerCase();
  if (s.length === 0 || s.length > 254 || /\s/.test(s)) return { ok: false };
  const at = s.lastIndexOf('@');
  if (at <= 0 || at !== s.indexOf('@')) return { ok: false };
  const local = s.slice(0, at); const domain = s.slice(at + 1);
  if (local.length > 64 || !LOCAL.test(local)) return { ok: false };
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return { ok: false };
  if (/^\d+$/.test(labels[labels.length - 1]!) || labels[labels.length - 1]!.length < 2) return { ok: false };
  return { ok: true, email: s };
}

export function cleanName(cell: string | undefined, max = 120): string | null {
  if (cell === undefined) return null;
  const s = stripBidi(cell).normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length === 0) return null;
  return s.slice(0, max);
}
