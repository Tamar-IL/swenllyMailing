/** apps/api/src/http/routes/webhooksOut.ts — the addresses an owner wants told. Owner only, signed-in screens only. */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { HttpError, notFound } from '../kernel.ts';
import { WEBHOOK_EVENTS } from '../../domain/webhooks/events.ts';
import {
  createEndpoint, deleteEndpoint, listDeliveries, listEndpoints, MAX_ENDPOINTS, rotateSecret, sendTest, setEndpointPaused, updateEndpoint, WebhookError,
} from '../../domain/webhooks/service.ts';
import type { Tx } from '../../db/pool.ts';
import { idParam, requireOwner } from './ft2Shared.ts';

const who = (ctx: Ctx) => ({ tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, at: ctx.now });
/** `null` from the domain = no such address in this account. */
async function run<T>(ctx: Ctx, fn: (tx: Tx) => Promise<T | null>): Promise<T> {
  try {
    const out = await ctx.tenant(fn);
    if (out === null) throw notFound('webhook');
    return out;
  } catch (err) {
    if (err instanceof WebhookError) throw new HttpError(err.status, err.code, err.code, { ...err.detail });
    throw err;
  }
}
const one = { resourceParam: 'id', resource: 'webhook' } as const;

export const WEBHOOK_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/webhooks', auth: 'session', capability: 'read',
    handler: async (ctx) => { requireOwner(ctx); return { endpoints: await ctx.tenant((tx) => listEndpoints(tx, ctx.principal.tenantId, ctx.now)), max: MAX_ENDPOINTS, events: WEBHOOK_EVENTS }; },
  },
  {
    method: 'POST', url: '/api/webhooks', auth: 'session', capability: 'owner_commit', review: { none: 'the owner types their own system\'s address; nothing is sent until something happens' },
    handler: async (ctx) => { requireOwner(ctx); return run(ctx, (tx) => createEndpoint(tx, ctx.deps.webhookKms, who(ctx), { url: ctx.body['url'], events: ctx.body['events'] })); },
  },
  {
    method: 'PATCH', url: '/api/webhooks/:id', auth: 'session', capability: 'owner_commit', ...one, review: { none: 'the owner edits the address or the events of their own webhook' },
    handler: async (ctx) => { requireOwner(ctx); const id = idParam(ctx, 'webhook'); return { endpoint: await run(ctx, (tx) => updateEndpoint(tx, who(ctx), id, { url: ctx.body['url'], events: ctx.body['events'] })) }; },
  },
  {
    method: 'POST', url: '/api/webhooks/:id/pause', auth: 'session', capability: 'owner_commit', ...one, review: { none: 'stops calling an address; undone by resume' },
    handler: async (ctx) => { requireOwner(ctx); const id = idParam(ctx, 'webhook'); return { endpoint: await run(ctx, (tx) => setEndpointPaused(tx, who(ctx), id, true)) }; },
  },
  {
    method: 'POST', url: '/api/webhooks/:id/resume', auth: 'session', capability: 'owner_commit', ...one, review: { none: 'starts calling an address the owner already set' },
    handler: async (ctx) => { requireOwner(ctx); const id = idParam(ctx, 'webhook'); return { endpoint: await run(ctx, (tx) => setEndpointPaused(tx, who(ctx), id, false)) }; },
  },
  {
    method: 'POST', url: '/api/webhooks/:id/secret', auth: 'session', capability: 'owner_commit', ...one, review: { none: 'a new signing secret; the old one still signs for a day' },
    handler: async (ctx) => { requireOwner(ctx); const id = idParam(ctx, 'webhook'); return run(ctx, (tx) => rotateSecret(tx, ctx.deps.webhookKms, who(ctx), id)); },
  },
  {
    method: 'POST', url: '/api/webhooks/:id/test', auth: 'session', capability: 'owner_commit', ...one, review: { none: 'sends a made-up example to the owner\'s own system' },
    handler: async (ctx) => { requireOwner(ctx); const id = idParam(ctx, 'webhook'); return run(ctx, (tx) => sendTest(tx, ctx.deps.queue, who(ctx), id)); },
  },
  {
    method: 'GET', url: '/api/webhooks/:id/deliveries', auth: 'session', capability: 'read', ...one,
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'webhook'), cursor = ctx.query['cursor'];
      return run(ctx, (tx) => listDeliveries(tx, ctx.principal.tenantId, id, { cursor: typeof cursor === 'string' && cursor !== '' ? cursor : null, limit: 25 }));
    },
  },
  {
    // Last: the isolation test walks this list in order, and the others need the row.
    method: 'DELETE', url: '/api/webhooks/:id', auth: 'session', capability: 'owner_commit', ...one, review: { none: 'removes an address and its log; the dialog names it' },
    handler: async (ctx) => { requireOwner(ctx); const id = idParam(ctx, 'webhook'); await run(ctx, async (tx) => (await deleteEndpoint(tx, who(ctx), id)) || null); return { ok: true }; },
  },
];
