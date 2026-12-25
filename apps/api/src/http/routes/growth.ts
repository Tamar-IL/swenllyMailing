/**
 * apps/api/src/http/routes/growth.ts — smart-group rules, copies of a broadcast, reports and the list export.
 */
import type { DashboardRoute } from '../kernel.ts';
import { HttpError, notFound } from '../kernel.ts';
import { duplicateBroadcast, resendToMissed } from '../../domain/broadcast/copy.ts';
import { checkRuleRefs, countMatching, groupsRead, parseRule, previewMatching, refreshSmartGroup, setRule, type GroupRule } from '../../domain/groups/rules.ts';
import { ruleOptions } from '../../domain/groups/options.ts';
import { getGroup, sendableCount } from '../../domain/groups/service.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { idParam, requireOwner, withRefusals } from './ft2Shared.ts';
import { sendExport } from './people.ts';

export const GROWTH_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'POST', url: '/api/group-rules/preview', auth: 'session', capability: 'owner_commit',
    review: { none: 'read-only count of who a rule matches; commits nothing' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return withRefusals(ctx, async (tx) => {
        const rule = parseRule(ctx.body['rule']);
        // Edited, a rule may go on leaning on the smart group it already leaned on, as when it is saved.
        const was = (await tx.query<{ rule: GroupRule | null }>(`SELECT rule FROM groups WHERE tenant_id = $1 AND id::text = $2`, [ctx.principal.tenantId, String(ctx.body['groupId'] ?? '').toLowerCase()])).rows[0]?.rule;
        await checkRuleRefs(tx, ctx.principal.tenantId, rule, new Set(was ? groupsRead(was) : []));
        return ctx.body['sample'] === true
          ? previewMatching(tx, ctx.principal.tenantId, rule, ctx.now)
          : { matching: await countMatching(tx, ctx.principal.tenantId, rule, ctx.now) };
      });
    },
  },
  {
    method: 'GET', url: '/api/group-rules/options', auth: 'session', capability: 'read',
    handler: (ctx) => ctx.tenant((tx) => ruleOptions(tx, ctx.principal.tenantId, ctx.principal.role === 'owner')),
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
    method: 'GET', url: '/api/subscribers/export.csv', auth: 'session', capability: 'read',
    handler: (ctx) => sendExport(ctx, null),
  },
];
