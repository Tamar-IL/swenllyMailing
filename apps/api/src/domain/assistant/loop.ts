/**
 * apps/api/src/domain/assistant/loop.ts — one owner turn, run as the assistant principal (doc 20 sections 6.2, 6.11).
 *
 * Rules kept here: NO transaction is open across a model call (every database step is its own short `withAssistant`);
 * every write to the turn row is conditional on `status = 'running'`, so a reaped turn cannot be revived; a 90 s deadline
 * (injected clock for the stored time, a real timer for the in-flight abort); a cancel poller; a bound on model calls.
 */
import type { Db, Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import { AssistantError } from './errors.ts';
import type { AssistantErrorCode } from './errors.ts';
import type { Gateway } from './gateway.ts';
import { checkControls } from './controls.ts';
import { checkCostCaps, recordUsage } from './cost.ts';
import { danglingCallIds, INTERRUPTED_OUTPUT, rebuildInput } from './history.ts';
import type { MessageRow } from './history.ts';
import { ASSISTANT_TOOLS } from './prompt/index.ts';
import { runTool } from './tools/registry.ts';
import type { ToolEnv } from './tools/registry.ts';
import { auditAssistant } from './auditAssistant.ts';
import { issuedIds, scrubItem } from './egressGuard.ts';

export type LoopConfig = { enabled: boolean; platformDailyBudgetMicros: number; maxLlmCalls: number; cancelPollMs: number };
export type LoopDeps = { db: Db; clock: Clock; gateway: Gateway; cfg: LoopConfig; env: ToolEnv; log?: (line: Record<string, string | number | boolean>) => void };

type TurnRow = { status: string; deadline_at: Date; cancel_requested_at: Date | null; cap_daily_microusd: string; cap_monthly_microusd: string; upgrade_available: boolean; user_id: string; key_id: string };

const hasRefusal = (item: Readonly<Record<string, unknown>>): boolean =>
  item['type'] === 'message' && Array.isArray(item['content']) && (item['content'] as { type?: unknown }[]).some((c) => c?.type === 'refusal');

const nextSeq = `(SELECT COALESCE(max(seq), 0) + 1 FROM assistant_messages WHERE conversation_id = $2)`;

export async function addMessage(tx: Tx, clock: Clock, tenantId: string, conversationId: string, role: MessageRow['role'], content: unknown): Promise<void> {
  await tx.query(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at) VALUES ($1,$2,${nextSeq},$3::assistant_message_role,$4::jsonb,$5)`,
    [tenantId, conversationId, role, JSON.stringify(content), clock.now()]);
}

async function addEvent(tx: Tx, clock: Clock, tenantId: string, turnId: string, e: { kind: 'effect' | 'card' | 'error'; effect?: string; refId?: string | null; cardKind?: string; code?: AssistantErrorCode }): Promise<void> {
  await tx.query(
    `INSERT INTO assistant_turn_events (tenant_id, turn_id, seq, kind, effect, ref_id, card_kind, code, at)
     VALUES ($1,$2,(SELECT COALESCE(max(seq),0)+1 FROM assistant_turn_events WHERE turn_id = $2),$3::assistant_event_kind,$4::assistant_effect,$5,$6,$7::assistant_error_code,$8)`,
    [tenantId, turnId, e.kind, e.effect ?? null, e.refId ?? null, e.cardKind ?? null, e.code ?? null, clock.now()]);
}

export async function runTurn(deps: LoopDeps, ids: { tenantId: string; conversationId: string; turnId: string }): Promise<AssistantErrorCode | 'completed'> {
  const { db, clock, gateway, cfg } = deps; const { tenantId, conversationId, turnId } = ids;
  const A = <T>(fn: (tx: Tx) => Promise<T>) => db.withAssistant(tenantId, conversationId, fn);

  const turn = await A(async (tx) => (await tx.query<TurnRow>(
    `SELECT t.status::text AS status, t.deadline_at, t.cancel_requested_at, t.cap_daily_microusd::text, t.cap_monthly_microusd::text, t.upgrade_available, c.user_id, c.provider_id_key_id AS key_id
       FROM assistant_turns t JOIN assistant_conversations c ON c.id = t.conversation_id WHERE t.id = $1`, [turnId])).rows[0]);
  if (!turn || turn.status !== 'running') return 'internal';
  const caps = { dailyMicros: Number(turn.cap_daily_microusd), monthlyMicros: Number(turn.cap_monthly_microusd), upgradeAvailable: turn.upgrade_available };

  const ctl = new AbortController();
  let why: 'deadline' | 'cancelled' | null = null;
  const abort = (w: 'deadline' | 'cancelled') => { if (!why) { why = w; ctl.abort(); } };
  const remaining = Math.max(0, turn.deadline_at.getTime() - clock.now().getTime());
  const timer = setTimeout(() => abort('deadline'), remaining);
  const poller = setInterval(() => {
    A((tx) => tx.query<{ c: Date | null }>(`SELECT cancel_requested_at AS c FROM assistant_turns WHERE id = $1`, [turnId]))
      .then((r) => { if (r.rows[0]?.c) abort('cancelled'); }).catch(() => undefined);
  }, cfg.cancelPollMs);
  poller.unref?.(); timer.unref?.();
  if (turn.cancel_requested_at) abort('cancelled');

  const finish = async (code: AssistantErrorCode | null): Promise<AssistantErrorCode | 'completed'> => {
    const status = code === null ? 'completed' : code === 'cancelled' ? 'cancelled' : 'failed';
    await A(async (tx) => {
      const up = await tx.query(`UPDATE assistant_turns SET status = $2::assistant_turn_status, finished_at = $3, outcome_code = $4::assistant_error_code
                                   WHERE id = $1 AND status = 'running'`, [turnId, status, clock.now(), code]);
      if (up.rowCount === 0) return;                                           // reaped or already finished: write nothing more
      const rows = (await tx.query<MessageRow>(`SELECT seq, role::text AS role, content FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq`, [conversationId])).rows;
      for (const id of danglingCallIds(rows)) await addMessage(tx, clock, tenantId, conversationId, 'tool_result', { call_id: id, output: INTERRUPTED_OUTPUT });
      if (code) await addEvent(tx, clock, tenantId, turnId, { kind: 'error', code });
      const fx = await tx.query<{ effect: string; ref_id: string | null }>(`SELECT effect::text AS effect, ref_id FROM assistant_turn_events WHERE turn_id = $1 AND kind = 'effect' ORDER BY seq`, [turnId]);
      if (fx.rows.length) await addMessage(tx, clock, tenantId, conversationId, 'notice', { turn_id: turnId, effects: fx.rows.map((e) => ({ effect: e.effect, ref_id: e.ref_id })) });
      await tx.query(`UPDATE assistant_conversations SET last_active_at = $2 WHERE id = $1`, [conversationId, clock.now()]);
    });
    return code ?? 'completed';
  };

  try {
    let rejected = 0;
    for (let call = 0; call < cfg.maxLlmCalls; call++) {
      if (why) return await finish(why);
      if (clock.now().getTime() >= turn.deadline_at.getTime()) return await finish('deadline');
      const alive = await A(async (tx) => (await tx.query(`UPDATE assistant_turns SET heartbeat_at = $2 WHERE id = $1 AND status = 'running'`, [turnId, clock.now()])).rowCount);
      if (!alive) return 'internal';                                            // reaped under us
      const rows = await A(async (tx) => (await tx.query<MessageRow>(`SELECT seq, role::text AS role, content FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq`, [conversationId])).rows);
      const params = gateway.build({ tenantId, userId: turn.user_id, keyId: turn.key_id, input: rebuildInput(rows), tools: ASSISTANT_TOOLS as never });

      let res;
      try {
        res = await gateway.call(params, ctl.signal, {
          controls: () => A((tx) => checkControls(tx, { enabled: cfg.enabled }, tenantId)),
          costCheck: () => A((tx) => checkCostCaps(tx, clock, tenantId, caps, cfg.platformDailyBudgetMicros)),
          record: (r) => A(async (tx) => {
            await recordUsage(tx, clock, { tenantId, turnId, model: r.model, usage: r.usage, costMicros: r.costMicros, outcome: r.outcome });
            await tx.query(`UPDATE assistant_turns SET llm_calls = llm_calls + 1 WHERE id = $1`, [turnId]);
          }),
          onBlocked: (w, detail) => A((tx) => auditAssistant(tx, clock.now(), { tenantId, action: `assistant.${w}_blocked`, decision: 'denied', subjectType: 'assistant_turn', subjectId: turnId, detail: { reason: detail.slice(0, 200) } })),
        });
      } catch (err) {
        const code: AssistantErrorCode = why ?? (err instanceof AssistantError ? err.code : 'internal');
        deps.log?.({ event: 'assistant.call_failed', code });
        return await finish(code);
      }

      // Doc 20 section 6.6 table: a `refusal` content item, or a response that did not complete, ends the turn as `refused` and its
      // output is NOT persisted: the refusal text is never stored, and the tool calls of a half-finished response are never run.
      if (res.status === 'incomplete' || res.output.some(hasRefusal)) return await finish('refused');
      const calls = res.output.filter((o) => o['type'] === 'function_call') as { call_id: string; name: string; arguments: string }[];
      const issued = issuedIds(params.input);
      await A(async (tx) => { for (const item of res.output) await addMessage(tx, clock, tenantId, conversationId, 'assistant', { item: scrubItem(item, issued), turn_id: turnId }); });
      if (calls.length === 0) return await finish(null);

      for (const c of calls) {
        let output: string; let cards: { kind: string; id: string | null }[] = []; let effects: { effect: string; refId: string }[] = [];
        let ranOk = true;
        try {
          const r = await A(async (tx) => {
            await tx.query('SAVEPOINT tool_call');
            try { const x = await runTool({ tx, tenantId, env: deps.env }, c.name, c.arguments); await tx.query('RELEASE SAVEPOINT tool_call'); return x; }
            catch (e) { await tx.query('ROLLBACK TO SAVEPOINT tool_call'); throw e; }
          });
          if (r.ok) { output = JSON.stringify(r.outcome.llm); cards = r.outcome.cards ?? []; effects = r.outcome.effects ?? []; rejected = 0; }
          else { output = JSON.stringify({ ok: false, error: r.code }); ranOk = false; if (r.code === 'result_rejected') rejected++; }
        } catch { output = JSON.stringify({ ok: false, error: 'internal' }); ranOk = false; }
        await A(async (tx) => {
          await addMessage(tx, clock, tenantId, conversationId, 'tool_result', { call_id: c.call_id, output });
          for (const e of effects) await addEvent(tx, clock, tenantId, turnId, { kind: 'effect', effect: e.effect, refId: e.refId });
          for (const k of cards) { await addEvent(tx, clock, tenantId, turnId, { kind: 'card', cardKind: k.kind, refId: k.id });
            await addMessage(tx, clock, tenantId, conversationId, 'card', { kind: k.kind, id: k.id }); }
          await tx.query(`UPDATE assistant_turns SET tool_calls = tool_calls + 1 WHERE id = $1`, [turnId]);
        });
        void ranOk;
        if (rejected >= 3) return await finish('result_rejected');
      }
    }
    return await finish('context_too_long');                                    // too many model calls in one turn: stop, say so
  } finally { clearTimeout(timer); clearInterval(poller); }
}
