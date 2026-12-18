/**
 * apps/api/src/http/routes/setup.ts — FT-2 Phase 3 setup state (doc 20 section 5, doc 21 sections 2.3 and 3).
 *
 *   GET  /api/setup                    the derived state of the four steps (the one read model)
 *   POST /api/setup/:step/skip         store the owner's choice to skip a step      (idempotent)
 *   POST /api/setup/:step/unskip       take it back                                 (idempotent)
 *
 * Owner-only, all three. `:step` is one of recipients | groups | template | test_email (registered as four literal routes
 * per verb); anything else is 404. Progress itself is never written here: it comes from the records the other screens write.
 */
import type { DashboardRoute } from '../kernel.ts';
import { getSetupState, skipStep, unskipStep } from '../../domain/setup/service.ts';
import { SETUP_STEPS, type SetupState, type SetupStep } from '../../domain/setup/state.ts';
import { requireOwner } from './ft2Shared.ts';

const withCommit = (ctx: { deps: { config: { imports: { commitEnabled: boolean } } } }, s: SetupState): SetupState => ({ ...s, commitAvailable: ctx.deps.config.imports.commitEnabled });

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
      return { setup: withCommit(ctx, await ctx.tenant((tx) => skipStep(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, step, at: ctx.now }))) };
    },
  },
  {
    method: 'POST', url: `/api/setup/${step}/unskip`, auth: 'session', capability: 'owner_commit',
    review: { none: 'the owner takes back a skip; it commits nothing to recipients' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return { setup: withCommit(ctx, await ctx.tenant((tx) => unskipStep(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, step, at: ctx.now }))) };
    },
  },
];

export const SETUP_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/setup', auth: 'session', capability: 'read',
    handler: async (ctx) => { requireOwner(ctx); return { setup: withCommit(ctx, await ctx.tenant((tx) => getSetupState(tx, ctx.principal.tenantId, ctx.now))) }; },
  },
  ...SETUP_STEPS.flatMap(stepRoutes),
];
