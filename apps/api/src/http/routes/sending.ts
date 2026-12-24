/**
 * Today's use of the daily sending limit, for the report, and for the plan screen.
 */
import type { DashboardRoute, Ctx } from '../kernel.ts';
import { sendingCapacity, type SendingDeps } from '../../domain/delivery/capacity.ts';

export const sendingDeps = (ctx: Ctx): SendingDeps => ({
  db: ctx.deps.db, outboundMail: ctx.deps.ports.outboundMail, billingEnabled: ctx.deps.config.billing.enabled,
  windowStartHour: ctx.deps.config.broadcast.windowStartHour, configDailyCap: ctx.deps.config.broadcast.dailyCap,
  reservePercent: ctx.deps.config.broadcast.reservePercent,
});

export const SENDING_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/sending-capacity', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const c = await sendingCapacity(sendingDeps(ctx), ctx.principal.tenantId, ctx.now);
      return { ...c, windowEndsAt: c.windowEndsAt.toISOString() };
    },
  },
];
