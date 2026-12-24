/**
 * apps/api/src/domain/automations/flow.ts — the shape of a flow, with no database in it: what a step is, the one order
 * steps happen in, and whether turning a flow on could send people round in a circle (docs/design/26 section 4).
 */
export type TriggerKind = 'subscribed' | 'joined_group' | 'file_requested' | 'any_file_requested' | 'fixed_date' | 'yearly_date'
  | 'left_group' | 'field_set' | 'form_confirmed' | 'date_offset' | 'quiet';
export type StepKind = 'message' | 'check' | 'add_to_group' | 'remove_from_group' | 'move_to_group' | 'set_field' | 'clear_field' | 'notify_owner';
export type StepPath = 'yes' | 'no';
export type CheckKind = 'file' | 'group' | 'message';
/** `came_back`, `field_changed`, `date_changed`, `active_again`: what started it is no longer so. */
export type LeftReason = 'removed' | 'left_group' | 'file' | 'group' | 'came_back' | 'field_changed' | 'date_changed' | 'active_again';

export const STEP_KINDS: readonly StepKind[] = ['message', 'check', 'add_to_group', 'remove_from_group', 'move_to_group', 'set_field', 'clear_field', 'notify_owner'];
/** Messages per automation, and steps of every kind. */
export const MAX_STEPS = 10;
export const MAX_FLOW_STEPS = 30;
export const MAX_EXITS = 5;
/** Conditions one inside the other. A person's place is still one step, and the answers behind them are rows, so the depth is
 *  not a matter of correctness: two is what a person can still read, and what `STEP_ORDER_SQL` orders. */
export const MAX_DEPTH = 2;
/** A message or an action later than this is dropped, so a flow resumed after a month does not greet last month's people. */
export const LATE_DAYS = 7;
/** How many times one person may go through one automation, after leaving and coming back. */
export const MAX_ROUNDS = 5;

/** One row of `automation_steps`. */
export type FlowStep = {
  id: string; kind: StepKind; position: number; delayMinutes: number; since: Date;
  parentId: string | null; path: StepPath | null;
  checkKind: CheckKind | null; groupId: string | null; fileId: string | null; messageId: string | null; note: string | null;
  /** `move_to_group`: out of this one, into `groupId`. */
  fromGroupId: string | null;
  /** `set_field`, `clear_field`. The value is canonical (`people/values.ts`). */
  fieldId: string | null; fieldValue: string | null;
};
export type FlowExit = { kind: 'file' | 'group'; fileId: string | null; groupId: string | null };

/**
 * THE order. By time; at one time by position, with a condition just before the steps of its own paths. `x` is the step,
 * `p` the condition it stands in and `g` the condition that one stands in (`STEP_PARENTS_SQL`). `orderSteps` below is the same
 * rule, and a test holds the two together. A step is never before its condition: its time is not, and at one time the
 * condition's place is the beginning of its own.
 */
export const STEP_PARENTS_SQL = `LEFT JOIN automation_steps p ON p.id = x.parent_id LEFT JOIN automation_steps g ON g.id = p.parent_id`;
export const STEP_ORDER_SQL = `x.delay_minutes, coalesce(g.position, p.position, x.position), (x.parent_id IS NOT NULL), (CASE WHEN g.id IS NULL THEN x.position ELSE p.position END), (g.id IS NOT NULL), x.position`;

type Ordered = { id: string; delayMinutes: number; position: number; parentId: string | null };
/** The conditions a step stands in, outermost first. */
export function parentsOf<S extends { id: string; parentId: string | null }>(steps: readonly S[], step: S): S[] {
  const out: S[] = [];
  for (let at = steps.find((s) => s.id === step.parentId); at && !out.includes(at); at = steps.find((s) => s.id === at!.parentId)) out.unshift(at);
  return out;
}
/** Everything inside a condition, at any depth. */
export const insideOf = <S extends { id: string; parentId: string | null }>(steps: readonly S[], id: string): S[] =>
  steps.filter((s) => parentsOf(steps, s).some((p) => p.id === id));

export function orderSteps<S extends Ordered>(steps: readonly S[]): S[] {
  const keys = new Map(steps.map((s) => [s.id, [s.delayMinutes, ...parentsOf(steps, s).map((p) => p.position), s.position]]));
  return [...steps].sort((a, b) => {
    const x = keys.get(a.id)!, y = keys.get(b.id)!;
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return x.length - y.length;
  });
}

// ---- circles ------------------------------------------------------------------------------------

/** Something that can happen to a person and start a flow. For a field, `value` null = any value. */
export type Signal = { kind: 'in' | 'out'; group: string } | { kind: 'field'; field: string; value: string | null };
/** A change a flow makes. A field that is cleared starts nothing by itself, but a smart group may read it. */
export type Act = Signal | { kind: 'cleared'; field: string };
export type LoopNode = { id: string; name: string; starts: Signal | null; acts: readonly Act[] };
/** For each smart group, what its rule reads: groups, fields, and automations people went through. */
export type SmartReads = ReadonlyMap<string, readonly string[]>;

/** Everything that can happen when this automation acts: its own changes, and people moving in and out of smart groups built on them. */
function reachOf(n: LoopNode, smart: SmartReads): Act[] {
  const out = [...n.acts];
  const changed = new Set([n.id, ...n.acts.map((a) => ('group' in a ? a.group : a.field))]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [g, reads] of smart) {
      if (changed.has(g) || !reads.some((r) => changed.has(r))) continue;
      // A rule may ask for the opposite of what was done, so a change can bring people in and take people out.
      changed.add(g); out.push({ kind: 'in', group: g }, { kind: 'out', group: g }); grew = true;
    }
  }
  return out;
}
const sets = (act: Act, start: Signal): boolean => (act.kind === 'field' && start.kind === 'field'
  ? act.field === start.field && (start.value === null || act.value === null || act.value.toLowerCase() === start.value.toLowerCase())
  : act.kind === start.kind && 'group' in act && 'group' in start && act.group === start.group);

/** The names on the way back to `self`, or `null` when its changes can never start it again. */
export function findLoop(self: LoopNode, others: readonly LoopNode[], smart: SmartReads): string[] | null {
  const queue: { node: LoopNode; path: string[] }[] = [{ node: self, path: [] }];
  const seen = new Set<string>();
  for (let head = queue.shift(); head; head = queue.shift()) {
    const reach = reachOf(head.node, smart);
    if (self.starts !== null && reach.some((x) => sets(x, self.starts!))) return head.path;
    for (const o of others) {
      if (seen.has(o.id) || o.starts === null || !reach.some((x) => sets(x, o.starts!))) continue;
      seen.add(o.id); queue.push({ node: o, path: [...head.path, o.name] });
    }
  }
  return null;
}
