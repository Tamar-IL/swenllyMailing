/**
 * apps/api/src/domain/automations/trial.ts — "what would happen to this person?": the whole flow with dates, sending nothing.
 *
 * It walks the same ordered list and asks conditions with the same SQL as the sweep (`checkSql`), then adds what the flow
 * itself would have done by then: somebody it adds to a group is in that group for the conditions that follow. The owner can
 * set any answer by hand to see the other path. It only reads: there is no write in this file, and a test counts rows.
 */
import type { Tx } from '../../db/pool.ts';
import { restUntil } from '../../lib/restTimes.ts';
import { type LeftReason, type StepKind } from './flow.ts';
import { AutomationError, getAutomation, type AutomationView } from './service.ts';
import { readRules, wouldFit } from '../groups/rules.ts';
import { automationWritesSql } from '../broadcast/sendable.ts';
import { checkRef, checkSql, neverWent } from './sweep.ts';

export type TrialEntry = {
  stepId: string; kind: StepKind;
  /** When its time comes. */
  at: string;
  /** A message: when it can leave, after Shabbat and festivals. The same as `at` for everything else. */
  goesAt: string;
  /** `already`: they had this message. `not_now`: they cannot be written to at the moment. */
  result: 'happens' | 'yes' | 'no' | 'already' | 'not_now';
  /** The owner set this answer by hand. */
  chosen: boolean;
};
export type Trial = {
  person: { subscriberId: string; email: string; name: string | null } | null;
  startsAt: string; entries: TrialEntry[];
  /** Why it ends before the last step, if it does. */
  stoppedBy: LeftReason | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Facts = { active: boolean; sendable: boolean; answers: Map<string, boolean>; /** Of these, the ones about a smart group, worked out for the time of that condition. */ asked?: ReadonlySet<string>; had: Set<string>; groups: Set<string> };
/** Somebody who has done nothing yet: not in any group the flow asks about, and can be written to. */
const nobody: Facts = { active: true, sendable: true, answers: new Map(), had: new Set(), groups: new Set() };

/** The walk itself, with every fact given. Pure. */
export function walk(a: Pick<AutomationView, 'steps' | 'exits' | 'trigger'>, start: Date, facts: Facts, set: ReadonlyMap<string, boolean>, restPause: boolean): Pick<Trial, 'entries' | 'stoppedBy'> {
  const entries: TrialEntry[] = [];
  const groups = new Set(facts.groups);
  if (a.trigger.kind === 'joined_group') groups.add(a.trigger.groupId!);
  if (a.trigger.kind === 'left_group') groups.delete(a.trigger.groupId!);
  const changed = new Set<string>();
  const got = new Set<string>();
  const taken = new Map<string, 'yes' | 'no'>();
  if (!facts.active) return { entries, stoppedBy: 'removed' };
  for (const s of a.steps) {
    if (a.exits.some((x) => x.kind === 'group' && groups.has(x.groupId!))) return { entries, stoppedBy: 'group' };
    if (s.parentId !== null && taken.get(s.parentId) !== s.path) continue;
    const at = new Date(start.getTime() + s.delayMinutes * 60_000);
    const entry = { stepId: s.id, kind: s.kind, at: at.toISOString(), goesAt: at.toISOString(), chosen: false };
    if (s.kind === 'check') {
      const c = s.condition!;
      const fact = c.kind === 'group' ? (changed.has(c.groupId!) || (c.groupId === a.trigger.groupId && !facts.asked?.has(s.id)) ? groups.has(c.groupId!) : facts.answers.get(s.id) ?? groups.has(c.groupId!))
        : c.kind === 'message' ? got.has(c.messageId!) || (facts.answers.get(s.id) ?? false)
          : (a.trigger.kind === 'any_file_requested' && c.fileId === null) || (a.trigger.kind === 'file_requested' && (c.fileId === null || c.fileId === a.trigger.fileId)) || (facts.answers.get(s.id) ?? false);
      const yes = set.get(s.id) ?? fact;
      taken.set(s.id, yes ? 'yes' : 'no');
      entries.push({ ...entry, result: yes ? 'yes' : 'no', chosen: set.has(s.id) });
    } else if (s.kind === 'message') {
      const result = facts.had.has(s.id) ? 'already' : facts.sendable ? 'happens' : 'not_now';
      if (result !== 'not_now') got.add(s.id);
      entries.push({ ...entry, result, goesAt: ((result === 'happens' && restPause ? restUntil(at) : null) ?? at).toISOString() });
    } else {
      if (s.kind === 'move_to_group') { groups.delete(s.fromGroupId!); changed.add(s.fromGroupId!); }
      if (s.kind === 'add_to_group' || s.kind === 'move_to_group') { groups.add(s.groupId!); changed.add(s.groupId!); }
      if (s.kind === 'remove_from_group') { groups.delete(s.groupId!); changed.add(s.groupId!); }
      entries.push({ ...entry, result: 'happens' });
    }
  }
  return { entries, stoppedBy: null };
}

export async function runTrial(
  tx: Tx, input: { tenantId: string; id: string; subscriberId: string | null; startAt: string | null; yes: readonly string[]; no: readonly string[]; now: Date; restPause: boolean },
): Promise<Trial> {
  const { tenantId, now } = input;
  const a = await getAutomation(tx, tenantId, input.id);
  if (!a) throw new AutomationError(404, 'not_found');
  // Unless the owner chose a moment: the fixed date, or the day this person's own date gives, when it is still ahead.
  const own = input.startAt === null && a.trigger.kind === 'date_offset' && input.subscriberId !== null && UUID.test(input.subscriberId) ? (await tx.query<{ at: Date }>(
    `SELECT ((v.value_date + $4::int) + time '09:00') AT TIME ZONE 'Asia/Jerusalem' AS at FROM subscriber_field_values v
      WHERE v.tenant_id = $1 AND v.subscriber_id = $2 AND v.field_id = $3 AND v.value_date BETWEEN $5::timestamptz::date - 366 AND $5::timestamptz::date + 730`, [tenantId, input.subscriberId, a.trigger.fieldId, a.trigger.days, now])).rows[0]?.at : undefined;
  const dated = own ?? (a.trigger.at === null ? undefined : new Date(a.trigger.at));
  const wanted = input.startAt !== null ? new Date(input.startAt) : dated !== undefined && dated > now ? dated : now;
  if (Number.isNaN(wanted.getTime()) || Math.abs(wanted.getTime() - now.getTime()) > 2 * 366 * 86_400_000) throw new AutomationError(400, 'automation_date_invalid');
  const set = new Map<string, boolean>([...input.yes.map((x): [string, boolean] => [x, true]), ...input.no.map((x): [string, boolean] => [x, false])]);
  if (input.subscriberId === null) return { person: null, startsAt: wanted.toISOString(), ...walk(a, wanted, nobody, set, input.restPause) };

  const s = UUID.test(input.subscriberId) ? (await tx.query<{ id: string; email: string; name: string | null; active: boolean; sendable: boolean }>(
    `SELECT s.id, s.email::text AS email, s.display_name AS name, s.status = 'ACTIVE' AS active, (${automationWritesSql('$3', '$4')}) AS sendable
       FROM subscribers s WHERE s.tenant_id = $1 AND s.id = $2 AND NOT s.is_test`, [tenantId, input.subscriberId, now, a.id])).rows[0] : undefined;
  if (!s) throw new AutomationError(404, 'subscriber_not_found');
  const answers = new Map<string, boolean>();
  for (const step of a.steps) {
    if (step.condition === null) continue;
    const c = { checkKind: step.condition.kind, groupId: step.condition.groupId, fileId: step.condition.fileId, messageId: step.condition.messageId };
    answers.set(step.id, (await tx.query<{ yes: boolean }>(`SELECT ${checkSql(c, '$3')} AS yes FROM subscribers s WHERE s.tenant_id = $1 AND s.id = $2`, [tenantId, s.id, checkRef(c)])).rows[0]!.yes);
  }
  // A go of its own: what they got last time does not count, and neither does a condition on a message of this same flow.
  const anew = a.trigger.kind === 'yearly_date' || a.trigger.kind === 'date_offset' || a.repeatMonths !== null;
  if (anew) for (const x of a.steps) if (a.steps.some((m) => m.id === x.condition?.messageId)) answers.set(x.id, false);
  const had = anew ? [] : (await tx.query<{ id: string }>(
    `SELECT br.broadcast_id AS id FROM broadcast_recipients br WHERE br.tenant_id = $1 AND br.subscriber_id = $2 AND br.broadcast_id = ANY($3::uuid[]) AND NOT ${neverWent('br')}`, [tenantId, s.id, a.steps.filter((x) => x.kind === 'message').map((x) => x.id)])).rows.map((x) => x.id);
  const groups = (await tx.query<{ id: string }>(`SELECT group_id AS id FROM group_members WHERE tenant_id = $1 AND subscriber_id = $2`, [tenantId, s.id])).rows.map((x) => x.id);
  const asked = new Set<string>();
  const go = () => walk(a, wanted, { active: s.active, sendable: s.sendable, answers, asked, had: new Set(had), groups: new Set(groups) }, set, input.restPause);
  // A smart group is asked again at the time of each condition: days have passed, and our own messages reached them. In order, because an answer
  // decides which messages come before the next condition.
  const smart = await readRules(tx, tenantId, a.steps.flatMap((x) => (x.condition?.kind === 'group' ? [x.condition.groupId!] : [])));
  for (const step of a.steps) {
    const g = step.condition?.kind === 'group' ? step.condition.groupId! : null;
    if (g === null || !smart.has(g)) continue;
    const { entries } = go(), at = entries.findIndex((e) => e.stepId === step.id);
    if (at < 0) continue;
    // The trial says "suppose they came in". Whoever does not fit the rule today cannot be asked how long they will.
    if (g === a.trigger.groupId && !await wouldFit(tx, tenantId, g, s.id, now, [])) continue;
    const sent = entries.slice(0, at).filter((e) => e.kind === 'message' && e.result === 'happens').map((e) => new Date(e.goesAt));
    answers.set(step.id, await wouldFit(tx, tenantId, g, s.id, new Date(entries[at]!.at), sent)); asked.add(step.id);
  }
  return {
    person: { subscriberId: s.id, email: s.email, name: s.name }, startsAt: wanted.toISOString(),
    ...go(),
  };
}
