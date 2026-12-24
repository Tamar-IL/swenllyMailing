/**
 * apps/api/src/http/routes/campaigns.ts — the campaigns screen: the tabbed list, private names, folders, archive, delete.
 *
 * Answers carry codes, never sentences. None of these routes reads or writes the content of a message, and only a draft can
 * be deleted (`domain/broadcast/campaigns.ts`).
 */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { badRequest, notFound } from '../kernel.ts';
import { listCampaigns, SORTS, TABS, type CampaignSort, type CampaignTab } from '../../domain/dashboard/campaigns.ts';
import { bulkCampaigns, createFolder, deleteFolder, renameFolder, updateCampaign } from '../../domain/broadcast/campaigns.ts';
import { idParam, requireOwner, withRefusals } from './ft2Shared.ts';

const text = (ctx: Ctx, key: string): string | null => {
  const v = ctx.query[key];
  const s = Array.isArray(v) ? v[0] : v;
  return s === undefined || s === '' ? null : s;
};
function choice<T extends string>(ctx: Ctx, key: string, allowed: readonly T[], fallback: T): T {
  const v = text(ctx, key);
  if (v === null) return fallback;
  if (!(allowed as readonly string[]).includes(v)) throw badRequest(`unknown ${key}`);
  return v as T;
}
const actor = (ctx: Ctx) => ({ tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, at: ctx.now });

export const CAMPAIGN_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/campaigns', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const tab = choice<CampaignTab>(ctx, 'tab', TABS, 'sent');
      const limit = Number(text(ctx, 'limit') ?? 20);
      return withRefusals(ctx, (tx) => listCampaigns(tx, ctx.principal.tenantId, ctx.now, {
        tab, limit: Number.isInteger(limit) ? limit : 20, cursor: text(ctx, 'cursor'),
        // What leaves next is what matters in the outbox; everywhere else, the latest.
        sort: choice<CampaignSort>(ctx, 'sort', SORTS, tab === 'outbox' ? 'oldest' : 'newest'),
        filters: { q: text(ctx, 'q'), audience: text(ctx, 'audience'), folder: text(ctx, 'folder'), from: text(ctx, 'from'), to: text(ctx, 'to') },
      }));
    },
  },
  {
    method: 'PATCH', url: '/api/campaigns/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'broadcast',
    review: { none: 'the private name and the folder; neither is content, and nothing the readers get changes' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'broadcast');
      const out = await withRefusals(ctx, (tx) => updateCampaign(tx, { ...actor(ctx), id,
        ...('name' in ctx.body ? { name: ctx.body['name'] } : {}), ...('folderId' in ctx.body ? { folderId: ctx.body['folderId'] } : {}) }));
      if (!out) throw notFound('broadcast');
      return out;
    },
  },
  {
    method: 'POST', url: '/api/campaigns/bulk', auth: 'session', capability: 'owner_commit',
    review: { none: 'deletes drafts, or files and archives; every row is decided under its lock and nothing is sent' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return withRefusals(ctx, (tx) => bulkCampaigns(tx, { ...actor(ctx), action: ctx.body['action'], ids: ctx.body['ids'],
        folderId: ctx.body['folderId'], evenUnderReview: ctx.body['evenUnderReview'] === true }));
    },
  },
  {
    method: 'POST', url: '/api/campaign-folders', auth: 'session', capability: 'owner_commit',
    review: { none: 'an empty folder with a name the owner typed' },
    handler: async (ctx) => { requireOwner(ctx); return { folder: await withRefusals(ctx, (tx) => createFolder(tx, { ...actor(ctx), name: ctx.body['name'] })) }; },
  },
  {
    method: 'PATCH', url: '/api/campaign-folders/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'campaign_folder',
    review: { none: 'renames a folder' }, ownIdProbe: { body: { name: 'Folder' }, expectStatus: 200 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'folder');
      const folder = await withRefusals(ctx, (tx) => renameFolder(tx, { ...actor(ctx), id, name: ctx.body['name'] }));
      if (!folder) throw notFound('folder');
      return { folder };
    },
  },
  {
    method: 'DELETE', url: '/api/campaign-folders/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'campaign_folder',
    review: { none: 'removes a folder; the mailings in it stay' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'folder');
      const out = await withRefusals(ctx, (tx) => deleteFolder(tx, { ...actor(ctx), id }));
      if (!out) throw notFound('folder');
      return out;
    },
  },
];
