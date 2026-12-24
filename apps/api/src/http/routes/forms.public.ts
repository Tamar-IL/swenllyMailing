/**
 * apps/api/src/http/routes/forms.public.ts: `/f/<token>`, the page anybody may open and send.
 *
 * It lives on the dashboard's own origin, so it is built to be worth nothing to an attacker there: it sets no cookie and
 * reads none, has no script, repeats nothing that was sent to it, and answers under a policy of its own that allows one
 * style, one logo, one picture and one form target. The POST is open to other origins (the owner pastes the form into their own site)
 * and that weakens nothing: there is no session behind this route for a foreign page to borrow, and every
 * `/api` route still asks for its token (`kernel.ts`).
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import type { BlobStorePort } from '../../ports/types.ts';
import { FORM_PAGE_HE } from '../../i18n/forms.he.ts';
import { correlationId, isToken } from '../../lib/ids.ts';
import { raiseOperatorAlertStandalone } from '../../domain/alerts/alerts.ts';
import { takeAttempt } from '../../domain/forms/limits.ts';
import type { FormContent } from '../../domain/forms/model.ts';
import { lookOf, surroundings, type Surroundings } from '../../domain/forms/page.ts';
import { publicCsp, renderFormPage, renderNotice, type PageLook, type RenderedPage } from '../../domain/forms/render.ts';
import { publicForm, resolveFormToken } from '../../domain/forms/service.ts';
import { readStamp, seal, type Typed } from '../../domain/forms/stamp.ts';
import { readSubmission, storeSubmission } from '../../domain/forms/submit.ts';
import { findPicture } from '../../domain/pictures/service.ts';
import { subscribeAddress } from '../../domain/forms/address.ts';
import { findTenantById, type TenantRow } from '../../domain/tenant/resolveAddress.ts';
import type { AppServer } from '../server.ts';

export type PublicFormDeps = {
  db: Db; queue: Queue; clock: Clock; logger: Logger; blobStore: BlobStorePort; sessionSecret: string; platformMailDomain: string; pendingTtlDays: number;
};
/** Ten long answers in percent-encoded Hebrew are under 20 KB. */
export const FORM_BODY_LIMIT = 32 * 1024;
const PLAIN: PageLook = { palette: 'navy', accent: null, font: 'modern', logoSrc: null, pictureSrc: null };
const W = FORM_PAGE_HE;

type Open = { id: string; tenant: TenantRow; status: string; version: number; content: FormContent; around: Surroundings };

export function registerPublicForms(app: AppServer, deps: PublicFormDeps): void {
  const send = (reply: FastifyReply, page: RenderedPage, status = 200): FastifyReply => reply.code(status)
    .header('content-type', 'text/html; charset=utf-8').header('content-security-policy', publicCsp(page.styleHash))
    // `no-store`: a stamp is for one visit, and a shared computer keeps nothing.
    .header('cache-control', 'no-store').send(page.html);
  const notice = (reply: FastifyReply, words: { title: string; text: string }, status: number, form?: Open): FastifyReply =>
    send(reply, renderNotice({ words: W, notice: words, business: form?.tenant.displayName ?? null, mailAddress: form ? subscribeAddress(form.tenant.slug, deps.platformMailDomain) : null,
      look: form ? lookOf(form.content.look, form.around.brand, logoSrc(form)) : PLAIN }), status);
  const logoSrc = (f: Open, token?: string): string | null => (f.around.brand.logo && token ? `/f/${token}/logo` : null);

  /** One answer for a token that never was, a form not published yet, an archived or deleted one, and an account that is closed. */
  async function open(token: string): Promise<Open | null> {
    if (!isToken(token)) return null;
    const found = await deps.db.withSystem((tx) => resolveFormToken(tx, token));
    if (!found) return null;
    return deps.db.withTenant(found.tenantId, async (tx) => {
      const tenant = await findTenantById(tx, found.tenantId);
      const form = tenant?.status === 'active' ? await publicForm(tx, found.tenantId, found.id) : null;
      return form ? { id: found.id, tenant: tenant!, ...form, around: await surroundings(tx, found.tenantId) } : null;
    });
  }
  const common = (f: Open, token: string, content = f.content) => ({
    words: W, business: f.tenant.displayName, mailAddress: subscribeAddress(f.tenant.slug, deps.platformMailDomain),
    look: lookOf(content.look, f.around.brand, logoSrc(f, token), content.look.picture ? `/f/${token}/picture` : null), content, fieldKinds: f.around.fieldKinds,
  });
  const tokenOf = (request: FastifyRequest): string => (request.params as { token: string }).token ?? '';
  const paused = (reply: FastifyReply, f: Open): FastifyReply => notice(reply, { title: W.paused.title, text: W.paused.text(f.tenant.displayName) }, 200, f);

  app.get('/f/:token', async (request, reply) => {
    const token = tokenOf(request);
    const f = await open(token);
    if (!f) return notice(reply, W.missing, 404);
    if (f.status === 'paused') return paused(reply, f);
    const stamp = seal(deps.sessionSecret, { form: f.id, version: f.version, at: deps.clock.epochMs() });
    return send(reply, renderFormPage({ ...common(f, token), view: 'form', action: `/f/${token}`, stamp }));
  });

  app.get('/f/:token/thanks', async (request, reply) => {
    const token = tokenOf(request);
    const f = await open(token);
    return f ? send(reply, renderFormPage({ ...common(f, token), view: 'thanks' })) : notice(reply, W.missing, 404);
  });

  /** Only what the published form shows: the token opens these two pictures and no other of the account's. */
  const picture = (path: string, idOf: (f: Open) => string | null | undefined): void => {
    app.get(`/f/:token/${path}`, async (request, reply) => {
      const f = await open(tokenOf(request));
      const id = f ? idOf(f) : null;
      const row = f && id ? await deps.db.withTenant(f.tenant.id, (tx) => findPicture(tx, f.tenant.id, id)) : null;
      const bytes = row ? await deps.blobStore.get({ key: row.blobKey }).catch(() => null) : null;
      if (!row || !bytes) return reply.code(404).send({ error: 'not_found' });
      return reply.header('content-type', row.contentType).header('cache-control', 'public, max-age=3600').send(bytes);
    });
  };
  picture('logo', (f) => f.around.brand.logo?.pictureId);
  picture('picture', (f) => (f.content.look.layout === 'split' ? f.content.look.picture : null));

  app.post('/f/:token', {
    bodyLimit: FORM_BODY_LIMIT,
    // Too long, or not a form at all: words, not JSON.
    errorHandler: (err, _request, reply) => {
      const status = typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
      if (status === 500) deps.logger.error({ err: err.message, route: 'forms.public' }, 'http.unhandled');
      void notice(reply, W.unreadable, status);
    },
  }, async (request, reply) => {
    const token = tokenOf(request);
    const at = deps.clock.now();
    // Never the body, never the address: only which form, and what became of it.
    const log = (outcome: string, tenantId: string): void => deps.logger.info({ requestId: correlationId(), route: 'forms.public', tenantId, outcome }, 'form.submitted');
    const f = await open(token);
    if (!f) return notice(reply, W.missing, 404);
    if (f.status === 'paused') return paused(reply, f);
    if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers['content-type'] ?? '') || !Buffer.isBuffer(request.body)) return notice(reply, W.unreadable, 415, f);
    const body = new URLSearchParams(request.body.toString('utf8'));
    const thanks = (): FastifyReply => reply.code(303).header('cache-control', 'no-store').header('location', `/f/${token}/thanks`).send();

    // A person never sees this box. Whoever filled it hears what everybody hears.
    if ((body.get('website') ?? '') !== '') { log('robot', f.tenant.id); return thanks(); }

    const stamp = readStamp(deps.sessionSecret, body.get('s'), f.id, at);
    let version = f.version, content = f.content;
    let typed: Typed | null = stamp.kind === 'ok' ? stamp.stamp.typed ?? null : stamp.typed;
    if (stamp.kind === 'ok' && stamp.stamp.version !== f.version) {
      // The owner published while the page was open: the reader is answered, and recorded, by the words they saw.
      const shown = await deps.db.withTenant(f.tenant.id, (tx) => publicForm(tx, f.tenant.id, f.id, stamp.stamp.version));
      if (shown) ({ version, content } = shown);
    }
    const freshForm = { form: f.id, version: f.version, at: at.getTime() };
    if (!typed) {
      const read = readSubmission(body, content, f.around.fieldKinds);
      if (!read.ok) {
        log('incomplete', f.tenant.id);
        return send(reply, renderFormPage({ ...common(f, token), view: 'form', action: `/f/${token}`, stamp: seal(deps.sessionSecret, freshForm), problems: read.problems }), 422);
      }
      typed = read.typed;
    }
    if (stamp.kind === 'unusable') {
      log('one_more', f.tenant.id);
      return send(reply, renderFormPage({ ...common(f, token), view: 'one_more', action: `/f/${token}`, sealed: seal(deps.sessionSecret, { ...freshForm, typed }) }));
    }

    const sent = typed;
    const limit = await deps.db.withSystem((tx) => takeAttempt(tx, { ip: request.ip, email: sent.email, formId: f.id, tenantId: f.tenant.id, at }));
    if (limit.kind === 'busy') {
      log(`busy_${limit.ceiling}`, f.tenant.id);
      if (limit.ceiling === 'tenant' || limit.ceiling === 'platform') {
        const tenantId = limit.ceiling === 'tenant' ? f.tenant.id : null;
        await raiseOperatorAlertStandalone(deps.queue, { class: 'forms.ceiling_reached', tenantId, subject: `sign-up forms reached the daily ceiling (${limit.ceiling})`, detail: { ceiling: limit.ceiling } }, at, 86_400);
      }
      return notice(reply, W.busy, 429, f);
    }
    await deps.db.withTenant(f.tenant.id, (tx) => storeSubmission(tx, deps.queue, { tenant: f.tenant, formId: f.id, version, typed: sent, ip: request.ip, at, ttlDays: f.tenant.pendingSubscriberTtlDays ?? deps.pendingTtlDays, overAddress: limit.kind === 'over_address' }));
    log('stored', f.tenant.id);
    return thanks();
  });
}
