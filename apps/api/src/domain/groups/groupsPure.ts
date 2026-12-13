/**
 * apps/api/src/domain/groups/groupsPure.ts — the group rules that need no database (doc 20 section 3.1, N7).
 *
 * Pure so the name rules can be tested without a pool: a name is 1-40 characters after
 * normalisation, and may not pass for the "everyone" option. The reserved-word rule is the doc's:
 * the name's FIRST whitespace-delimited token (after NFC, mark-stripping and case-folding) equals a
 * reserved word, or the whole name equals a multi-word reserved entry. So `כללי` and `כלים` are
 * allowed and `כל הלקוחות` is refused.
 */
import { NulInTextError, normaliseText } from '../import/decode.ts';

export const GROUP_NAME_MAX = 40;
/** A soft ceiling per tenant. Groups are owner-made labels, not a segmentation engine. */
export const MAX_GROUPS_PER_TENANT = 200;
/** One membership request (add + remove together) is bounded so a review is something a person can read. */
export const MAX_MEMBERSHIP_IDS = 1000;

export type GroupNameVerdict =
  | { ok: true; name: string }
  | { ok: false; code: 'name_required' | 'name_too_long' | 'reserved_group_name' | 'name_invalid' };

/** NFC, then marks removed and case folded: how two names are compared for the reserved-word rule. */
export function foldForReserved(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase().trim();
}

export function isReservedGroupName(name: string, reserved: readonly string[]): boolean {
  const folded = foldForReserved(name);
  const firstToken = folded.split(/\s+/)[0] ?? '';
  return reserved.some((w) => {
    const word = foldForReserved(w);
    if (word === '') return false;
    return folded === word || (!/\s/.test(word) && firstToken === word);
  });
}

export function checkGroupName(raw: unknown, reserved: readonly string[]): GroupNameVerdict {
  if (typeof raw !== 'string') return { ok: false, code: 'name_required' };
  let name: string;
  try { name = normaliseText(raw).replace(/\s+/g, ' ').trim(); }
  catch (err) { if (err instanceof NulInTextError) return { ok: false, code: 'name_invalid' }; throw err; }
  if (name === '') return { ok: false, code: 'name_required' };
  if ([...name].length > GROUP_NAME_MAX) return { ok: false, code: 'name_too_long' };
  if (isReservedGroupName(name, reserved)) return { ok: false, code: 'reserved_group_name' };
  return { ok: true, name };
}
