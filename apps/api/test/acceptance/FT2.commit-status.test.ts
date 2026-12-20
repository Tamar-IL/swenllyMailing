/**
 * Critic 93 M-2: `get_import_status.commit_status` and the real commit are ONE predicate. For every refusal the commit can give,
 * the tool's enum is the right one, and `commit_status === 'available'` exactly when the commit route accepts the same list.
 * The assistant's env is built by the production runtime (`createAssistantRuntime`), so the wiring is under test too.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { api, type Session } from '../helpers/dashboard.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { activate, BILLING_ON, insertPlan, setAccount } from '../helpers/billing.ts';
import { importOwner, mapEmailColumn, pasteBatch, readyBody, HOUR, type BatchView } from '../helpers/imports.ts';
import { createAssistantRuntime } from '../../src/domain/assistant/runtime.ts';
import { makeCommitGate } from '../../src/domain/import/service.ts';
import { runTool } from '../../src/domain/assistant/tools/registry.ts';

const DAY = 24 * HOUR;
const apps: TestApp[] = [];
after(async () => { for (const a of apps) await a.drop(); });

async function boot(label: string, env: Record<string, string> = {}) {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  const t = await createTestApp({ label, clock: manualClock(), env, assistant: true });
  apps.push(t);
  const shop = await createTenant(t.db, 'shop');
  return { t, shop, owner: await importOwner(t, shop) };
}
const readyBatch = async (t: TestApp, owner: Session, emails: string[]): Promise<BatchView> => {
  const staged = await pasteBatch(t, owner, emails);
  const mapped = await mapEmailColumn(t, owner, staged.id);
  const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
  assert.equal(ready.status, 200);
  return ready.body;
};
/** What the model is told, through the production runtime's env and the real tool runner. */
const toolStatus = async (t: TestApp, tenantId: string, batchId: string): Promise<unknown> => {
  const rt = createAssistantRuntime({ config: t.config, db: t.db, clock: t.clock, llm: t.app.ports.llm,
    commitGate: makeCommitGate(t.db, { cfg: t.config.imports, billingEnabled: t.config.billing.enabled }) });
  const r = await t.db.withAssistant(tenantId, null, (tx) => runTool({ tx, tenantId, env: rt.loop.env }, 'get_import_status', JSON.stringify({ import_id: batchId })));
  assert.ok(r.ok, 'the tool ran');
  const llm = r.outcome.llm as Record<string, unknown>;
  assert.equal('commit_available' in llm, false);
  return llm['commit_status'];
};

type Case = { name: string; env: Record<string, string>; arrange?: (t: TestApp, tenantId: string) => Promise<void>; emails: string[]; status: string; commit: number };
const CASES: Case[] = [
  { name: 'billing off, flag on', env: {}, emails: ['a@lists.example'], status: 'available', commit: 202 },
  { name: 'flag off', env: { IMPORT_COMMIT_ENABLED: 'false' }, emails: ['a@lists.example'], status: 'unavailable', commit: 409 },
  { name: 'trial awaiting operator approval', env: BILLING_ON, emails: ['a@lists.example'], status: 'held_for_review', commit: 409 },
  { name: 'trial approved by the operator', env: BILLING_ON, emails: ['a@lists.example'], status: 'available', commit: 202,
    arrange: (t, id) => setAccount(t, id, { sendsApprovedAt: t.clock.now() }) },
  { name: 'billing inactive (suspended)', env: BILLING_ON, emails: ['a@lists.example'], status: 'unavailable', commit: 409,
    arrange: async (t, id) => { const p = await insertPlan(t, { maxActiveSubscribers: 10 }); await activate(t, id, p.id, t.clock.now(), new Date(t.clock.now().getTime() + 30 * DAY)); await setAccount(t, id, { state: 'suspended', suspendedAt: t.clock.now() }); } },
  { name: 'over capacity', env: BILLING_ON, emails: ['a@lists.example', 'b@lists.example'], status: 'unavailable', commit: 409,
    arrange: async (t, id) => { const p = await insertPlan(t, { maxActiveSubscribers: 1 }); await activate(t, id, p.id, t.clock.now(), new Date(t.clock.now().getTime() + 30 * DAY)); } },
  { name: 'paid plan with room', env: BILLING_ON, emails: ['a@lists.example'], status: 'available', commit: 202,
    arrange: async (t, id) => { const p = await insertPlan(t, { maxActiveSubscribers: 10 }); await activate(t, id, p.id, t.clock.now(), new Date(t.clock.now().getTime() + 30 * DAY)); } },
];

describe('M-2: commit_status is computed by the predicate the commit uses', () => {
  for (const [i, c] of CASES.entries()) {
    it(`${c.name}: tool says ${c.status}, commit answers ${c.commit}`, async () => {
      const { t, shop, owner } = await boot(`cs${i}`, c.env);
      if (c.arrange) await c.arrange(t, shop.id);
      const ready = await readyBatch(t, owner, c.emails);
      const told = await toolStatus(t, shop.id, ready.id);
      assert.equal(told, c.status);
      const commit = await api(t, owner, 'POST', `/api/imports/${ready.id}/commit`, { reviewDigest: ready.reviewDigest });
      assert.equal(commit.status, c.commit);
      assert.equal(told === 'available', commit.status === 202, 'the status and the action cannot disagree');
    });
  }

  it('a batch that is already committing or gone is not promised for', async () => {
    const { t, shop, owner } = await boot('csterm');
    const ready = await readyBatch(t, owner, ['a@lists.example']);
    for (const [st, want] of [['expired', 'unavailable'], ['cancelled', 'unavailable'], ['committing', 'available']] as const) {
      const su = await connectSuperuser(t.database);
      try { await su.query(`UPDATE import_batches SET status = $2::import_status, committed_at = CASE WHEN $2 = 'committing' THEN now() END, committed_by_user_id = CASE WHEN $2 = 'committing' THEN created_by_user_id END WHERE id = $1`, [ready.id, st]); } finally { await su.end(); }
      assert.equal(await toolStatus(t, shop.id, ready.id), want, st);
    }
  });
});
