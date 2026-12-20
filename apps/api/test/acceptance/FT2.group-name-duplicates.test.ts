/**
 * Critic 93 M-4: after migration 0347 the assistant can create a visible group named like a hidden import-value group (the insert
 * must stay oracle-free). The owner's SAVE refuses the name, and an import never splits one value's members across two groups.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, type Session } from '../helpers/dashboard.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { importOwner, mapEmailColumn, readyBody, uploadCsv, type BatchView } from '../helpers/imports.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import { createAssistantRuntime } from '../../src/domain/assistant/runtime.ts';
import { runTool } from '../../src/domain/assistant/tools/registry.ts';

const NAME = 'משפחת כהן';
const apps: TestApp[] = [];
after(async () => { for (const a of apps) await a.drop(); });
async function boot(label: string) {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  const t = await createTestApp({ label, clock: manualClock(), assistant: true });
  apps.push(t);
  const shop = await createTenant(t.db, 'shop');
  return { t, shop, owner: await importOwner(t, shop) };
}
const sql = async <T>(t: TestApp, q: string, args: unknown[] = []): Promise<T[]> => {
  const c = await connectSuperuser(t.database);
  try { return (await c.query(q, args)).rows as T[]; } finally { await c.end(); }
};
/** An import whose group column says NAME for every row. */
async function importInto(t: TestApp, owner: Session, emails: string[]) {
  const up = await uploadCsv(t, owner, Buffer.from(`email,group\n${emails.map((e) => `${e},${NAME}`).join('\n')}\n`, 'utf8'));
  assert.equal(up.status, 200);
  await t.app.worker.drain();
  const mapped = await mapEmailColumn(t, owner, up.body.id, { email: 0, group: 1 });
  const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${up.body.id}/ready`, readyBody(mapped));
  assert.equal(ready.status, 200);
  const c = await api(t, owner, 'POST', `/api/imports/${up.body.id}/commit`, { reviewDigest: ready.body.reviewDigest });
  assert.equal(c.status, 202);
  await t.app.worker.drain();
}
const assistantCreates = async (t: TestApp, shop: TestTenant) => {
  const rt = createAssistantRuntime({ config: t.config, db: t.db, clock: t.clock, llm: t.app.ports.llm, commitGate: async () => ({ blocked: null, room: null }), logger: silentLogger() });
  return t.db.withAssistant(shop.id, null, (tx) => runTool({ tx, tenantId: shop.id, env: rt.loop.env }, 'create_group', JSON.stringify({ name: NAME })));
};
const membersByGroup = (t: TestApp) => sql<{ origin: string; saved: boolean; n: number }>(t,
  `SELECT g.name_origin::text AS origin, g.owner_saved_at IS NOT NULL AS saved, count(m.*)::int AS n FROM groups g LEFT JOIN group_members m ON m.group_id = g.id WHERE g.name = $1 GROUP BY g.id ORDER BY g.created_at`, [NAME]);

describe('M-4: one name, one group', () => {
  it('the critic scenario: hidden import-value group, assistant creates the same name, owner save is refused, later imports land in ONE group', async () => {
    const { t, shop, owner } = await boot('dup1');
    await importInto(t, owner, ['a@lists.example']);                              // creates the hidden import-value group
    assert.deepEqual(await membersByGroup(t), [{ origin: 'import_value', saved: true, n: 1 }]);
    const made = await assistantCreates(t, shop);
    assert.ok(made.ok, 'the assistant insert stays oracle-free: it succeeds whether or not a hidden group holds the name');
    const proposal = (await sql<{ id: string }>(t, `SELECT id FROM groups WHERE name = $1 AND name_origin = 'assistant'`, [NAME]))[0]!;
    const detail = await api<{ group: { contentDigest: string } }>(t, owner, 'GET', `/api/groups/${proposal.id}`);
    const save = await api(t, owner, 'POST', `/api/groups/${proposal.id}/save`, { contentDigest: detail.body.group.contentDigest });
    assert.equal(save.status, 409); assert.match(JSON.stringify(save.body), /group_name_taken/);
    assert.deepEqual(await sql(t, `SELECT 1 FROM groups WHERE id = $1 AND owner_saved_at IS NOT NULL`, [proposal.id]), [], 'the proposal stays unsaved');
    await importInto(t, owner, ['b@lists.example', 'c@lists.example']);
    const by = await membersByGroup(t);
    assert.deepEqual(by.map((g) => g.n).sort(), [0, 3], 'all three members are in one group; the unsaved proposal got none');
    assert.equal(by.find((g) => g.n === 3)!.origin, 'import_value');
  });

  it('a legacy duplicate the owner already saved wins over the hidden twin, deterministically, for every later import', async () => {
    const { t, shop, owner } = await boot('dup2');
    await sql(t, `INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1,$2,'import_value',now() - interval '1 day')`, [shop.id, NAME]);
    await sql(t, `INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1,$2,'assistant',now())`, [shop.id, NAME]);
    await importInto(t, owner, ['a@lists.example']);
    await importInto(t, owner, ['b@lists.example']);
    const by = await membersByGroup(t);
    assert.deepEqual(by.map((g) => [g.origin, g.n]).sort(), [['assistant', 2], ['import_value', 0]]);
  });

  it('saving works as before when no other group holds the name', async () => {
    const { t, shop, owner } = await boot('dup3');
    assert.ok((await assistantCreates(t, shop)).ok);
    const id = (await sql<{ id: string }>(t, `SELECT id FROM groups WHERE name = $1`, [NAME]))[0]!.id;
    const d = await api<{ group: { contentDigest: string } }>(t, owner, 'GET', `/api/groups/${id}`);
    assert.equal((await api(t, owner, 'POST', `/api/groups/${id}/save`, { contentDigest: d.body.group.contentDigest })).status, 200);
  });
});
