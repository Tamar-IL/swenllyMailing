/**
 * apps/api/src/domain/delivery/placeholder.ts — lane placeholders (architecture §3.0, ADV3).
 *
 * `{{swenlly:file:<fileId>:lane:<laneId>}}` is what a broadcast body and a dashboard record
 * store. It is resolved to a concrete `DeliveryResult` at render/send time by the lane registry.
 * The point is stated once and is the whole reason this file exists: **no stored row ever holds
 * a provider URL**, so swapping the filtered-internet lane to a different host — or to
 * attachment-only — changes one registry entry and rewrites nothing.
 *
 * The grammar is deliberately narrow (a uuid and a known lane id) so a body that contains
 * `{{swenlly:...}}` written by a person cannot become an instruction. Anything that does not
 * match exactly is left alone as literal text.
 */
import type { LaneId } from './lane.ts';

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const LANES = 'public-link|private-share|attachment';

/** Global so `matchAll` works; rebuilt per call because a global regex carries `lastIndex`. */
const pattern = (): RegExp => new RegExp(`\\{\\{swenlly:file:(${UUID}):lane:(${LANES})\\}\\}`, 'g');

/**
 * Exported so a second parser never has to be hand-maintained: `filterLint.ts`'s L-05/L-06 (and
 * its new L-12 malformed-token guard) import THIS regex rather than keeping their own copy. The
 * lint drifting looser than this file — any id, any lane — is exactly the bug that let a body
 * lint clean while the resolver above left `{{swenlly:...}}` as literal text for a recipient.
 */
export const lanePlaceholderPattern = pattern;

/** Any `{{swenlly:...}}` span, well-formed or not — the malformed-token guard's first pass. */
const ANY_SWENLLY_TOKEN = /\{\{swenlly:[^}]*\}\}/g;
export const anySwenllyTokenPattern = (): RegExp => new RegExp(ANY_SWENLLY_TOKEN.source, 'g');

/** True when `raw` is EXACTLY one well-formed placeholder — no more, no less. */
export const isWellFormedPlaceholder = (raw: string): boolean =>
  new RegExp(`^\\{\\{swenlly:file:(${UUID}):lane:(${LANES})\\}\\}$`).test(raw);

export type LanePlaceholder = { fileId: string; laneId: LaneId; raw: string };

export const lanePlaceholder = (fileId: string, laneId: LaneId): string =>
  `{{swenlly:file:${fileId}:lane:${laneId}}}`;

/** Every placeholder in a body, in order, de-duplicated by its raw text. */
export function findLanePlaceholders(body: string): LanePlaceholder[] {
  const seen = new Set<string>();
  const out: LanePlaceholder[] = [];
  for (const m of body.matchAll(pattern())) {
    const raw = m[0];
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push({ raw, fileId: m[1]!.toLowerCase(), laneId: m[2] as LaneId });
  }
  return out;
}

/**
 * Replace every placeholder with the text the resolver returns. A resolver that returns `null`
 * leaves the placeholder in place, which is loud and reviewable — silently dropping it would
 * produce a broadcast that looks fine and delivers nothing.
 */
export function resolveLanePlaceholders(
  body: string, resolve: (p: LanePlaceholder) => string | null,
): string {
  return body.replaceAll(pattern(), (raw, fileId: string, laneId: string) =>
    resolve({ raw, fileId: fileId.toLowerCase(), laneId: laneId as LaneId }) ?? raw);
}
