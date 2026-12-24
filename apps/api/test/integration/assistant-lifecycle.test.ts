/**
 * FT-2 Phase 4 fix round (gate reports 79 and 81): the turn lifecycle under concurrency and failure, against a real database.
 * Each test names the finding it pins and was run to fail once WITHOUT the fix (see the fix-round report).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { until } from '../helpers/until.ts';
import { clusterIsUp, connectSuperuser, untilLockWait, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import type { FakeLlm, FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';
import { LlmError } from '../../src/ports/llm.ts';
import type { LlmPort, LlmResult, ResponsesParams } from '../../src/ports/llm.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { addMessage, runInSavepoint, runTurn } from '../../src/domain/assistant/loop.ts';
import type { LoopDeps } from '../../src/domain/assistant/loop.ts';
import { beginTurn, clearConversation, readTurn, reapStaleTurns, requestCancel } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { purgeAssistantConversationsAllTenants } from '../../src/domain/assistant/retention.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';
import type { Db } from '../../src/db/pool.ts';

const KEY = Buffer.alloc(32, 9).toString('base64');
const svcCfg: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 30, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: 'gpt-6.2-sol', providerProject: 'proj', providerIdKeyId: 'k1' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const no = async (): Promise<string | null> => null;

/** A model whose reply the test releases by hand, and which can run a hook just before it answers (a cancel, a reap, a delete "during the call"). */
function gatedLlm(onAnswer?: () => Promise<void>) {
  const state = { gate: null as null | (() => void), arrived: false, next: null as null | LlmResult };
  const llm: LlmPort = {
    provider: 'fake',
    async respond(_p: ResponsesParams, { signal }) {
      state.arrived = true;
      await new Promise<void>((res, rej) => { state.gate = res; signal.addEventListener('abort', () => rej(new LlmError('cancelled')), { once: true }); });
      await onAnswer?.();
      return state.next!;
    },
  };
  const release = () => state.gate?.();
  const waitArrived = async () => { for (let i = 0; i < 200 && !state.arrived; i++) await sleep(5); assert.ok(state.arrived, 'the model call started'); };
  return { llm, state, release, waitArrived };
}
const text = (t: string): LlmResult => ({ status: 'completed', usage: { inputTokens: 100, cachedTokens: 0, cacheWrite30mTokens: 0, cacheWrite12hTokens: 0, outputTokens: 20, reasoningTokens: 0 },
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: t }] }] });
const toolCall = (name: string, args: unknown): LlmResult => ({ ...text(''), output: [{ type: 'function_call', call_id: 'call_x1', name, arguments: JSON.stringify(args) }] });

describe('assistant: turn lifecycle fixes (gates 79 and 81)', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let clock: ReturnType<typeof manualClock>; let storage: string;
  const mkDeps = (llm: LlmPort): LoopDeps => ({ db: ctx.db, clock,
    gateway: createGateway(llm, { model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' }),
    cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 6, cancelPollMs: 20 },
    env: { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } });
  let n = 0;
  const tenant = async (): Promise<SeededTenant> => seedTenant(ctx.db, `life${n++}`, storage);
  const begin = (t: SeededTenant, msg: string, cfg: ServiceConfig = svcCfg) => ctx.db.withTenant(t.id, (tx) =>
    beginTurn(tx, clock, cfg, { tenantId: t.id, userId: t.userId, displayName: 'Astro', plan: 'basic', text: msg, inSetupWindow: false, stageAddresses: no }), t.userId);
  const turnOf = async (t: SeededTenant, msg = 'שלום') => { const b = await begin(t, msg); if (b.kind !== 'turn') throw new Error('turn'); return b; };
  const ids = (t: SeededTenant, b: { conversationId: string; turnId: string }) => ({ tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId });
  const status = async (turnId: string) => (await su.query(`SELECT status::text AS s, outcome_code::text AS c FROM assistant_turns WHERE id = $1`, [turnId])).rows[0] as { s: string; c: string | null };
  const msgCount = async (convId: string) => Number((await su.query(`SELECT count(*) AS n FROM assistant_messages WHERE conversation_id = $1`, [convId])).rows[0].n);

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    ctx = await createTestDatabase('assistant_lifecycle', clock);
    su = await connectSuperuser(ctx.database);
    storage = await seedStorageAccount(ctx.db);
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  it('79 M1: a model call longer than the watchdog grace keeps its heartbeat; the reaper does not touch a live turn', async () => {
    const t = await tenant(); const g = gatedLlm(); g.state.next = text('סיימתי'); const b = await turnOf(t);
    const run = runTurn(mkDeps(g.llm), ids(t, b));
    await g.waitArrived();
    await clock.advance(40_000);                     // longer than the 30 s grace, inside the 90 s deadline
    // The poller beats in the call: its heartbeat reaches the new time.
    await until(async () => (await su.query(`SELECT 1 FROM assistant_turns WHERE id = $1 AND heartbeat_at >= $2`, [b.turnId, clock.now()])).rowCount === 1, 'a heartbeat');
    assert.equal(await ctx.db.withTenant(t.id, (tx) => reapStaleTurns(tx, clock, svcCfg, t.id, b.conversationId)), 0, 'a live turn is not reaped');
    g.release();
    assert.equal(await run, 'completed');
    assert.equal((await status(b.turnId)).s, 'completed');
  });

  it('79 M2: a turn reaped during the model call stops the loop: no history, no tool effects, no throw', async () => {
    const t = await tenant(); const b = await turnOf(t);
    const g = gatedLlm(async () => { await su.query(`UPDATE assistant_turns SET status = 'failed', outcome_code = 'deadline', finished_at = now() WHERE id = $1`, [b.turnId]); });
    g.state.next = toolCall('create_group', { name: 'לא אמורה להיווצר' });
    const before = await msgCount(b.conversationId);
    const run = runTurn(mkDeps(g.llm), ids(t, b)); await g.waitArrived(); g.release();
    assert.notEqual(await run, 'completed');
    assert.equal(await msgCount(b.conversationId), before, 'nothing written into a terminal turn\'s conversation');
    assert.equal((await su.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND name = 'לא אמורה להיווצר'`, [t.id])).rowCount, 0, 'the tool did not run');
    assert.deepEqual(await status(b.turnId), { s: 'failed', c: 'deadline' });
  });

  it('79 M2 + m2: a cancel between the model response and the tool stops the turn as cancelled, and the tool does not run', async () => {
    const t = await tenant(); const b = await turnOf(t);
    const g = gatedLlm(async () => { await su.query(`UPDATE assistant_turns SET cancel_requested_at = now() WHERE id = $1`, [b.turnId]); });
    g.state.next = toolCall('create_group', { name: 'גם לא זו' });
    const run = runTurn(mkDeps(g.llm), ids(t, b)); await g.waitArrived(); g.release();
    assert.equal(await run, 'cancelled');
    assert.equal((await su.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND name = 'גם לא זו'`, [t.id])).rowCount, 0);
    assert.equal((await status(b.turnId)).s, 'cancelled');
    assert.equal((await su.query(`SELECT 1 FROM assistant_messages WHERE conversation_id = $1 AND role = 'assistant'`, [b.conversationId])).rowCount, 0, 'the response of a cancelled turn is not persisted');
  });

  it('79 M2 + m6: the conversation deleted during the call: no FK error escapes runTurn, which resolves', async () => {
    const t = await tenant(); const b = await turnOf(t);
    const g = gatedLlm(async () => { await su.query(`DELETE FROM assistant_conversations WHERE id = $1`, [b.conversationId]); });
    g.state.next = toolCall('create_group', { name: 'אחרי מחיקה' });
    const run = runTurn(mkDeps(g.llm), ids(t, b)); await g.waitArrived(); g.release();
    assert.equal(await run, 'internal');
    assert.equal((await su.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND name = 'אחרי מחיקה'`, [t.id])).rowCount, 0);
    assert.ok(Number((await su.query(`SELECT count(*) AS n FROM assistant_usage WHERE tenant_id = $1 AND outcome = 'ok'`, [t.id])).rows[0].n) >= 1, 'the money spent is still in the ledger');
  });

  it('79 M2: an unexpected failure inside the loop never escapes runTurn: the turn is finished as internal', async () => {
    const t = await tenant(); const b = await turnOf(t);
    const deps = mkDeps(createFakeLlm()); deps.gateway = { ...deps.gateway, build: () => { throw new Error('boom'); } };
    assert.equal(await runTurn(deps, ids(t, b)), 'internal');
    assert.deepEqual(await status(b.turnId), { s: 'failed', c: 'internal' });
  });

  it('79 m3: a tool\'s effect, its tool_result and its events commit together (one tool_result per call, effect present)', async () => {
    const t = await tenant(); const fake: FakeLlm = createFakeLlm(); const b = await turnOf(t);
    fake.script.push({ kind: 'tool', name: 'create_group', args: { name: 'קבוצה אטומית' }, callId: 'call_a1' } satisfies FakeStep, { kind: 'text', text: 'בוצע' });
    assert.equal(await runTurn(mkDeps(fake), ids(t, b)), 'completed');
    assert.equal((await su.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND name = 'קבוצה אטומית'`, [t.id])).rowCount, 1);
    assert.equal((await su.query(`SELECT 1 FROM assistant_messages WHERE conversation_id = $1 AND role = 'tool_result' AND content->>'call_id' = 'call_a1'`, [b.conversationId])).rowCount, 1);
    assert.equal((await su.query(`SELECT 1 FROM assistant_turn_events WHERE turn_id = $1 AND kind = 'effect'`, [b.turnId])).rowCount, 1);
  });

  it('79 M3: a diverted message while a turn runs is refused (overloaded), not a 500, and writes nothing', async () => {
    const t = await tenant(); const b = await turnOf(t); const before = await msgCount(b.conversationId);
    await assert.rejects(begin(t, 'המספר שלו 054-7765432'), (e: unknown) => (e as { code?: string }).code === 'overloaded');
    assert.equal(await msgCount(b.conversationId), before);
    assert.equal(Number((await su.query(`SELECT count(*) AS n FROM assistant_turns WHERE conversation_id = $1`, [b.conversationId])).rows[0].n), 1);
  });

  it('79 M3: three concurrent writers (addMessage loops) to one conversation never collide on seq', async () => {
    const t = await tenant(); const b = await turnOf(t);
    const writer = (tag: string) => ctx.db.withTenant(t.id, async (tx) => { for (let i = 0; i < 15; i++) await addMessage(tx, clock, t.id, b.conversationId, 'notice', { tag, i }); });
    await Promise.all([writer('a'), writer('b'), writer('c')]);
    const r = await su.query(`SELECT seq FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq`, [b.conversationId]);
    assert.deepEqual(r.rows.map((x) => x.seq), Array.from({ length: r.rowCount! }, (_, i) => i + 1), 'seq is contiguous and unique');
  });

  it('79 m4: changing the model while a turn runs does not archive the conversation or open a second turn', async () => {
    const t = await tenant(); const b = await turnOf(t);
    await assert.rejects(begin(t, 'שלום שוב', { ...svcCfg, model: 'other-model' }), (e: unknown) => (e as { code?: string }).code === 'overloaded');
    assert.equal(Number((await su.query(`SELECT count(*) AS n FROM assistant_turns WHERE tenant_id = $1 AND status = 'running'`, [t.id])).rows[0].n), 1);
    assert.equal((await su.query(`SELECT status::text AS s FROM assistant_conversations WHERE id = $1`, [b.conversationId])).rows[0].s, 'active');
  });

  it('81 M1 + 79 m6: DELETE is refused while a turn runs, and the turns-per-hour count survives a delete', async () => {
    const t = await tenant(); const cfg = { ...svcCfg, turnsPerHour: 2 };
    const del = () => ctx.db.withTenant(t.id, (tx) => clearConversation(tx, clock, cfg, { tenantId: t.id, userId: t.userId }), t.userId);
    const live = await begin(t, 'ראשונה', cfg); if (live.kind !== 'turn') throw new Error('turn');
    await assert.rejects(del(), (e: unknown) => (e as { code?: string }).code === 'overloaded');
    const fake = createFakeLlm([{ kind: 'text', text: 'אחת' }]);
    assert.equal(await runTurn(mkDeps(fake), ids(t, live)), 'completed');
    await del();
    const second = await begin(t, 'שנייה', cfg); if (second.kind !== 'turn') throw new Error('turn');
    fake.script.push({ kind: 'text', text: 'שתיים' });
    assert.equal(await runTurn(mkDeps(fake), ids(t, second)), 'completed');
    await del();
    await assert.rejects(begin(t, 'שלישית', cfg), (e: unknown) => (e as { code?: string }).code === 'rate_limited', 'two model turns in the hour, however often the conversation was deleted');
  });

  it('81 M2 + 79 m5: an aborted, failed or timed-out call is ledgered pessimistically; a 429 is not', async () => {
    const t = await tenant(); const rows = async () => (await su.query(`SELECT outcome, cost_micros::int AS c FROM assistant_usage WHERE tenant_id = $1 ORDER BY id`, [t.id])).rows;
    const fake = createFakeLlm([{ kind: 'fail', code: 'provider_unavailable', retryable: true }]);
    let b = await turnOf(t); await runTurn(mkDeps(fake), ids(t, b));
    fake.script.push({ kind: 'fail', code: 'rate_limited', retryable: true });
    await ctx.db.withTenant(t.id, (tx) => tx.query(`UPDATE assistant_conversations SET status = 'archived' WHERE id = $1`, [b.conversationId]));
    b = await turnOf(t); await runTurn(mkDeps(fake), ids(t, b));
    fake.script.push({ kind: 'hang' });
    const asked = fake.requests.length;
    b = await turnOf(t); const run = runTurn(mkDeps(fake), ids(t, b)); await until(() => fake.requests.length > asked, 'the model call');   // the call is on its way
    await ctx.db.withTenant(t.id, (tx) => requestCancel(tx, clock, t.id, b.turnId, t.userId));
    assert.equal(await run, 'cancelled');
    const r = await rows();
    assert.deepEqual(r.map((x) => x.outcome), ['provider_unavailable', 'cancelled'], 'timeout/5xx/abort are ledgered; the 429 left no row');
    assert.ok(r.every((x) => x.c > 0), 'with a cost, so the caps see them');
  });

  it('85 m2: a reaper holding the conversation lock makes the loop\'s guard WAIT, then stop cleanly (lock order conversation, then turn)', async () => {
    const t = await tenant(); const b = await turnOf(t);
    const g = gatedLlm(); g.state.next = toolCall('create_group', { name: 'לא תיווצר אחרי הניקוי' });
    const before = await msgCount(b.conversationId);
    const run = runTurn(mkDeps(g.llm), ids(t, b)); await g.waitArrived();
    let commit!: () => void; const hold = new Promise<void>((r) => { commit = r; });
    let locked!: () => void; const gotLock = new Promise<void>((r) => { locked = r; });
    // What the reaper does: conversation lock first, then ends the turn, and keeps its transaction open.
    const reaper = ctx.db.withTenant(t.id, async (tx) => {
      await tx.query(`SELECT 1 FROM assistant_conversations WHERE id = $1 FOR UPDATE`, [b.conversationId]);
      await tx.query(`UPDATE assistant_turns SET status = 'failed', outcome_code = 'deadline', finished_at = $2 WHERE id = $1`, [b.turnId, clock.now()]);
      locked(); await hold;
    });
    await gotLock;
    g.release();                                        // the model answers; the loop's guard now needs the conversation lock
    let settled = false; void run.then(() => { settled = true; });
    await untilLockWait(su);
    assert.equal(settled, false, 'the loop is waiting on the reaper\'s lock, not racing past it');
    assert.equal(await msgCount(b.conversationId), before, 'nothing was written while the reaper held the lock');
    commit(); await reaper;
    assert.notEqual(await run, 'completed');
    assert.equal(await msgCount(b.conversationId), before, 'after the reaper committed the guard saw a finished turn and wrote nothing');
    assert.equal((await su.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND name = 'לא תיווצר אחרי הניקוי'`, [t.id])).rowCount, 0, 'the tool did not run');
    assert.deepEqual(await status(b.turnId), { s: 'failed', c: 'deadline' });
  });

  it('85 m1: the reaper looks WITHOUT a lock first: a poll of a healthy turn does not queue behind the loop\'s conversation lock; a stale one does lock, and ends the turn', async () => {
    const t = await tenant(); const b = await turnOf(t);
    let commit!: () => void; const hold = new Promise<void>((r) => { commit = r; });
    let locked!: () => void; const gotLock = new Promise<void>((r) => { locked = r; });
    const loopTx = ctx.db.withAssistant(t.id, b.conversationId, async (tx) => {      // the loop's tool transaction
      await tx.query(`SELECT 1 FROM assistant_conversations WHERE id = $1 FOR UPDATE`, [b.conversationId]); locked(); await hold;
    });
    await gotLock;
    const quick = await Promise.race([
      ctx.db.withTenant(t.id, (tx) => reapStaleTurns(tx, clock, svcCfg, t.id, b.conversationId)).then((n) => ({ n })),
      untilLockWait(su)]);
    assert.deepEqual(quick, { n: 0 }, 'nothing stale: answered at once, without waiting for the lock');
    await clock.advance(200_000);                                                       // now the turn is past deadline + grace
    let done = false; const slow = ctx.db.withTenant(t.id, (tx) => reapStaleTurns(tx, clock, svcCfg, t.id, b.conversationId)).then((n) => { done = true; return n; });
    await untilLockWait(su);
    assert.equal(done, false, 'a stale turn needs the conversation lock, so it waits for the loop\'s transaction');
    commit(); await loopTx;
    assert.equal(await slow, 1);
    assert.deepEqual(await status(b.turnId), { s: 'failed', c: 'deadline' });
  });

  it('85 m8: the poller never has two ticks in flight, however slow the database', async () => {
    const t = await tenant(); const b = await turnOf(t);
    let inFlight = 0; let peak = 0; let ticks = 0;
    const slowDb = { ...ctx.db, withAssistant: <T>(tid: string, cid: string | null, fn: (tx: any) => Promise<T>) => ctx.db.withAssistant(tid, cid, (tx) => fn(new Proxy(tx, { get(target: any, prop) {
      if (prop !== 'query') return target[prop];
      return async (sql: string, params?: unknown[]) => {
        if (!String(sql).includes('RETURNING cancel_requested_at AS c')) return target.query(sql, params);
        inFlight++; ticks++; peak = Math.max(peak, inFlight);
        try { await sleep(120); return await target.query(sql, params); } finally { inFlight--; }
      };
    } })) as any) } as unknown as Db;
    const g = gatedLlm(); g.state.next = text('סיימתי');
    const run = runTurn({ ...mkDeps(g.llm), db: slowDb }, ids(t, b)); await g.waitArrived();
    await until(() => ticks >= 5, 'five ticks');             // a 20 ms interval against a 120 ms tick: six attempts for each
    g.release();
    assert.equal(await run, 'completed');
    assert.ok(ticks >= 3, `the poller ran (${ticks})`);
    assert.equal(peak, 1, 'one tick at a time');
  });

  it('85 m3: migration 0345: an assistant test send records the CONVERSATION\'s user as requester; a foreign-tenant or unset conversation gives NULL', async () => {
    const a = await tenant(); const other = await tenant();
    const ba = await turnOf(a); const bo = await turnOf(other);
    const send = (tenantId: string, conversationId: string | null, at: string) => ctx.db.withAssistant(tenantId, conversationId, (tx) =>
      tx.query(`INSERT INTO test_sends (tenant_id, source_kind, source_id, requested_at) VALUES ($1,'neutral',NULL,$2)`, [tenantId, new Date(at)]));
    const read = async (tenantId: string, at: string) => (await su.query(`SELECT requested_by::text AS by, requested_by_user_id AS u, verified_address_id AS v FROM test_sends WHERE tenant_id = $1 AND requested_at = $2`, [tenantId, new Date(at)])).rows;
    await send(a.id, ba.conversationId, '2026-09-07T10:00:00Z');
    assert.deepEqual(await read(a.id, '2026-09-07T10:00:00Z'), [{ by: 'assistant', u: a.userId, v: null }], 'own conversation: its user, never an address');
    await send(a.id, bo.conversationId, '2026-09-07T10:01:00Z');                       // a conversation of ANOTHER tenant
    assert.deepEqual(await read(a.id, '2026-09-07T10:01:00Z'), [{ by: 'assistant', u: null, v: null }], 'foreign-tenant conversation: NULL');
    await send(a.id, null, '2026-09-07T10:02:00Z');                                    // no conversation context
    assert.deepEqual(await read(a.id, '2026-09-07T10:02:00Z'), [{ by: 'assistant', u: null, v: null }], 'unset: NULL, the job fails closed');
    await send(a.id, '00000000-0000-4000-8000-0000000000aa', '2026-09-07T10:03:00Z');  // an id that is no conversation
    assert.deepEqual(await read(a.id, '2026-09-07T10:03:00Z'), [{ by: 'assistant', u: null, v: null }], 'unknown conversation: NULL');
  });

  it('84 N-6: a message with NUL or a lone surrogate is stored without them (no 500, nothing poisoned)', async () => {
    const t = await tenant();
    const b = await begin(t, 'שלום\u0000 עולם\ud800 ו\udc00טוב\ud83d\ude00'); if (b.kind !== 'turn') throw new Error('turn');
    const row = (await su.query(`SELECT content->>'text' AS t FROM assistant_messages WHERE conversation_id = $1 AND role = 'owner'`, [b.conversationId])).rows[0];
    assert.equal(row.t, 'שלום עולם וטוב\ud83d\ude00');
    await assert.rejects(begin(await tenant(), '\u0000\ud800 '), (e: unknown) => (e as { code?: string }).code === 'context_too_long', 'only such characters: refused cleanly, not a crash');
  });

  it('81 L4 / 79 m7: a turn is readable and cancellable only by its own conversation\'s user', async () => {
    const t = await tenant(); const b = await turnOf(t); const stranger = '00000000-0000-4000-8000-000000000001';
    assert.equal(await ctx.db.withTenant(t.id, (tx) => readTurn(tx, t.id, b.turnId, 0, stranger)), null);
    assert.equal(await ctx.db.withTenant(t.id, (tx) => requestCancel(tx, clock, t.id, b.turnId, stranger)), false);
    assert.ok(await ctx.db.withTenant(t.id, (tx) => readTurn(tx, t.id, b.turnId, 0, t.userId)));
    assert.equal(await ctx.db.withTenant(t.id, (tx) => requestCancel(tx, clock, t.id, b.turnId, t.userId)), true);
  });

  it('81 L6: the assistant role cannot update or delete the cost ledger, but can still insert and read it', async () => {
    const t = await tenant(); const b = await turnOf(t);
    await runTurn(mkDeps(createFakeLlm([{ kind: 'text', text: 'x' }])), ids(t, b));
    const A = <T>(fn: (tx: import('../../src/db/pool.ts').Tx) => Promise<T>) => ctx.db.withAssistant(t.id, b.conversationId, fn);
    await assert.rejects(A((tx) => tx.query(`UPDATE assistant_usage SET cost_micros = 0`)), /permission denied/);
    await assert.rejects(A((tx) => tx.query(`DELETE FROM assistant_usage`)), /permission denied/);
    assert.ok((await A((tx) => tx.query(`SELECT 1 FROM assistant_usage`))).rowCount! >= 1);
  });

  it('79 m1: one tenant throwing does not stop the retention sweep for the others; the failure is reported at the end', async () => {
    const good = await tenant(); const bad = await tenant();
    const old = new Date(clock.now().getTime() - 91 * 86_400_000);
    for (const x of [bad, good]) await su.query(
      `INSERT INTO assistant_conversations (tenant_id, user_id, model, prompt_version, provider_project, provider_id_key_id, status, created_at, last_active_at) VALUES ($1,$2,'m','p','proj','k1','archived',$3,$3)`, [x.id, x.userId, old]);
    const db: Db = { ...ctx.db, withTenant: ((id: string, fn: never, u?: string | null) => id === bad.id ? Promise.reject(new Error('tenant exploded')) : ctx.db.withTenant(id, fn, u)) as Db['withTenant'] };
    const logged: string[] = [];
    await assert.rejects(purgeAssistantConversationsAllTenants(db, 90, clock.now(), (l) => logged.push(String(l['tenantId']))),
      (e: unknown) => e instanceof AggregateError && e.message.includes(bad.id));
    assert.equal((await su.query(`SELECT 1 FROM assistant_conversations WHERE tenant_id = $1`, [good.id])).rowCount, 0, 'the healthy tenant was still purged');
    assert.deepEqual(logged, [bad.id]);
  });

  // ---- QA 80 -------------------------------------------------------------------------------------------------------------

  it('QA m-4: a tool result that fails its allow-list rolls the tool\'s writes back', async () => {
    const t = await tenant(); const b = await turnOf(t);
    const A = <T>(fn: (tx: import('../../src/db/pool.ts').Tx) => Promise<T>) => ctx.db.withAssistant(t.id, b.conversationId, fn);
    const mk = (name: string, keep: boolean) => A((tx) => runInSavepoint(tx, async () => { await tx.query(`INSERT INTO groups (tenant_id, name) VALUES ($1,$2)`, [t.id, name]); return { ok: keep }; }, (x) => x.ok));
    await mk('נשמרת', true); await mk('בוטלה', false);
    const g = await su.query(`SELECT name FROM groups WHERE tenant_id = $1 ORDER BY name`, [t.id]);
    assert.deepEqual(g.rows.map((r) => r.name), ['נשמרת']);
  });

  it('QA m-9: running out of model calls ends the turn as internal (not context_too_long); a diverted exchange refreshes last_active_at', async () => {
    const t = await tenant(); const b = await turnOf(t);
    const loopy = createFakeLlm(Array.from({ length: 8 }, (): FakeStep => ({ kind: 'tool', name: 'get_setup_state', args: {} })));
    const deps = mkDeps(loopy); deps.cfg = { ...deps.cfg, maxLlmCalls: 3 };
    assert.equal(await runTurn(deps, ids(t, b)), 'internal');
    assert.deepEqual(await status(b.turnId), { s: 'failed', c: 'internal' });
    // diverted-only exchange
    const u = await tenant(); const a = await turnOf(u);
    await runTurn(mkDeps(createFakeLlm([{ kind: 'text', text: 'x' }])), ids(u, a));
    const old = (await su.query(`SELECT last_active_at FROM assistant_conversations WHERE id = $1`, [a.conversationId])).rows[0].last_active_at as Date;
    await clock.advance(3_600_000);
    const d = await begin(u, 'המספר שלו 054-7765432'); assert.equal(d.kind, 'diverted');
    const now = (await su.query(`SELECT last_active_at FROM assistant_conversations WHERE id = $1`, [a.conversationId])).rows[0].last_active_at as Date;
    assert.ok(now.getTime() > old.getTime());
  });

  it('QA M-3: concurrent first-ever messages: exactly one turn, the others refused with the running turn id (no raw unique violation)', async () => {
    const t = await tenant();
    const rs = await Promise.allSettled([1, 2, 3].map((k) => begin(t, `הודעה ${k}`)).map((p) => p));
    const ok = rs.filter((r) => r.status === 'fulfilled'); const bad = rs.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(ok.length, 1);
    assert.equal(bad.length, 2);
    for (const r of bad) { assert.equal((r.reason as { code?: string }).code, 'overloaded', String(r.reason)); assert.ok((r.reason as { detail?: { turnId?: string } }).detail?.turnId, 'names the running turn'); }
  });

  /** FT2-AC-5 (doc 20 section 6.10): what may differ between two tenants' requests, as a list of violations. */
  const SHARED_TOP = ['tools', 'model', 'tool_choice', 'parallel_tool_calls', 'reasoning', 'max_output_tokens', 'store', 'include', 'prompt_cache_options'];
  function isolationViolations(a: ResponsesParams, b: ResponsesParams, secretsA: string[], secretsB: string[]): string[] {
    const out: string[] = []; const A = a as unknown as Record<string, unknown>; const B = b as unknown as Record<string, unknown>;
    for (const k of SHARED_TOP) if (JSON.stringify(A[k]) !== JSON.stringify(B[k])) out.push(`top-level ${k} differs`);
    if (JSON.stringify(a.input[0]) !== JSON.stringify(b.input[0])) out.push('input[0] (shared prefix) differs');
    const differing = Object.keys({ ...A, ...B }).filter((k) => k !== 'input' && JSON.stringify(A[k]) !== JSON.stringify(B[k])).sort();
    if (JSON.stringify(differing) !== JSON.stringify(['prompt_cache_key', 'safety_identifier'])) out.push(`differing top-level fields: ${differing.join(',')}`);
    for (const k of ['prompt_cache_key', 'safety_identifier']) if (!/^[0-9a-f]{64}$/.test(String(A[k]))) out.push(`${k} is not a 64-hex HMAC`);
    const shared = JSON.stringify([a.tools, a.input[0]]);
    for (const v of [...secretsA, ...secretsB]) if (shared.includes(v)) out.push(`tenant value in the shared prefix: ${v}`);
    for (const v of secretsB) if (JSON.stringify(a).includes(v)) out.push(`tenant B value in A's request: ${v}`);
    for (const v of secretsA) if (JSON.stringify(b).includes(v)) out.push(`tenant A value in B's request: ${v}`);
    return out;
  }

  it('QA M-6 / FT2-AC-5: two tenants\' requests share byte-identical tools and system prompt; only the HMAC fields differ; no tenant value crosses', async () => {
    const x = await tenant(); const y = await tenant(); const fake = createFakeLlm();
    const nameX = 'ZZXNAME-חנות-אקס'; const nameY = 'ZZYNAME-חנות-וואי';
    for (const [tn, nm] of [[x, nameX], [y, nameY]] as const) {
      const b = await ctx.db.withTenant(tn.id, (tx) => beginTurn(tx, clock, svcCfg, { tenantId: tn.id, userId: tn.userId, displayName: nm, plan: 'basic', text: 'שלום', inSetupWindow: false, stageAddresses: no }), tn.userId);
      if (b.kind !== 'turn') throw new Error('turn');
      assert.equal(await runTurn(mkDeps(fake), ids(tn, b)), 'completed');
    }
    const [ra, rb] = fake.requests as [ResponsesParams, ResponsesParams];
    assert.deepEqual(isolationViolations(ra, rb, [nameX], [nameY]), []);
    assert.ok(JSON.stringify(ra.input.slice(1)).includes(nameX), 'the tenant-specific bytes are in input[1..]');
    // Negative controls: the check does fail on each fixture the design names.
    const leaky = structuredClone(ra); (leaky.input[0] as Record<string, unknown>)['content'] = `${JSON.stringify((leaky.input[0] as Record<string, unknown>)['content'])} ${nameX}`;
    assert.ok(isolationViolations(leaky, rb, [nameX], [nameY]).length > 0, 'a display name in the system prompt is caught');
    const rawKey = structuredClone(ra) as unknown as Record<string, unknown>; rawKey['prompt_cache_key'] = x.id;
    assert.ok(isolationViolations(rawKey as unknown as ResponsesParams, rb, [nameX], [nameY]).length > 0, 'a raw tenant id as the cache key is caught');
  });

  it('QA M-6 / doc 20 section 6.8: the rebuilt input of call n is a byte prefix of call n+1 across tool calls and turns', async () => {
    const t = await tenant(); const fake = createFakeLlm([
      { kind: 'tool', name: 'create_group', args: { name: 'קבוצת מבחן' } }, { kind: 'tool', name: 'get_setup_state', args: {} }, { kind: 'text', text: 'סיימתי' },
      { kind: 'text', text: 'תשובה שנייה' }]);
    const first = await turnOf(t, 'תיצור קבוצה'); assert.equal(await runTurn(mkDeps(fake), ids(t, first)), 'completed');
    const second = await turnOf(t, 'ועוד שאלה'); assert.equal(await runTurn(mkDeps(fake), ids(t, second)), 'completed');
    assert.equal(fake.requests.length, 4);
    for (let n = 0; n + 1 < fake.requests.length; n++) {
      const a = fake.requests[n]!.input; const b = fake.requests[n + 1]!.input;
      assert.ok(b.length > a.length, `call ${n + 1} adds items`);
      a.forEach((item, i) => assert.equal(JSON.stringify(b[i]), JSON.stringify(item), `call ${n}: input[${i}] is byte-identical in call ${n + 1}`));
    }
  });
});
