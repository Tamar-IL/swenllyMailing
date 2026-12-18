/**
 * FT-2 Phase 4 (doc 20 section 6.8, O9/M11): the assistant conversation retention sweep, against a real database.
 * 91 days old goes, 89 stays, a live turn is never deleted, the ledger stays, and the assistant role cannot delete.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { purgeAssistantConversationsAllTenants } from '../../src/domain/assistant/retention.ts';

const DAY = 86_400_000;
const DAYS = 90;

describe('assistant: conversation retention sweep', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let a: SeededTenant; let b: SeededTenant; let clock: ReturnType<typeof manualClock>;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-12-18T09:00:00.000Z');
    ctx = await createTestDatabase('assistant_retention', clock);
    su = await connectSuperuser(ctx.database);
    const sa = await seedStorageAccount(ctx.db);
    a = await seedTenant(ctx.db, 'retain-a', sa);
    b = await seedTenant(ctx.db, 'retain-b', sa);
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  const ago = (days: number) => new Date(clock.now().getTime() - days * DAY);
  /** A conversation with a message, a completed turn and an event; `archived` so one tenant can hold several. */
  async function conversation(t: SeededTenant, lastActiveDaysAgo: number, turn: 'completed' | 'running' | 'running_past_deadline' = 'completed'): Promise<string> {
    const at = ago(lastActiveDaysAgo);
    const c = await su.query<{ id: string }>(
      `INSERT INTO assistant_conversations (tenant_id, user_id, model, prompt_version, provider_project, provider_id_key_id, status, created_at, last_active_at)
       VALUES ($1,$2,'m','p','proj','k1','archived',$3,$3) RETURNING id`, [t.id, t.userId, at]);
    const id = c.rows[0]!.id;
    await su.query(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at) VALUES ($1,$2,1,'owner','{"text":"שלום"}',$3)`, [t.id, id, at]);
    const running = turn !== 'completed';
    const deadline = turn === 'running' ? new Date(clock.now().getTime() + 90_000) : new Date(at.getTime() + 90_000);
    const tr = await su.query<{ id: string }>(
      `INSERT INTO assistant_turns (tenant_id, conversation_id, status, started_at, deadline_at, heartbeat_at, finished_at, cap_daily_microusd, cap_monthly_microusd, upgrade_available)
       VALUES ($1,$2,$3,$4,$5,$4,$6,1,1,false) RETURNING id`, [t.id, id, running ? 'running' : 'completed', at, deadline, running ? null : at]);
    await su.query(`INSERT INTO assistant_turn_events (tenant_id, turn_id, seq, kind, code, at) VALUES ($1,$2,1,'notice',NULL,$3)`, [t.id, tr.rows[0]!.id, at]);
    await su.query(`INSERT INTO assistant_usage (tenant_id, turn_id, model, input_tokens, cached_tokens, cache_write_30m_tokens, cache_write_12h_tokens, output_tokens, reasoning_tokens, cost_micros, outcome, created_at)
                    VALUES ($1,$2,'m',10,0,0,0,5,0,100,'ok',$3)`, [t.id, tr.rows[0]!.id, at]);
    return id;
  }
  const exists = async (id: string) => (await su.query(`SELECT 1 FROM assistant_conversations WHERE id = $1`, [id])).rowCount === 1;
  const count = async (table: string, tenantId: string) => (await su.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [tenantId])).rows[0]!.n;
  const sweep = () => purgeAssistantConversationsAllTenants(ctx.db, DAYS, clock.now());

  it('a 91-day-old conversation is deleted with its messages, turns and events; an 89-day-old one is not; other tenants are untouched', async () => {
    const old = await conversation(a, 91); const fresh = await conversation(a, 89); const otherFresh = await conversation(b, 89);
    const r = await sweep();
    assert.equal(r.find((x) => x.tenantId === a.id)?.purged, 1);
    assert.equal(await exists(old), false); assert.equal(await exists(fresh), true); assert.equal(await exists(otherFresh), true);
    assert.equal(await count('assistant_messages', a.id), 1, 'only the fresh conversation keeps its message');
    assert.equal(await count('assistant_turns', a.id), 1); assert.equal(await count('assistant_turn_events', a.id), 1);
    assert.equal(await count('assistant_messages', b.id), 1);
  });

  it('the boundary: exactly the retention is kept, a second past it goes (the cutoff is strictly older)', async () => {
    const edge = await conversation(b, DAYS);
    await sweep(); assert.equal(await exists(edge), true);
    await clock.advance(1000); await sweep(); assert.equal(await exists(edge), false);
  });

  it('a conversation with a running turn is never deleted, however old; a running turn past its deadline does not pin it', async () => {
    const live = await conversation(a, 200, 'running'); const dead = await conversation(a, 200, 'running_past_deadline');
    await sweep();
    assert.equal(await exists(live), true, 'a live turn pins its conversation');
    assert.equal(await exists(dead), false, 'a crashed turn cannot keep the text past the stated period');
  });

  it('is idempotent and tenant-scoped: a second run deletes nothing more, and tenant b is judged on its own rows', async () => {
    const x = await conversation(b, 120);
    const first = await sweep(); assert.equal(first.find((r) => r.tenantId === b.id)?.purged, 1);
    const second = await sweep(); assert.deepEqual(second.map((r) => r.purged), second.map(() => 0));
    assert.equal(await exists(x), false);
  });

  it('keeps the usage ledger: the cost windows must not forget what a deleted conversation spent', async () => {
    assert.ok(await count('assistant_usage', a.id) >= 1);
    const u = await su.query<{ n: number }>(`SELECT count(*)::int AS n FROM assistant_usage WHERE tenant_id = $1 AND turn_id NOT IN (SELECT id FROM assistant_turns)`, [a.id]);
    assert.ok(u.rows[0]!.n >= 1, 'ledger rows outlive their turn');
  });

  it('the assistant role can neither delete a conversation nor run the sweep', async () => {
    const c = await conversation(a, 1);
    await assert.rejects(ctx.db.withAssistant(a.id, c, (tx) => tx.query(`DELETE FROM assistant_conversations WHERE id = $1`, [c])), /permission denied/);
    await assert.rejects(ctx.db.withAssistant(a.id, c, (tx) => tx.query(`SELECT purge_expired_assistant_conversations(interval '1 day', now())`)), /permission denied/);
    assert.equal(await exists(c), true);
  });
});
