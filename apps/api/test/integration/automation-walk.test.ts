/**
 * The trial shows the owner what will happen, and the sweep makes it happen (docs/design/26 section 4.4). Two implementations of one
 * flow: here they are compared on flows made up at random, with steps moved and deleted while the automation is off and people
 * standing in the middle of it. What a person already passed is passed, an answer already given stays given, and the rest of
 * their way must be the one the trial walks.
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { sweepAutomations, type AutomationView } from '../../src/domain/automations/service.ts';
import { walk } from '../../src/domain/automations/trial.ts';
import type { Queue } from '../../src/jobs/queue.ts';
import { HOUR, MIN, add, call, inWorld, join, make, newGroup, ok, pass, person, read, sql, turnOn, type World } from '../helpers/automations.ts';

/** A business may have twenty automations, so a new one is opened every so many rounds. */
const ROUNDS = Number(process.env['WALK_ROUNDS'] ?? 45), IN_ONE = 15, PEOPLE = 6;
/** The same numbers every time: a failure can be run again by its round. */
const dice = (seed: number) => {
  let n = seed * 7919 + 1;
  const next = (): number => { n = (n + 0x6d2b79f5) | 0; let x = Math.imul(n ^ (n >>> 15), 1 | n); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296; };
  return { below: (max: number): number => Math.floor(next() * max), pick: <T,>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!, often: (p: number): boolean => next() < p };
};
type Passed = { steps: Map<string, string>; status: string; startedAt: Date };

it('the rest of everybody\'s way is the one the trial walks, whatever was moved or deleted in between', async (t) => {
  let compared = 0, midway = 0, moved = 0, deleted = 0, refused = 0;
  for (let from = 0; from < ROUNDS; from += IN_ONE) await inWorld('walk', async (w: World) => {
    const people: string[] = []; for (let i = 0; i < PEOPLE; i++) people.push(await person(w, `p${i}`));
    const groups: string[] = []; for (let i = 0; i < 4; i++) groups.push(await newGroup(w, `קבוצה ${i}`));
    const queue = { enqueue: async () => undefined } as unknown as Queue;
    /** And what it queued is sent: nobody's way is over while mail of theirs is still on it. */
    const sweep = async (): Promise<void> => {
      await sweepAutomations(w.t.db, queue, w.clock.now(), { billingEnabled: false, restPause: false, onError: (_id, e) => { throw e; } });
      await sql(w, `UPDATE broadcast_recipients SET status = 'sent', sent_at = $1 WHERE status = 'queued'`, [w.clock.now()]);
    };
    const hours = async (n: number): Promise<void> => { for (let i = 0; i < n; i += 6) { await w.clock.advance(Math.min(6, n - i) * HOUR); await sweep(); } };
    const wayOf = async (a: string, who: string): Promise<Passed> => {
      const run = (await sql<{ id: string; status: string; started_at: Date }>(w, `SELECT id, status::text AS status, started_at FROM automation_runs WHERE automation_id = $1 AND subscriber_id = $2`, [a, who])).rows;
      assert.equal(run.length, 1);
      const steps = (await sql<{ step_id: string; outcome: string }>(w, `SELECT step_id, outcome FROM automation_run_steps WHERE run_id = $1`, [run[0]!.id])).rows;
      return { steps: new Map(steps.map((x) => [x.step_id, x.outcome])), status: run[0]!.status, startedAt: run[0]!.started_at };
    };
    const had = async (a: AutomationView, who: string): Promise<Set<string>> => new Set((await sql<{ id: string }>(w, `SELECT broadcast_id AS id FROM broadcast_recipients WHERE subscriber_id = $1 AND broadcast_id = ANY($2::uuid[])`, [who, a.steps.map((s) => s.id)])).rows.map((x) => x.id));

    for (let round = from; round < Math.min(ROUNDS, from + IN_ONE); round++) {
      const d = dice(round); await pass(w, HOUR);
      await sql(w, `DELETE FROM group_members WHERE group_id = ANY($1::uuid[])`, [groups]);
      const enter = await newGroup(w, `כניסה ${round}`); const a = await make(w, { kind: 'joined_group', groupId: enter }, `זרימה ${round}`);
      const flow = async (): Promise<AutomationView> => read(w, a.id);
      const place = (v: AutomationView, self: string | null): { parentId: string | null; path?: string } => {
        const checks = v.steps.filter((s) => s.kind === 'check' && s.id !== self); if (checks.length === 0 || d.often(0.3)) return { parentId: null };
        return { parentId: d.pick(checks).id, path: d.pick(['yes', 'no']) };
      };
      for (let i = 0, n = 5 + d.below(6); i < n; i++) {
        const v = await flow(), at = place(v, null), parent = v.steps.find((s) => s.id === at.parentId);
        const delayMinutes = Math.min(108, (parent?.delayMinutes ?? 0) / 60 + d.below(5) * 12) * 60;
        const mails = v.steps.filter((s) => s.kind === 'message');
        const body = i === 0 || d.often(0.4) ? { kind: 'check', condition: mails.length > 0 && d.often(0.3) ? { kind: 'message', messageId: d.pick(mails).id } : { kind: 'group', groupId: d.pick(groups) } }
          : d.often(0.75) ? { kind: 'message', subject: `${i}`, bodyText: `שלום ${i}` } : { kind: 'add_to_group', groupId: d.pick(groups) };
        const r = await call(w, 'POST', `/api/automations/${a.id}/steps`, { ...body, delayMinutes, ...at }); if (r.status >= 400) refused += 1;
      }
      await add(w, a, { kind: 'message', subject: 'סוף', bodyText: 'סוף', delayMinutes: 110 * 60 });
      const on = async (): Promise<void> => { const r = await turnOn(w, a.id); assert.equal(r.ok, true, JSON.stringify(r)); await w.clock.advance(MIN); };
      await on();
      for (const who of people) { for (const g of groups) if (d.often(0.4)) await join(w, g, who); await join(w, enter, who); await w.clock.advance(d.below(12) * HOUR); }
      await sweep();
      if (d.often(0.8)) {
        await hours(6 * (1 + d.below(12))); await pass(w, MIN); await ok(w, 'POST', `/api/automations/${a.id}/pause`);
        for (let i = 0, n = 1 + d.below(4); i < n; i++) {
          const v = await flow(), s = d.pick(v.steps), url = `/api/automations/${a.id}/steps/${s.id}`;
          const r = d.often(0.2) ? await call(w, 'DELETE', url, { inside: true }) : await call(w, 'PATCH', url, { ...place(v, s.id), ...(d.often(0.3) ? { delayMinutes: d.below(9) * 720 } : {}) });
          if (r.status >= 400) refused += 1; else if ((await flow()).steps.length < v.steps.length) deleted += 1; else moved += 1;
        }
        await on();
      }
      // What the trial says from here, given what each of them has behind them.
      const v = await flow(); const expected = new Map<string, { before: Passed; after: Map<string, string> }>();
      for (const who of people) {
        const before = await wayOf(a.id, who), mails = await had(v, who); if (before.steps.size > 0 && before.status === 'active') midway += 1;
        const inside = new Set((await sql<{ id: string }>(w, `SELECT group_id AS id FROM group_members WHERE subscriber_id = $1`, [who])).rows.map((x) => x.id));
        const given = new Map(v.steps.flatMap((s): [string, boolean][] => (s.kind === 'check' && before.steps.has(s.id) ? [[s.id, before.steps.get(s.id) === 'yes']] : [])));
        const answers = new Map(v.steps.flatMap((s): [string, boolean][] => (s.condition?.kind === 'message' ? [[s.id, mails.has(s.condition.messageId!)]] : [])));
        const way = walk(v, before.startedAt, { active: true, sendable: true, answers, had: mails, groups: inside }, given, false);
        assert.equal(way.stoppedBy, null);
        const rest = before.status !== 'active' ? [] : way.entries.filter((e) => !before.steps.has(e.stepId));
        expected.set(who, { before, after: new Map(rest.map((e) => [e.stepId, e.result === 'happens' ? 'done' : e.result])) });
      }
      await hours(180); await sweep();
      for (const [i, who] of people.entries()) {
        const { before, after } = expected.get(who)!, now = await wayOf(a.id, who);
        const fresh = new Map([...now.steps].filter(([id]) => !before.steps.has(id)));
        const said = (m: Map<string, string>): string[] => v.steps.flatMap((s, n) => (m.has(s.id) ? [`${n}:${s.kind}:${m.get(s.id)}`] : []));
        assert.deepEqual(said(fresh), said(after), `round ${round}, person ${i}; flow: ${JSON.stringify(v.steps.map((s, n) => [n, s.kind, s.delayMinutes / 60, v.steps.findIndex((x) => x.id === s.parentId), s.path]))}; behind them: ${said(before.steps).join(' ')}`);
        assert.equal(now.status, 'finished');
        compared += 1;
      }
      await pass(w, MIN); await ok(w, 'POST', `/api/automations/${a.id}/pause`);
    }
  });
  t.diagnostic(`${compared} ways compared, ${midway} of them from the middle; ${moved} steps moved, ${deleted} deletions, ${refused} edits the owner is refused`);
  assert.ok(ROUNDS < 45 || (midway > 60 && moved > 25 && deleted > 3), 'the flows are too tame to prove anything');
});
