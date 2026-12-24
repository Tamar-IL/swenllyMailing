/**
 * apps/api/src/domain/assistant/loop.ts — one owner turn, run as the assistant principal (doc 20 sections 6.2, 6.11).
 *
 * Rules kept here: NO transaction is open across a model call (every database step is its own short `withAssistant`);
 * every write to the turn row is conditional on `status = 'running'`, so a reaped turn cannot be revived; EVERY write to the
 * history or the events first takes the conversation row lock and then the turn row lock and re-checks `running` in that same
 * transaction (`guard`), so a cancel, a deadline, a reap or a conversation delete between a model response and its writes stops
 * the loop cleanly instead of corrupting history (lock order is always conversation, then turn: the reaper and `addMessage` follow it);
 * a 90 s deadline (injected clock for the stored time, a real timer for the in-flight abort); a poller that carries both the cancel
 * check and the heartbeat DURING the model call (doc 20 section 6.11); a bound on model calls. `runTurn` never throws.
 */
import type { Db, Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import { AssistantError } from './errors.ts';
import type { AssistantErrorCode } from './errors.ts';
import type { Gateway } from './gateway.ts';
import { checkControls } from './controls.ts';
import { checkCostCaps, recordUsage } from './cost.ts';
import { boundToolOutput, CONVERSATION_TOO_LONG_REPLY, danglingCallIds, INTERRUPTED_OUTPUT, isUnreplayableReasoning, neutralizeResponse, rebuildInput } from './history.ts';
import type { MessageRow } from './history.ts';
import { ASSISTANT_TOOLS } from './prompt/index.ts';
import { runTool } from './tools/registry.ts';
import type { ToolRun } from './tools/registry.ts';
import type { ToolEnv } from './tools/registry.ts';
import type { SetupMode } from '../setup/state.ts';
import { auditAssistant } from './auditAssistant.ts';
import { issuedIds, scrubItem } from './egressGuard.ts';
import { CONVERSATION_RESTARTED_REPLY, REPLY_GUARD_REPLY, RULING_REPLY } from './prompt/index.ts';
import { routeResponse } from './router.ts';
import { guardReply, messageText } from './replyGuard.ts';
import type { ModelClass } from '../../lib/assistantConfig.ts';
import type { LlmResult } from '../../ports/llm.ts';

export type LoopConfig = { enabled: boolean; platformDailyBudgetMicros: number; maxLlmCalls: number; cancelPollMs: number };
export type LoopDeps = { db: Db; clock: Clock; gateway: Gateway; cfg: LoopConfig; env: ToolEnv; log?: (line: Record<string, string | number | boolean>) => void };

type TurnRow = { status: string; deadline_at: Date; cancel_requested_at: Date | null; cap_daily_microusd: string; cap_monthly_microusd: string; upgrade_available: boolean; user_id: string; key_id: string };

const hasRefusal = (item: Readonly<Record<string, unknown>>): boolean =>
  item['type'] === 'message' && Array.isArray(item['content']) && (item['content'] as { type?: unknown }[]).some((c) => c?.type === 'refusal');

/**
 * The ONE predicate "this response is discarded by the router". The ledger outcome (`discarded_route`, critic 98 m-3) and the reroute
 * itself both ask it, after the same status and refusal checks that end the turn, so they cannot disagree.
 */
const isDiscardedByRouter = (res: LlmResult, modelClass: ModelClass, routed: boolean): boolean =>
  res.status === 'completed' && !res.output.some(hasRefusal) && routeResponse({ current: modelClass, routed, output: res.output }) === 'reroute_to_draft';

const nextSeq = `(SELECT COALESCE(max(seq), 0) + 1 FROM assistant_messages WHERE conversation_id = $2)`;

/**
 * Appends one history row. `seq` is `max + 1`, so the allocation is serialised by the conversation row lock taken here (a no-op
 * when the caller already holds it): the loop, the reaper and the owner's POST all go through this, and none can collide on
 * `UNIQUE (conversation_id, seq)`.
 */
export async function addMessage(tx: Tx, clock: Clock, tenantId: string, conversationId: string, role: MessageRow['role'], content: unknown, model: string | null = null): Promise<void> {
  await tx.query(`SELECT 1 FROM assistant_conversations WHERE id = $1 FOR UPDATE`, [conversationId]);
  await tx.query(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at, model) VALUES ($1,$2,${nextSeq},$3::assistant_message_role,$4::jsonb,$5,$6)`,
    [tenantId, conversationId, role, JSON.stringify(content), clock.now(), model]);
}

export async function addEvent(tx: Tx, clock: Clock, tenantId: string, turnId: string, e: { kind: 'effect' | 'card' | 'error'; effect?: string; refId?: string | null; cardKind?: string; code?: AssistantErrorCode }): Promise<void> {
  await tx.query(
    `INSERT INTO assistant_turn_events (tenant_id, turn_id, seq, kind, effect, ref_id, card_kind, code, at)
     VALUES ($1,$2,(SELECT COALESCE(max(seq),0)+1 FROM assistant_turn_events WHERE turn_id = $2),$3::assistant_event_kind,$4::assistant_effect,$5,$6,$7::assistant_error_code,$8)`,
    [tenantId, turnId, e.kind, e.effect ?? null, e.refId ?? null, e.cardKind ?? null, e.code ?? null, clock.now()]);
}

/** The tool runs inside a savepoint: a throw, or a result that did not pass (`keep` false: its allow-list rejected it), undoes its writes. */
export async function runInSavepoint<T>(tx: Tx, fn: () => Promise<T>, keep: (x: T) => boolean): Promise<T> {
  await tx.query('SAVEPOINT tool_call');
  try {
    const x = await fn();
    if (!keep(x)) await tx.query('ROLLBACK TO SAVEPOINT tool_call');
    await tx.query('RELEASE SAVEPOINT tool_call'); return x;
  }
  catch (e) { await tx.query('ROLLBACK TO SAVEPOINT tool_call'); throw e; }
}

type Why = 'deadline' | 'cancelled' | 'lost';
type Guard = 'ok' | 'cancelled' | 'deadline' | 'gone';

/** Never throws: a failure anywhere in the loop is `internal`, and the turn is finished as such when the database allows. */
/** `setupMode` is the owner's EFFECTIVE setup mode when the turn began (read by the owner's POST: the assistant role cannot read `setup_preferences`). */
export type TurnIds = { tenantId: string; conversationId: string; turnId: string; setupMode?: SetupMode | undefined };

export async function runTurn(deps: LoopDeps, ids: TurnIds): Promise<AssistantErrorCode | 'completed'> {
  try { return await runTurnUnsafe(deps, ids); }
  catch (err) { deps.log?.({ event: 'assistant.turn_crashed', err: err instanceof Error ? err.name : 'error' }); return 'internal'; }
}

async function runTurnUnsafe(deps: LoopDeps, ids: TurnIds): Promise<AssistantErrorCode | 'completed'> {
  const { db, clock, gateway, cfg } = deps; const { tenantId, conversationId, turnId } = ids;
  const A = <T>(fn: (tx: Tx) => Promise<T>) => db.withAssistant(tenantId, conversationId, fn);

  const turn = await A(async (tx) => (await tx.query<TurnRow>(
    `SELECT t.status::text AS status, t.deadline_at, t.cancel_requested_at, t.cap_daily_microusd::text, t.cap_monthly_microusd::text, t.upgrade_available, c.user_id, c.provider_id_key_id AS key_id
       FROM assistant_turns t JOIN assistant_conversations c ON c.id = t.conversation_id WHERE t.id = $1`, [turnId])).rows[0]);
  if (!turn || turn.status !== 'running') return 'internal';
  const caps = { dailyMicros: Number(turn.cap_daily_microusd), monthlyMicros: Number(turn.cap_monthly_microusd), upgradeAvailable: turn.upgrade_available };

  const ctl = new AbortController();
  let whyNow: Why | null = null;
  const why = (): Why | null => whyNow;
  const abort = (w: Why) => { if (!whyNow) { whyNow = w; ctl.abort(); } };
  const remaining = Math.max(0, turn.deadline_at.getTime() - clock.now().getTime());
  const timer = setTimeout(() => abort('deadline'), remaining);
  // The poller is also the heartbeat: it runs for the whole turn, so a legitimate 30-90 s model call keeps `heartbeat_at` fresh and
  // the watchdog never reaps a live turn, while a dead process (no poller) is still reaped after the grace (doc 20 section 6.11).
  // One tick at a time (review 85 m8): a slow database must not stack a connection per tick, so a tick is skipped while the last runs.
  let polling = false;
  const poller = setInterval(() => {
    if (polling) return;
    polling = true;
    A((tx) => tx.query<{ c: Date | null }>(`UPDATE assistant_turns SET heartbeat_at = $2 WHERE id = $1 AND status = 'running' RETURNING cancel_requested_at AS c`, [turnId, clock.now()]))
      .then((r) => { if (!r.rows[0]) abort('lost'); else if (r.rows[0].c) abort('cancelled'); })
      .catch(() => undefined)
      .finally(() => { polling = false; });
  }, cfg.cancelPollMs);
  poller.unref?.(); timer.unref?.();
  if (turn.cancel_requested_at) abort('cancelled');

  /** Conversation lock, then turn lock, then the checks, all in the caller's transaction. A write that follows is atomic with them. */
  const guard = async (tx: Tx): Promise<Guard> => {
    const c = await tx.query(`SELECT 1 FROM assistant_conversations WHERE id = $1 FOR UPDATE`, [conversationId]);
    if (c.rowCount === 0) return 'gone';
    const t = await tx.query<{ c: Date | null }>(`SELECT cancel_requested_at AS c FROM assistant_turns WHERE id = $1 AND status = 'running' FOR UPDATE`, [turnId]);
    if (!t.rows[0]) return 'gone';
    if (t.rows[0].c || why() === 'cancelled') return 'cancelled';
    if (why() === 'deadline' || clock.now().getTime() >= turn.deadline_at.getTime()) return 'deadline';
    return 'ok';
  };

  /**
   * `restart` (review 82 M-4): the tripwire fired on content that is ALREADY persisted (every request replays the history), so the
   * conversation can never send another request. It is archived in the same transaction that ends the turn, and the owner is told, by a
   * fixed notice on this turn, that a new conversation started; their next message opens a clean one. `too_long` (RT91-01) is the same
   * recovery for a history over the input budget, or one the provider refused for its size: the same history would fail every time. `history`
   * (critic 98 S-4) is the same again for a history the provider refuses for its PAIRING (a missing reasoning item, an unknown item id).
   */
  const finish = async (code: AssistantErrorCode | null, restart: false | 'egress' | 'too_long' | 'history' = false): Promise<AssistantErrorCode | 'completed'> => {
    const status = code === null ? 'completed' : code === 'cancelled' ? 'cancelled' : 'failed';
    await A(async (tx) => {
      const lock = await tx.query(`SELECT 1 FROM assistant_conversations WHERE id = $1 FOR UPDATE`, [conversationId]);
      if (lock.rowCount === 0) return;                                         // the conversation was deleted: nothing left to write to
      const up = await tx.query(`UPDATE assistant_turns SET status = $2::assistant_turn_status, finished_at = $3, outcome_code = $4::assistant_error_code
                                   WHERE id = $1 AND status = 'running'`, [turnId, status, clock.now(), code]);
      if (up.rowCount === 0) return;                                           // reaped or already finished: write nothing more
      const rows = (await tx.query<MessageRow>(`SELECT seq, role::text AS role, content FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq`, [conversationId])).rows;
      for (const id of danglingCallIds(rows)) await addMessage(tx, clock, tenantId, conversationId, 'tool_result', { call_id: id, output: INTERRUPTED_OUTPUT });
      if (code) await addEvent(tx, clock, tenantId, turnId, { kind: 'error', code });
      if (restart) {
        await addMessage(tx, clock, tenantId, conversationId, 'notice', { reply: restart === 'too_long' ? CONVERSATION_TOO_LONG_REPLY : CONVERSATION_RESTARTED_REPLY, turn_id: turnId });
        await tx.query(`UPDATE assistant_conversations SET status = 'archived' WHERE id = $1`, [conversationId]);
      }
      const fx = await tx.query<{ effect: string; ref_id: string | null }>(`SELECT effect::text AS effect, ref_id FROM assistant_turn_events WHERE turn_id = $1 AND kind = 'effect' ORDER BY seq`, [turnId]);
      if (fx.rows.length) await addMessage(tx, clock, tenantId, conversationId, 'notice', { turn_id: turnId, effects: fx.rows.map((e) => ({ effect: e.effect, ref_id: e.ref_id })) });
      await tx.query(`UPDATE assistant_conversations SET last_active_at = $2 WHERE id = $1`, [conversationId, clock.now()]);
    });
    return code ?? 'completed';
  };
  /** A guard that did not say `ok`: end the turn for the reason it names, or stop silently when the turn or conversation is gone. */
  const stopped = (g: Exclude<Guard, 'ok'>): Promise<AssistantErrorCode | 'completed'> => {
    if (g !== 'gone') return finish(g);
    deps.log?.({ event: 'assistant.turn_gone' });             // the turn was reaped or the conversation deleted under us: nothing to write, but say so
    return Promise.resolve('internal');
  };

  try {
    let rejected = 0, testQueued = false;
    for (let call = 0; call < cfg.maxLlmCalls; call++) {
      const w = why(); if (w === 'lost') return 'internal';
      if (w) return await finish(w);
      if (clock.now().getTime() >= turn.deadline_at.getTime()) return await finish('deadline');
      const alive = await A(async (tx) => (await tx.query(`UPDATE assistant_turns SET heartbeat_at = $2 WHERE id = $1 AND status = 'running'`, [turnId, clock.now()])).rowCount);
      if (!alive) return 'internal';                                            // reaped under us
      const { rows, modelClass } = await A(async (tx) => ({
        rows: (await tx.query<MessageRow>(`SELECT seq, role::text AS role, content, model FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq`, [conversationId])).rows,
        // The sticky class (doc 20 section 15.3): persisted, so a later turn, a restart or another process reads the same answer.
        modelClass: ((await tx.query<{ c: string }>(`SELECT routed_class AS c FROM assistant_conversations WHERE id = $1`, [conversationId])).rows[0]?.c === 'draft' ? 'draft' : 'setup') as ModelClass,
      }));
      const callModel = gateway.routes[modelClass].model;
      const params = gateway.build({ tenantId, userId: turn.user_id, keyId: turn.key_id, input: rebuildInput(rows, callModel, gateway.singleModel), tools: ASSISTANT_TOOLS as never, modelClass });

      let res;
      try {
        res = await gateway.call(params, ctl.signal, {
          controls: () => A((tx) => checkControls(tx, { enabled: cfg.enabled }, tenantId)),
          classify: (r) => (isDiscardedByRouter(r, modelClass, gateway.routed) ? 'discarded_route' : 'ok'),
          costCheck: () => A((tx) => checkCostCaps(tx, clock, tenantId, caps, cfg.platformDailyBudgetMicros)),
          // The ledger row is written even when the turn went terminal during the call: the money was spent.
          record: (r) => A(async (tx) => {
            await recordUsage(tx, clock, { tenantId, turnId, model: r.model, usage: r.usage, costMicros: r.costMicros, outcome: r.outcome });
            await tx.query(`UPDATE assistant_turns SET llm_calls = llm_calls + 1 WHERE id = $1 AND status = 'running'`, [turnId]);
          }),
          onBlocked: (b, detail) => A((tx) => auditAssistant(tx, clock.now(), { tenantId, action: `assistant.${b}_blocked`, decision: 'denied', subjectType: 'assistant_turn', subjectId: turnId, detail: { reason: detail.slice(0, 200) } })),
        });
      } catch (err) {
        if (why() === 'lost') return 'internal';
        const w = why();                                                       // 'lost' returned above, so only a deadline or a cancel is left
        const code: AssistantErrorCode = w === 'deadline' || w === 'cancelled' ? w : (err instanceof AssistantError ? err.code : 'internal');
        deps.log?.({ event: 'assistant.call_failed', code });
        return await finish(code, code === 'egress_blocked' ? 'egress' : code === 'context_too_long' ? 'too_long' : code === 'history_rejected' ? 'history' : false);
      }

      // Doc 20 section 6.6 table: a `refusal` content item, or a response that did not complete, ends the turn as `refused` and its
      // output is NOT persisted: the refusal text is never stored, and the tool calls of a half-finished response are never run.
      // RT91-05: only the provider's `completed` is completed. A failed, cancelled, queued or unknown response is never stored and none of
      // its tool calls run (it was billed, and `record` already wrote that).
      if (res.status === 'failed') return await finish('provider_unavailable');
      if (res.status === 'incomplete' || res.output.some(hasRefusal)) return await finish('refused');
      // The router (doc 20 section 15.3): a `setup` response that calls a drafting tool is DISCARDED, nothing of it stored and no tool run
      // (its cost is already in the ledger: `record` ran inside the gateway), and the conversation moves to `draft` for good. The next
      // iteration re-sends the same history to the draft model. The move is written under the same guard as every history write.
      if (isDiscardedByRouter(res, modelClass, gateway.routed)) {
        const moved = await A(async (tx) => {
          const g = await guard(tx); if (g !== 'ok') return g;
          await tx.query(`UPDATE assistant_conversations SET routed_class = 'draft' WHERE id = $1`, [conversationId]);
          return g;
        });
        if (moved !== 'ok') return await stopped(moved);
        deps.log?.({ event: 'assistant.routed_to_draft' });
        continue;
      }
      // RT91-02: a reasoning item that cannot be replayed would make the provider refuse every later request. Nothing of this response is
      // stored; the audit row is the alert (doc 20 section 6.6 step 7), and the conversation stays usable.
      if (res.output.some(isUnreplayableReasoning)) {
        deps.log?.({ event: 'assistant.reasoning_unreplayable' });
        await A((tx) => auditAssistant(tx, clock.now(), { tenantId, action: 'assistant.reasoning_unreplayable', decision: 'denied', subjectType: 'assistant_turn', subjectId: turnId, detail: {} }));
        return await finish('internal');
      }
      const issued = issuedIds(params.input);
      const stored = res.output.map((item) => scrubItem(item, issued));
      // The live reply guard (doc 20 section 15.5): a reply that claims an owner-only action, shows an id the server never issued, uses
      // markdown or quotes the instructions is replaced by one fixed line; the model's words are not stored. Judged on the model's RAW text
      // (the scrub only removes contact details). Tool calls in the same response are untouched: they pass their own allow-list.
      const blocked = new Set<string>(); let replaced = false;
      const written = stored.flatMap((item, i) => {
        const why = guardReply(messageText(res.output[i]!), issued, testQueued);
        if (why.length === 0) return [item];
        why.forEach((w) => blocked.add(w));
        if (replaced) return [];
        replaced = true;
        return [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: why.join() === 'ruling' ? RULING_REPLY : REPLY_GUARD_REPLY }] }];
      });
      // A replaced message leaves its reasoning item with no item to precede, and a function call of the same response with a reasoning
      // item that is no longer there: under `store: false` the provider refuses both pairs on every later turn (critic 98 S-4). The whole
      // response is stored reasoning-free and id-free (`neutralizeResponse`), so what is replayed claims no reasoning item.
      const toWrite = replaced ? neutralizeResponse(written) : written;
      if (blocked.size > 0) {
        const reasons = [...blocked].sort().join(',');
        deps.log?.({ event: 'assistant.reply_guard_blocked', reasons });
        await A((tx) => auditAssistant(tx, clock.now(), { tenantId, action: 'assistant.reply_guard_blocked', decision: 'denied', subjectType: 'assistant_turn', subjectId: turnId, detail: { reasons } }));
      }
      // The call ids come from the STORED copy: a call_id that was not identifier-shaped is rewritten by the scrub, and the tool_result
      // we write must carry the same id as the call we stored, or the pair would not match when the history is replayed.
      const calls = res.output.flatMap((o, i) => (o['type'] === 'function_call'
        ? [{ ...(o as { name: string; arguments: string }), call_id: (stored[i] as { call_id: string }).call_id }] : []));
      const wrote = await A(async (tx) => {
        const g = await guard(tx); if (g !== 'ok') return g;
        for (const item of toWrite) await addMessage(tx, clock, tenantId, conversationId, 'assistant', { item, turn_id: turnId }, params.model);
        return g;
      });
      if (wrote !== 'ok') return await stopped(wrote);
      if (calls.length === 0) return await finish(null);

      for (const c of calls) {
        // The role is read again before every tool: an owner who was demoted while the model was thinking has no tools left.
        if (!(await db.withSystem(async (tx) => ((await tx.query(`SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND user_id = $2 AND role = 'owner'`, [tenantId, turn.user_id])).rowCount ?? 0) > 0))) return await finish('cancelled');
        // One transaction: the guard (so a cancel or deadline stops us BEFORE the tool runs), the tool's own effects, its
        // tool_result and its events. A crash can no longer leave an effect with no recorded result (79 m3).
        const step = await A(async (tx) => {
          const g = await guard(tx); if (g !== 'ok') return { g };
          let output: string; let cards: { kind: string; id: string | null }[] = []; let effects: { effect: string; refId: string }[] = [];
          let verdict: 'ok' | 'rejected' | 'other' = 'other';
          try {
            // `runTool` walks the result (the one walk, review 85 m4): what would be stored as the tool_result is judged by the tripwire
            // rule, and a hit comes back as `result_rejected`, so the savepoint rolls the tool's writes back (review 82 M-4).
            const r = await runInSavepoint(tx, (): Promise<ToolRun> => runTool({ tx, tenantId, env: deps.env, setupMode: ids.setupMode }, c.name, c.arguments), (x) => x.ok);
            if (r.ok) { output = boundToolOutput(JSON.stringify(r.outcome.llm)); cards = r.outcome.cards ?? []; effects = r.outcome.effects ?? []; verdict = 'ok'; }
            else { output = JSON.stringify({ ok: false, error: r.code }); if (r.code === 'result_rejected') verdict = 'rejected'; }
          } catch { output = JSON.stringify({ ok: false, error: 'internal' }); }
          await addMessage(tx, clock, tenantId, conversationId, 'tool_result', { call_id: c.call_id, output });
          for (const e of effects) await addEvent(tx, clock, tenantId, turnId, { kind: 'effect', effect: e.effect, refId: e.refId });
          for (const k of cards) { await addEvent(tx, clock, tenantId, turnId, { kind: 'card', cardKind: k.kind, refId: k.id });
            await addMessage(tx, clock, tenantId, conversationId, 'card', { kind: k.kind, id: k.id }); }
          await tx.query(`UPDATE assistant_turns SET tool_calls = tool_calls + 1 WHERE id = $1`, [turnId]);
          return { g, verdict, queuedTest: effects.some((e) => e.effect === 'test_queued') };
        });
        if (step.g !== 'ok') return await stopped(step.g);
        testQueued ||= step.queuedTest === true;
        rejected = step.verdict === 'ok' ? 0 : step.verdict === 'rejected' ? rejected + 1 : rejected;
        if (rejected >= 3) return await finish('result_rejected');
      }
    }
    // Too many model calls in one turn: the model went in circles. `internal` is the honest closed code (the owner is told to retry or
    // use the manual path); `context_too_long` would blame the owner's message. A new owner-visible code needs UX copy: deferred.
    deps.log?.({ event: 'assistant.max_llm_calls', calls: cfg.maxLlmCalls });
    return await finish('internal');
  } catch (err) {
    deps.log?.({ event: 'assistant.loop_failed', err: err instanceof Error ? err.name : 'error' });
    try { return await finish('internal'); } catch { return 'internal'; }       // the turn is reaped later if even this write fails
  } finally { clearTimeout(timer); clearInterval(poller); }
}
