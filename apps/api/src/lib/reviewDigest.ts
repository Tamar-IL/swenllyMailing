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

/** The shape of every digest this module produces: 64 lower-case hex characters. */
export const DIGEST_SHAPE = /^[0-9a-f]{64}$/;

/**
 * Compare a digest the client echoed with the one the server just recomputed. Constant-time is
 * not needed (a digest is not a secret: it is derivable from content the caller can already read),
 * but a malformed or missing value must never compare equal to anything.
 */
export function digestMatches(echoed: unknown, recomputed: string): boolean {
  return typeof echoed === 'string' && DIGEST_SHAPE.test(echoed) && echoed === recomputed;
}

/**
 * What the send modal renders and the owner confirms (doc 20 section 4.1, `broadcast_send`). Every
 * field that changes WHAT is sent or TO WHOM is in it; `contentVersion` makes two edits that land
 * on identical text still distinct. `null` is explicit, never dropped.
 */
export type BroadcastDigestFields = {
  id: string; contentVersion: number; subject: string; bodyText: string; bodyHtml: string | null;
  audienceKind: 'all' | 'group' | null; audienceGroupId: string | null;
  /** P2-4b: the chosen group's membership version (null for no group): a member change moves the digest. */
  audienceMembershipVersion: number | null;
  /** Hashed as data (the HTML is a pure function of it). Absent on a plain broadcast. */
  design?: unknown; subjectB?: string;
  /** Who the message says it is from: it is in the message the owner read (`tenant/approvedIdentity.ts`). */
  identity: { name: string; line: string; extra: string };
};
export const broadcastSendDigest = (f: BroadcastDigestFields): string =>
  reviewDigest('broadcast_send', { ...f });

export type TemplateDigestFields = { id: string; contentVersion: number; name: string; subject: string; bodyText: string; design?: unknown };
export const templateSaveDigest = (f: TemplateDigestFields): string => reviewDigest('template_save', { ...f });

export const groupSaveDigest = (f: { id: string; name: string }): string => reviewDigest('group_save', { ...f });

/** Membership: the exact ids AND what the server resolved them to when the owner looked. */
export type GroupMembershipDigestFields = {
  groupId: string; add: readonly string[]; remove: readonly string[];
  effect: { added: number; alreadyIn: number; removed: number; notIn: number; addActive: number; addPending: number };
};
export const groupMembershipDigest = (f: GroupMembershipDigestFields): string =>
  reviewDigest('group_membership', { groupId: f.groupId, add: [...f.add].sort(), remove: [...f.remove].sort(), effect: f.effect });
