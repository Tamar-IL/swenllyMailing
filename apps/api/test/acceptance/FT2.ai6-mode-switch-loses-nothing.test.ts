/**
 * FT-2 Phase 6 (QA 88) — AI-6: "Manual and AI switching mid-setup loses nothing (e2e test)".
 *
 * Before this file, AI-6 was proven only by the route test of `PATCH /api/setup/mode` and by DOM tests over a scripted backend. Neither
 * shows that real setup WORK survives a switch. Here, with real routes, a real database and the scripted model:
 *   1. In assistant mode the owner pastes a list (diverted to a staged import), and the assistant prepares a group, a template and a draft.
 *   2. The owner switches to MANUAL. Every record is still there, the checklist says the same, the conversation is unchanged, and the
 *      owner finishes the work with the MANUAL routes (saves the group and the template, maps and readies the import).
 *   3. The owner switches back to ASSISTANT. The conversation is the same bytes, the checklist shows the manual work as done, and the
 *      assistant's own read tools see what the owner saved by hand (one source of truth, not two).
 *   4. Switching again and again, in either direction, changes nothing but the mode fields.
 * Negative control: the checklist comparison is shown to fail when one record is deleted.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { getBatch, mapEmailColumn, readyBody } from '../helpers/imports.ts';
import type { BatchView } from '../helpers/imports.ts';
import { manualClock } from '../../src/lib/clock.ts';
import type { FakeLlm, FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';

type Setup = { steps: { step: string; status: string; count: number; latestName: string | null; openBatchId: string | null }[]; completedCount: number; nextStep: string | null; mode: string; lastMode: string | null };
type TurnView = { status: string; events: { kind: string; effect: string | null; cardKind: string | null; refId: string | null }[] };
type Convo = { messages: Record<string, unknown>[]; runningTurnId: string | null };

describe('AI-6: switching between the assistant and manual setup loses nothing', () => {
  let t: TestApp; let shop: TestTenant; let s: Session; let fake: FakeLlm; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let groupId = ''; let templateId = ''; let draftId = ''; let batchId = '';

  const setup = async (): Promise<Setup> => (await api<{ setup: Setup }>(t, s, 'GET', '/api/setup')).body.setup;
  /** The checklist without the mode fields: what "nothing lost" compares. */
  const checklist = (x: Setup) => JSON.stringify({ steps: x.steps, completed: x.completedCount, next: x.nextStep });
  const mode = async (m: 'assistant' | 'manual') => { const r = await api<{ setup: Setup }>(t, s, 'PATCH', '/api/setup/mode', { mode: m }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.setup; };
  const convo = async (): Promise<Convo> => (await api<Convo>(t, s, 'GET', '/api/assistant/conversation')).body;
  const say = async (text: string, ...steps: FakeStep[]): Promise<TurnView> => {
    fake.script.length = 0; fake.script.push(...steps);
    const r = await api<{ turnId: string }>(t, s, 'POST', '/api/assistant/messages', { text });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (let i = 0; i < 400; i++) {
      const v = await api<TurnView>(t, s, 'GET', `/api/assistant/turns/${r.body.turnId}`);
      if (v.body.status !== 'running') return v.body;
      await new Promise((x) => setTimeout(x, 15));
    }
    throw new Error('turn still running');
  };
  const toolOut = (): Record<string, any> => JSON.parse(String(fake.requests.at(-1)!.input.filter((i) => i['type'] === 'function_call_output').at(-1)!['output']));

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'ft2ai6', clock: manualClock('2026-12-19T09:00:00.000Z'), assistant: true });
    su = await connectSuperuser(t.database);
    fake = t.app.ports.llm as FakeLlm;
    shop = await createTenant(t.db, 'ai6shop');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('1. assistant mode: a pasted list is staged, and the assistant prepares a group, a template and a draft', async () => {
    assert.deepEqual([(await setup()).mode, (await setup()).lastMode], ['assistant', null], 'a new tenant starts in the assistant');
    const paste = await say('תוסיף:\nmoshe@ai6-recipient.example\nrachel@ai6-recipient.example');
    batchId = paste.events.find((e) => e.cardKind === 'import_review')!.refId!;
    const g = await say('תיצור קבוצה', { kind: 'tool', name: 'create_group', args: { name: 'לקוחות קבועים' } }, { kind: 'text', text: 'יצרתי קבוצה.' });
    groupId = g.events.find((e) => e.effect === 'group_created')!.refId!;
    const tp = await say('תשמור תבנית', { kind: 'tool', name: 'save_template', args: { name: 'ברכה', subject: 'שלום מהחנות', body: 'שלום, זו תבנית ברכה קצרה.', derived_from_template_id: null } }, { kind: 'text', text: 'שמרתי תבנית.' });
    templateId = tp.events.find((e) => e.effect === 'template_created')!.refId!;
    const d = await say('תכין טיוטה', { kind: 'tool', name: 'create_draft', args: { subject: 'מבצע', body: 'שלום, יש מבצע השבוע בחנות.', from_template_id: null } }, { kind: 'text', text: 'הכנתי טיוטה.' });
    draftId = d.events.find((e) => e.effect === 'draft_created')!.refId!;
    const st = await setup();
    assert.equal(st.steps.find((x) => x.step === 'recipients')!.status, 'in_progress');
    assert.equal(st.steps.find((x) => x.step === 'groups')!.status, 'in_progress', 'an unsaved assistant group is progress, not done');
    assert.equal(st.steps.find((x) => x.step === 'template')!.status, 'in_progress');
  });

  it('2. to MANUAL: the checklist and the conversation are byte-identical, and the owner finishes the work with the manual routes', async () => {
    const beforeList = checklist(await setup()); const beforeConv = JSON.stringify(await convo());
    const m = await mode('manual');
    assert.deepEqual([m.mode, m.lastMode], ['manual', 'manual']);
    assert.equal(checklist(m), beforeList, 'the switch changed the checklist');
    assert.equal(JSON.stringify(await convo()), beforeConv, 'the switch changed the conversation');
    // The records the assistant made are the same records the manual screens read.
    const grp = await api<{ group: { id: string; name: string; ownerSaved: boolean; contentDigest: string } }>(t, s, 'GET', `/api/groups/${groupId}`);
    assert.deepEqual([grp.body.group.name, grp.body.group.ownerSaved], ['לקוחות קבועים', false]);
    const tpl = await api<{ template: { id: string; name: string; assistantDraft: boolean; contentDigest: string } }>(t, s, 'GET', `/api/templates/${templateId}`);
    assert.deepEqual([tpl.body.template.name, tpl.body.template.assistantDraft], ['ברכה', true]);
    // Manual work: the OWNER saves both and readies the staged list.
    assert.equal((await api(t, s, 'POST', `/api/groups/${groupId}/save`, { contentDigest: grp.body.group.contentDigest })).status, 200);
    assert.equal((await api(t, s, 'POST', `/api/templates/${templateId}/save`, { contentDigest: tpl.body.template.contentDigest })).status, 200);
    await t.app.worker.drain();
    const staged = await getBatch(t, s, batchId);
    assert.equal(staged.status, 'staged', 'the batch the assistant staged is the one the manual import screen opens');
    const mapped = await mapEmailColumn(t, s, batchId);
    const ready = await api<BatchView>(t, s, 'POST', `/api/imports/${batchId}/ready`, readyBody(mapped));
    assert.equal(ready.status, 200, JSON.stringify(ready.body));
    const st = await setup();
    assert.deepEqual(st.steps.map((x) => [x.step, x.status]), [['recipients', 'done'], ['groups', 'done'], ['template', 'done'], ['test_email', 'not_started']]);
    assert.equal(st.steps.find((x) => x.step === 'template')!.latestName, 'ברכה');
  });

  it('3. back to ASSISTANT: the conversation is the same bytes, the checklist shows the manual work, and the assistant\'s read tools see it', async () => {
    const beforeList = checklist(await setup()); const beforeConv = JSON.stringify(await convo());
    const m = await mode('assistant');
    assert.deepEqual([m.mode, m.lastMode], ['assistant', 'assistant']);
    assert.equal(checklist(m), beforeList);
    assert.equal(JSON.stringify(await convo()), beforeConv, 'the conversation survived the round trip');
    // Resume: the assistant reads what the owner saved by hand.
    await say('מה מצב ההגדרה?', { kind: 'tool', name: 'get_setup_state', args: {} }, { kind: 'tool', name: 'list_groups', args: {} }, { kind: 'tool', name: 'list_templates', args: {} }, { kind: 'text', text: 'ההגדרה מתקדמת.' });
    const outs = fake.requests.at(-1)!.input.filter((i) => i['type'] === 'function_call_output').slice(-3).map((i) => JSON.parse(String(i['output'])) as Record<string, any>);
    const [setupOut, groupsOut, tplOut] = outs as [Record<string, any>, Record<string, any>, Record<string, any>];
    assert.equal(setupOut.setup.steps.find((x: { step: string }) => x.step === 'groups').status, 'done');
    assert.equal(groupsOut.groups.find((g: { group_id: string }) => g.group_id === groupId).owner_saved, true, 'the group the owner saved by hand is saved for the assistant too');
    assert.equal(tplOut.templates.find((x: { template_id: string }) => x.template_id === templateId).owner_saved, true);
    // The assistant's draft is still the owner's draft.
    const d = await api<{ broadcast?: { id: string; status: string }; id?: string; status?: string }>(t, s, 'GET', `/api/broadcasts/${draftId}`);
    assert.equal(d.status, 200);
  });

  it('4. repeated switching in both directions changes nothing but the mode fields', async () => {
    const base = checklist(await setup()); const conv = JSON.stringify(await convo());
    for (const m of ['manual', 'assistant', 'assistant', 'manual', 'manual', 'assistant'] as const) {
      const st = await mode(m);
      assert.equal(st.mode, m);
      assert.equal(checklist(st), base, `after switching to ${m}`);
      assert.equal(JSON.stringify(await convo()), conv, `conversation after switching to ${m}`);
    }
    const counts = await su.query<{ g: string; tp: string; b: string; ib: string }>(
      `SELECT (SELECT count(*) FROM groups WHERE tenant_id = $1)::text AS g, (SELECT count(*) FROM templates WHERE tenant_id = $1)::text AS tp,
              (SELECT count(*) FROM broadcasts WHERE tenant_id = $1)::text AS b, (SELECT count(*) FROM import_batches WHERE tenant_id = $1)::text AS ib`, [shop.id]);
    assert.deepEqual(Object.values(counts.rows[0]!), ['1', '1', '1', '1'], 'no record was duplicated or dropped by switching');
  });

  it('5. the tool reports the mode the owner is really in (a manual-mode owner who opens the bubble is not told "assistant")', { todo: 'QA 88 D-1 (minor): registry.ts getSetupState returns mode: "assistant" as a constant; remove `todo` when fixed' }, async () => {
    await mode('manual');
    await say('באיזה מצב אני?', { kind: 'tool', name: 'get_setup_state', args: {} }, { kind: 'text', text: 'בסדר.' });
    assert.equal(toolOut().mode, 'manual', 'get_setup_state hard-codes mode: assistant while the owner is in manual mode');
    await mode('assistant');
  });

  it('NEGATIVE CONTROL: the comparison used above does see a lost record', async () => {
    const base = checklist(await setup());
    await su.query(`DELETE FROM templates WHERE tenant_id = $1 AND id = $2`, [shop.id, templateId]);
    try { assert.notEqual(checklist(await setup()), base, 'deleting the saved template must change the checklist'); }
    finally { /* the throwaway database is dropped with the app */ }
  });
});
