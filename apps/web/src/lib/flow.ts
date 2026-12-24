/**
 * apps/web/src/lib/flow.ts — a flow as lines of steps, with no screen in it: which steps stand on one line, how long people
 * wait between them, and what to ask the server for when a step is put somewhere. The server keeps times counted from the
 * start (`apps/api/src/domain/automations/flow.ts`); a person thinks in "wait three days here", and this is the bridge.
 */
import type { AutomationStep } from './api.ts';

type Step = Pick<AutomationStep, 'id' | 'kind' | 'position' | 'delayMinutes' | 'parentId' | 'path'>;
/** One line: the main one (`parentId` null) or one way of a condition. */
export type Line = { parentId: string | null; path: 'yes' | 'no' | null };
/** A place between two steps of a line. */
export type Slot = Line & { afterId: string | null };
export const MAIN: Line = { parentId: null, path: null };
/** Conditions one inside the other. The server refuses more. */
export const MAX_DEPTH = 2;

export const onLine = <S extends Step>(steps: readonly S[], at: Line): S[] => steps.filter((s) => s.parentId === at.parentId && s.path === at.path);
export function parentsOf<S extends Step>(steps: readonly S[], id: string | null): S[] {
  const out: S[] = [];
  for (let at = steps.find((s) => s.id === id); at && !out.includes(at); at = steps.find((s) => s.id === at!.parentId)) out.unshift(at);
  return out;
}
export const insideOf = <S extends Step>(steps: readonly S[], id: string): S[] => steps.filter((s) => parentsOf(steps, s.parentId).some((p) => p.id === id));
/** How many conditions stand one inside the other from this step down, itself included. */
const height = (steps: readonly Step[], s: Step): number =>
  (s.kind === 'check' ? 1 + Math.max(0, ...steps.filter((x) => x.parentId === s.id).map((x) => height(steps, x))) : 0);

/** Can a new condition start on this line? */
export const takesCheck = (steps: readonly Step[], at: Line): boolean => parentsOf(steps, at.parentId).length < MAX_DEPTH;
/** Can this step stand on this line? Not inside itself, and never deeper than the server takes. */
export function canStand(steps: readonly Step[], s: Step, at: Line): boolean {
  const above = parentsOf(steps, at.parentId);
  return !above.some((p) => p.id === s.id) && (s.kind !== 'check' || above.length + height(steps, s) <= MAX_DEPTH);
}

const byId = <S extends Step>(steps: readonly S[], id: string | null): S | undefined => steps.find((s) => s.id === id);
/** The time a line is at just after `afterId`; at its beginning, the time of its condition, or 0. */
export const timeAt = (steps: readonly Step[], slot: Slot): number => (byId(steps, slot.afterId) ?? byId(steps, slot.parentId))?.delayMinutes ?? 0;
export function nextAt<S extends Step>(steps: readonly S[], slot: Slot): S | undefined {
  const line = onLine(steps, slot);
  return line[slot.afterId === null ? 0 : line.findIndex((s) => s.id === slot.afterId) + 1];
}
export function slotOf(steps: readonly Step[], s: Step): Slot {
  const line = onLine(steps, s);
  return { parentId: s.parentId, path: s.path, afterId: line[line.findIndex((x) => x.id === s.id) - 1]?.id ?? null };
}
/** How long people wait before this step, from the one above it. */
export const waitBefore = (steps: readonly Step[], s: Step): number => s.delayMinutes - timeAt(steps, slotOf(steps, s));
/** The steps meet again after a condition, but they keep their own time: when the ways above are longer, this happens in the middle of them. */
export function duringWays(steps: readonly Step[], s: Step): boolean {
  const before = byId(steps, slotOf(steps, s).afterId);
  return before?.kind === 'check' && insideOf(steps, before.id).some((x) => x.delayMinutes > s.delayMinutes);
}

/** What stood right before this step in the order of places, which decides between steps of one time. */
const beforeInPlace = (steps: readonly Step[], s: Step, not?: string): string | null =>
  [...steps].sort((a, b) => b.position - a.position).find((x) => x.position < s.position && x.id !== not)?.id ?? null;

export type MoveBody = { parentId: string | null; path?: 'yes' | 'no'; afterId?: string | null; delayMinutes: number; shift?: 'inside' };
const body = (at: Line, delayMinutes: number, afterId: string | null | undefined, check: boolean): MoveBody => ({
  parentId: at.parentId, ...(at.path === null ? {} : { path: at.path }), delayMinutes, ...(afterId === undefined ? {} : { afterId }), ...(check ? { shift: 'inside' as const } : {}),
});
/**
 * Put a step somewhere else. It keeps its own wait, but is never later than the step it was put before: nothing else moves
 * in time, so moving a step changes only that step (and what is inside it, when it is a condition).
 */
export function moveBody(steps: readonly Step[], s: Step, slot: Slot): MoveBody {
  const from = timeAt(steps, slot);
  const rest = steps.filter((x) => x.id !== s.id);
  const next = nextAt(rest, slot);
  const delay = Math.min(from + waitBefore(steps, s), next?.delayMinutes ?? Infinity);
  const after = slot.afterId !== null && byId(steps, slot.afterId)?.delayMinutes === delay ? slot.afterId
    : next?.delayMinutes === delay ? beforeInPlace(steps, next, s.id) : undefined;
  return body(slot, delay, after, s.kind === 'check');
}
/** Exactly where it is now: what "undo" sends after a move. */
export const placeBody = (steps: readonly Step[], s: Step): MoveBody => body(s, s.delayMinutes, beforeInPlace(steps, s), s.kind === 'check');
/** The places that would leave a step where it already is. */
export function isHere(steps: readonly Step[], s: Step, slot: Slot): boolean {
  const now = slotOf(steps, s);
  return slot.parentId === s.parentId && slot.path === s.path && (slot.afterId === s.id || slot.afterId === now.afterId);
}
