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
import { worksOn } from '../editorAccess.ts';
import type { Tx } from '../../db/pool.ts';
import { exampleFooter, findBroadcast } from '../../domain/broadcast/compose.ts';
import { designFromText } from '../../domain/design/fromText.ts';
import { GALLERY, gallerySummary, galleryItem } from '../../domain/design/gallery.ts';
import { fileBlocksOf, parseDesign, picturesOf, type EmailDesign } from '../../domain/design/model.ts';
import { readBrand, withBrand } from '../../domain/brand/service.ts';
import { findPictures } from '../../domain/pictures/service.ts';
import { renderDesignHtml } from '../../domain/design/render.ts';
import { prepareDesign, surroundingsOf } from '../../domain/design/service.ts';
import { PALETTE_IDS, type PaletteId } from '../../domain/design/theme.ts';
import { unsavedDesigns } from '../../domain/design/unsaved.ts';
import { sampleLookup } from '../../domain/people/fields.ts';
import { getTemplate } from '../../domain/templates/service.ts';
import { withApprovedIdentity, type ApprovedIdentity } from '../../domain/tenant/approvedIdentity.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { idParam, isUuid, withRefusals } from './ft2Shared.ts';

const one = (v: string | string[] | undefined): string | null => (Array.isArray(v) ? v[0] : v) ?? null;

export const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox";
const SAMPLE_NAME = 'ישראל ישראלי';
const UNSAVED = unsavedDesigns();
const whoIs = (ctx: Ctx) => ({ tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id });

function sendPreview(ctx: Ctx, html: string): string {
  ctx.reply.header('content-type', 'text/html; charset=utf-8');
  ctx.reply.header('content-security-policy', PREVIEW_CSP);
  ctx.reply.header('x-frame-options', 'SAMEORIGIN');
  return html;
}

/** The pictures of a design as `data:` addresses: a sandboxed frame has no session to fetch them with. A missing one is shown as its words. */
async function pictureData(ctx: Ctx, tx: Tx, design: EmailDesign): Promise<Map<string, string>> {
  const rows = await findPictures(tx, ctx.principal.tenantId, picturesOf(design).map((p) => p.pictureId));
  const out = new Map<string, string>();
  for (const row of rows.values()) {
    const bytes = await ctx.deps.ports.blobStore.get({ key: row.blobKey }).catch(() => null);
    if (bytes) out.set(row.id, `data:${row.contentType};base64,${bytes.toString('base64')}`);
  }
  return out;
}

/** `?pictures=off` shows the message as a reader whose filter removes every picture sees it. `?name=` (empty = a reader with no name) and `?group=<id>|none` choose the reader; without them, a named one who sees every block. */
async function render(ctx: Ctx, tx: Tx, design: EmailDesign, subject: string, spots?: ReadonlySet<string>, approved: ApprovedIdentity | null = null): Promise<string> {
  const found = await findTenantById(tx, ctx.principal.tenantId);
  if (!found) throw notFound('tenant');
  // A message already approved is shown as it goes out: with the sender details it was approved with.
  const tenant = withApprovedIdentity(found, approved);
  const group = one(ctx.query['group']);
  if (group !== null && group !== 'none' && !isUuid(group)) throw badRequest('group must be an id or none');
  const pictures = one(ctx.query['pictures']) === 'off' ? new Map<string, string>() : await pictureData(ctx, tx, design);
  const around = surroundingsOf(tenant, ctx.deps.compose.platformMailDomain);
  const name = one(ctx.query['name']) ?? SAMPLE_NAME;
  return renderDesignHtml({
    design, subject,
    ctx: {
      ...around, person: { name, fields: await sampleLookup(tx, ctx.principal.tenantId, name !== '') },
      groupIds: group === null ? null : new Set(group === 'none' ? [] : [group]),
      pictureSrc: (p) => pictures.get(p.pictureId) ?? null, ...(spots ? { spots } : {}),
      files: new Map(fileBlocksOf(design).map((b) => [b.fileId, 'כאן יופיע קישור הצפייה בקובץ, אישי לכל נמען'])),
    },
    footerText: exampleFooter(tenant, ctx.deps.compose),
  });
}

export const DESIGN_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/design-gallery', auth: 'session', capability: 'read',
    // Names only: the designs together weigh ten times as much, and one is asked for when it is opened.
    handler: async (ctx) => {
      const { saved } = await ctx.tenant((tx) => readBrand(tx, ctx.principal.tenantId));
      return { items: GALLERY.map(gallerySummary), branded: saved };
    },
  },
  {
    method: 'GET', url: '/api/design-gallery/item', auth: 'session', capability: 'read',
    // `branded`: the same design in the owner's own look, which is how it starts when they chose one.
    handler: async (ctx) => {
      const g = galleryItem(one(ctx.query['key']) ?? '');
      if (!g) throw notFound('design');
      const { brand, saved } = await ctx.tenant((tx) => readBrand(tx, ctx.principal.tenantId));
      return { item: { ...gallerySummary(g), design: g.design, spots: g.spots, branded: saved ? withBrand(g.design, brand) : null } };
    },
  },
  {
    method: 'GET', url: '/api/design-gallery/preview', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const item = galleryItem(one(ctx.query['key']) ?? '');
      if (!item) throw notFound('design');
      return sendPreview(ctx, await ctx.tenant(async (tx) => {
        const { brand, saved } = await readBrand(tx, ctx.principal.tenantId);
        return render(ctx, tx, saved && one(ctx.query['brand']) === '1' ? withBrand(item.design, brand) : item.design, item.subject, new Set(item.spots));
      }));
    },
  },
  {
    method: 'GET', url: '/api/broadcasts/:id/preview', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'broadcast',
    ownIdProbe: { expectStatus: 404 },
    handler: async (ctx) => sendPreview(ctx, await ctx.tenant(async (tx) => {
      const b = await findBroadcast(tx, ctx.principal.tenantId, idParam(ctx, 'broadcast'));
      if (!b || b.design === null) throw notFound('design');
      if (b.status === 'draft' && !worksOn(ctx.principal, b.automationId)) throw notFound('design');
      return render(ctx, tx, b.design, b.subject, undefined, b.status === 'draft' ? null : b.approvedIdentity);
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
    // A template on screen before it is saved: checked like a saved one, kept in memory for its frame, stored nowhere.
    method: 'POST', url: '/api/design/preview', auth: 'session', capability: 'owner_commit',
    review: { none: 'shows the owner what is on their own screen; nothing is stored or sent' },
    handler: async (ctx) => {
      const subject = ctx.body['subject'];
      if (typeof subject !== 'string' || subject.length > 2_000 || ctx.body['design'] == null) throw badRequest('subject and design are required');
      return withRefusals(ctx, async (tx) => {
        const tenant = await findTenantById(tx, ctx.principal.tenantId);
        if (!tenant) throw notFound('tenant');
        const { design, bodyText } = await prepareDesign(tx, tenant, ctx.deps.compose.platformMailDomain, ctx.body['design'], 'template');
        return { id: UNSAVED.keep(whoIs(ctx), design, subject, ctx.now), bodyText };
      });
    },
  },
  {
    method: 'GET', url: '/api/design/preview', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const kept = UNSAVED.find(whoIs(ctx), one(ctx.query['id']) ?? '', ctx.now);
      if (!kept) throw notFound('design');
      return sendPreview(ctx, await ctx.tenant((tx) => render(ctx, tx, kept.design, kept.subject)));
    },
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
      // The owner's own look, unless they named colours for this one.
      const { brand, saved } = await ctx.tenant((tx) => readBrand(tx, ctx.principal.tenantId));
      return { design: saved && palette === undefined ? withBrand(parsed.design, brand) : parsed.design };
    },
  },
];
