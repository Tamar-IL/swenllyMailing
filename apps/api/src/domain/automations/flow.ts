/**
 * apps/api/src/domain/automations/flow.ts — the shape of a flow, with no database in it: what a step is, the one order
 * steps happen in, and whether turning a flow on could send people round in a circle (docs/design/26 section 4).
 */
export type TriggerKind = 'subscribed' | 'joined_group' | 'file_requested' | 'any_file_requested' | 'fixed_date' | 'yearly_date';
export type StepKind = 'message' | 'check' | 'add_to_group' | 'remove_from_group' | 'notify_owner';
export type StepPath = 'yes' | 'no';
export type CheckKind = 'file' | 'group' | 'message';
export type LeftReason = 'removed' | 'left_group' | 'file' | 'group';

export const STEP_KINDS: readonly StepKind[] = ['message', 'check', 'add_to_group', 'remove_from_group', 'notify_owner'];
/** Messages per automation, and steps of every kind. */
export const MAX_STEPS = 10;
export const MAX_FLOW_STEPS = 30;
export const MAX_EXITS = 5;
/** A message or an action later than this is dropped, so a flow resumed after a month does not greet last month's people. */
export const LATE_DAYS = 7;
/** How many times one person may go through one automation, after leaving and coming back. */
export const MAX_ROUNDS = 5;

/** One row of `automation_steps`. */
export type FlowStep = {
  id: string; kind: StepKind; position: number; delayMinutes: number; since: Date;
  parentId: string | null; path: StepPath | null;
  checkKind: CheckKind | null; groupId: string | null; fileId: string | null; messageId: string | null; note: string | null;
};
export type FlowExit = { kind: 'file' | 'group'; fileId: string | null; groupId: string | null };

/**
 * THE order. By time; at one time by position, with a condition just before the steps of its own paths. `x` is the step
 * and `p` its condition. `orderSteps` below is the same rule, and a test holds the two together.
 */
export const STEP_ORDER_SQL = `x.delay_minutes, coalesce(p.position, x.position), (x.parent_id IS NOT NULL), x.position`;

type Ordered = { id: string; delayMinutes: number; position: number; parentId: string | null };
export function orderSteps<S extends Ordered>(steps: readonly S[]): S[] {
  const at = new Map(steps.map((s) => [s.id, s.position]));
  const key = (s: S): number[] => [s.delayMinutes, s.parentId === null ? s.position : at.get(s.parentId) ?? s.position, s.parentId === null ? 0 : 1, s.position];
  return [...steps].sort((a, b) => { const x = key(a), y = key(b); for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i]! - y[i]!; return 0; });
}

// ---- circles ------------------------------------------------------------------------------------

export type LoopNode = { id: string; name: string; startsOnGroup: string | null; adds: readonly string[]; removes: readonly string[] };
/** For each smart group, what its rule reads: groups, and automations people went through. */
export type SmartReads = ReadonlyMap<string, readonly string[]>;

/** Every group whose members can move when this automation acts: the ones it changes, and smart groups built on them. */
function moves(n: LoopNode, smart: SmartReads): Set<string> {
  const out = new Set(n.adds);
  const changed = new Set([...n.adds, ...n.removes, n.id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [g, reads] of smart) if (!changed.has(g) && reads.some((r) => changed.has(r))) { changed.add(g); out.add(g); grew = true; }
  }
  return out;
}

/** The names on the way back to `self`, or `null` when its changes can never start it again. */
export function findLoop(self: LoopNode, others: readonly LoopNode[], smart: SmartReads): string[] | null {
  const queue: { node: LoopNode; path: string[] }[] = [{ node: self, path: [] }];
  const seen = new Set<string>();
  for (let head = queue.shift(); head; head = queue.shift()) {
    const reach = moves(head.node, smart);
    if (self.startsOnGroup !== null && reach.has(self.startsOnGroup)) return head.path;
    for (const o of others) {
      if (seen.has(o.id) || o.startsOnGroup === null || !reach.has(o.startsOnGroup)) continue;
      seen.add(o.id); queue.push({ node: o, path: [...head.path, o.name] });
    }
  }
  return null;
}
