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
import { beginTurn, readTurn, reapStaleTurns, requestCancel } from '../../domain/assistant/service.ts';
import { runTurn } from '../../domain/assistant/loop.ts';
import { checkControls } from '../../domain/assistant/controls.ts';
import { createFromBytes, uploadWithBlobCleanup } from '../../domain/import/service.ts';
import { requireOwner, isUuid } from './ft2Shared.ts';

const STATUS: Record<string, number> = { rate_limited: 429, overloaded: 409, context_too_long: 413, disabled: 503, owner_off: 403 };
const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try { return await fn(); } catch (e) { if (e instanceof AssistantError) throw new HttpError(STATUS[e.code] ?? 500, e.code, e.code); throw e; }
};

export const ASSISTANT_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'POST', url: '/api/assistant/messages', auth: 'session', capability: 'prepare',
    ownIdProbe: { body: { text: '' }, expectStatus: 413 },
    review: { none: 'the assistant only prepares; every owner-commit action keeps its own review' },
    handler: async (ctx) => wrap(async () => {
      requireOwner(ctx);
      const rt = ctx.deps.assistant; if (!rt) throw new HttpError(503, 'disabled', 'disabled');
      const text = ctx.body['text']; if (typeof text !== 'string') throw badRequest('text is required');
      const p = ctx.principal;
      const res = await ctx.tenant(async (tx) => {
        const info = await tx.query<{ off: Date | null; disabled: Date | null; created_at: Date; plan: string | null }>(
          `SELECT t.assistant_owner_off_at AS off, t.assistant_disabled_at AS disabled, t.created_at,
                  (SELECT pl.code FROM billing_accounts ba JOIN billing_plans pl ON pl.id = ba.plan_id WHERE ba.tenant_id = t.id) AS plan FROM tenants t WHERE t.id = $1`, [p.tenantId]);
        const i = info.rows[0]; if (!i || !rt.enabled || i.disabled) throw new AssistantError('disabled');
        if (i.off) throw new AssistantError('owner_off');
        const conv = await tx.query<{ id: string }>(`SELECT id FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'`, [p.tenantId, p.user.id]);
        if (conv.rows[0]) await reapStaleTurns(tx, ctx.deps.clock, rt.service, p.tenantId, conv.rows[0].id);
        return beginTurn(tx, ctx.deps.clock, rt.service, { tenantId: p.tenantId, userId: p.user.id, displayName: p.user.displayName ?? '', plan: i.plan ?? 'trial',
          text, inSetupWindow: ctx.now.getTime() - i.created_at.getTime() < 24 * 3_600_000,
          // Pasted addresses become a chat_paste import the owner reviews on the card; the model never sees them.
          stageAddresses: async () => (await createFromBytes(tx, ctx.deps.imports, { tenantId: p.tenantId, userId: p.user.id, source: 'chat_paste', filename: null, bytes: Buffer.from(text, 'utf8') })).id });
      });
      if (res.kind === 'turn') {
        // After the response is committed: the loop opens its own short transactions and holds none across the model call.
        void runTurn(rt.loop, { tenantId: p.tenantId, conversationId: res.conversationId, turnId: res.turnId })
          .catch((err) => ctx.deps.logger.error({ err: err instanceof Error ? err.name : 'error' }, 'assistant turn crashed'));
      }
      return { turnId: res.turnId, diverted: res.kind === 'diverted' };
    }),
  },
  {
    method: 'GET', url: '/api/assistant/turns/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'assistant_turn',
    handler: async (ctx) => {
      const id = ctx.params['id'] ?? ''; if (!isUuid(id)) throw notFound('turn');
      const rt = ctx.deps.assistant; const after = Number(ctx.query['after'] ?? '0') || 0;
      const v = await ctx.tenant(async (tx) => {
        if (rt) {
          const c = await tx.query<{ conversation_id: string }>(`SELECT conversation_id FROM assistant_turns WHERE tenant_id = $1 AND id = $2`, [ctx.principal.tenantId, id]);
          if (c.rows[0]) await reapStaleTurns(tx, ctx.deps.clock, rt.service, ctx.principal.tenantId, c.rows[0].conversation_id);
        }
        return readTurn(tx, ctx.principal.tenantId, id, after);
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
      const known = await ctx.tenant((tx) => tx.query(`SELECT 1 FROM assistant_turns WHERE tenant_id = $1 AND id = $2`, [ctx.principal.tenantId, id]));
      if (known.rowCount === 0) throw notFound('turn');
      return { cancelRequested: await ctx.tenant((tx) => requestCancel(tx, ctx.deps.clock, ctx.principal.tenantId, id)) };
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
        if (r.role === 'owner') return [{ seq: r.seq, role: 'owner', text: String(r.content['text'] ?? '') }];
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
    handler: async (ctx) => {
      requireOwner(ctx);
      await ctx.tenant((tx) => tx.query(`DELETE FROM assistant_conversations WHERE tenant_id = $1 AND user_id = $2`, [ctx.principal.tenantId, ctx.principal.user.id]));
      return { cleared: true };
    },
  },
  {
    method: 'GET', url: '/api/assistant/config', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const rt = ctx.deps.assistant;
      const t = await ctx.tenant((tx) => tx.query<{ off: Date | null; disabled: Date | null }>(`SELECT assistant_owner_off_at AS off, assistant_disabled_at AS disabled FROM tenants WHERE id = $1`, [ctx.principal.tenantId]));
      const r = t.rows[0];
      return { available: Boolean(rt?.enabled) && !r?.disabled, ownerEnabled: !r?.off, providerRetention: rt?.providerRetention ?? null };
    },
  },
  {
    method: 'PATCH', url: '/api/settings/assistant', auth: 'session', capability: 'owner_commit',
    review: { none: 'a preference toggle' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const enabled = ctx.body['enabled']; if (typeof enabled !== 'boolean') throw badRequest('enabled must be true or false');
      await ctx.tenant((tx) => tx.query(`UPDATE tenants SET assistant_owner_off_at = $2 WHERE id = $1`, [ctx.principal.tenantId, enabled ? null : ctx.now]));
      return { ownerEnabled: enabled };
    },
  },
];
void checkControls; void uploadWithBlobCleanup;
