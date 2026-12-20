/**
 * apps/api/src/http/routes/setup.ts — FT-2 Phase 3 setup state (doc 20 section 5, doc 21 sections 2.3 and 3).
 *
 *   GET  /api/setup                    the derived state of the four steps (the one read model)
 *   POST /api/setup/:step/skip         store the owner's choice to skip a step      (idempotent)
 *   POST /api/setup/:step/unskip       take it back                                 (idempotent)
 *   PATCH /api/setup/mode              store the owner's chosen setup mode ('assistant' | 'manual')  (idempotent)
 *
 * Owner-only, all of them. `:step` is one of recipients | groups | template | test_email (registered as four literal routes
 * per verb); anything else is 404. Progress itself is never written here: it comes from the records the other screens write.
 */
import type { DashboardRoute } from '../kernel.ts';
import { badRequest } from '../kernel.ts';
import { getSetupState, observeSetupMilestones, setSetupMode, skipStep, unskipStep, withSetupMode } from '../../domain/setup/service.ts';
import { SETUP_STEPS, isSetupMode, type SetupState, type SetupStep } from '../../domain/setup/state.ts';
import { commitStatusOf, refusalFor } from '../../domain/setup/commitGate.ts';
import { readCapacityGate } from '../../domain/import/service.ts';
import { requireOwner } from './ft2Shared.ts';

type SetupCtx = { deps: { imports: Parameters<typeof readCapacityGate>[1]; assistant?: { enabled: boolean } | null }; principal: { tenantId: string }; now: Date };
/** Every answer carries `commitAvailable` and the setup mode (`mode` is effective: 'manual' while the assistant is off, `lastMode` is what is stored). */
const decorate = async (tx: Parameters<typeof withSetupMode>[0], ctx: SetupCtx, s: SetupState): Promise<SetupState> => {
  const env = { enabled: Boolean(ctx.deps.assistant?.enabled) };
  // Critic 95 n-3: the SAME predicate the commit and the assistant use (lesson 93 M-2), so a trial list held for operator review, a suspended
  // account or a full plan (one more person would be refused: 1 row, critic 96 n-5) is not told "it expired because you did not send it". A read, no lock, in the owner's own transaction.
  const commitAvailable = commitStatusOf(refusalFor(await readCapacityGate(tx, ctx.deps.imports, ctx.principal.tenantId, { lock: false }), 1)) === 'available';
  const out = await withSetupMode(tx, env, ctx.principal.tenantId, { ...s, commitAvailable });
  // F7 instrumentation: first-session mode and mode at first completion (set-once). Only the owner's own setup routes come here.
  await observeSetupMilestones(tx, env, { tenantId: ctx.principal.tenantId, state: out, at: ctx.now });
  return out;
};

/**
 * One literal route per step and verb, not `:step`: a step is a closed set, not a tenant row, so there
 * is no resource id for the AC-D2 sweep to probe, and an unknown step is simply an unknown route (404).
 */
const stepRoutes = (step: SetupStep): DashboardRoute[] => [
  {
    method: 'POST', url: `/api/setup/${step}/skip`, auth: 'session', capability: 'owner_commit',
    review: { none: 'the owner\'s own choice to skip a checklist step; it commits nothing to recipients' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return { setup: await ctx.tenant(async (tx) => decorate(tx, ctx, await skipStep(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, step, at: ctx.now }))) };
    },
  },
  {
    method: 'POST', url: `/api/setup/${step}/unskip`, auth: 'session', capability: 'owner_commit',
    review: { none: 'the owner takes back a skip; it commits nothing to recipients' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return { setup: await ctx.tenant(async (tx) => decorate(tx, ctx, await unskipStep(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, step, at: ctx.now }))) };
    },
  },
];

export const SETUP_ROUTES: readonly DashboardRoute[] = [
  {
    // `read` stays correct (review 89 m5): the only write is F7's set-once first-session record, which is bookkeeping about the owner's
    // own tenant, not a change to anything the owner or a recipient sees. It is skipped after the first call (observeSetupMilestones
    // reads before it writes), the route is owner-only (`requireOwner`) so no read-only principal reaches it, and moving it to a
    // separate "I opened setup" POST would make F7 depend on the client remembering to call it (an unobserved owner is a silent hole).
    method: 'GET', url: '/api/setup', auth: 'session', capability: 'read',
    handler: async (ctx) => { requireOwner(ctx); return { setup: await ctx.tenant(async (tx) => decorate(tx, ctx, await getSetupState(tx, ctx.principal.tenantId, ctx.now))) }; },
  },
  {
    method: 'PATCH', url: '/api/setup/mode', auth: 'session', capability: 'owner_commit',
    review: { none: 'the owner\'s own choice of how to set up (chat or screens); it commits nothing to recipients' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const mode = ctx.body['mode'];
      if (!isSetupMode(mode)) throw badRequest('mode must be "assistant" or "manual"');
      return { setup: await ctx.tenant(async (tx) => {
        await setSetupMode(tx, { enabled: Boolean(ctx.deps.assistant?.enabled) }, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, mode, at: ctx.now });
        return decorate(tx, ctx, await getSetupState(tx, ctx.principal.tenantId, ctx.now));
      }) };
    },
  },
  ...SETUP_STEPS.flatMap(stepRoutes),
];
