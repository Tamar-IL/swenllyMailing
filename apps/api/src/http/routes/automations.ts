/**
 * apps/api/src/http/routes/automations.ts — automatic sequences (`domain/automations/service.ts`).
 *
 * Every write is the owner's. Only `activate` can cause mail, and it is review-bound: the screen echoes the digest of
 * every step's text and delay. `pause` is never refused for a stale screen: stopping mail must always work.
 */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { notFound, roleRefused } from '../kernel.ts';
import { seesPeople } from '../editorAccess.ts';
import type { Tx } from '../../db/pool.ts';
import {
  activateAutomation, addStep, besides, createAutomation, deleteAutomation, duplicateAutomation, duplicateStep, getAutomation, listAutomations, listDateFields, pauseAutomation, removeStep,
  updateAutomation, updateStep, type AutomationView,
} from '../../domain/automations/service.ts';
import { runTrial } from '../../domain/automations/trial.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { contentChanged, requireDigest } from '../reviewGuard.ts';
import { automationStanding } from '../../domain/billing/entitlements.ts';
import { raiseApprovalWait } from '../../domain/alerts/alerts.ts';
import { idParam, isUuid, requireOwner, withRefusals } from './ft2Shared.ts';

const actor = async (ctx: Ctx, tx: Tx) => {
  const tenant = await findTenantById(tx, ctx.principal.tenantId);
  if (!tenant) throw notFound('tenant');
  return { tenant, userId: ctx.principal.user.id, at: ctx.now };
};
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const trigger = (v: unknown) => { const o = (v ?? {}) as Record<string, unknown>; return { kind: o['kind'], groupId: o['groupId'], fileId: o['fileId'], at: o['at'], fieldId: o['fieldId'], formId: o['formId'], value: o['value'], days: o['days'] }; };
/** Only what the request named: a missing key means "leave it". */
const named = (body: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => k in body).map((k) => [k, body[k]]));
const STEP_KEYS = ['kind', 'parentId', 'path', 'afterId', 'beforeId', 'condition', 'groupId', 'fromGroupId', 'fieldId', 'value', 'note'] as const;
const listOf = (v: string | string[] | undefined): string[] => (typeof v === 'string' ? v.split(',').filter((x) => x !== '').slice(0, 30) : []);

export const AUTOMATION_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/automations', auth: 'session', capability: 'read',
    handler: async (ctx) => ctx.tenant(async (tx) => ({
      automations: await listAutomations(tx, ctx.principal.tenantId), dateFields: await listDateFields(tx, ctx.principal.tenantId),
    })),
  },
  {
    method: 'POST', url: '/api/automations', auth: 'session', capability: 'owner_commit',
    review: { none: 'creates an automation that is OFF and has no messages; nothing is sent' },
    handler: async (ctx) => {
      return { automation: await withRefusals(ctx, async (tx) => createAutomation(tx, { ...await actor(ctx, tx), name: ctx.body['name'], trigger: trigger(ctx.body['trigger']) })) };
    },
  },
  {
    method: 'GET', url: '/api/automations/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'automation',
    handler: async (ctx) => {
      return ctx.tenant(async (tx) => {
        const automation = await getAutomation(tx, ctx.principal.tenantId, idParam(ctx, 'automation'), { countAt: ctx.now });
        if (!automation) throw notFound('automation');
        // Why its messages would wait if it were on now, so that turning it on says so before and not after.
        return { automation, ...await besides(tx, ctx.principal.tenantId, automation), sendingStopped: ctx.deps.config.billing.enabled ? (await automationStanding(tx, ctx.principal.tenantId)).stopped : null };
      });
    },
  },
  {
    method: 'PATCH', url: '/api/automations/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'edits an automation that is OFF; turning it on is review-bound' },
    handler: async (ctx) => {
      const id = idParam(ctx, 'automation');
      return { automation: await withRefusals(ctx, async (tx) => updateAutomation(tx, { ...await actor(ctx, tx), id,
        ...('name' in ctx.body ? { name: ctx.body['name'] } : {}), ...('trigger' in ctx.body ? { trigger: trigger(ctx.body['trigger']) } : {}),
        ...named(ctx.body, ['exits', 'repeatMonths']) })) };
    },
  },
  {
    method: 'POST', url: '/api/automations/:id/duplicate', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'creates a copy that is OFF and has nobody in it; the original is only read' },
    handler: async (ctx) => {
      const id = idParam(ctx, 'automation');
      return withRefusals(ctx, async (tx) => duplicateAutomation(tx, { ...await actor(ctx, tx), id, platformMailDomain: ctx.deps.compose.platformMailDomain }));
    },
  },
  {
    // What would happen to one person. Reads only: it runs no sweep, writes no row and queues nothing.
    method: 'GET', url: '/api/automations/:id/trial', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'automation',
    handler: async (ctx) => {
      const id = idParam(ctx, 'automation'); const q = ctx.query;
      if (q['subscriberId'] && !seesPeople(ctx.principal)) throw roleRefused();
      return { trial: await withRefusals(ctx, (tx) => runTrial(tx, { tenantId: ctx.principal.tenantId, id, now: ctx.now, restPause: ctx.deps.config.broadcast.restPause,
        subscriberId: typeof q['subscriberId'] === 'string' && q['subscriberId'] !== '' ? q['subscriberId'] : null,
        startAt: typeof q['startAt'] === 'string' && q['startAt'] !== '' ? q['startAt'] : null, yes: listOf(q['yes']), no: listOf(q['no']) })) };
    },
  },
  {
    method: 'POST', url: '/api/automations/:id/steps', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'adds a step to an automation that is OFF; turning it on is review-bound' },
    ownIdProbe: { body: { delayMinutes: 0, subject: 'ברוכים הבאים', bodyText: 'שלום' }, expectStatus: 200 },
    handler: async (ctx) => {
      const id = idParam(ctx, 'automation');
      return { automation: await withRefusals(ctx, async (tx): Promise<AutomationView> => addStep(tx, { ...named(ctx.body, STEP_KEYS), ...await actor(ctx, tx), id, delayMinutes: ctx.body['delayMinutes'],
        subject: text(ctx.body['subject']), bodyText: text(ctx.body['bodyText']), platformMailDomain: ctx.deps.compose.platformMailDomain,
        ...(ctx.body['design'] === undefined || ctx.body['design'] === null ? {} : { design: ctx.body['design'] }) })) };
    },
  },
  {
    method: 'PATCH', url: '/api/automations/:id/steps/:stepId', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'changes a step of an automation that is OFF; turning it on is review-bound' },
    ownIdProbe: { body: { delayMinutes: 5 }, expectStatus: 404 },
    handler: async (ctx) => {
      const id = idParam(ctx, 'automation'); const stepId = ctx.params['stepId'] ?? '';
      if (!isUuid(stepId)) throw notFound('step');
      return { automation: await withRefusals(ctx, async (tx) => updateStep(tx, { ...named(ctx.body, ['delayMinutes', 'shift', ...STEP_KEYS]), ...await actor(ctx, tx), id, stepId })) };
    },
  },
  {
    method: 'POST', url: '/api/automations/:id/steps/:stepId/duplicate', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'adds a copy of a step to an automation that is OFF; turning it on is review-bound' },
    ownIdProbe: { expectStatus: 404 },
    handler: async (ctx) => {
      const id = idParam(ctx, 'automation'); const stepId = ctx.params['stepId'] ?? '';
      if (!isUuid(stepId)) throw notFound('step');
      return withRefusals(ctx, async (tx) => duplicateStep(tx, { ...await actor(ctx, tx), id, stepId, platformMailDomain: ctx.deps.compose.platformMailDomain }));
    },
  },
  {
    method: 'DELETE', url: '/api/automations/:id/steps/:stepId', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'automation',
    review: { none: 'removes a step nobody received from an automation that is OFF' },
    ownIdProbe: { expectStatus: 404 },
    handler: async (ctx) => {
      const id = idParam(ctx, 'automation'); const stepId = ctx.params['stepId'] ?? '';
      if (!isUuid(stepId)) throw notFound('step');
      return { automation: await withRefusals(ctx, async (tx) => removeStep(tx, { ...await actor(ctx, tx), id, stepId, inside: ctx.query['inside'] === '1' })) };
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
      const out = await withRefusals(ctx, async (tx) => {
        const done = await activateAutomation(tx, { ...await actor(ctx, tx), id, reviewDigest, acknowledgeWarnings: ctx.body['acknowledgeWarnings'] === true, config: ctx.deps.compose });
        if (done.ok && ctx.deps.config.billing.enabled && (await automationStanding(tx, ctx.principal.tenantId)).stopped === 'approval') {
          await raiseApprovalWait(tx, ctx.deps.queue, ctx.principal.tenantId, 'automation', ctx.now, ctx.deps.config.alerts.windowSeconds);
        }
        return done;
      });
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
