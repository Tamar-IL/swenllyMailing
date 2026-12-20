/**
 * apps/api/src/domain/setup/commitGate.ts — the PURE half of "may this list be committed" (critic 93 M-2).
 *
 * The facts are read by `readCapacityGate` (import/service.ts, which the assistant may not import: it holds the commit). What those
 * facts MEAN lives here, so the commit (`checkCapacity`) and the assistant's `get_import_status` apply one function each and cannot
 * drift. No I/O.
 */
export type CapacityRefusal = { reason: 'commit_unavailable' | 'over_capacity' | 'trial_review_pending'; detail?: Record<string, unknown> };

/** What decides whether a commit may start, read once: a hard refusal, or the room left under the plan's ceiling (null = no ceiling). */
export type CapacityGate = { blocked: CapacityRefusal | null; room: { current: number; ceiling: number; planLimit: number } | null };

/** The gate applied to a list of `newRows` new people. */
export function refusalFor(gate: CapacityGate, newRows: number): CapacityRefusal | null {
  if (gate.blocked) return gate.blocked;
  const r = gate.room;
  if (r && r.current + newRows > r.ceiling) return { reason: 'over_capacity', detail: { current: r.current, ceiling: r.ceiling, planLimit: r.planLimit } };
  return null;
}

/** What the assistant may tell the owner about invitations going out: a closed enum, never a reason. */
export type CommitStatus = 'available' | 'held_for_review' | 'unavailable';
export function commitStatusOf(refusal: CapacityRefusal | null): CommitStatus {
  if (!refusal) return 'available';
  return refusal.reason === 'trial_review_pending' ? 'held_for_review' : 'unavailable';
}
