/**
 * apps/api/src/http/routes/forms.ts: the owner's screens of sign-up forms. The page itself is `forms.public.ts`.
 *
 * A PREVIEW IS THE REAL PAGE, built by the same renderer from the saved working copy, in a sandboxed frame with a policy of
 * its own (as `design.ts` does for a message).
 */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { badRequest, HttpError, notFound } from '../kernel.ts';
import type { Tx } from '../../db/pool.ts';
import { FORM_DESIGN_TEXT_HE, FORM_PAGE_HE } from '../../i18n/forms.he.ts';
import { subscribeAddress } from '../../domain/forms/address.ts';
import { readBrand } from '../../domain/brand/service.ts';
import { contentFrom, designOf, FORM_DESIGN_IDS, isDesignId } from '../../domain/forms/designs.ts';
import { embedHtml } from '../../domain/forms/embed.ts';
import { appears, FORM_LIMITS, type FormContent } from '../../domain/forms/model.ts';
import { lookOf, surroundings, type Surroundings } from '../../domain/forms/page.ts';
import { codeMark, INLINE_PICTURE_MAX, popupCode, sitePreview, type SiteCode, type SnippetInput } from '../../domain/forms/popup.ts';
import { renderFormPage } from '../../domain/forms/render.ts';
import { changeStatus, copiedForms, createForm, deleteForm, duplicateForm, getForm, lastCopied, listForms, listSignups, MAX_FORMS, publicForm, publishForm, rememberCopied, renameForm, saveDraft } from '../../domain/forms/service.ts';
import { findPicture } from '../../domain/pictures/service.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { PREVIEW_CSP } from './design.ts';
import { idParam, requireOwner, withRefusals } from './ft2Shared.ts';

const one = (v: string | string[] | undefined): string | null => (Array.isArray(v) ? v[0] : v) ?? null;
const who = (ctx: Ctx) => ({ tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, at: ctx.now });
const tenantOf = async (ctx: Ctx, tx: Tx) => {
  const t = await findTenantById(tx, ctx.principal.tenantId);
  if (!t) throw notFound('tenant');
  return t;
};
const urlOf = (ctx: Ctx, token: string): string => `${ctx.deps.config.appBaseUrl.replace(/\/+$/, '')}/f/${token}`;

/** A picture as a `data:` address: a sandboxed frame may fetch nothing, and the code for a site must not fetch from us. */
async function inline(ctx: Ctx, tx: Tx, id: string | null | undefined): Promise<{ src: string; bytes: number } | null> {
  const row = id ? await findPicture(tx, ctx.principal.tenantId, id) : null;
  const bytes = row ? await ctx.deps.ports.blobStore.get({ key: row.blobKey }).catch(() => null) : null;
  return row && bytes ? { src: `data:${row.contentType};base64,${bytes.toString('base64')}`, bytes: bytes.length } : null;
}

type SiteForm = SiteCode & { mark: string; /** Too big to go inside the code: they stay on the form's own page. */ leftOut: ('logo' | 'picture')[]; input: SnippetInput };
/** The code for the owner's site, of any kind. The preview and the thing copied come from here, so they cannot differ. */
async function siteForm(ctx: Ctx, tx: Tx, content: FormContent, around: Surroundings, tenant: { displayName: string; slug: string }, token: string): Promise<SiteForm> {
  const own = appears(content.place.kind);
  const logo = own && content.look.logo && content.place.kind !== 'bar' ? await inline(ctx, tx, around.brand.logo?.pictureId) : null;
  const picture = content.place.kind === 'popup' && content.look.layout === 'split' ? await inline(ctx, tx, content.look.picture) : null;
  const fits = (p: { src: string; bytes: number } | null): string | null => (p && p.bytes <= INLINE_PICTURE_MAX ? p.src : null);
  const input: SnippetInput = {
    words: FORM_PAGE_HE, content, look: lookOf(content.look, around.brand, fits(logo), fits(picture)), business: tenant.displayName, fieldKinds: around.fieldKinds,
    url: urlOf(ctx, token), mailAddress: subscribeAddress(tenant.slug, ctx.deps.compose.platformMailDomain), token,
  };
  const mark = codeMark(input);
  return { ...(own ? popupCode(input, mark) : { html: embedHtml(input, mark), scriptHash: null }), mark, input,
    leftOut: [...(logo && !fits(logo) ? ['logo' as const] : []), ...(picture && !fits(picture) ? ['picture' as const] : [])] };
}

/** The forms whose code changed since it was copied here: the same comparison the share screen makes, for the list. */
async function behind(ctx: Ctx, tx: Tx, tenant: { id: string; displayName: string; slug: string }): Promise<Set<string>> {
  const forms = await copiedForms(tx, tenant.id), out = new Set<string>();
  if (forms.length === 0) return out;
  const around = await surroundings(tx, tenant.id);
  for (const f of forms) if ((await siteForm(ctx, tx, f.content, around, tenant, f.token)).mark !== f.mark) out.add(f.id);
  return out;
}

/** `page` is the form's own page, `thanks` what comes after it, and `site` (what a form of the owner's site opens with) a drawing of a site with the form on it. */
async function preview(ctx: Ctx, tx: Tx, content: FormContent): Promise<string> {
  const tenant = await tenantOf(ctx, tx);
  const around = await surroundings(tx, tenant.id);
  const view = one(ctx.query['view']) ?? (content.place.kind === 'page' ? 'page' : 'site');
  ctx.reply.header('content-type', 'text/html; charset=utf-8');
  ctx.reply.header('content-security-policy', PREVIEW_CSP);
  ctx.reply.header('x-frame-options', 'SAMEORIGIN');
  if (view === 'site' && content.place.kind !== 'page') {
    const made = await siteForm(ctx, tx, content, around, tenant, '');
    return sitePreview(made.input, appears(content.place.kind) ? null : made.html);
  }
  const [logo, picture] = [await inline(ctx, tx, around.brand.logo?.pictureId), await inline(ctx, tx, content.look.picture)];
  const common = {
    words: FORM_PAGE_HE, business: tenant.displayName, mailAddress: subscribeAddress(tenant.slug, ctx.deps.compose.platformMailDomain), content,
    look: lookOf(content.look, around.brand, logo?.src ?? null, picture?.src ?? null), fieldKinds: around.fieldKinds,
  };
  return renderFormPage(view === 'thanks' ? { ...common, view: 'thanks' } : { ...common, view: 'form', action: '#', stamp: '' }).html;
}

/** The form as it is now: every change answers with it, so the screen never guesses. */
async function answer(ctx: Ctx, tx: Tx, id: string) {
  const form = await getForm(tx, ctx.principal.tenantId, id);
  if (!form) throw notFound('form');
  return { form: { ...form, url: urlOf(ctx, form.token) } };
}

export const FORM_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/forms', auth: 'session', capability: 'read',
    handler: async (ctx) => ctx.tenant(async (tx) => {
      const tenant = await tenantOf(ctx, tx), old = await behind(ctx, tx, tenant);
      return {
        forms: (await listForms(tx, tenant.id)).map((f) => ({ ...f, url: urlOf(ctx, f.token), codeOld: old.has(f.id) })), max: MAX_FORMS,
        mailAddress: subscribeAddress(tenant.slug, ctx.deps.compose.platformMailDomain),
      };
    }),
  },
  {
    method: 'GET', url: '/api/form-designs', auth: 'session', capability: 'read',
    handler: async () => ({ designs: FORM_DESIGN_IDS.map((id) => ({ id, name: FORM_DESIGN_TEXT_HE[id].name, about: FORM_DESIGN_TEXT_HE[id].about, ...designOf(id) })) }),
  },
  {
    method: 'GET', url: '/api/form-designs/preview', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const design = one(ctx.query['design']);
      if (!isDesignId(design)) throw notFound('design');
      // In the look the new form will really start with: the owner's own, once they have one.
      return ctx.tenant(async (tx) => { const tenant = await tenantOf(ctx, tx); return preview(ctx, tx, contentFrom(design, tenant.displayName, (await readBrand(tx, tenant.id)).saved)); });
    },
  },
  {
    method: 'POST', url: '/api/forms', auth: 'session', capability: 'owner_commit',
    review: { none: 'creates an unpublished form; no reader can open it' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return withRefusals(ctx, async (tx) => answer(ctx, tx, await createForm(tx, { ...who(ctx), business: (await tenantOf(ctx, tx)).displayName }, { name: ctx.body['name'], design: ctx.body['design'] })));
    },
  },
  {
    method: 'GET', url: '/api/forms/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'signup_form',
    handler: async (ctx) => { const id = idParam(ctx, 'form'); return ctx.tenant(async (tx) => ({ ...(await answer(ctx, tx, id)), limits: FORM_LIMITS })); },
  },
  {
    method: 'PATCH', url: '/api/forms/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'signup_form',
    review: { none: 'renames the owner\'s own form; readers never see the name' },
    ownIdProbe: { body: { name: 'שם חדש לטופס' }, expectStatus: 200 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'form');
      return withRefusals(ctx, async (tx) => { if (!(await renameForm(tx, who(ctx), id, ctx.body['name']))) throw notFound('form'); return answer(ctx, tx, id); });
    },
  },
  {
    method: 'POST', url: '/api/forms/:id/draft', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'signup_form',
    review: { none: 'saves the working copy; readers keep seeing the published version' },
    ownIdProbe: { body: {}, expectStatus: 400 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'form');
      const saved = await withRefusals(ctx, async (tx) => {
        // Before the content is read: another account's id is "no such form", whatever is sent with it.
        if (!(await getForm(tx, ctx.principal.tenantId, id))) return null;
        return saveDraft(tx, who(ctx), id, ctx.body['content'], ctx.body['rev']);
      });
      if (!saved) throw notFound('form');
      return saved;
    },
  },
  {
    method: 'POST', url: '/api/forms/:id/publish', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'signup_form',
    review: { none: 'names the exact saved copy the owner was looking at (`rev`); a newer one is refused with 409' },
    ownIdProbe: { body: { rev: 0 }, expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'form');
      return withRefusals(ctx, async (tx) => { if (!(await publishForm(tx, who(ctx), id, ctx.body['rev']))) throw notFound('form'); return answer(ctx, tx, id); });
    },
  },
  {
    method: 'POST', url: '/api/forms/:id/status', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'signup_form',
    review: { none: 'pauses, opens, archives or brings back a form; what it says does not change' },
    ownIdProbe: { body: { change: 'pause' }, expectStatus: 200 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'form');
      return withRefusals(ctx, async (tx) => { if (!(await changeStatus(tx, who(ctx), id, ctx.body['change']))) throw notFound('form'); return answer(ctx, tx, id); });
    },
  },
  {
    method: 'POST', url: '/api/forms/:id/duplicate', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'signup_form',
    review: { none: 'creates an unpublished copy' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'form');
      return withRefusals(ctx, async (tx) => { const copy = await duplicateForm(tx, who(ctx), id); if (!copy) throw notFound('form'); return answer(ctx, tx, copy); });
    },
  },
  {
    method: 'GET', url: '/api/forms/:id/signups', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'signup_form',
    handler: async (ctx) => {
      const id = idParam(ctx, 'form');
      const state = one(ctx.query['state']);
      if (state !== null && !['waiting', 'confirmed', 'declined'].includes(state)) throw badRequest('state must be waiting, confirmed or declined');
      return ctx.tenant(async (tx) => {
        if (!(await getForm(tx, ctx.principal.tenantId, id))) throw notFound('form');
        return listSignups(tx, ctx.principal.tenantId, id, { state, after: one(ctx.query['after']) });
      });
    },
  },
  {
    method: 'GET', url: '/api/forms/:id/preview', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'signup_form',
    handler: async (ctx) => {
      const id = idParam(ctx, 'form');
      return ctx.tenant(async (tx) => {
        const form = await getForm(tx, ctx.principal.tenantId, id);
        if (!form) throw notFound('form');
        return preview(ctx, tx, form.content);
      });
    },
  },
  {
    method: 'GET', url: '/api/forms/:id/share', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'signup_form',
    handler: async (ctx) => {
      const id = idParam(ctx, 'form');
      return ctx.tenant(async (tx) => {
        const form = await getForm(tx, ctx.principal.tenantId, id);
        if (!form) throw notFound('form');
        const live = await publicForm(tx, ctx.principal.tenantId, id);
        if (!live) throw new HttpError(409, 'form_not_published', 'only an open form can be shared');
        const tenant = await tenantOf(ctx, tx);
        const code = await siteForm(ctx, tx, live.content, await surroundings(tx, tenant.id), tenant, form.token);
        const copied = await lastCopied(tx, tenant.id, id);
        return { url: code.input.url, mailAddress: code.input.mailAddress, business: tenant.displayName, title: live.content.title, kind: live.content.place.kind,
          html: code.html, mark: code.mark, scriptHash: code.scriptHash, leftOut: code.leftOut, copied: copied ? { at: copied.at, same: copied.mark === code.mark } : null };
      });
    },
  },
  {
    method: 'POST', url: '/api/forms/:id/code-copied', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'signup_form',
    review: { none: 'remembers which code for the site the owner just copied; nothing about the form or its readers changes' },
    ownIdProbe: { body: { mark: '00000000' }, expectStatus: 200 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'form');
      const mark = ctx.body['mark'];
      return withRefusals(ctx, async (tx) => {
        if (!(await getForm(tx, ctx.principal.tenantId, id))) throw notFound('form');
        // The code that was on the screen, which may be older than the form by now: said by the screen, and only ever compared.
        if (typeof mark !== 'string' || !/^[0-9a-f]{8}$/.test(mark)) throw badRequest('mark must be the code\'s own mark');
        await rememberCopied(tx, who(ctx), id, mark);
        return { copied: await lastCopied(tx, ctx.principal.tenantId, id) };
      });
    },
  },
  {
    method: 'DELETE', url: '/api/forms/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'signup_form',
    review: { none: 'closes the page for good after the owner confirmed; the people who joined, and their consent, stay' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'form');
      if (!(await withRefusals(ctx, (tx) => deleteForm(tx, who(ctx), id)))) throw notFound('form');
      return { ok: true };
    },
  },
];
