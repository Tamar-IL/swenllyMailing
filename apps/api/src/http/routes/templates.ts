/**
 * apps/api/src/http/routes/templates.ts — FT-2 Phase 2 templates (doc 20 section 4, doc 21 section 9).
 *
 * Plain text or designed blocks (`design`). A body or subject carrying a `{{swenlly:...}}` file block is `400 template_has_file_block`
 * (no silent stripping: the screen removes the block and says so). The locked footer, the label, the
 * unsubscribe line and the sender identity are never part of a template (`template_has_optout`,
 * `template_has_label`, `template_has_sender_identity`). A lint `block` refuses the save
 * (`400 template_lint_blocked` with the findings); warnings are saved and returned.
 */
import type { DashboardRoute } from '../kernel.ts';
import { notFound } from '../kernel.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import {
  createTemplate, deleteTemplate, footerPreview, getTemplate, listTemplates, saveTemplate, updateTemplate, useTemplate,
} from '../../domain/templates/service.ts';
import { requireDigest } from '../reviewGuard.ts';
import { idParam, requireOwner, withRefusals } from './ft2Shared.ts';

import { broadcastSettings } from '../../domain/tenant/settings.ts';

const tenantOr404 = async (ctx: Parameters<DashboardRoute['handler']>[0], tx: Parameters<Parameters<typeof ctx.tenant>[0]>[0]) => {
  const t = await findTenantById(tx, ctx.principal.tenantId);
  if (!t) throw notFound('tenant');
  return t;
};

export const TEMPLATE_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/templates', auth: 'session', capability: 'read',
    // `footerPreview` and `senderIdentificationConfigured` ride the list so a NEW template (no id yet) can show the
    // locked footer at once, and the screen can send the owner to settings BEFORE a save that would be refused.
    handler: async (ctx) => ctx.tenant(async (tx) => {
      const tenant = await tenantOr404(ctx, tx);
      return {
        templates: await listTemplates(tx, ctx.principal.tenantId),
        footerPreview: footerPreview(tenant, ctx.deps.compose),
        senderIdentificationConfigured: broadcastSettings(tenant).senderIdentification.trim() !== '',
      };
    }),
  },
  {
    method: 'POST', url: '/api/templates', auth: 'session', capability: 'owner_commit',
    review: { none: 'the owner types the text and saves it in one step; lint runs at save' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return withRefusals(ctx, async (tx) => createTemplate(tx, {
        tenant: await tenantOr404(ctx, tx), config: ctx.deps.compose, userId: ctx.principal.user.id,
        name: ctx.body['name'], subject: ctx.body['subject'], bodyText: ctx.body['bodyText'], design: ctx.body['design'], at: ctx.now }));
    },
  },
  {
    method: 'GET', url: '/api/templates/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'template',
    handler: async (ctx) => ctx.tenant(async (tx) => {
      const t = await getTemplate(tx, ctx.principal.tenantId, idParam(ctx, 'template'));
      if (!t) throw notFound('template');
      // The read-only footer the editor shows around the text: exactly what every send appends.
      return { template: t, footerPreview: footerPreview(await tenantOr404(ctx, tx), ctx.deps.compose) };
    }),
  },
  {
    method: 'PATCH', url: '/api/templates/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'template',
    review: { none: 'the owner edits their own template text; lint runs at save' },
    ownIdProbe: { body: { name: 'תבנית בדיקה' }, expectStatus: 200 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'template');
      const out = await withRefusals(ctx, async (tx) => updateTemplate(tx, {
        tenant: await tenantOr404(ctx, tx), config: ctx.deps.compose, userId: ctx.principal.user.id, id,
        name: ctx.body['name'], subject: ctx.body['subject'], bodyText: ctx.body['bodyText'], design: ctx.body['design'], at: ctx.now }));
      if (!out) throw notFound('template');
      return out;
    },
  },
  {
    method: 'POST', url: '/api/templates/:id/save', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'template',
    review: 'digest', ownIdProbe: { body: { contentDigest: 'f'.repeat(64) }, expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'template');
      if (!(await ctx.tenant((tx) => getTemplate(tx, ctx.principal.tenantId, id)))) throw notFound('template');
      const contentDigest = requireDigest(ctx.body);
      const t = await withRefusals(ctx, async (tx) => saveTemplate(tx, { tenant: await tenantOr404(ctx, tx), config: ctx.deps.compose, userId: ctx.principal.user.id, id, contentDigest, at: ctx.now }));
      if (!t) throw notFound('template');
      return { template: t };
    },
  },
  {
    method: 'POST', url: '/api/templates/:id/use', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'template',
    review: { none: 'creates a new draft copy; nothing is sent and the template is untouched' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'template');
      const kind = ctx.body['audienceKind'];
      const draft = await withRefusals(ctx, async (tx) => useTemplate(tx, {
        tenant: await tenantOr404(ctx, tx), userId: ctx.principal.user.id, id, at: ctx.now, platformMailDomain: ctx.deps.compose.platformMailDomain,
        ...(kind !== undefined && kind !== null ? { audience: { kind: kind as 'all' | 'group', groupId: (ctx.body['audienceGroupId'] as string | null | undefined) ?? null } } : {}),
      }));
      if (!draft) throw notFound('template');
      return { broadcast: draft };
    },
  },
  {
    method: 'DELETE', url: '/api/templates/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'template',
    review: { none: 'removes owner data; broadcasts already made from it are unchanged' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const gone = await ctx.tenant((tx) => deleteTemplate(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, id: idParam(ctx, 'template'), at: ctx.now }));
      if (!gone) throw notFound('template');
      return { deleted: true };
    },
  },
];

