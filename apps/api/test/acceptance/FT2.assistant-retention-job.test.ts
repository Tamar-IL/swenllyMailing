/**
 * FT-2 Phase 4 (doc 20 section 6.8): the retention sweep as a scheduled job, through the real worker and the injected clock.
 * The SQL semantics (boundary, running turn, ledger, role) are in integration/assistant-retention.test.ts.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

const DAY = 86_400_000;

describe('FT-2 assistant conversation retention job', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let other: TestTenant; let s: Session; let su: pg.Client;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-12-18T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2retjob', clock });
    shop = await createTenant(t.db, 'shop'); other = await createTenant(t.db, 'other');
    s = await signIn(t, shop); await signIn(t, other);
    su = await connectSuperuser(t.database);
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  const seed = async (tenant: TestTenant, userId: string, lastActiveAt: Date, status: 'active' | 'archived') => t.db.withTenant(tenant.id, async (tx) => {
    const c = await tx.query<{ id: string }>(
      `INSERT INTO assistant_conversations (tenant_id, user_id, model, prompt_version, provider_project, provider_id_key_id, status, created_at, last_active_at)
       VALUES ($1,$2,'m','p','proj','k1',$3,$4,$4) RETURNING id`, [tenant.id, userId, status, lastActiveAt]);
    await tx.query(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at) VALUES ($1,$2,1,'owner','{"text":"x"}',$3)`, [tenant.id, c.rows[0]!.id, lastActiveAt]);
    return c.rows[0]!.id;
  });
  const exists = async (id: string) => (await su.query(`SELECT 1 FROM assistant_conversations WHERE id = $1`, [id])).rowCount === 1;
  const sweep = async () => { await t.app.queue.enqueueStandalone({ kind: 'purge_assistant_conversations' }); await t.app.worker.drain(); };

  it('the job deletes a 91-day-old conversation and keeps an 89-day-old one, in every tenant, on the injected clock', async () => {
    const now = clock.now().getTime();
    const otherUser = (await t.db.withTenant(other.id, (tx) => tx.query<{ user_id: string }>(`SELECT user_id FROM tenant_members WHERE tenant_id = $1`, [other.id]))).rows[0]!.user_id;
    const old = await seed(shop, s.userId, new Date(now - 91 * DAY), 'archived');
    const fresh = await seed(shop, s.userId, new Date(now - 89 * DAY), 'active');
    const otherOld = await seed(other, otherUser, new Date(now - 91 * DAY), 'active');
    await sweep();
    assert.deepEqual([await exists(old), await exists(fresh), await exists(otherOld)], [false, true, false]);
    assert.equal(t.config.assistant.conversationRetentionDays, 90);
  });
  it('time moving on makes the fresh one expire; a second run is a no-op', async () => {
    const survivor = (await su.query<{ id: string }>(`SELECT id FROM assistant_conversations`)).rows[0]!.id;
    await clock.advance(2 * DAY); await sweep();
    assert.equal(await exists(survivor), false);
    await sweep();
  });
});
