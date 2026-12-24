/** apps/api/src/http/routes/account.ts — the footer exactly as readers get it, and the bell. */
import type { AnyRoute, Ctx } from '../kernel.ts';
import { badRequest, notFound } from '../kernel.ts';
import { footerFor } from '../../domain/broadcast/compose.ts';
import { TEST_UNSUBSCRIBE_TOKEN } from '../../domain/testsend/testsendPure.ts';
import { oneLine, SENDER_IDENTITY_MAX, UNSUBSCRIBE_INTRO_MAX } from '../../domain/dashboard/settings.ts';
import { markNoticesSeen, readNotices } from '../../domain/dashboard/notices.ts';
import { identityOf, withApprovedIdentity } from '../../domain/tenant/approvedIdentity.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { writeUiLang } from '../../domain/auth/uiLang.ts';
import { lookerOf } from '../editorAccess.ts';
import { isLang } from '../../i18n/lang.ts';
import { requireOwner } from './ft2Shared.ts';

const q = (ctx: Ctx, key: string, max: number): string | null => {
  const v = ctx.query[key];
  if (v === undefined) return null;
  if (typeof v !== 'string' || v.length > max) throw badRequest(`${key} is too long`);
  return v;
};
const who = (ctx: Ctx) => ({ tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, ...lookerOf(ctx.principal) });

export const ACCOUNT_ROUTES: readonly AnyRoute[] = [
  {
    /** The person's own screen language, whichever business is open and whatever their role in it. */
    method: 'POST', url: '/api/account/language', auth: 'session', capability: 'owner_commit',
    review: { none: 'the signed-in person\'s own screen language; nothing anybody receives reads it' },
    handler: async (ctx) => {
      const lang = ctx.body['lang'];
      if (!isLang(lang)) throw badRequest('lang must be he or en');
      await writeUiLang(ctx.deps.db, ctx.principal.user.id, lang);
      return { lang };
    },
  },
  {
    /** What is in the form now, through the function that writes the real footer: a preview that cannot disagree with it. Saves nothing. */
    method: 'GET', url: '/api/settings/footer', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      requireOwner(ctx);
      const name = q(ctx, 'displayName', 120); const line = q(ctx, 'senderIdentityLine', SENDER_IDENTITY_MAX); const extra = q(ctx, 'unsubscribeIntro', UNSUBSCRIBE_INTRO_MAX);
      return ctx.tenant(async (tx) => {
        const tenant = await findTenantById(tx, ctx.principal.tenantId);
        if (!tenant) throw notFound('tenant');
        const now = identityOf(tenant);
        const as = withApprovedIdentity(tenant, { name: oneLine(name ?? now.name) || now.name, line: oneLine(line ?? now.line), extra: (extra ?? now.extra).trim() });
        return { footer: footerFor(as, ctx.deps.compose, { unsubscribeToken: TEST_UNSUBSCRIBE_TOKEN, consentAt: ctx.now }).trim() };
      });
    },
  },
  {
    method: 'GET', url: '/api/notices', auth: 'session', capability: 'read',
    handler: (ctx) => ctx.tenant((tx) => readNotices(tx, who(ctx), ctx.now)),
  },
  {
    method: 'POST', url: '/api/notices/seen', auth: 'session', capability: 'owner_commit',
    handler: (ctx) => {
      const shown = ctx.body['shown'];
      if (shown === null || typeof shown !== 'object' || Array.isArray(shown)) throw badRequest('shown must be an object');
      return ctx.tenant((tx) => markNoticesSeen(tx, who(ctx), shown as Record<string, unknown>, ctx.now));
    },
  },
];
