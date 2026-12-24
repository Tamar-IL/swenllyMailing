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
import { detectPii, detectAcross, stripUnpaired } from './piiDetect.ts';
import { itemHits, seen, stripInvisible } from './egressGuard.ts';
import { AssistantError } from './errors.ts';
import { addMessage } from './loop.ts';
import { contextItem, contextText, danglingCallIds, INTERRUPTED_OUTPUT } from './history.ts';
import type { MessageRow } from './history.ts';
import { resolveCaps } from './planCaps.ts';
import { audit } from '../audit/log.ts';

export type ServiceConfig = {
  ownerMessageMaxChars: number; turnsPerHour: number; turnDeadlineMs: number; watchdogGraceMs: number; setupFloorMicros: number;
  model: string; providerProject: string;
  /** The CURRENT provider-id key id: what a NEW conversation records. */
  providerIdKeyId: string;
  /** Every key id in the configured set: a live conversation keeps its recorded one while it is in here (rotation, doc 20 section 6.6). */
  providerIdKeyIds?: readonly string[];
};

const DISPLAY_NAME_CAP = 60;
/**
 * The owner's display name as DATA: one line, capped, never interpolated as instructions. The name is cut to its final length FIRST and
 * judged AFTER (review 82 M-2): the cut can turn a clean 12-digit run into a 9-digit identity-number hit, and the context row is
 * replayed on every request, so a hit in what is stored would block every future turn. On ANY detector hit the whole name is dropped
 * (empty), not redacted: the name is only a greeting label, and a name that is half a phone number is not worth a partial rendering.
 */
export function safeDisplayName(raw: string): string {
  const oneLine = stripInvisible(seen(stripUnpaired(raw))).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = [...oneLine].slice(0, DISPLAY_NAME_CAP).join('').trim();
  return detectPii(cut).length > 0 ? '' : cut;
}

const runningTurnId = async (tx: Tx, conversationId: string): Promise<string | null> =>
  (await tx.query<{ id: string }>(`SELECT id FROM assistant_turns WHERE conversation_id = $1 AND status = 'running'`, [conversationId])).rows[0]?.id ?? null;
/** One running turn at a time: the refusal names the running turn, so a second tab can poll it (doc 20 section 6.11, N9). */
const refuseIfRunning = async (tx: Tx, conversationId: string): Promise<void> => {
  const id = await runningTurnId(tx, conversationId);
  if (id) throw new AssistantError('overloaded', { turnId: id });
};

export async function activeConversation(tx: Tx, clock: Clock, cfg: ServiceConfig, t: { tenantId: string; userId: string }): Promise<string> {
  const cur = await tx.query<{ id: string; model: string; prompt_version: string; provider_project: string; provider_id_key_id: string }>(
    `SELECT id, model, prompt_version, provider_project, provider_id_key_id FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2 AND status = 'active' FOR UPDATE`, [t.tenantId, t.userId]);
  const c = cur.rows[0];
  if (c && c.model === cfg.model && c.prompt_version === PROMPT_VERSION && c.provider_project === cfg.providerProject
    && (c.provider_id_key_id === cfg.providerIdKeyId || (cfg.providerIdKeyIds ?? []).includes(c.provider_id_key_id))) return c.id;
  // Reasoning items are valid only for the config that made them: any difference archives the conversation (doc 20 section 6.6).
  // The provider-id key is NOT such a difference: a conversation keeps its recorded key id while the key is still configured, so its
  // safety_identifier and prompt_cache_key do not change under a rotation; only a key no longer in the set archives it.
  // ...but never while a turn is running on it: archiving would let the owner open a second concurrent turn (one running turn per owner).
  if (c) {
    await refuseIfRunning(tx, c.id);
    await tx.query(`UPDATE assistant_conversations SET status = 'archived' WHERE id = $1`, [c.id]);
  }
  const now = clock.now();
  // Two first-ever messages at once: `FOR UPDATE` above locks nothing when there is no row, so the loser would hit the one-active-
  // conversation index (a raw 23505, a 500). ON CONFLICT waits for the winner's commit and then yields no row; the loser takes the
  // winner's conversation, and `beginTurn` then refuses it as a second turn (409 with the running turn), never a 500.
  const ins = await tx.query<{ id: string }>(
    `INSERT INTO assistant_conversations (tenant_id, user_id, model, prompt_version, provider_project, provider_id_key_id, created_at, last_active_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$7) ON CONFLICT DO NOTHING RETURNING id`, [t.tenantId, t.userId, cfg.model, PROMPT_VERSION, cfg.providerProject, cfg.providerIdKeyId, now]);
  if (ins.rows[0]) return ins.rows[0].id;
  const won = await tx.query<{ id: string }>(`SELECT id FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'`, [t.tenantId, t.userId]);
  if (!won.rows[0]) throw new AssistantError('internal');
  await refuseIfRunning(tx, won.rows[0].id);
  return won.rows[0].id;
}

export type BeginResult =
  | { kind: 'turn'; conversationId: string; turnId: string }
  | { kind: 'diverted'; conversationId: string; turnId: string; reply: string; staged: string | null };

export async function beginTurn(
  tx: Tx, clock: Clock, cfg: ServiceConfig,
  input: { tenantId: string; userId: string; displayName: string; plan: string; text: string; inSetupWindow: boolean;
    /** The language of the owner's screens, for the context message. Never changes what readers get. */
    lang?: 'he' | 'en';
    /** Injected by the route: stages the pasted addresses as a `chat_paste` import and returns its id. Never imported here. */
    stageAddresses: (text: string) => Promise<string | null> },
): Promise<BeginResult> {
  const text = seen(stripUnpaired(input.text));         // NUL and lone surrogates: Postgres refuses them in jsonb (84 N-6), so they are dropped, not stored
  // A UTF-16 length is at most twice the code-point count: refuse the obviously oversized before allocating an array of it.
  if (text.trim() === '' || text.length > cfg.ownerMessageMaxChars * 2 || [...text].length > cfg.ownerMessageMaxChars) throw new AssistantError('context_too_long');
  const now = clock.now();
  const conversationId = await activeConversation(tx, clock, cfg, input);
  // One turn at a time, diverted or not: a gated message is a turn too, and writing its rows while the loop appends to the same
  // conversation would race it. Refused the same way as a second model turn (409 overloaded) rather than queued behind the loop.
  await refuseIfRunning(tx, conversationId);
  // The owner's own throttle: turns per hour (a model call is money). Counted from the turns AND the ledger: the ledger has no FK to
  // the conversation, so deleting the conversation does not reset the count (AppSec 81 M1).
  // Oldest first, one row per turn (its earliest timestamp): the owner is under the limit again when enough of them age out (X7).
  const recent = await tx.query<{ at: Date }>(
    `SELECT min(ts) AS at FROM (
       SELECT id, started_at AS ts FROM assistant_turns WHERE tenant_id = $1 AND started_at > $2
       UNION ALL SELECT turn_id, created_at FROM assistant_usage WHERE tenant_id = $1 AND turn_id IS NOT NULL AND created_at > $2) x
     GROUP BY id ORDER BY min(ts)`,
    [input.tenantId, new Date(now.getTime() - 3_600_000)]);
  if (recent.rows.length >= cfg.turnsPerHour) {
    // The turn whose ageing-out brings the count below the limit is the (count - limit + 1)-th oldest (the oldest when exactly at the limit).
    const frees = recent.rows[recent.rows.length - cfg.turnsPerHour]!.at;
    const retryAfterSeconds = Math.max(1, Math.ceil((frees.getTime() + 3_600_000 - now.getTime()) / 1000));
    throw new AssistantError('rate_limited', { retryAfterSeconds });
  }

  // A contact detail split over two messages is clean in each (documented residual of review 82/84): the gate also reads the tail of the
  // last owner messages joined to the head of this one (review 92). Diverted messages store no text, so only kept messages count.
  const earlier = await tx.query<{ t: string }>(
    `SELECT content->>'text' AS t FROM assistant_messages WHERE conversation_id = $1 AND role = 'owner' AND coalesce(content->>'text', '') <> '' ORDER BY seq DESC LIMIT 3`, [conversationId]);
  const hits = [...detectPii(text), ...detectAcross(earlier.rows.map((r) => r.t).reverse(), text)];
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
    // PII gate (INV-AI-2): the model is NOT called for this turn. NO part of the text is kept (review 82 H-3, QA M-4): doc 20 section
    // 6.3 removes the whole line holding a hit, but a name on its OWN line next to the address line is not "a line with a hit" and
    // no detector can tell it from prose, so a line-removed copy would still persist recipient names in history that GET
    // /conversation returns. The owner's screen gets a count marker instead (how many lines were taken out); the staged import
    // card (below) is where the owner reviews the people.
    // The card and the "the addresses are in the card above" reply need an address IN THIS MESSAGE: the import is staged from this
    // message's text alone, so an address split over two messages (the `detectAcross` hit) would give an empty card (critic 93 m-3).
    // Such a message is refused with the no-card reply instead; the earlier half is not re-staged (it was never shown a card).
    const hasEmail = detectPii(text).some((h) => h.kind === 'email');
    const staged = hasEmail ? await input.stageAddresses(text) : null;
    const turnId = await open('completed');
    // `removed_lines` is the stored key name (kept so rows already written still read): it counts every non-blank line of the message, not only the lines that held a hit.
    await addMessage(tx, clock, input.tenantId, conversationId, 'owner', { text: '', diverted: true, removed_lines: text.split(/\r\n|[\n\r\u2028\u2029]/).filter((l) => l.trim() !== '').length, turn_id: turnId });
    const reply = hasEmail ? PASTE_DIVERSION_REPLY : PHONE_OR_ID_DIVERSION_REPLY;
    // Order in the conversation (visual spec X1): owner marker, then the card, then the fixed reply, whose text says the card is above.
    if (staged) {
      await tx.query(`INSERT INTO assistant_turn_events (tenant_id, turn_id, seq, kind, card_kind, ref_id, at) VALUES ($1,$2,1,'card','import_review',$3,$4)`, [input.tenantId, turnId, staged, now]);
      await addMessage(tx, clock, input.tenantId, conversationId, 'card', { kind: 'import_review', id: staged });
    }
    await addMessage(tx, clock, input.tenantId, conversationId, 'notice', { reply, diverted: true, turn_id: turnId });
    await tx.query(`UPDATE assistant_conversations SET last_active_at = $2 WHERE id = $1`, [conversationId, now]);   // a gated exchange is activity: retention must not age it
    return { kind: 'diverted', conversationId, turnId, reply, staged };
  }

  const turnId = await open('running');
  await addMessage(tx, clock, input.tenantId, conversationId, 'owner', { text });
  // Scanned before it is stored (review 82 M-4): the row is replayed byte for byte on every later request, so a hit stored here would
  // block the conversation for good. `safeDisplayName` already drops a hit; this is the backstop for the whole row.
  let ctxItem = contextItem(contextText(input.displayName, safeDisplayName(input.displayName), input.lang));
  if (itemHits(ctxItem).length > 0) ctxItem = contextItem(contextText(input.displayName, '', input.lang));
  await addMessage(tx, clock, input.tenantId, conversationId, 'context', { item: ctxItem });
  await tx.query(`UPDATE assistant_conversations SET last_active_at = $2 WHERE id = $1`, [conversationId, now]);
  return { kind: 'turn', conversationId, turnId };
}

/** Scoped to the turn's own user: a turn belongs to the conversation of one owner. */
export async function requestCancel(tx: Tx, clock: Clock, tenantId: string, turnId: string, userId: string): Promise<boolean> {
  const r = await tx.query(
    `UPDATE assistant_turns t SET cancel_requested_at = COALESCE(t.cancel_requested_at, $3)
       FROM assistant_conversations c
      WHERE t.tenant_id = $1 AND t.id = $2 AND t.status = 'running' AND c.id = t.conversation_id AND c.user_id = $4`, [tenantId, turnId, clock.now(), userId]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * The watchdog (doc 20 section 6.11): a running turn past its deadline plus the grace, or whose heartbeat is older than the
 * grace (the loop's poller refreshes it for the whole turn, model call included), is ended as `deadline`, and every call it left unanswered gets one synthetic `interrupted` answer, persisted once.
 * Runs lazily from the poll, the POST and the conversation GET, so no scheduler is needed for correctness.
 */
export async function reapStaleTurns(tx: Tx, clock: Clock, cfg: Pick<ServiceConfig, 'watchdogGraceMs'>, tenantId: string, conversationId: string): Promise<number> {
  const now = clock.now(); const grace = cfg.watchdogGraceMs;
  const STALE = `tenant_id = $1 AND conversation_id = $2 AND status = 'running'
        AND (deadline_at + make_interval(secs => $4 / 1000.0) < $3 OR heartbeat_at + make_interval(secs => $4 / 1000.0) < $3)`;
  // Look first WITHOUT a lock (review 85 m1): almost every poll finds nothing stale, and taking the conversation lock on every poll made
  // each one queue behind the loop's tool transaction while holding a pool connection.
  const maybe = await tx.query(`SELECT 1 FROM assistant_turns WHERE ${STALE} LIMIT 1`, [tenantId, conversationId, now, grace]);
  if (maybe.rows.length === 0) return 0;
  // Something looks stale: conversation lock first (the order the loop uses), so the reaper and a live loop never write `seq` or events
  // at the same time, then the same test again inside the UPDATE (the loop's poller may have refreshed the heartbeat meanwhile).
  await tx.query(`SELECT 1 FROM assistant_conversations WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [conversationId, tenantId]);
  const stale = await tx.query<{ id: string }>(
    `UPDATE assistant_turns SET status = 'failed', finished_at = $3, outcome_code = 'deadline' WHERE ${STALE} RETURNING id`,
    [tenantId, conversationId, now, grace]);
  if (stale.rows.length === 0) return 0;
  const rows = (await tx.query<MessageRow>(`SELECT seq, role::text AS role, content FROM assistant_messages WHERE conversation_id = $1 ORDER BY seq`, [conversationId])).rows;
  for (const id of danglingCallIds(rows)) await addMessage(tx, clock, tenantId, conversationId, 'tool_result', { call_id: id, output: INTERRUPTED_OUTPUT });
  for (const t of stale.rows) await tx.query(`INSERT INTO assistant_turn_events (tenant_id, turn_id, seq, kind, code, at) VALUES ($1,$2,(SELECT COALESCE(max(seq),0)+1 FROM assistant_turn_events WHERE turn_id = $2),'error','deadline',$3)`, [tenantId, t.id, now]);
  return stale.rows.length;
}

export type TurnView = { id: string; status: string; code: string | null; events: { seq: number; kind: string; effect: string | null; refId: string | null; cardKind: string | null; code: string | null }[]; reply: string | null };

/** What the 1 s poll returns. Closed fields only; the reply text for a model turn comes from the persisted assistant message. */
export async function readTurn(tx: Tx, tenantId: string, turnId: string, afterSeq: number, userId: string): Promise<TurnView | null> {
  const t = await tx.query<{ id: string; conversation_id: string; status: string; outcome_code: string | null; started_at: Date }>(
    `SELECT t.id, t.conversation_id, t.status::text AS status, t.outcome_code::text AS outcome_code, t.started_at
       FROM assistant_turns t JOIN assistant_conversations c ON c.id = t.conversation_id
      WHERE t.tenant_id = $1 AND t.id = $2 AND c.user_id = $3`, [tenantId, turnId, userId]);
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


/**
 * The owner clears their conversation. Refused (409 `overloaded`) while a turn is running: deleting would cascade the live turn's
 * rows from under the loop and, with a fresh POST, let the owner stack concurrent model calls (AppSec 81 M1). The reaper runs first,
 * so a dead turn does not block the delete forever. The usage ledger and the hour count survive (no FK).
 */
export async function clearConversation(tx: Tx, clock: Clock, cfg: Pick<ServiceConfig, 'watchdogGraceMs'>, t: { tenantId: string; userId: string }): Promise<void> {
  const rows = await tx.query<{ id: string }>(`SELECT id FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE`, [t.tenantId, t.userId]);
  for (const r of rows.rows) {
    await reapStaleTurns(tx, clock, cfg, t.tenantId, r.id);
    await refuseIfRunning(tx, r.id);
  }
  await tx.query(`DELETE FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2`, [t.tenantId, t.userId]);
  await audit(tx, { tenantId: t.tenantId, action: 'assistant.conversation_cleared', decision: 'accepted', actorType: 'user', actorUserId: t.userId,
    subjectType: 'assistant_conversation', at: clock.now(), detail: { conversations: rows.rows.length } });
}
