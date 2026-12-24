/**
 * apps/api/src/http/routes/groups.ts — FT-2 Phase 2 groups API (doc 20 section 3, doc 21 section 8).
 *
 * Membership is a fixed set the owner chose (decision O6); a smart group's rule is set in `growth.ts` and brought up
 * to date when this file's detail route is read. The two
 * membership routes are review-bound: `POST .../members/preview` returns the effect and a
 * `reviewDigest`, and `POST .../members` must echo it (a stale one is `409 review_changed`).
 * Every route resolves the group under RLS first, so another tenant's id is a plain 404 whatever
 * the body says. No route here returns an address except the member listing, which shows the owner
 * their own subscribers exactly as the subscribers screen does.
 */
import type { DashboardRoute } from '../kernel.ts';
import { notFound } from '../kernel.ts';
import {
  archiveGroup, changeMembership, createGroup, deleteGroup, getGroup, groupSaveDigestFor, listGroups, listMembers,
  previewMembership, renameGroup, saveGroup, sendableCount, type GroupView,
} from '../../domain/groups/service.ts';
import { refreshSmartGroup } from '../../domain/groups/rules.ts';
import { groupUses } from '../../domain/groups/uses.ts';
import { contentChanged, requireDigest } from '../reviewGuard.ts';
import { idParam, requireOwner, withRefusals } from './ft2Shared.ts';

const one = (v: string | string[] | undefined): string | null => (Array.isArray(v) ? v[0] : v) ?? null;

/** A group plus what the screen needs to act on it: who would really receive, and the save digest. */
async function detail(ctx: Parameters<DashboardRoute['handler']>[0], g: GroupView) {
  const sendable = await ctx.tenant((tx) => sendableCount(tx, ctx.principal.tenantId, g.id, ctx.now));
  return { group: { ...g, sendable, ...(g.ownerSaved ? {} : { contentDigest: groupSaveDigestFor(g) }) } };
}

export const GROUP_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/groups', auth: 'session', capability: 'read',
    handler: async (ctx) => ({ groups: await ctx.tenant((tx) => listGroups(tx, ctx.principal.tenantId, { includeArchived: one(ctx.query['archived']) === '1' })) }),
  },
  {
    method: 'POST', url: '/api/groups', auth: 'session', capability: 'owner_commit',
    review: { none: 'the owner names a new empty group; no recipient changes' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const group = await withRefusals(ctx, (tx) => createGroup(tx, {
        tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, name: ctx.body['name'],
        reserved: ctx.deps.config.imports.groupReservedWords, at: ctx.now }));
      return { group };
    },
  },
  {
    method: 'GET', url: '/api/groups/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'group',
    handler: async (ctx) => {
      const g = await ctx.tenant(async (tx) => {
        const id = idParam(ctx, 'group');
        await refreshSmartGroup(tx, ctx.principal.tenantId, id, ctx.now);
        return getGroup(tx, ctx.principal.tenantId, id);
      });
      if (!g) throw notFound('group');
      return detail(ctx, g);
    },
  },
  {
    method: 'PATCH', url: '/api/groups/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'group',
    review: { none: 'the owner renames their own group; no recipient changes' },
    ownIdProbe: { body: { name: 'קבוצה בדיקה' }, expectStatus: 200 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'group');
      const g = await withRefusals(ctx, async (tx) => {
        if (!(await getGroup(tx, ctx.principal.tenantId, id))) return null;
        return renameGroup(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, id, name: ctx.body['name'],
          reserved: ctx.deps.config.imports.groupReservedWords, at: ctx.now });
      });
      if (!g) throw notFound('group');
      return { group: g };
    },
  },
  {
    method: 'GET', url: '/api/groups/:id/members', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'group',
    handler: async (ctx) => {
      const page = Number(one(ctx.query['page']) ?? '1');
      const out = await ctx.tenant((tx) => listMembers(tx, ctx.principal.tenantId, idParam(ctx, 'group'), Number.isInteger(page) && page > 0 ? page : 1));
      if (!out) throw notFound('group');
      return out;
    },
  },
  {
    // What uses the group: read before it is archived or deleted. The digest goes back with that action.
    method: 'GET', url: '/api/groups/:id/uses', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'group',
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'group');
      const out = await ctx.tenant(async (tx) => ((await getGroup(tx, ctx.principal.tenantId, id)) ? groupUses(tx, ctx.principal.tenantId, id, ctx.now) : null));
      if (!out) throw notFound('group');
      return out;
    },
  },
  {
    // What a membership change WOULD do, and the digest of exactly that. Commits nothing.
    method: 'POST', url: '/api/groups/:id/members/preview', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'group',
    review: { none: 'read-only preview; commits nothing' },
    ownIdProbe: { body: { add: [], remove: [] }, expectStatus: 400 },
    handler: async (ctx) => {
      requireOwner(ctx);
      return withRefusals(ctx, (tx) => previewMembership(tx, { tenantId: ctx.principal.tenantId, groupId: idParam(ctx, 'group'),
        add: ctx.body['add'], remove: ctx.body['remove'] }));
    },
  },
  {
    method: 'POST', url: '/api/groups/:id/members', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'group',
    review: 'digest', ownIdProbe: { body: { add: [], remove: [], reviewDigest: 'f'.repeat(64) }, expectStatus: 400 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const groupId = idParam(ctx, 'group');
      // Existence first (404 for another tenant's id whatever the body), then the digest.
      if (!(await ctx.tenant((tx) => getGroup(tx, ctx.principal.tenantId, groupId)))) throw notFound('group');
      const reviewDigest = requireDigest(ctx.body, 'reviewDigest');
      const out = await withRefusals(ctx, (tx) => changeMembership(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id,
        groupId, add: ctx.body['add'], remove: ctx.body['remove'], reviewDigest, at: ctx.now }));
      if (!out.ok) throw contentChanged('review_changed');
      return { ok: true, effect: out.effect };
    },
  },
  {
    // An assistant proposal the owner saves. `contentDigest` comes with the group (GET /api/groups/:id).
    method: 'POST', url: '/api/groups/:id/save', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'group',
    review: 'digest', ownIdProbe: { body: { contentDigest: 'f'.repeat(64) }, expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'group');
      if (!(await ctx.tenant((tx) => getGroup(tx, ctx.principal.tenantId, id)))) throw notFound('group');
      const contentDigest = requireDigest(ctx.body);
      const g = await withRefusals(ctx, (tx) => saveGroup(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, id, contentDigest, at: ctx.now }));
      if (!g) throw notFound('group');
      return { group: g };
    },
  },
  // The destructive routes come LAST: the AC-D2 sweep drives every route of a kind against one shared fixture.
  {
    method: 'POST', url: '/api/groups/:id/archive', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'group',
    review: { none: 'removes a group from selection; refused until the list of what uses it was seen (usesDigest)' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const g = await withRefusals(ctx, (tx) => archiveGroup(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, id: idParam(ctx, 'group'), usesDigest: ctx.body['usesDigest'], at: ctx.now }));
      if (!g) throw notFound('group');
      return { group: g };
    },
  },
  {
    method: 'DELETE', url: '/api/groups/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'group',
    review: { none: 'removes owner data; subscribers stay on the list; refused until the list of what uses it was seen (usesDigest)' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const out = await withRefusals(ctx, (tx) => deleteGroup(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, id: idParam(ctx, 'group'), usesDigest: ctx.body['usesDigest'], at: ctx.now }));
      if (!out) throw notFound('group');
      return out;
    },
  },
];
