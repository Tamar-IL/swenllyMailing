/**
 * apps/web/test/flow.pure.test.ts — where a step goes when it is moved on the map. The answer is a request to the server, so it is
 * checked against the server's own order: after the move the step stands exactly where the plus was, and nothing else moved.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MAIN, canStand, duringWays, insideOf, isHere, moveBody, onLine, placeBody, slotOf, takesCheck, waitBefore, type Line, type MoveBody, type Slot } from '../src/lib/flow.ts';
import { orderSteps } from '../../api/src/domain/automations/flow.ts';

type S = Parameters<typeof waitBefore>[1];
const D = 1440;
const s = (id: string, position: number, days: number, parentId: string | null = null, path: 'yes' | 'no' | null = null): S =>
  ({ id, kind: id.startsWith('c') ? 'check' : 'message', position, delayMinutes: days * D, parentId, path });
/** What `updateStep` and `standAfter` do (apps/api/src/domain/automations/service.ts), on a list. */
function serve(steps: readonly S[], id: string, b: MoveBody): S[] {
  const was = steps.find((x) => x.id === id)!, by = b.delayMinutes - was.delayMinutes, along = b.shift === 'inside' ? insideOf(steps, id).map((x) => x.id) : [];
  let out = steps.map((x) => (x.id === id ? { ...x, delayMinutes: b.delayMinutes, parentId: b.parentId, path: b.path ?? null } : along.includes(x.id) ? { ...x, delayMinutes: x.delayMinutes + by } : x));
  if (b.afterId !== undefined) {
    const line = [...steps].sort((x, y) => x.position - y.position).map((x) => x.id).filter((x) => x !== id);
    line.splice(b.afterId === null ? 0 : line.indexOf(b.afterId) + 1, 0, id); out = out.map((x) => ({ ...x, position: line.indexOf(x.id) + 1 }));
  }
  return orderSteps(out);
}
// Made in another order than they happen, several at one time, two conditions deep.
const FLOW = orderSteps([s('m1', 7, 0), s('m2', 3, 0), s('c1', 5, 2), s('y1', 1, 2, 'c1', 'yes'), s('y2', 9, 4, 'c1', 'yes'), s('c2', 2, 2, 'c1', 'no'), s('z1', 8, 6, 'c2', 'yes'), s('z2', 4, 6, 'c2', 'yes'), s('m3', 6, 3), s('m4', 10, 3)]);
const linesOf = (steps: readonly S[]): Line[] => [MAIN, ...steps.filter((x) => x.kind === 'check').flatMap((x) => (['yes', 'no'] as const).map((path): Line => ({ parentId: x.id, path })))];
const slots = (steps: readonly S[]): Slot[] => linesOf(steps).flatMap((at) => [null, ...onLine(steps, at).map((x) => x.id)].map((afterId) => ({ ...at, afterId })));

describe('moving a step', () => {
  it('every step to every place that can hold it: it stands there, the rest keep their time and order, and undo is exact', () => {
    let tried = 0;
    for (const step of FLOW) for (const slot of slots(FLOW)) {
      if (!canStand(FLOW, step, slot) || isHere(FLOW, step, slot)) continue;
      tried += 1;
      const after = serve(FLOW, step.id, moveBody(FLOW, step, slot)), name = `${step.id} to ${slot.parentId}/${slot.path} after ${slot.afterId}`;
      const now = after.find((x) => x.id === step.id)!;
      assert.deepEqual(slotOf(after, now), slot, name);
      const inside = insideOf(FLOW, step.id).map((x) => x.id), others = (all: readonly S[]) => all.filter((x) => x.id !== step.id && !inside.includes(x.id)).map((x) => `${x.id}:${x.delayMinutes}`);
      assert.deepEqual(others(after), others(FLOW), name);
      assert.ok(after.every((x) => x.parentId === null || x.delayMinutes >= after.find((p) => p.id === x.parentId)!.delayMinutes), `${name}: never before its condition`);
      assert.deepEqual(serve(after, step.id, placeBody(FLOW, step)).map((x) => `${x.id}:${x.delayMinutes}:${x.parentId}`), FLOW.map((x) => `${x.id}:${x.delayMinutes}:${x.parentId}`), `${name}: undo`);
    }
    assert.ok(tried > 50, String(tried));
  });

  it('keeps its own wait, and never passes the step it was put before', () => {
    const steps = [s('a', 1, 0), s('b', 2, 5), s('c', 3, 6)].map((x) => ({ ...x, kind: 'message' as const }));
    assert.equal(moveBody(steps, steps[1]!, { ...MAIN, afterId: 'c' }).delayMinutes, 11 * D);
    assert.equal(moveBody(steps, steps[2]!, { ...MAIN, afterId: null }).delayMinutes, 0);
  });

  it('knows how deep conditions may stand, and which steps happen while a way is still going', () => {
    const at = (id: string, parentId: string | null, path: 'yes' | 'no' | null) => canStand(FLOW, FLOW.find((x) => x.id === id)!, { parentId, path });
    assert.deepEqual([at('c1', 'c1', 'yes'), at('c1', 'c2', 'yes'), at('c2', 'c1', 'yes'), at('c2', 'c2', 'no'), at('c1', null, null), at('m1', 'c2', 'no')], [false, false, true, false, true, true]);
    const more = [...FLOW, s('c3', 11, 9)], stands = (id: string) => canStand(more, more.find((x) => x.id === id)!, { parentId: 'c3', path: 'yes' });
    assert.deepEqual([stands('c1'), stands('c2'), stands('m1')], [false, true, true], 'with one inside it, it would be three deep');
    assert.deepEqual([takesCheck(FLOW, MAIN), takesCheck(FLOW, { parentId: 'c1', path: 'no' }), takesCheck(FLOW, { parentId: 'c2', path: 'no' })], [true, true, false]);
    assert.deepEqual(FLOW.filter((x) => duringWays(FLOW, x)).map((x) => x.id), ['m3']);
  });
});
