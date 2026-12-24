/**
 * apps/api/src/http/routes/growth.ts — smart-group rules, copies of a broadcast, reports and the list export.
 */
import type { DashboardRoute } from '../kernel.ts';
import { HttpError, notFound } from '../kernel.ts';
import { audit } from '../../domain/audit/log.ts';
import { duplicateBroadcast, resendToMissed } from '../../domain/broadcast/copy.ts';
import { EXPORT_HEADER, exportRows, readReports } from '../../domain/dashboard/reports.ts';
import { checkRuleRefs, countMatching, parseRule, refreshSmartGroup, setRule } from '../../domain/groups/rules.ts';
import { getGroup, sendableCount } from '../../domain/groups/service.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { toCsv } from '../../lib/csvExport.ts';
import { idParam, requireOwner, withRefusals } from './ft2Shared.ts';

export const GROWTH_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'POST', url: '/api/group-rules/preview', auth: 'session', capability: 'owner_commit',
    review: { none: 'read-only count of who a rule matches; commits nothing' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return withRefusals(ctx, async (tx) => {
        const rule = parseRule(ctx.body['rule']);
        await checkRuleRefs(tx, ctx.principal.tenantId, rule);
        return { matching: await countMatching(tx, ctx.principal.tenantId, rule, ctx.now) };
      });
    },
  },
  {
    method: 'POST', url: '/api/groups/:id/rule', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'group',
    review: { none: 'the owner sets the rule of their own group; the send review shows and binds the resulting list' },
    // The sweep's group has a hand-picked member, which a rule never silently replaces.
    ownIdProbe: { body: { rule: { match: 'all', conditions: [{ kind: 'joined', op: 'within', days: 30 }] } }, expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const groupId = idParam(ctx, 'group');
      const group = await withRefusals(ctx, async (tx) => {
        await setRule(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, groupId, rule: ctx.body['rule'] ?? null, at: ctx.now });
        const g = (await getGroup(tx, ctx.principal.tenantId, groupId))!;
        return { ...g, sendable: await sendableCount(tx, ctx.principal.tenantId, groupId, ctx.now) };
      });
      return { group };
    },
  },
  {
    method: 'POST', url: '/api/groups/:id/refresh', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'group',
    review: { none: 're-applies the rule the owner already set; the send review binds the resulting list' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const groupId = idParam(ctx, 'group');
      const group = await ctx.tenant(async (tx) => {
        if (!(await getGroup(tx, ctx.principal.tenantId, groupId))) return null;
        await refreshSmartGroup(tx, ctx.principal.tenantId, groupId, ctx.now);
        return { ...(await getGroup(tx, ctx.principal.tenantId, groupId))!, sendable: await sendableCount(tx, ctx.principal.tenantId, groupId, ctx.now) };
      });
      if (!group) throw notFound('group');
      return { group };
    },
  },
  {
    method: 'POST', url: '/api/broadcasts/:id/duplicate', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'broadcast',
    review: { none: 'creates a new DRAFT copy; nothing is sent and the original is untouched' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const broadcastId = idParam(ctx, 'broadcast');
      const out = await withRefusals(ctx, async (tx) => duplicateBroadcast(tx, { tenant: (await findTenantById(tx, ctx.principal.tenantId))!,
        userId: ctx.principal.user.id, broadcastId, platformMailDomain: ctx.deps.compose.platformMailDomain, at: ctx.now }));
      if (!out) throw notFound('broadcast');
      return out;
    },
  },
  {
    method: 'POST', url: '/api/broadcasts/:id/resend-missed', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'broadcast',
    review: { none: 'creates a new DRAFT aimed at people this message was never sent to; nothing is sent' },
    ownIdProbe: { expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const broadcastId = idParam(ctx, 'broadcast');
      const out = await withRefusals(ctx, async (tx) => resendToMissed(tx, { tenant: (await findTenantById(tx, ctx.principal.tenantId))!,
        userId: ctx.principal.user.id, broadcastId, platformMailDomain: ctx.deps.compose.platformMailDomain, at: ctx.now,
        reservedNames: ctx.deps.config.imports.groupReservedWords }));
      if (!out) throw notFound('broadcast');
      if (out === 'not_sent') throw new HttpError(409, 'broadcast_not_sent', 'only a finished broadcast has people who missed it');
      return out;
    },
  },
  {
    method: 'GET', url: '/api/reports', auth: 'session', capability: 'read',
    handler: async (ctx) => ctx.tenant((tx) => readReports(tx, ctx.principal.tenantId, ctx.now)),
  },
  {
    method: 'GET', url: '/api/subscribers/export.csv', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      requireOwner(ctx);
      const rows = await ctx.tenant(async (tx) => {
        const out = await exportRows(tx, ctx.principal.tenantId);
        // The whole list leaving the system is worth a line in the log.
        await audit(tx, { tenantId: ctx.principal.tenantId, action: 'subscribers.exported', decision: 'accepted', actorType: 'user',
          actorUserId: ctx.principal.user.id, at: ctx.now, detail: { rows: out.length } });
        return out;
      });
      ctx.reply.header('content-type', 'text/csv; charset=utf-8');
      ctx.reply.header('content-disposition', 'attachment; filename="subscribers.csv"');
      return toCsv(EXPORT_HEADER, rows);
    },
  },
];
