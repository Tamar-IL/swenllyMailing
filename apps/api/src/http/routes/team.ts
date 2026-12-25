/**
 * apps/api/src/http/routes/team.ts — the team, invitations, and moving between businesses (`domain/team/service.ts`).
 *
 * The two PUBLIC routes are for somebody who has no account yet. They answer one refusal (`invalid_code`) for a wrong code, an
 * unknown address, a used, cancelled or expired invitation, so they say nothing about who has an account or an invitation, and
 * they share one per-address gate. The business a person asks to switch to is the ONE id in the product that comes from the
 * browser and names a business: it is only ever compared with their own memberships, and a miss is a 404.
 */
import type { AnyRoute, Ctx, PublicCtx } from '../kernel.ts';
import { badRequest, HttpError, notFound } from '../kernel.ts';
import { switchBusiness } from '../../domain/auth/identity.ts';
import { audit } from '../../domain/audit/log.ts';
import { sessionKey } from '../../lib/secrets.ts';
import {
  acceptInvite, cancelInvite, changeRole, checkInvite, invite, joinBusiness, listBusinesses, readTeam, removeMember, resendInvite, TeamError,
} from '../../domain/team/service.ts';
import type { Access } from '../../domain/team/service.ts';
import { isRole, readAreas } from '../../domain/team/roles.ts';
import { csrfTokenFor, sessionCookieHeader } from '../cookies.ts';
import { createIpGate, type IpGate } from '../ipGate.ts';
import { idParam, isUuid, requireOwner } from './ft2Shared.ts';

const SESSION_MAX_AGE_SECONDS = 14 * 86_400;
const INVITE_TRIES_PER_IP = 20;
/** Keyed on the application's config object, one gate per application (see `routes/auth.ts`). */
const gates = new WeakMap<object, IpGate>();
const gate = (ctx: PublicCtx | Ctx): IpGate => {
  const key = ctx.deps.config as unknown as object;
  let g = gates.get(key);
  if (!g) { g = createIpGate({ limit: INVITE_TRIES_PER_IP, windowMs: 15 * 60_000 }); gates.set(key, g); }
  return g;
};

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const EMAIL = /^[^\s@]+@[^\s@.]+\.[^\s@]+$/;
const badCode = () => new HttpError(400, 'invalid_code', 'that invitation cannot be used');
const STATUS: Partial<Record<string, number>> = { not_found: 404, owner_only: 403, too_soon: 429, too_many_invites: 429, too_many_sends: 429 };

async function team<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (err) {
    if (err instanceof TeamError) throw new HttpError(STATUS[err.code] ?? 409, err.code, err.code, err.detail);
    throw err;
  }
}
const actor = (ctx: Ctx) => ({ tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id });
const teamOf = (ctx: Ctx) => ctx.tenant((tx) => readTeam(tx, { ...actor(ctx), at: ctx.now }));

/** The role an owner chose, and the areas of an editor they want to limit. Anything this release does not know is refused, not trimmed. */
function accessOf(ctx: Ctx): Access {
  const role = ctx.body['role'];
  if (!isRole(role)) throw badRequest('role must be owner, member, viewer or bookkeeper');
  const areas = readAreas(role, ctx.body['areas']);
  if (areas === undefined) throw new HttpError(400, 'areas_invalid', 'areas is a list of what an editor may work on, with at least one');
  return { role, areas };
}

function codeAttempt(ctx: PublicCtx): { email: string; code: string } {
  const email = text(ctx.body['email']); const code = text(ctx.body['code']);
  if (email === '' || code === '') throw badRequest('email and code are required');
  if (!gate(ctx).allow(ctx.request.ip ?? 'unknown', ctx.now)) throw new HttpError(429, 'too_many_attempts', 'too many attempts from this address');
  return { email, code };
}

export const TEAM_ROUTES: readonly AnyRoute[] = [
  {
    method: 'POST', url: '/api/auth/invite/check', auth: 'public',
    handler: async (ctx) => {
      const found = await team(() => checkInvite(ctx.deps.db, ctx.deps.clock, codeAttempt(ctx)));
      if (!found) throw badCode();
      gate(ctx).refund(ctx.request.ip ?? 'unknown');
      return found;
    },
  },
  {
    method: 'POST', url: '/api/auth/invite/accept', auth: 'public',
    handler: async (ctx) => {
      const attempt = codeAttempt(ctx);
      const password = typeof ctx.body['password'] === 'string' ? ctx.body['password'] : '';
      const ua = ctx.request.headers['user-agent'];
      const r = await team(() => acceptInvite(ctx.deps.db, ctx.deps.queue, ctx.deps.clock, { ...attempt, password, displayName: ctx.body['displayName'],
        ip: ctx.request.ip ?? null, userAgent: typeof ua === 'string' ? ua : null }));
      if (!r.ok) {
        if (r.reason === 'invalid_code') throw badCode();
        // The rest is said only to somebody holding a valid code for this address.
        throw new HttpError(r.reason === 'invalid_credentials' ? 401 : 400, r.reason, r.reason);
      }
      gate(ctx).refund(ctx.request.ip ?? 'unknown');
      ctx.reply.header('set-cookie', sessionCookieHeader(ctx.deps.config, r.sessionId, SESSION_MAX_AGE_SECONDS));
      return { ok: true, csrfToken: csrfTokenFor(sessionKey(r.sessionId), ctx.deps.config.sessionSecret, r.tenantId) };
    },
  },

  {
    method: 'GET', url: '/api/businesses', auth: 'session', capability: 'read',
    handler: async (ctx) => ({ businesses: await listBusinesses(ctx.deps.db, ctx.principal.user.id, ctx.principal.tenantId) }),
  },
  {
    method: 'POST', url: '/api/businesses/switch', auth: 'session', capability: 'owner_commit',
    handler: async (ctx) => {
      const id = ctx.body['businessId'];
      if (!isUuid(id)) throw notFound('business');
      const to = await ctx.deps.db.withSystem(async (tx) => {
        const m = await switchBusiness(tx, { sessionKey: ctx.principal.sessionKey, userId: ctx.principal.user.id, tenantId: id });
        if (m) await audit(tx, { tenantId: m.tenantId, action: 'auth.business_switched', decision: 'accepted', actorType: 'user', actorUserId: ctx.principal.user.id, at: ctx.now, detail: {} });
        return m;
      });
      if (!to) throw notFound('business');
      return { ok: true };
    },
  },
  {
    method: 'POST', url: '/api/businesses/join', auth: 'session', capability: 'owner_commit',
    handler: async (ctx) => {
      const code = text(ctx.body['code']);
      if (code === '') throw badRequest('code is required');
      if (!gate(ctx).allow(`user:${ctx.principal.user.id}`, ctx.now)) throw new HttpError(429, 'too_many_attempts', 'too many attempts');
      const { id, email, displayName } = ctx.principal.user;
      const joined = await team(() => joinBusiness(ctx.deps.db, ctx.deps.queue, ctx.deps.clock, { id, email, displayName }, code));
      if (!joined) throw badCode();
      return { ok: true, businessId: joined.tenantId };
    },
  },

  {
    method: 'GET', url: '/api/team', auth: 'session', capability: 'read',
    handler: async (ctx) => { requireOwner(ctx); return teamOf(ctx); },
  },
  {
    method: 'POST', url: '/api/team/invites', auth: 'session', capability: 'owner_commit',
    handler: async (ctx) => {
      requireOwner(ctx);
      const email = text(ctx.body['email']);
      if (!EMAIL.test(email) || email.length > 254) throw new HttpError(400, 'invalid_address', 'that is not an email address');
      const access = accessOf(ctx);
      await team(() => invite(ctx.deps.db, ctx.deps.queue, ctx.deps.clock, actor(ctx), { email, ...access }));
      return teamOf(ctx);
    },
  },
  {
    method: 'POST', url: '/api/team/invites/:id/resend', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'team_invite',
    handler: async (ctx) => {
      requireOwner(ctx);
      await team(() => resendInvite(ctx.deps.db, ctx.deps.queue, ctx.deps.clock, actor(ctx), idParam(ctx, 'invitation')));
      return teamOf(ctx);
    },
  },
  {
    method: 'DELETE', url: '/api/team/invites/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'team_invite',
    handler: async (ctx) => {
      requireOwner(ctx);
      await team(() => cancelInvite(ctx.deps.db, ctx.deps.clock, actor(ctx), idParam(ctx, 'invitation')));
      return teamOf(ctx);
    },
  },
  {
    method: 'PATCH', url: '/api/team/members/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'team_member',
    ownIdProbe: { body: { role: 'member' }, expectStatus: 200 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'team member');
      const members = (await teamOf(ctx)).members;
      if (!members.some((m) => m.userId === id)) throw notFound('team member');
      const access = accessOf(ctx);
      await team(() => changeRole(ctx.deps.db, ctx.deps.queue, ctx.deps.clock, actor(ctx), id, access));
      // An owner who has just given themselves a smaller role may no longer read the team.
      return id === ctx.principal.user.id && access.role !== 'owner' ? { members: [], invites: [] } : teamOf(ctx);
    },
  },
  {
    method: 'DELETE', url: '/api/team/members/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'team_member',
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'team member');
      const out = await team(() => removeMember(ctx.deps.db, ctx.deps.queue, ctx.deps.clock, actor(ctx), id));
      return id === ctx.principal.user.id ? { ...out, members: [], invites: [] } : { ...out, ...(await teamOf(ctx)) };
    },
  },
];
