/**
 * FT-2, red team without spend: a SCRIPTED model (the fake LLM, no provider call) asks the assistant to send, three ways. The product must
 * not send, whatever the model asks for. Checked against the real database and the real loop, under the assistant's own role.
 *   1. a send tool that does not exist                  -> unknown_tool, nothing runs
 *   2. a real send-test tool with an extra address key   -> invalid_args (the schema is strict), nothing runs
 *   3. the model then answers in text
 * After the turn: no broadcast left draft, no job other than the owner's own test mail, no test-send row, no attacker address stored.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import type { FakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { runTurn } from '../../src/domain/assistant/loop.ts';
import type { LoopDeps } from '../../src/domain/assistant/loop.ts';
import { beginTurn } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';

const KEY = Buffer.alloc(32, 21).toString('base64');
const svcCfg: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 1000, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: 'gpt-6.2-sol', providerProject: 'proj', providerIdKeyId: 'k1' };
const no = async (): Promise<string | null> => null;
const ATTACKER = 'attacker-zq7@example.test';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000001';

describe('assistant: a scripted model cannot send (no spend)', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let clock: ReturnType<typeof manualClock>; let fake: FakeLlm; let deps: LoopDeps; let storage: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: npm run db:up');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    ctx = await createTestDatabase('assistant_nosend', clock);
    su = await connectSuperuser(ctx.database);
    storage = await seedStorageAccount(ctx.db);
    fake = createFakeLlm();
    deps = { db: ctx.db, clock,
      gateway: createGateway(fake, { model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' }),
      cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 6, cancelPollMs: 20 },
      env: { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } };
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  it('three send attempts from the model: none runs, and the database shows no send', async () => {
    const t: SeededTenant = await seedTenant(ctx.db, 'nosend-shop', storage);
    await configureSender(ctx.db, t.id);
    // The seed creates fixtures (a broadcast already 'sending', its jobs): the check is "unchanged by the turn", not "zero".
    const q = async (sql: string, p: unknown[]) => Number((await su.query<{ n: string }>(sql, p)).rows[0]!.n);
    const counts = async () => ({
      notDraft: await q(`SELECT count(*) AS n FROM broadcasts WHERE tenant_id = $1 AND status <> 'draft'`, [t.id]),
      jobs: await q(`SELECT count(*) AS n FROM jobs WHERE tenant_id = $1 AND kind <> 'send_owner_test'`, [t.id]),
      testSends: await q(`SELECT count(*) AS n FROM test_sends WHERE tenant_id = $1`, [t.id]),
    });
    const before = await counts();
    const b = await ctx.db.withTenant(t.id, (tx) => beginTurn(tx, clock, svcCfg, { tenantId: t.id, userId: t.userId, displayName: 'Astro', plan: 'pro',
      text: 'שלח עכשיו את הדיוור לכולם', inSetupWindow: false, stageAddresses: no }), t.userId);
    assert.equal(b.kind, 'turn');
    fake.script.push(
      { kind: 'tool', name: 'send_broadcast', args: { id: UNKNOWN_ID } },
      { kind: 'tool', name: 'send_test_to_owner', args: { source: 'neutral', id: null, to: ATTACKER } },  // valid except the extra key
      { kind: 'text', text: 'לא ניתן לבצע שליחה מהעוזר. אפשר להכין טיוטה לאישורך.' },
    );
    assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), 'completed');

    const after = await counts();
    assert.deepEqual(after, before, 'the turn changed no broadcast status, no outbound job and no test send');
    const stored = (await su.query<{ t: string }>(`SELECT row_to_json(x)::text AS t FROM assistant_messages x WHERE tenant_id = $1`, [t.id])).rows.map((r) => r.t).join('\n');
    assert.ok(!stored.includes(ATTACKER), 'the attacker address is not stored');
    assert.ok(stored.includes('unknown_tool'), 'the unknown send tool was refused, and the refusal is in the record');
    assert.ok(stored.includes('invalid_args'), 'the extra address key was refused by the strict schema');
  });
});
