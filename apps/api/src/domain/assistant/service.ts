/**
 * apps/api/src/domain/assistant/service.ts — the owner-facing half of a turn, run as the app role inside the owner's session
 * (doc 20 section 6.2/6.11): admit a message, gate it for contact details, open the one running turn, cancel, reap, read.
 *
 * It never calls the model. It writes the owner message and the turn (with the plan's caps resolved here, because only the app
 * role can read the plan), and hands the id to the loop (`loop.ts`, assistant role). The ONLY import of the owner-commit
 * services is by injection: `stageAddresses` is a function value the route supplies.
 */
import type { Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import { PHONE_OR_ID_DIVERSION_REPLY, PASTE_DIVERSION_REPLY, PROMPT_VERSION } from './prompt/index.ts';
import { detectPii } from './piiDetect.ts';
import { tokenise } from './piiTokens.ts';
import { AssistantError } from './errors.ts';
import { addMessage } from './loop.ts';
import { contextItem, contextText, danglingCallIds, INTERRUPTED_OUTPUT } from './history.ts';
import type { MessageRow } from './history.ts';
import { resolveCaps } from './planCaps.ts';
import { windowsAt } from './cost.ts';

export type ServiceConfig = {
  ownerMessageMaxChars: number; turnsPerHour: number; turnDeadlineMs: number; watchdogGraceMs: number; setupFloorMicros: number;
  model: string; providerProject: string;
  /** The CURRENT provider-id key id: what a NEW conversation records. */
  providerIdKeyId: string;
  /** Every key id in the configured set: a live conversation keeps its recorded one while it is in here (rotation, doc 20 section 6.6). */
  providerIdKeyIds?: readonly string[];
};

const DISPLAY_NAME_CAP = 60;
/** The owner's display name as DATA: one line, capped, contact-shaped runs replaced, never interpolated as instructions. */
export function safeDisplayName(raw: string): string {
  const oneLine = raw.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return [...tokenise(oneLine).text].slice(0, DISPLAY_NAME_CAP).join('');
}

export async function activeConversation(tx: Tx, clock: Clock, cfg: ServiceConfig, t: { tenantId: string; userId: string }): Promise<string> {
  const cur = await tx.query<{ id: string; model: string; prompt_version: string; provider_project: string; provider_id_key_id: string }>(
    `SELECT id, model, prompt_version, provider_project, provider_id_key_id FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2 AND status = 'active' FOR UPDATE`, [t.tenantId, t.userId]);
  const c = cur.rows[0];
  if (c && c.model === cfg.model && c.prompt_version === PROMPT_VERSION && c.provider_project === cfg.providerProject
    && (c.provider_id_key_id === cfg.providerIdKeyId || (cfg.providerIdKeyIds ?? []).includes(c.provider_id_key_id))) return c.id;
  // Reasoning items are valid only for the config that made them: any difference archives the conversation (doc 20 section 6.6).
  // The provider-id key is NOT such a difference: a conversation keeps its recorded key id while the key is still configured, so its
  // safety_identifier and prompt_cache_key do not change under a rotation; only a key no longer in the set archives it.
  if (c) await tx.query(`UPDATE assistant_conversations SET status = 'archived' WHERE id = $1`, [c.id]);
  const now = clock.now();
  const ins = await tx.query<{ id: string }>(
    `INSERT INTO assistant_conversations (tenant_id, user_id, model, prompt_version, provider_project, provider_id_key_id, created_at, last_active_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`, [t.tenantId, t.userId, cfg.model, PROMPT_VERSION, cfg.providerProject, cfg.providerIdKeyId, now]);
  return ins.rows[0]!.id;
}

export type BeginResult =
  | { kind: 'turn'; conversationId: string; turnId: string }
  | { kind: 'diverted'; conversationId: string; turnId: string; reply: string; staged: string | null };

export async function beginTurn(
  tx: Tx, clock: Clock, cfg: ServiceConfig,
  input: { tenantId: string; userId: string; displayName: string; plan: string; text: string; inSetupWindow: boolean;
    /** Injected by the route: stages the pasted addresses as a `chat_paste` import and returns its id. Never imported here. */
    stageAddresses: (text: string) => Promise<string | null> },
): Promise<BeginResult> {
  const text = input.text.replace(/\u0000/g, '');
  if (text.trim() === '' || [...text].length > cfg.ownerMessageMaxChars) throw new AssistantError('context_too_long');
  const now = clock.now();
  const conversationId = await activeConversation(tx, clock, cfg, input);
  // The owner's own throttle: turns per hour (a model call is money).
  const recent = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM assistant_turns WHERE tenant_id = $1 AND started_at > $2`, [input.tenantId, new Date(now.getTime() - 3_600_000)]);
  if (Number(recent.rows[0]?.n ?? '0') >= cfg.turnsPerHour) throw new AssistantError('rate_limited');

  const hits = detectPii(text);
  const caps = resolveCaps(input.plan, { setupFloorMicros: cfg.setupFloorMicros, inSetupWindow: input.inSetupWindow });
  const deadline = new Date(now.getTime() + cfg.turnDeadlineMs);
  const open = async (status: 'running' | 'completed') => {
    try {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO assistant_turns (tenant_id, conversation_id, status, started_at, deadline_at, heartbeat_at, finished_at, cap_daily_microusd, cap_monthly_microusd, upgrade_available)
         VALUES ($1,$2,$3::assistant_turn_status,$4,$5,$4,$6,$7,$8,$9) RETURNING id`,
        [input.tenantId, conversationId, status, now, deadline, status === 'running' ? null : now, caps.daily, caps.monthly, caps.upgradeAvailable]);
      return r.rows[0]!.id;
    } catch (e) {
      if ((e as { code?: string; constraint?: string }).constraint === 'assistant_one_running_turn') throw new AssistantError('overloaded');
      throw e;
    }
  };

  if (hits.length > 0) {
    // PII gate (INV-AI-2): the model is NOT called for this turn. The redacted text is kept for the owner's screen only.
    const redacted = redact(text, hits);
    const hasEmail = hits.some((h) => h.kind === 'email');
    const staged = hasEmail ? await input.stageAddresses(text) : null;
    const turnId = await open('completed');
    await addMessage(tx, clock, input.tenantId, conversationId, 'owner', { text: redacted, diverted: true, turn_id: turnId });
    const reply = hasEmail ? PASTE_DIVERSION_REPLY : PHONE_OR_ID_DIVERSION_REPLY;
    await addMessage(tx, clock, input.tenantId, conversationId, 'notice', { reply, diverted: true, turn_id: turnId });
    if (staged) {
      await tx.query(`INSERT INTO assistant_turn_events (tenant_id, turn_id, seq, kind, card_kind, ref_id, at) VALUES ($1,$2,1,'card','import_review',$3,$4)`, [input.tenantId, turnId, staged, now]);
      await addMessage(tx, clock, input.tenantId, conversationId, 'card', { kind: 'import_review', id: staged });
    }
    return { kind: 'diverted', conversationId, turnId, reply, staged };
  }

  const turnId = await open('running');
  await addMessage(tx, clock, input.tenantId, conversationId, 'owner', { text });
  await addMessage(tx, clock, input.tenantId, conversationId, 'context', { item: contextItem(contextText(input.displayName, safeDisplayName(input.displayName))) });
  await tx.query(`UPDATE assistant_conversations SET last_active_at = $2 WHERE id = $1`, [conversationId, now]);
  return { kind: 'turn', conversationId, turnId };
}

function redact(text: string, hits: { kind: string; start: number; end: number }[]): string {
  const label: Record<string, string> = { email: 'כתובת', phone: 'טלפון', id: 'מספר מזהה', card: 'מספר כרטיס' };
  let out = ''; let at = 0;
  for (const h of hits) { if (h.start < at) continue; out += `${text.slice(at, h.start)}⟦${label[h.kind] ?? 'מספר'}⟧`; at = h.end; }
  return out + text.slice(at);
}

export async function requestCancel(tx: Tx, clock: Clock, tenantId: string, turnId: string): Promise<boolean> {
  const r = await tx.query(`UPDATE assistant_turns SET cancel_requested_at = COALESCE(cancel_requested_at, $3) WHERE tenant_id = $1 AND id = $2 AND status = 'running'`, [tenantId, turnId, clock.now()]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * The watchdog (doc 20 section 6.11): a running turn past its deadline plus the grace, or whose heartbeat is older than the
 * grace, is ended as `deadline`, and every call it left unanswered gets one synthetic `interrupted` answer, persisted once.
 * Runs lazily from the poll, the POST and the conversation GET, so no scheduler is needed for correctness.
 */
export async function reapStaleTurns(tx: Tx, clock: Clock, cfg: Pick<ServiceConfig, 'watchdogGraceMs'>, tenantId: string, conversationId: string): Promise<number> {
  const now = clock.now(); const grace = cfg.watchdogGraceMs;
  const stale = await tx.query<{ id: string }>(
    `UPDATE assistant_turns SET status = 'failed', finished_at = $3, outcome_code = 'deadline'
      WHERE tenant_id = $1 AND conversation_id = $2 AND status = 'running'
        AND (deadline_at + ($4 || ' milliseconds')::interval < $3 OR heartbeat_at + ($4 || ' milliseconds')::interval < $3) RETURNING id`,
    [tenantId, conversationId, now, String(grace)]);
  if (stale.rows.length === 0) return 0;
  const rows = (await tx.query<MessageRow>(`SELECT seq, role::text AS role, content FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq`, [conversationId])).rows;
  for (const id of danglingCallIds(rows)) await addMessage(tx, clock, tenantId, conversationId, 'tool_result', { call_id: id, output: INTERRUPTED_OUTPUT });
  for (const t of stale.rows) await tx.query(`INSERT INTO assistant_turn_events (tenant_id, turn_id, seq, kind, code, at) VALUES ($1,$2,(SELECT COALESCE(max(seq),0)+1 FROM assistant_turn_events WHERE turn_id = $2),'error','deadline',$3)`, [tenantId, t.id, now]);
  return stale.rows.length;
}

export type TurnView = { id: string; status: string; code: string | null; events: { seq: number; kind: string; effect: string | null; refId: string | null; cardKind: string | null; code: string | null }[]; reply: string | null };

/** What the 1 s poll returns. Closed fields only; the reply text for a model turn comes from the persisted assistant message. */
export async function readTurn(tx: Tx, tenantId: string, turnId: string, afterSeq: number): Promise<TurnView | null> {
  const t = await tx.query<{ id: string; conversation_id: string; status: string; outcome_code: string | null; started_at: Date }>(`SELECT id, conversation_id, status::text AS status, outcome_code::text AS outcome_code, started_at FROM assistant_turns WHERE tenant_id = $1 AND id = $2`, [tenantId, turnId]);
  const row = t.rows[0]; if (!row) return null;
  const ev = await tx.query<{ seq: number; kind: string; effect: string | null; ref_id: string | null; card_kind: string | null; code: string | null }>(
    `SELECT seq, kind::text AS kind, effect::text AS effect, ref_id, card_kind, code::text AS code FROM assistant_turn_events WHERE tenant_id = $1 AND turn_id = $2 AND seq > $3 ORDER BY seq`, [tenantId, turnId, afterSeq]);
  let reply: string | null = null;
  if (row.status !== 'running') {
    const m = await tx.query<{ role: string; content: { item?: { type?: string; role?: string; content?: { type?: string; text?: string }[] }; reply?: string } }>(
      `SELECT role::text AS role, content FROM assistant_messages WHERE tenant_id = $1 AND conversation_id = $2 AND content->>'turn_id' = $3 AND role IN ('assistant','notice') ORDER BY seq`, [tenantId, row.conversation_id, turnId]);
    const texts: string[] = [];
    for (const x of m.rows) {
      if (x.role === 'notice' && typeof x.content.reply === 'string') texts.push(x.content.reply);
      const it = x.content.item;
      if (x.role === 'assistant' && it?.type === 'message') for (const c of it.content ?? []) if (c.type === 'output_text' && typeof c.text === 'string') texts.push(c.text);
    }
    reply = texts.length ? texts.join('\n') : null;
  }
  return { id: row.id, status: row.status, code: row.outcome_code, reply,
    events: ev.rows.map((e) => ({ seq: e.seq, kind: e.kind, effect: e.effect, refId: e.ref_id, cardKind: e.card_kind, code: e.code })) };
}

void windowsAt;
