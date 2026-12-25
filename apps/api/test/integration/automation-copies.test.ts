/**
 * An account that may not send yet (docs/design/26 section 4.7): the owner is told the real reason, before turning on too, and
 * what piled up does not reach anybody all at once. Copies of a step and of a whole automation. And what the drawing marks as gone.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { insertPlan, setAccount } from '../helpers/billing.ts';
import { signInEditor, api } from '../helpers/dashboard.ts';
import { approveTrialSends } from '../../src/domain/billing/renewal.ts';
import { sweepAutomations, type AutomationView } from '../../src/domain/automations/service.ts';
import { D, DAY, HOUR, MIN, add, call, error, got, inWorld, join, make, message, newGroup, ok, pass, person, read, sql, start, step, tick, turnOn, type World } from '../helpers/automations.ts';

const billed = async (w: World): Promise<void> => {
  await sweepAutomations(w.t.db, w.t.app.queue, w.clock.now(), { billingEnabled: true, onError: (_id, e) => { throw e; } });
  await w.t.app.worker.drain();
};
type Seen = { automation: AutomationView; sendingStopped: string | null };
const see = (w: World, id: string) => ok<Seen>(w, 'GET', `/api/automations/${id}`);
type Made = { automation: AutomationView; stepId: string; droppedFiles: number };

describe('waiting for our approval', () => {
  it('says approval and not quota, tells the operator once it is on, and after a long wait nobody gets a heap', async () => {
    await inWorld('copywait', async (w) => {
      await setAccount(w.t, w.shop.id, { state: 'trialing', sendsApprovedAt: null });
      const a = await make(w, { kind: 'subscribed' });
      for (const [i, d] of [0, 2, 4, 6, 8, 12].entries()) await add(w, a, message(`${i}`, d * D));
      assert.equal((await see(w, a.id)).sendingStopped, 'approval', 'before it is turned on');
      await start(w, a.id); const dana = await person(w, 'dana'); assert.ok(dana);
      const jobs = await w.t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM jobs WHERE kind = 'send_operator_alert' AND payload->>'class' = 'account.awaiting_trial_approval'`)).rows[0]!.n);
      assert.equal(jobs, '1');
      for (let day = 0; day < 9; day++) { await pass(w, DAY); await billed(w); }
      assert.deepEqual(got(w, 'dana'), []); assert.equal((await see(w, a.id)).sendingStopped, 'approval');
      await approveTrialSends(w.t.db, w.shop.id, 'ops', w.clock.now()); await w.t.app.worker.drain();
      assert.equal((await see(w, a.id)).sendingStopped, null);
      // Days 0 and 2 are past the late rule; 4, 6 and 8 are not, and all three were due today.
      for (let i = 0; i < 5; i++) { await w.clock.advance(MIN); await billed(w); }
      assert.deepEqual(got(w, 'dana'), ['2'], 'one, not three together');
      await pass(w, 11 * HOUR); await billed(w); assert.deepEqual(got(w, 'dana'), ['2']);
      await pass(w, HOUR); await billed(w); assert.deepEqual(got(w, 'dana'), ['2', '3']);
      await pass(w, 12 * HOUR + MIN); await billed(w); assert.deepEqual(got(w, 'dana'), ['2', '3', '4']);
      await pass(w, 2 * DAY + HOUR); await billed(w); assert.deepEqual(got(w, 'dana'), ['2', '3', '4', '5'], 'the last one at its own time');
    }, undefined, { BILLING_ENABLED: 'true' });
  });
  it('the other reasons, each by its name; nothing is said where billing is off', async () => {
    await inWorld('copywhy', async (w) => {
      const a = await make(w, { kind: 'subscribed' });
      for (const [account, says] of [[{ state: 'active' as const, sendsApprovedAt: null }, null], [{ state: 'suspended' as const, suspendedAt: w.clock.now() }, 'inactive'], [{ state: 'trialing' as const, suspendedAt: null, sendsApprovedAt: w.clock.now() }, null]] as const) {
        await setAccount(w.t, w.shop.id, account); assert.equal((await see(w, a.id)).sendingStopped, says);
      }
      for (const [plan, says] of [[{ maxActiveSubscribers: 100, periodBroadcastSends: 1 }, 'quota'], [{ maxActiveSubscribers: 1, periodBroadcastSends: 100 }, 'people']] as const) {
        const planId = (await insertPlan(w.t, plan)).id; await setAccount(w.t, w.shop.id, { planId, currentPeriodStart: new Date(w.clock.now().getTime() - DAY), currentPeriodEnd: new Date(w.clock.now().getTime() + 20 * DAY) });
        for (const n of ['a', 'b', 'c']) await person(w, `${says}-${n}`);
        if (says === 'quota') { await add(w, a, message('0', 0)); await start(w, a.id); await person(w, 'new'); await billed(w); await billed(w); }
        assert.equal((await see(w, a.id)).sendingStopped, says);
      }
    }, undefined, { BILLING_ENABLED: 'true' });
    await inWorld('copyoff', async (w) => { await setAccount(w.t, w.shop.id, { state: 'trialing', sendsApprovedAt: null }); assert.equal((await see(w, (await make(w, { kind: 'subscribed' })).id)).sendingStopped, null); });
  });
  it('an ordinary flow, also one of a few hours, is not held up', async () => {
    await inWorld('copyplain', async (w) => {
      const a = await make(w, { kind: 'subscribed' }); await add(w, a, message('0', 0)); await add(w, a, message('1', 60)); await add(w, a, message('2', 60)); await add(w, a, message('3', D));
      await start(w, a.id); await person(w, 'dana'); await tick(w); assert.deepEqual(got(w, 'dana'), ['0']);
      await pass(w, HOUR); await tick(w); await tick(w); assert.deepEqual(got(w, 'dana').sort(), ['0', '1', '2']);
      await pass(w, 23 * HOUR); await tick(w); assert.equal(got(w, 'dana').length, 4);
    });
  });
});

describe('a copy of a step', () => {
  it('stands right after it at the same time, with its own message; a condition comes with what is inside it', async () => {
    await inWorld('copystep', async (w) => {
      const g = await newGroup(w, 'לקוחות'), a = await make(w, { kind: 'subscribed' });
      const m = await add(w, a, message('אחד', D)); const c = await add(w, a, { kind: 'check', delayMinutes: 2 * D, condition: { kind: 'message', messageId: m } });
      const y = await add(w, a, message('כן', 3 * D, { parentId: c, path: 'yes' })); const own = await add(w, a, { kind: 'check', delayMinutes: 3 * D, parentId: c, path: 'no', condition: { kind: 'message', messageId: y } });
      await add(w, a, { kind: 'add_to_group', groupId: g, delayMinutes: 4 * D, parentId: own, path: 'yes' });
      const one = await ok<Made>(w, 'POST', `/api/automations/${a.id}/steps/${m}/duplicate`);
      assert.deepEqual(one.automation.steps.slice(0, 2).map((s) => [s.id, s.delayMinutes, s.subject!.replace(/^\[[^\]]*\] /, '')]), [[m, D, 'סדרה-אחד'], [one.stepId, D, 'סדרה-אחד']]);
      const two = await ok<Made>(w, 'POST', `/api/automations/${a.id}/steps/${c}/duplicate`), steps = two.automation.steps, copy = step(two.automation, two.stepId);
      const inside = (id: string) => steps.filter((s) => s.parentId === id);
      assert.deepEqual([copy.condition?.messageId, copy.parentId], [m, null], 'what stands outside it is asked about as it is');
      assert.deepEqual(inside(copy.id).map((s) => [s.kind, s.path, s.delayMinutes]), [['message', 'yes', 3 * D], ['check', 'no', 3 * D]]);
      const [msg, chk] = inside(copy.id); assert.equal(chk!.condition?.messageId, msg!.id, 'and what is inside it, about the copy'); assert.notEqual(msg!.id, y);
      assert.deepEqual(inside(chk!.id).map((s) => [s.kind, s.groupId]), [['add_to_group', g]]);
      await ok(w, 'PATCH', `/api/automations/${a.id}/steps/${msg!.id}`, { subject: 'סדרה-אחר' }); assert.equal(/סדרה-כן$/.test(step(await read(w, a.id), y).subject!), true);
      assert.equal((await call(w, 'POST', `/api/automations/${a.id}/steps/${g}/duplicate`)).status, 404);
      await start(w, a.id); assert.equal(await error(w, 'POST', `/api/automations/${a.id}/steps/${m}/duplicate`), 'automation_active');
    });
  });
  it('the limits hold for all that would come along', async () => {
    await inWorld('copylimit', async (w) => {
      const a = await make(w, { kind: 'subscribed' }), c = await add(w, a, { kind: 'check', delayMinutes: 0, condition: { kind: 'file' } });
      for (let i = 0; i < 6; i++) await add(w, a, message(`${i}`, i, { parentId: c, path: 'yes' }));
      assert.equal(await error(w, 'POST', `/api/automations/${a.id}/steps/${c}/duplicate`), 'automation_steps_limit');
      assert.equal((await read(w, a.id)).steps.length, 7, 'and nothing was half copied');
    });
  });
});

describe('a copy of an automation', () => {
  it('is off and empty, whatever the original is doing, and asks about its own messages; an editor may make it', async () => {
    await inWorld('copyall', async (w) => {
      const g = await newGroup(w, 'לקוחות'), out = await newGroup(w, 'יצאו'), dana = await person(w, 'dana');
      const a = await make(w, { kind: 'joined_group', groupId: g }, 'ברוכים'); const m = await add(w, a, message('אחד', 0));
      const c = await add(w, a, { kind: 'check', delayMinutes: D, condition: { kind: 'message', messageId: m } }); await add(w, a, { kind: 'notify_owner', note: 'להתקשר', delayMinutes: 2 * D, parentId: c, path: 'no' });
      await ok(w, 'PATCH', `/api/automations/${a.id}`, { exits: [{ kind: 'group', groupId: out }], repeatMonths: 6 });
      await start(w, a.id); await join(w, g, dana); await w.clock.advance(MIN); await tick(w); await tick(w); assert.deepEqual(got(w, 'dana'), ['אחד']);
      const before = await read(w, a.id);
      const b = (await ok<Made>(w, 'POST', `/api/automations/${a.id}/duplicate`)).automation;
      assert.deepEqual([b.name, b.status, b.activatedAt, b.people, b.repeatMonths, b.trigger.groupId, b.exits.map((x) => x.groupId)], ['ברוכים (2)', 'draft', null, { active: 0, finished: 0, left: 0 }, 6, g, [out]]);
      assert.deepEqual(b.steps.map((s) => [s.kind, s.delayMinutes, s.sent, s.note]), [['message', 0, 0, null], ['check', D, 0, null], ['notify_owner', 2 * D, 0, 'להתקשר']]);
      assert.equal(b.steps[1]!.condition?.messageId, b.steps[0]!.id); assert.equal(b.steps[2]!.parentId, b.steps[1]!.id);
      assert.ok(b.steps.every((s) => !before.steps.some((x) => x.id === s.id)));
      assert.deepEqual(await read(w, a.id), before, 'the original as it was');
      await pass(w, DAY); await tick(w); assert.deepEqual(got(w, 'dana'), ['אחד']);
      const editor = await signInEditor(w.t, w.shop);
      const c3 = await api<Made>(w.t, editor, 'POST', `/api/automations/${b.id}/duplicate`); assert.deepEqual([c3.status, c3.body.automation.name], [200, 'ברוכים (3)']);
      assert.equal((await api(w.t, editor, 'POST', `/api/automations/${b.id}/activate`, { reviewDigest: b.reviewDigest })).status, 403);
      assert.equal((await turnOn(w, b.id)).ok, true, 'and the owner can turn the copy on');
    });
  });
  it('no more than twenty automations', async () => {
    await inWorld('copymany', async (w) => {
      const a = await make(w, { kind: 'subscribed' }, 'ס'.repeat(60));
      for (let i = 0; i < 19; i++) { const b = (await ok<Made>(w, 'POST', `/api/automations/${a.id}/duplicate`)).automation; assert.ok(b.name.length <= 60 && b.name.endsWith(`(${i + 2})`), b.name); }
      assert.equal(await error(w, 'POST', `/api/automations/${a.id}/duplicate`), 'automation_limit');
    });
  });
});

describe('what no longer exists is marked where it stands', () => {
  it('an archived group in a condition, an action, a way out and the start; a smart one only where people are put in it', async () => {
    await inWorld('copygone', async (w) => {
      const g = await newGroup(w, 'בארכיון'), h = await newGroup(w, 'גם'), smart = await newGroup(w, 'חכמה'); const a = await make(w, { kind: 'joined_group', groupId: g });
      const c = await add(w, a, { kind: 'check', delayMinutes: 0, condition: { kind: 'group', groupId: g } }), put = await add(w, a, { kind: 'add_to_group', groupId: smart, delayMinutes: 0 }), ask = await add(w, a, { kind: 'check', delayMinutes: 0, condition: { kind: 'group', groupId: smart } });
      await ok(w, 'PATCH', `/api/automations/${a.id}`, { exits: [{ kind: 'group', groupId: h }] });
      let v = await read(w, a.id); assert.deepEqual([v.trigger.broken, v.exits[0]!.broken, v.steps.map((s) => s.broken)], [false, false, [null, null, null]]);
      await sql(w, `UPDATE groups SET archived_at = $2 WHERE id = ANY($1::uuid[])`, [[g, h], w.clock.now()]);
      await sql(w, `UPDATE groups SET rule = '{"version":1,"match":"all","blocks":[{"match":"all","conditions":[{"kind":"joined","op":"before","days":3}]}]}' WHERE id = $1`, [smart]);
      v = await read(w, a.id);
      assert.deepEqual([v.trigger.broken, v.exits[0]!.broken, step(v, c).broken, step(v, put).broken, step(v, ask).broken], [true, true, 'group', 'group', null]);
      assert.equal((await turnOn(w, a.id)).ok, false);
    });
  });
});
