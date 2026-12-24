/**
 * apps/api/src/http/routes/design.ts — the starter gallery, the previews and "design this for me".
 *
 * A PREVIEW IS THE REAL RENDERER'S OUTPUT, served as a document into a sandboxed frame. The dashboard's own policy
 * forbids inline styles, which every email needs, so these answers carry a policy of their own: no script, no network,
 * no form, no top-level navigation, and only this origin may frame them. A design cannot carry HTML in the first
 * place (`domain/design/model.ts`); this is the second lock.
 */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { badRequest, notFound } from '../kernel.ts';
import type { Tx } from '../../db/pool.ts';
import { findBroadcast, footerFor } from '../../domain/broadcast/compose.ts';
import { designFromText } from '../../domain/design/fromText.ts';
import { GALLERY, galleryItem } from '../../domain/design/gallery.ts';
import { fileBlocksOf, parseDesign, type EmailDesign } from '../../domain/design/model.ts';
import { renderDesignHtml } from '../../domain/design/render.ts';
import { surroundingsOf } from '../../domain/design/service.ts';
import { PALETTE_IDS, type PaletteId } from '../../domain/design/theme.ts';
import { getTemplate } from '../../domain/templates/service.ts';
import { withApprovedIdentity, type ApprovedIdentity } from '../../domain/tenant/approvedIdentity.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { idParam, isUuid } from './ft2Shared.ts';

const one = (v: string | string[] | undefined): string | null => (Array.isArray(v) ? v[0] : v) ?? null;

export const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox";
const SAMPLE_NAME = 'ישראל ישראלי';

function sendPreview(ctx: Ctx, html: string): string {
  ctx.reply.header('content-type', 'text/html; charset=utf-8');
  ctx.reply.header('content-security-policy', PREVIEW_CSP);
  ctx.reply.header('x-frame-options', 'SAMEORIGIN');
  return html;
}

/** `?name=` (empty = a reader with no name) and `?group=<id>|none` choose the reader; without them, a named one who sees every block. */
async function render(ctx: Ctx, tx: Tx, design: EmailDesign, subject: string, approved: ApprovedIdentity | null = null): Promise<string> {
  const found = await findTenantById(tx, ctx.principal.tenantId);
  if (!found) throw notFound('tenant');
  // A message already approved is shown as it goes out: with the sender details it was approved with.
  const tenant = withApprovedIdentity(found, approved);
  const group = one(ctx.query['group']);
  if (group !== null && group !== 'none' && !isUuid(group)) throw badRequest('group must be an id or none');
  const around = surroundingsOf(tenant, ctx.deps.compose.platformMailDomain);
  return renderDesignHtml({
    design, subject,
    ctx: {
      ...around, person: { name: one(ctx.query['name']) ?? SAMPLE_NAME },
      groupIds: group === null ? null : new Set(group === 'none' ? [] : [group]),
      files: new Map(fileBlocksOf(design).map((b) => [b.fileId, 'כאן יופיע קישור הצפייה בקובץ, אישי לכל נמען'])),
    },
    footerText: footerFor(tenant, ctx.deps.compose, { unsubscribeToken: 'a'.repeat(26), consentAt: null }),
  });
}

export const DESIGN_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/design-gallery', auth: 'session', capability: 'read',
    handler: async () => ({ items: GALLERY }),
  },
  {
    method: 'GET', url: '/api/design-gallery/preview', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const item = galleryItem(one(ctx.query['key']) ?? '');
      if (!item) throw notFound('design');
      return sendPreview(ctx, await ctx.tenant((tx) => render(ctx, tx, item.design, item.subject)));
    },
  },
  {
    method: 'GET', url: '/api/broadcasts/:id/preview', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'broadcast',
    ownIdProbe: { expectStatus: 404 },
    handler: async (ctx) => sendPreview(ctx, await ctx.tenant(async (tx) => {
      const b = await findBroadcast(tx, ctx.principal.tenantId, idParam(ctx, 'broadcast'));
      if (!b || b.design === null) throw notFound('design');
      return render(ctx, tx, b.design, b.subject, b.status === 'draft' ? null : b.approvedIdentity);
    })),
  },
  {
    method: 'GET', url: '/api/templates/:id/preview', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'template',
    ownIdProbe: { expectStatus: 404 },
    handler: async (ctx) => sendPreview(ctx, await ctx.tenant(async (tx) => {
      const t = await getTemplate(tx, ctx.principal.tenantId, idParam(ctx, 'template'));
      if (!t || t.design === null) throw notFound('design');
      return render(ctx, tx, t.design, t.subject);
    })),
  },
  {
    // Text in, blocks out. Stores nothing and calls no model.
    method: 'POST', url: '/api/design/from-text', auth: 'session', capability: 'owner_commit',
    review: { none: 'a pure conversion the owner sees in the editor; nothing is stored or sent' },
    handler: async (ctx) => {
      const subject = ctx.body['subject']; const bodyText = ctx.body['bodyText']; const palette = ctx.body['palette'];
      if (typeof subject !== 'string' || typeof bodyText !== 'string' || bodyText.length > 50_000) throw badRequest('subject and bodyText are required');
      if (palette !== undefined && !(PALETTE_IDS as readonly unknown[]).includes(palette)) throw badRequest('unknown palette');
      const parsed = parseDesign(designFromText({ subject, bodyText, ...(palette === undefined ? {} : { palette: palette as PaletteId }) }));
      if (!parsed.ok) throw badRequest('the text cannot be designed automatically', { path: parsed.error.path, problem: parsed.error.code });
      return { design: parsed.design };
    },
  },
];
