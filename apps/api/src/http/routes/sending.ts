/**
 * Today's use of the daily sending limit, for the report, and for the plan screen.
 */
import type { DashboardRoute, Ctx } from '../kernel.ts';
import { sendableSql } from '../../domain/broadcast/sendable.ts';
import { sendingCapacity, type SendingDeps } from '../../domain/delivery/capacity.ts';
import { requireAccount, subscriberHardCeiling } from '../../domain/billing/account.ts';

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
      // How long a mailing to the largest list the plan allows takes, from the same daily figure the send dialog uses.
      const people = await ctx.deps.db.withTenant(ctx.principal.tenantId, async (tx) => (ctx.deps.config.billing.enabled
        ? subscriberHardCeiling((await requireAccount(tx, ctx.principal.tenantId)).plan)
        : Number((await tx.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM subscribers s WHERE s.tenant_id = $1 AND ${sendableSql('$2')}`, [ctx.principal.tenantId, ctx.now])).rows[0]!.n)));
      return { ...c, windowEndsAt: c.windowEndsAt.toISOString(), fullListDays: c.perDay > 0 ? Math.max(1, Math.ceil(people / c.perDay)) : null };
    },
  },
];
