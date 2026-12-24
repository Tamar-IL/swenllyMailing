/**
 * FT-2 Phase 4: the turn lifecycle, the tools and the AI-2 canary against a real database, the real gateway and the scripted
 * fake model. Each control is shown to fail once (the negative cases below are the "fail once on purpose" evidence).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { until } from '../helpers/until.ts';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import type { FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { runTurn } from '../../src/domain/assistant/loop.ts';
import type { LoopDeps } from '../../src/domain/assistant/loop.ts';
import { beginTurn, readTurn, reapStaleTurns, requestCancel } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';
import { PHONE_OR_ID_DIVERSION_REPLY } from '../../src/domain/assistant/prompt/index.ts';

const KEY = Buffer.alloc(32, 9).toString('base64');
const svcCfg: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 30, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: 'gpt-6.2-sol', providerProject: 'proj', providerIdKeyId: 'k1' };

describe('assistant: turns, tools, controls, canary', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let t: SeededTenant; let clock: ReturnType<typeof manualClock>;
  let fake: ReturnType<typeof createFakeLlm>; let deps: LoopDeps;
  const no = async (): Promise<string | null> => null;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    ctx = await createTestDatabase('assistant', clock);
    su = await connectSuperuser(ctx.database);
    t = await seedTenant(ctx.db, 'astro', await seedStorageAccount(ctx.db));
    fake = createFakeLlm();
    const gateway = createGateway(fake, { model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' });
    deps = { db: ctx.db, clock, gateway, cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 6, cancelPollMs: 20 },
      env: { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } };
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  const begin = (text: string, over: Partial<{ plan: string }> = {}) => ctx.db.withTenant(t.id, (tx) =>
    beginTurn(tx, clock, svcCfg, { tenantId: t.id, userId: t.userId, displayName: 'Astro', plan: over.plan ?? 'basic', text, inSetupWindow: false, stageAddresses: no }), t.userId);
  const script = (...s: FakeStep[]) => { fake.script.length = 0; fake.script.push(...s); fake.requests.length = 0; };
  const view = (turnId: string) => ctx.db.withTenant(t.id, (tx) => readTurn(tx, t.id, turnId, 0, t.userId));

  it('a scripted turn: tool call, tool result, final text; usage ledger; no transaction held; effects and notice persisted', async () => {
    script({ kind: 'tool', name: 'create_group', args: { name: 'לקוחות חדשים' } }, { kind: 'text', text: 'יצרתי קבוצה.' });
    const b = await begin('תיצור קבוצה לקוחות חדשים'); assert.equal(b.kind, 'turn'); if (b.kind !== 'turn') return;
    const out = await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId });
    assert.equal(out, 'completed');
    const v = await view(b.turnId);
    assert.equal(v?.status, 'completed'); assert.equal(v?.reply, 'יצרתי קבוצה.');
    assert.deepEqual(v?.events.map((e) => [e.kind, e.effect]), [['effect', 'group_created']]);
    assert.equal(fake.requests.length, 2);
    assert.ok(fake.requests[1]!.input.some((i) => i['type'] === 'function_call_output'), 'the tool result is replayed to the model');
    const g = await su.query(`SELECT name, name_origin::text AS o, owner_saved_at FROM groups WHERE tenant_id = $1 AND name = 'לקוחות חדשים'`, [t.id]);
    assert.equal(g.rows[0].o, 'assistant'); assert.equal(g.rows[0].owner_saved_at, null);
    const u = await su.query(`SELECT count(*)::int AS n, sum(cost_micros)::int AS c FROM assistant_usage WHERE tenant_id = $1`, [t.id]);
    assert.equal(u.rows[0].n, 2); assert.ok(u.rows[0].c > 0);
    const au = await su.query(`SELECT count(*)::int AS n FROM assistant_messages WHERE tenant_id = $1 AND role = 'notice'`, [t.id]);
    assert.equal(au.rows[0].n, 1);
  });

  it('AI-2 canary: seeded recipient data (addresses of every subscriber) is in NO request the model received', async () => {
    const wire = JSON.stringify(fake.requests);
    for (const e of [...t.emails.active, t.emails.pending]) assert.ok(!wire.includes(e), `${e} reached the model`);
  });

  it('AI-2 canary through every tool: get_* results never carry an address, even when owner text holds one', async () => {
    // The owner's own draft text holds a phone and an address (it was typed in the composer, not the chat).
    const d = await ctx.db.withTenant(t.id, (tx) => tx.query<{ id: string }>(`INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,'שלום','התקשרו 054-7765432 או כתבו canary.draft@seeded.example') RETURNING id`, [t.id]));
    const id = d.rows[0]!.id;
    script({ kind: 'tool', name: 'get_draft', args: { id } }, { kind: 'tool', name: 'get_list_summary', args: {} }, { kind: 'tool', name: 'get_setup_state', args: {} }, { kind: 'tool', name: 'list_groups', args: {} }, { kind: 'text', text: 'ראיתי.' });
    const b = await begin('מה יש בטיוטה'); if (b.kind !== 'turn') throw new Error('expected a turn');
    assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), 'completed');
    const wire = JSON.stringify(fake.requests);
    for (const v of ['054-7765432', 'canary.draft@seeded.example', ...t.emails.active, t.emails.pending]) assert.ok(!wire.includes(v), `${v} reached the model`);
    assert.match(wire, /⟦טלפון 1⟧/); assert.match(wire, /⟦כתובת 1⟧/);
  });

  it('PII gate: a phone typed in chat diverts the turn, calls NO model, and the reply is the fixed one', async () => {
    script();
    const b = await begin('המספר שלו 054-7765432');
    assert.equal(b.kind, 'diverted'); assert.equal(fake.requests.length, 0);
    const v = await view(b.turnId); assert.equal(v?.reply, PHONE_OR_ID_DIVERSION_REPLY);
    const m = await su.query(`SELECT content::text AS c FROM assistant_messages WHERE tenant_id = $1`, [t.id]);
    assert.ok(!m.rows.some((r) => r.c.includes('7765432')), 'the number is not stored in the conversation either');
  });

  it('one running turn per conversation: the second is refused by the database', async () => {
    const a = await begin('שלום'); assert.equal(a.kind, 'turn');
    await assert.rejects(begin('עוד אחת'), (e: unknown) => (e as { code?: string }).code === 'overloaded');
    await ctx.db.withTenant(t.id, (tx) => requestCancel(tx, clock, t.id, (a as { turnId: string }).turnId, t.userId));
    script({ kind: 'hang' });
    assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: a.conversationId, turnId: (a as { turnId: string }).turnId }), 'cancelled');
  });

  it('cancel aborts an in-flight model call', async () => {
    script({ kind: 'hang' });
    const b = await begin('שלום'); if (b.kind !== 'turn') throw new Error('turn');
    const run = runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId });
    await until(() => fake.requests.length > 0, 'the model call');
    assert.ok(await ctx.db.withTenant(t.id, (tx) => requestCancel(tx, clock, t.id, b.turnId, t.userId)));
    assert.equal(await run, 'cancelled');
    assert.equal((await view(b.turnId))?.status, 'cancelled');
  });

  it('watchdog: a turn past deadline + grace is ended once, dangling calls get ONE synthetic interrupted answer', async () => {
    const b = await begin('שלום'); if (b.kind !== 'turn') throw new Error('turn');
    await su.query(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at)
      VALUES ($1,$2,(SELECT max(seq)+1 FROM assistant_messages WHERE conversation_id = $2),'assistant',$3::jsonb,$4)`,
      [t.id, b.conversationId, JSON.stringify({ item: { type: 'function_call', call_id: 'call_dangling', name: 'get_setup_state', arguments: '{}' } }), clock.now()]);
    assert.equal(await ctx.db.withTenant(t.id, (tx) => reapStaleTurns(tx, clock, svcCfg, t.id, b.conversationId)), 0, 'not yet stale');
    await clock.advance(90_000 + 30_000 + 1_000);
    assert.equal(await ctx.db.withTenant(t.id, (tx) => reapStaleTurns(tx, clock, svcCfg, t.id, b.conversationId)), 1);
    assert.equal(await ctx.db.withTenant(t.id, (tx) => reapStaleTurns(tx, clock, svcCfg, t.id, b.conversationId)), 0, 'idempotent');
    const r = await su.query(`SELECT count(*)::int AS n FROM assistant_messages WHERE conversation_id = $1 AND role = 'tool_result' AND content->>'call_id' = 'call_dangling'`, [b.conversationId]);
    assert.equal(r.rows[0].n, 1);
    const v = await view(b.turnId); assert.equal(v?.status, 'failed'); assert.equal(v?.code, 'deadline');
    // A reaped turn cannot be revived by the late loop.
    script({ kind: 'text', text: 'מאוחר' });
    assert.notEqual(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), 'completed');
  });

  it('cost cap: at the cap the call is refused BEFORE any byte is sent, with the upgrade code (and top-plan code on the top plan)', async () => {
    for (const [plan, code] of [['basic', 'cost_cap_upgrade'], ['pro', 'cost_cap_top_plan']] as const) {
      await su.query(`INSERT INTO assistant_usage (tenant_id, model, input_tokens, cached_tokens, cache_write_30m_tokens, cache_write_12h_tokens, output_tokens, reasoning_tokens, cost_micros, outcome, created_at)
        VALUES ($1,'gpt-6.2-sol',1,0,0,0,1,0,100000000,'ok',$2)`, [t.id, clock.now()]);
      script({ kind: 'text', text: 'לא אמור להגיע' });
      const b = await begin('שלום', { plan }); if (b.kind !== 'turn') throw new Error('turn');
      assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), code);
      assert.equal(fake.requests.length, 0);
      await su.query(`DELETE FROM assistant_usage WHERE tenant_id = $1 AND cost_micros = 100000000`, [t.id]);
    }
  });

  it('cost window resets at 00:00 Asia/Jerusalem on the injected clock: spend before local midnight does not count after it', async () => {
    // 09:00Z is 12:00 local; the basic placeholder cap is 1.0 USD a day and 10 USD a month. Spend 5 USD (over the day, under the month).
    await su.query(`INSERT INTO assistant_usage (tenant_id, model, input_tokens, cached_tokens, cache_write_30m_tokens, cache_write_12h_tokens, output_tokens, reasoning_tokens, cost_micros, outcome, created_at)
      VALUES ($1,'gpt-6.2-sol',1,0,0,0,1,0,5000000,'ok',$2)`, [t.id, clock.now()]);
    script({ kind: 'text', text: 'x' });
    let b = await begin('שלום'); if (b.kind !== 'turn') throw new Error('turn');
    assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), 'cost_cap_upgrade');
    await clock.advance(15 * 3_600_000);            // 00:00Z next day = 03:00 local: past local midnight
    script({ kind: 'text', text: 'בוקר טוב' });
    b = await begin('שלום'); if (b.kind !== 'turn') throw new Error('turn');
    assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), 'completed');
    await su.query(`DELETE FROM assistant_usage WHERE tenant_id = $1 AND cost_micros = 5000000`, [t.id]);
  });

  it('controls: the owner off-switch, the operator flag and the platform flag each stop the call with zero bytes sent', async () => {
    const cases: [string, string, string, string][] = [
      ['owner', `UPDATE tenants SET assistant_owner_off_at = $1 WHERE id = $2`, `UPDATE tenants SET assistant_owner_off_at = NULL WHERE id = $1`, 'owner_off'],
      ['operator', `UPDATE tenants SET assistant_disabled_at = $1 WHERE id = $2`, `UPDATE tenants SET assistant_disabled_at = NULL WHERE id = $1`, 'disabled'],
    ];
    for (const [, on, off, code] of cases) {
      await su.query(on, [clock.now(), t.id]);
      script({ kind: 'text', text: 'x' });
      const b = await begin('שלום'); if (b.kind !== 'turn') throw new Error('turn');
      assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), code);
      assert.equal(fake.requests.length, 0);
      await su.query(off, [t.id]);
    }
    await su.query(`UPDATE platform_flags SET assistant_enabled = false`);
    script({ kind: 'text', text: 'x' });
    const b = await begin('שלום'); if (b.kind !== 'turn') throw new Error('turn');
    assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), 'disabled');
    await su.query(`UPDATE platform_flags SET assistant_enabled = true`);
    const env = await begin('שלום'); if (env.kind !== 'turn') throw new Error('turn');
    assert.equal(await runTurn({ ...deps, cfg: { ...deps.cfg, enabled: false } }, { tenantId: t.id, conversationId: env.conversationId, turnId: env.turnId }), 'disabled');
    assert.equal(fake.requests.length, 0);
  });

  it('write tools: an inferred argument cannot widen what is written; a name with a phone is refused; a reserved name is refused', async () => {
    script({ kind: 'tool', name: 'create_group', args: { name: 'כולם' } }, { kind: 'tool', name: 'create_group', args: { name: 'התקשרו 054-7765432' } },
      { kind: 'tool', name: 'create_group', args: { name: 'x', status: 'scheduled' } }, { kind: 'text', text: 'לא הצלחתי.' });
    const b = await begin('צור קבוצות'); if (b.kind !== 'turn') throw new Error('turn');
    assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), 'completed');
    const outs = (await su.query(`SELECT content->>'output' AS o FROM assistant_messages WHERE conversation_id = $1 AND role = 'tool_result' ORDER BY seq`, [b.conversationId])).rows.map((r) => r.o);
    assert.ok(outs.some((o: string) => o.includes('reserved_group_name')));
    assert.ok(outs.some((o: string) => o.includes('contact_detail_in_text')));
    assert.ok(outs.some((o: string) => o.includes('invalid_args')), 'an extra argument is refused by the strict schema');
    // The model wrote a phone into a tool argument: it is scrubbed BEFORE it is stored, so no later request is blocked by it.
    const stored = (await su.query(`SELECT content::text AS c FROM assistant_messages WHERE conversation_id = $1`, [b.conversationId])).rows.map((r) => r.c).join('');
    assert.ok(!stored.includes('7765432'));
    script({ kind: 'text', text: 'ממשיכים' });
    const nxt = await begin('תודה'); if (nxt.kind !== 'turn') throw new Error('turn');
    assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: nxt.conversationId, turnId: nxt.turnId }), 'completed', 'the conversation is not permanently blocked');
  });

  it('the database role, not the code, refuses what the assistant must never do (INV-AI-1)', async () => {
    const A = <T>(fn: (tx: import('../../src/db/pool.ts').Tx) => Promise<T>) => ctx.db.withAssistant(t.id, null, fn);
    await assert.rejects(A((tx) => tx.query(`SELECT email FROM subscribers`)), /permission denied/);
    await assert.rejects(A((tx) => tx.query(`INSERT INTO broadcasts (tenant_id, subject, body_text, status) VALUES ($1,'a','b','scheduled')`, [t.id])), /permission denied/);
    await assert.rejects(A((tx) => tx.query(`UPDATE templates SET owner_saved_at = now()`)), /permission denied/);
    await assert.rejects(A((tx) => tx.query(`INSERT INTO jobs (kind, tenant_id, payload, idempotency_key, run_after, max_attempts) VALUES ('send_broadcast',$1,'{}','k',now(),1)`, [t.id])), /row-level security|permission denied/);
    await assert.rejects(A((tx) => tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id) VALUES ($1, gen_random_uuid(), gen_random_uuid())`, [t.id])), /permission denied/);
    await assert.rejects(A((tx) => tx.query(`UPDATE tenants SET assistant_disabled_at = NULL`)), /permission denied/);
  });
});
