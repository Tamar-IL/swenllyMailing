/**
 * apps/api/src/http/routes/automations.ts — automatic sequences (`domain/automations/service.ts`).
 *
 * Every write is the owner's. Only `activate` can cause mail, and it is review-bound: the screen echoes the digest of
 * every step's text and delay. `pause` is never refused for a stale screen: stopping mail must always work.
 */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { notFound } from '../kernel.ts';
import type { Tx } from '../../db/pool.ts';
import {
  activateAutomation, addStep, createAutomation, deleteAutomation, getAutomation, listAutomations, pauseAutomation, removeStep,
  setStepDelay, updateAutomation, type AutomationView,
} from '../../domain/automations/service.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { contentChanged, requireDigest } from '../reviewGuard.ts';
import { idParam, isUuid, requireOwner, withRefusals } from './ft2Shared.ts';

const actor = async (ctx: Ctx, tx: Tx) => {
  const tenant = await findTenantById(tx, ctx.principal.tenantId);
  if (!tenant) throw notFound('tenant');
  return { tenant, userId: ctx.principal.user.id, at: ctx.now };
};
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const trigger = (v: unknown) => { const o = (v ?? {}) as Record<string, unknown>; return { kind: o['kind'], groupId: o['groupId'] ?? null, fileId: o['fileId'] ?? null }; };

export const AUTOMATION_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/automations', auth: 'session', capability: 'read',
    handler: async (ctx) => ({ automations: await ctx.tenant((tx) => listAutomations(tx, ctx.principal.tenantId)) }),
  },
  {
    method: 'POST', url: '/api/automations', auth: 'session', capability: 'owner_commit',
    review: { none: 'creates an automation that is OFF and has no messages; nothing is sent' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return { automation: await withRefusals(ctx, async (tx) => createAutomation(tx, { ...await actor(ctx, tx), name: ctx.body['name'], trigger: trigger(ctx.body['trigger']) })) };
    },
  },
  {
    method: 'GET', url: '/api/automations/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'automation',
    handler: async (ctx) => {
      const automation = await ctx.tenant((tx) => getAutomation(tx, ctx.principal.tenantId, idParam(ctx, 'automation')));
      if (!automation) throw notFound('automation');
      return { automation };
    },
  },
  {
    method: 'PATCH', url: '/api/automations/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'edits an automation that is OFF; turning it on is review-bound' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'automation');
      return { automation: await withRefusals(ctx, async (tx) => updateAutomation(tx, { ...await actor(ctx, tx), id,
        ...('name' in ctx.body ? { name: ctx.body['name'] } : {}), ...('trigger' in ctx.body ? { trigger: trigger(ctx.body['trigger']) } : {}) })) };
    },
  },
  {
    method: 'POST', url: '/api/automations/:id/steps', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'adds a draft message to an automation that is OFF; turning it on is review-bound' },
    ownIdProbe: { body: { delayMinutes: 0, subject: 'ברוכים הבאים', bodyText: 'שלום' }, expectStatus: 200 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'automation');
      return { automation: await withRefusals(ctx, async (tx): Promise<AutomationView> => addStep(tx, { ...await actor(ctx, tx), id, delayMinutes: ctx.body['delayMinutes'],
        subject: text(ctx.body['subject']), bodyText: text(ctx.body['bodyText']), platformMailDomain: ctx.deps.compose.platformMailDomain,
        ...(ctx.body['design'] === undefined || ctx.body['design'] === null ? {} : { design: ctx.body['design'] }) })) };
    },
  },
  {
    method: 'PATCH', url: '/api/automations/:id/steps/:stepId', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'changes a delay on an automation that is OFF; turning it on is review-bound' },
    ownIdProbe: { body: { delayMinutes: 5 }, expectStatus: 404 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'automation'); const broadcastId = ctx.params['stepId'] ?? '';
      if (!isUuid(broadcastId)) throw notFound('step');
      return { automation: await withRefusals(ctx, async (tx) => setStepDelay(tx, { ...await actor(ctx, tx), id, broadcastId, delayMinutes: ctx.body['delayMinutes'] })) };
    },
  },
  {
    method: 'DELETE', url: '/api/automations/:id/steps/:stepId', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'removes a draft message nobody received from an automation that is OFF' },
    ownIdProbe: { expectStatus: 404 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'automation'); const broadcastId = ctx.params['stepId'] ?? '';
      if (!isUuid(broadcastId)) throw notFound('step');
      return { automation: await withRefusals(ctx, async (tx) => removeStep(tx, { ...await actor(ctx, tx), id, broadcastId })) };
    },
  },
  {
    method: 'POST', url: '/api/automations/:id/activate', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: 'digest', ownIdProbe: { body: { reviewDigest: 'f'.repeat(64) }, expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'automation');
      if (!(await ctx.tenant((tx) => getAutomation(tx, ctx.principal.tenantId, id)))) throw notFound('automation');
      const reviewDigest = requireDigest(ctx.body, 'reviewDigest');
      const out = await withRefusals(ctx, async (tx) => activateAutomation(tx, { ...await actor(ctx, tx), id, reviewDigest,
        acknowledgeWarnings: ctx.body['acknowledgeWarnings'] === true, config: ctx.deps.compose }));
      if (!out.ok && out.reason === 'content_changed') throw contentChanged('review_changed');
      return out;
    },
  },
  {
    method: 'POST', url: '/api/automations/:id/pause', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'stops mail; nothing was reviewed' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'automation');
      const automation = await ctx.tenant(async (tx) => {
        await pauseAutomation(tx, { tenantId: ctx.principal.tenantId, id, at: ctx.now, actorUserId: ctx.principal.user.id, reason: 'owner' });
        return getAutomation(tx, ctx.principal.tenantId, id);
      });
      if (!automation) throw notFound('automation');
      return { automation };
    },
  },
  {
    method: 'DELETE', url: '/api/automations/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'removes an automation that is OFF and never sent anything' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'automation');
      await withRefusals(ctx, async (tx) => deleteAutomation(tx, { ...await actor(ctx, tx), id }));
      return { deleted: true };
    },
  },
];
