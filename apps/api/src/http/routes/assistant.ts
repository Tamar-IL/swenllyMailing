/**
 * apps/api/src/http/routes/assistant.ts — the chat API (FT-2 Phase 4, doc 20 section 6.2). 1 s client polling, no streaming.
 *
 *   POST   /api/assistant/messages          admit a message: PII gate, then the one running turn (the loop runs after the reply)
 *   GET    /api/assistant/turns/:id         the poll: status, events after ?after=, the reply when finished (also runs the watchdog)
 *   POST   /api/assistant/turns/:id/cancel  stop a running turn
 *   GET    /api/assistant/conversation      what the screen shows (owner text, replies, cards); runs the watchdog
 *   DELETE /api/assistant/conversation      the owner clears the conversation
 *   GET    /api/assistant/config            availability and what the provider keeps
 *   PATCH  /api/settings/assistant          the owner's own off-switch
 */
import type { DashboardRoute } from '../kernel.ts';
import { HttpError, badRequest, notFound } from '../kernel.ts';
import { AssistantError } from '../../domain/assistant/errors.ts';
import { readUiLang } from '../../domain/auth/uiLang.ts';
import { beginTurn, clearConversation, readTurn, reapStaleTurns, requestCancel } from '../../domain/assistant/service.ts';
import { runTurn } from '../../domain/assistant/loop.ts';
import { readEffectiveSetupMode } from '../../domain/setup/service.ts';
import type { SetupMode } from '../../domain/setup/state.ts';
import { createFromBytes } from '../../domain/import/service.ts';
import { audit } from '../../domain/audit/log.ts';
import { requireOwner, isUuid } from './ft2Shared.ts';

const STATUS: Record<string, number> = { rate_limited: 429, overloaded: 409, context_too_long: 400, disabled: 503, owner_off: 403 };
/** One owner message: a few KB of chat. The global 30 MB cap is for uploads; this route never needs more than this (AppSec 81 M3). */
const MESSAGE_BODY_LIMIT = 16 * 1024;
/** The HTTP names of two domain codes (doc 20 sections 6.2, 6.11): a second turn is `turn_in_progress` and carries the running turn; a bad message is `message_too_long`. */
const HTTP_CODE: Record<string, string> = { overloaded: 'turn_in_progress', context_too_long: 'message_too_long' };
const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try { return await fn(); }
  catch (e) { if (e instanceof AssistantError) throw new HttpError(STATUS[e.code] ?? 500, HTTP_CODE[e.code] ?? e.code, e.code, { ...e.detail }); throw e; }
};

export const ASSISTANT_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'POST', url: '/api/assistant/messages', auth: 'session', capability: 'prepare',
    bodyLimit: () => MESSAGE_BODY_LIMIT,
    ownIdProbe: { body: { text: '' }, expectStatus: 400 },
    review: { none: 'the assistant only prepares; every owner-commit action keeps its own review' },
    handler: async (ctx) => wrap(async () => {
      requireOwner(ctx);
      const rt = ctx.deps.assistant; if (!rt) throw new HttpError(503, 'disabled', 'disabled');
      const text = ctx.body['text']; if (typeof text !== 'string') throw badRequest('text is required');
      const p = ctx.principal;
      const lang = (await readUiLang(ctx.deps.db, p.user.id)) ?? 'he';
      let setupMode: SetupMode = 'assistant';
      const res = await ctx.tenant(async (tx) => {
        const info = await tx.query<{ off: Date | null; disabled: Date | null; created_at: Date; plan: string | null }>(
          `SELECT t.assistant_owner_off_at AS off, t.assistant_disabled_at AS disabled, t.created_at,
                  (SELECT pl.code FROM billing_accounts ba JOIN billing_plans pl ON pl.id = ba.plan_id WHERE ba.tenant_id = t.id) AS plan FROM tenants t WHERE t.id = $1`, [p.tenantId]);
        const flag = await tx.query<{ on: boolean }>(`SELECT assistant_enabled AS on FROM platform_flags LIMIT 1`);   // the platform kill switch (FT2-AC-11)
        const i = info.rows[0]; if (!i || !rt.enabled || i.disabled || flag.rows[0]?.on === false) throw new AssistantError('disabled');
        if (i.off) throw new AssistantError('owner_off');
        const conv = await tx.query<{ id: string }>(`SELECT id FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'`, [p.tenantId, p.user.id]);
        // The owner's effective setup mode, handed to the turn: `get_setup_state` must not report a constant (QA 88 D-1) and the assistant role cannot read the preference.
        setupMode = await readEffectiveSetupMode(tx, { enabled: rt.enabled }, p.tenantId);
        if (conv.rows[0]) await reapStaleTurns(tx, ctx.deps.clock, rt.service, p.tenantId, conv.rows[0].id);
        return beginTurn(tx, ctx.deps.clock, rt.service, { tenantId: p.tenantId, userId: p.user.id, displayName: p.user.displayName ?? '', plan: i.plan ?? 'trial', lang,
          text, inSetupWindow: ctx.now.getTime() - i.created_at.getTime() < 24 * 3_600_000,
          // Pasted addresses become a chat_paste import the owner reviews on the card; the model never sees them.
          stageAddresses: async () => (await createFromBytes(tx, ctx.deps.imports, { tenantId: p.tenantId, userId: p.user.id, source: 'chat_paste', filename: null, bytes: Buffer.from(text, 'utf8') })).id });
      });
      if (res.kind === 'turn') {
        // After the response is committed: the loop opens its own short transactions and holds none across the model call.
        void runTurn(rt.loop, { tenantId: p.tenantId, conversationId: res.conversationId, turnId: res.turnId, setupMode })
          .catch((err) => ctx.deps.logger.error({ err: err instanceof Error ? err.name : 'error' }, 'assistant turn crashed'));
      }
      return { turnId: res.turnId, diverted: res.kind === 'diverted' };
    }),
  },
  {
    method: 'GET', url: '/api/assistant/turns/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'assistant_turn',
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = ctx.params['id'] ?? ''; if (!isUuid(id)) throw notFound('turn');
      const rt = ctx.deps.assistant; const after = Number(ctx.query['after'] ?? '0') || 0;
      const v = await ctx.tenant(async (tx) => {
        if (rt) {
          const c = await tx.query<{ conversation_id: string }>(`SELECT t.conversation_id FROM assistant_turns t JOIN assistant_conversations c ON c.id = t.conversation_id WHERE t.tenant_id = $1 AND t.id = $2 AND c.user_id = $3`, [ctx.principal.tenantId, id, ctx.principal.user.id]);
          if (c.rows[0]) await reapStaleTurns(tx, ctx.deps.clock, rt.service, ctx.principal.tenantId, c.rows[0].conversation_id);
        }
        return readTurn(tx, ctx.principal.tenantId, id, after, ctx.principal.user.id);
      });
      if (!v) throw notFound('turn');
      return v;
    },
  },
  {
    method: 'POST', url: '/api/assistant/turns/:id/cancel', auth: 'session', capability: 'prepare', resourceParam: 'id', resource: 'assistant_turn',
    ownIdProbe: { body: {}, expectStatus: 200 },
    review: { none: 'stops the assistant; changes nothing the owner has not approved' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = ctx.params['id'] ?? ''; if (!isUuid(id)) throw notFound('turn');
      const known = await ctx.tenant((tx) => tx.query(`SELECT 1 FROM assistant_turns t JOIN assistant_conversations c ON c.id = t.conversation_id WHERE t.tenant_id = $1 AND t.id = $2 AND c.user_id = $3`, [ctx.principal.tenantId, id, ctx.principal.user.id]));
      if (known.rowCount === 0) throw notFound('turn');
      return { cancelRequested: await ctx.tenant((tx) => requestCancel(tx, ctx.deps.clock, ctx.principal.tenantId, id, ctx.principal.user.id)) };
    },
  },
  {
    method: 'GET', url: '/api/assistant/conversation', auth: 'session', capability: 'read',
    handler: async (ctx) => ctx.tenant(async (tx) => {
      const c = await tx.query<{ id: string }>(`SELECT id FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'`, [ctx.principal.tenantId, ctx.principal.user.id]);
      if (!c.rows[0]) return { messages: [], runningTurnId: null };
      if (ctx.deps.assistant) await reapStaleTurns(tx, ctx.deps.clock, ctx.deps.assistant.service, ctx.principal.tenantId, c.rows[0].id);
      const m = await tx.query<{ seq: number; role: string; content: Record<string, any> }>(
        `SELECT seq, role::text AS role, content FROM assistant_messages WHERE tenant_id = $1 AND conversation_id = $2 AND role IN ('owner','assistant','card','notice') ORDER BY seq`, [ctx.principal.tenantId, c.rows[0].id]);
      const messages = m.rows.flatMap((r): Record<string, unknown>[] => {
        // A diverted message keeps no text at all (review 82 H-3): only how many lines were removed. The screen words it (Phase 5 copy).
        if (r.role === 'owner') return r.content['diverted'] === true
          ? [{ seq: r.seq, role: 'owner', text: '', diverted: true, removedLines: Number(r.content['removed_lines'] ?? 0) || 0 }]
          : [{ seq: r.seq, role: 'owner', text: String(r.content['text'] ?? '') }];
        if (r.role === 'card') return [{ seq: r.seq, role: 'card', kind: r.content['kind'], id: r.content['id'] ?? null }];
        if (r.role === 'notice') return typeof r.content['reply'] === 'string' ? [{ seq: r.seq, role: 'assistant', text: r.content['reply'] }] : [{ seq: r.seq, role: 'notice', effects: r.content['effects'] ?? [] }];
        const item = r.content['item'];
        if (item?.type !== 'message') return [];
        return [{ seq: r.seq, role: 'assistant', text: (item.content ?? []).map((x: { text?: string }) => x.text ?? '').join('') }];
      });
      const run = await tx.query<{ id: string }>(`SELECT id FROM assistant_turns WHERE tenant_id = $1 AND conversation_id = $2 AND status = 'running'`, [ctx.principal.tenantId, c.rows[0].id]);
      return { messages, runningTurnId: run.rows[0]?.id ?? null };
    }),
  },
  {
    method: 'DELETE', url: '/api/assistant/conversation', auth: 'session', capability: 'owner_commit',
    review: { none: 'the owner clears their own chat history' },
    handler: async (ctx) => wrap(async () => {
      requireOwner(ctx);
      const rt = ctx.deps.assistant;
      // 409 `overloaded` while a turn is running (after the watchdog has had its say); the ledger and the hourly count survive the delete.
      await ctx.tenant((tx) => clearConversation(tx, ctx.deps.clock, rt?.service ?? { watchdogGraceMs: 30_000 }, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id }));
      return { cleared: true };
    }),
  },
  {
    method: 'GET', url: '/api/assistant/config', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const rt = ctx.deps.assistant;
      const t = await ctx.tenant(async (tx) => ({
        tenant: await tx.query<{ off: Date | null; disabled: Date | null }>(`SELECT assistant_owner_off_at AS off, assistant_disabled_at AS disabled FROM tenants WHERE id = $1`, [ctx.principal.tenantId]),
        flag: await tx.query<{ on: boolean }>(`SELECT assistant_enabled AS on FROM platform_flags LIMIT 1`) }));
      const r = t.tenant.rows[0];
      return { available: Boolean(rt?.enabled) && !r?.disabled && t.flag.rows[0]?.on !== false, ownerEnabled: !r?.off, providerRetention: rt?.providerRetention ?? null,
        /** The longest owner message the POST accepts, in characters (what the composer counts against). Null when the runtime is absent. */
        messageMaxChars: rt?.service.ownerMessageMaxChars ?? null };
    },
  },
  {
    method: 'PATCH', url: '/api/settings/assistant', auth: 'session', capability: 'owner_commit',
    review: { none: 'a preference toggle' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const enabled = ctx.body['enabled']; if (typeof enabled !== 'boolean') throw badRequest('enabled must be true or false');
      await ctx.tenant(async (tx) => {
        await tx.query(`UPDATE tenants SET assistant_owner_off_at = $2 WHERE id = $1`, [ctx.principal.tenantId, enabled ? null : ctx.now]);
        await audit(tx, { tenantId: ctx.principal.tenantId, action: 'assistant.owner_switch_set', decision: 'accepted', actorType: 'user', actorUserId: ctx.principal.user.id,
          subjectType: 'tenant', subjectId: ctx.principal.tenantId, at: ctx.now, detail: { enabled } });
      });
      return { ownerEnabled: enabled };
    },
  },
];
