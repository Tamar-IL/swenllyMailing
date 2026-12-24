/** The pure rules of a flow: THE order of steps, circles between automations, and the walk behind the trial (docs/design/26 section 4). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findLoop, orderSteps, type FlowStep, type LoopNode } from '../../src/domain/automations/flow.ts';
import { walk } from '../../src/domain/automations/trial.ts';
import type { AutomationStep, AutomationView } from '../../src/domain/automations/service.ts';

const step = (id: string, delayMinutes: number, position: number, parentId: string | null = null): FlowStep => ({ id, kind: parentId || !id.startsWith('c') ? 'message' : 'check', position, delayMinutes, since: new Date(0), parentId, path: parentId ? 'yes' : null, checkKind: null, groupId: null, fileId: null, messageId: null, note: null });
describe('the order of steps', () => {
  it('time first; at the same time a condition is followed at once by its own steps', () => {
    const steps = [step('late', 10, 1), step('a', 5, 2), step('c', 5, 3), step('b', 5, 4), step('in', 5, 5, 'c'), step('in-late', 10, 6, 'c')];
    assert.deepEqual(orderSteps(steps).map((s) => s.id), ['a', 'c', 'in', 'b', 'late', 'in-late']);
    assert.deepEqual(orderSteps([...steps].reverse()).map((s) => s.id), ['a', 'c', 'in', 'b', 'late', 'in-late']);
  });
});

const node = (id: string, startsOnGroup: string | null, adds: string[] = [], removes: string[] = []): LoopNode => ({ id, name: id, startsOnGroup, adds, removes });
describe('circles', () => {
  const none = new Map<string, readonly string[]>();
  it('finds a direct one, a long one and one through a smart group, and leaves a straight chain alone', () => {
    assert.deepEqual(findLoop(node('a', 'x', ['x']), [], none), []);
    assert.deepEqual(findLoop(node('a', 'x', ['y']), [node('b', 'y', ['z']), node('c', 'z', ['x'])], none), ['b', 'c']);
    assert.equal(findLoop(node('a', 'x', ['y']), [node('b', 'y', ['z']), node('c', 'z', [])], none), null);
    assert.deepEqual(findLoop(node('a', 'smart', ['x']), [], new Map([['smart', ['x']]])), [], 'joining x may put them in the smart group');
    assert.equal(findLoop(node('a', null, ['x']), [node('b', 'x', ['y'])], none), null, 'one that starts on joining the list cannot be started again by a group');
    assert.equal(findLoop(node('a', 'x', ['y']), [node('b', 'y', ['q']), node('c', 'q', ['y'])], none), null, 'a circle it is not part of is not its fault, and the search ends');
  });
});

describe('the walk of the trial', () => {
  const s = (o: Partial<AutomationStep> & { id: string; kind: AutomationStep['kind'] }): AutomationStep => ({ position: 1, delayMinutes: 0, parentId: null, path: null, number: null, broadcastId: null, subject: null, designed: false, lintStatus: null, heldUntil: null, condition: null, groupId: null, groupName: null, note: null, sent: 0, waiting: 0, upcoming: 0, skipped: 0, left: {}, answers: null, ...o });
  const flow = (steps: AutomationStep[], exits: AutomationView['exits'] = []): Pick<AutomationView, 'steps' | 'exits' | 'trigger'> => ({ steps, exits, trigger: { kind: 'joined_group', groupId: 'start', groupName: null, fileId: null, fileName: null, at: null, fieldId: null, fieldName: null, people: null, byDate: false, maxRepeatMonths: 24 } });
  const facts = { active: true, sendable: true, answers: new Map<string, boolean>(), had: new Set<string>(), groups: new Set<string>() };
  const ask = (id: string, groupId: string) => s({ id, kind: 'check', condition: { kind: 'group', groupId, groupName: null, fileId: null, fileName: null, messageId: null, messageSubject: null } });
  const at = new Date('2026-11-10T09:00:00Z');
  it('what the flow does to a group is what its next condition sees', () => {
    const r = walk(flow([ask('c0', 'g'), s({ id: 'add', kind: 'add_to_group', groupId: 'g' }), ask('c1', 'g'), s({ id: 'rm', kind: 'remove_from_group', groupId: 'g' }), ask('c2', 'g'), ask('c3', 'start')]), at, facts, new Map(), true);
    assert.deepEqual(r.entries.filter((e) => e.kind === 'check').map((e) => e.result), ['no', 'yes', 'no', 'yes']);
  });
  it('adding someone to an exit group ends their series; so does being off the list', () => {
    const exits = [{ kind: 'group' as const, groupId: 'g', fileId: null, groupName: null, fileName: null }];
    const r = walk(flow([s({ id: 'add', kind: 'add_to_group', groupId: 'g' }), s({ id: 'm', kind: 'message' })], exits), at, facts, new Map(), true);
    assert.deepEqual([r.stoppedBy, r.entries.length], ['group', 1]);
    assert.deepEqual(walk(flow([s({ id: 'm', kind: 'message' })]), at, { ...facts, active: false }, new Map(), true), { entries: [], stoppedBy: 'removed' });
  });
  it('a message they had, and one that cannot be sent now, say so', () => {
    const f = flow([s({ id: 'm', kind: 'message' })]);
    assert.equal(walk(f, at, { ...facts, had: new Set(['m']) }, new Map(), true).entries[0]!.result, 'already');
    assert.equal(walk(f, at, { ...facts, sendable: false }, new Map(), true).entries[0]!.result, 'not_now');
  });
});
