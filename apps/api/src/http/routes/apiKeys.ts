/** apps/api/src/http/routes/apiKeys.ts — the owner makes, sees and revokes API keys. Signed-in screens only: a key can never reach these. */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { HttpError, notFound } from '../kernel.ts';
import { ApiKeyError, createApiKey, EXPIRY_DAYS, listApiKeys, MAX_LIVE_KEYS, revokeApiKey } from '../../domain/apikeys/service.ts';
import { readInvites, resumeInvites } from '../../domain/publicapi/invites.ts';
import { idParam, requireOwner } from './ft2Shared.ts';

const guarded = async <T>(run: () => Promise<T>): Promise<T> => {
  try { return await run(); } catch (err) {
    if (err instanceof ApiKeyError) throw new HttpError(err.status, err.code, err.code, { ...err.detail });
    throw err;
  }
};
const who = (ctx: Ctx) => ({ tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, at: ctx.now });

export const API_KEY_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/api-keys', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      requireOwner(ctx);
      return { keys: await ctx.tenant((tx) => listApiKeys(tx, ctx.principal.tenantId, ctx.now)), max: MAX_LIVE_KEYS, expiryDays: EXPIRY_DAYS,
        invites: await ctx.tenant((own) => ctx.deps.db.withSystem((system) => readInvites(own, system, ctx.principal.tenantId, ctx.now))), baseUrl: new URL('/api/v1', ctx.deps.config.appBaseUrl).toString() };
    },
  },
  {
    /** The one answer that ever holds the whole key. */
    method: 'POST', url: '/api/api-keys', auth: 'session', capability: 'owner_commit', review: { none: 'the owner types the name and picks the permissions of a new key' },
    handler: (ctx) => { requireOwner(ctx); return guarded(() => ctx.tenant((tx) => createApiKey(tx, { ...who(ctx), name: ctx.body['name'], scopes: ctx.body['scopes'], expiresInDays: ctx.body['expiresInDays'] }))); },
  },
  {
    method: 'POST', url: '/api/api-keys/:id/revoke', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'api_key',
    review: { none: 'stops a key at once; the dialog names it' },
    handler: async (ctx) => {
      requireOwner(ctx);
      if (!(await ctx.tenant((tx) => revokeApiKey(tx, { ...who(ctx), id: idParam(ctx, 'api key') })))) throw notFound('api key');
      return { ok: true };
    },
  },
  {
    method: 'POST', url: '/api/api-keys/invites/resume', auth: 'session', capability: 'owner_commit',
    review: { none: 'lets keys invite again; the notice says why they were stopped' },
    handler: async (ctx) => {
      requireOwner(ctx);
      if (!(await ctx.tenant((tx) => resumeInvites(tx, who(ctx))))) throw notFound('pause');
      return { ok: true };
    },
  },
];
