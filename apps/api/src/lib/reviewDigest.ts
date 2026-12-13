/**
 * apps/api/src/lib/reviewDigest.ts — the digest a human "review" is bound to (FT-2 R6).
 *
 * The owner confirms a SPECIFIC summary (counts, mapping, basis). The server stores sha256 of a
 * canonical JSON of that summary at save time and refuses the commit with 409 review_changed if
 * the recomputed digest differs: what was reviewed is what is committed.
 */
import { createHash } from 'node:crypto';

/** JSON with keys sorted at every depth; undefined dropped. Deterministic by construction. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(',')}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export function reviewDigest(kind: string, fields: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalJson({ kind, fields }), 'utf8').digest('hex');
}
