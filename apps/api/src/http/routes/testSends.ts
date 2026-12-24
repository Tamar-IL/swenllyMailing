/**
 * apps/api/src/http/routes/testSends.ts — FT-2 Phase 2 "send me a test" (doc 20 section 4, doc 21 section 9.5).
 *
 * No caller, human or assistant, can supply a recipient: the request carries a source and at most
 * the id of one of the owner's verified addresses (`verifiedAddressId`). Caps: 5 per hour and 10
 * per day per tenant (decision R3), answered `429 test_send_rate_limited` with `scope` and
 * `retryAt`. "הגיע" is `POST /api/test-sends/:id/confirm`, an owner-only route that stores the
 * click; nothing else sets `confirmed_at`.
 */
import type { DashboardRoute } from '../kernel.ts';
import { HttpError, badRequest, notFound } from '../kernel.ts';
import { findBroadcast } from '../../domain/broadcast/compose.ts';
import {
  confirmTestSend, currentLimit, getTestSend, listTestAddresses, requestTestSend, type RequestOutcome, type TestSendView, type TestSourceKind,
} from '../../domain/testsend/service.ts';
import { TEST_SEND_PER_DAY, TEST_SEND_PER_HOUR } from '../../domain/testsend/testsendPure.ts';
import { idParam, isUuid, requireOwner } from './ft2Shared.ts';

const SOURCES: readonly TestSourceKind[] = ['draft', 'template', 'neutral'];

function sent(out: RequestOutcome, what: string): TestSendView {
  if (out.ok) return out.testSend;
  if (out.reason === 'source_not_found') throw notFound(what);
  if (out.reason === 'address_not_verified') throw new HttpError(409, 'address_not_verified', 'address_not_verified');
  if (out.reason === 'draft_unfinished') throw new HttpError(409, 'draft_unfinished', 'draft_unfinished');
  throw new HttpError(429, 'test_send_rate_limited', 'test_send_rate_limited', {
    scope: out.limit.scope, retryAt: out.limit.retryAt.toISOString(), retryAfterMinutes: out.limit.retryAfterMinutes });
}

export const TEST_SEND_ROUTES: readonly DashboardRoute[] = [
  {
    // The owner's own addresses a test may go to, and how many tests are left today.
    method: 'GET', url: '/api/test-sends/addresses', auth: 'session', capability: 'read',
    handler: async (ctx) => { requireOwner(ctx); return ctx.tenant(async (tx) => {
      const limit = await currentLimit(tx, ctx.principal.tenantId, ctx.now);
      return {
        addresses: await listTestAddresses(tx, ctx.principal.tenantId, ctx.principal.user.id),
        limits: { perHour: TEST_SEND_PER_HOUR, perDay: TEST_SEND_PER_DAY, hourRemaining: limit.hourRemaining, dayRemaining: limit.dayRemaining },
      };
    }); },
  },
  {
    method: 'POST', url: '/api/test-sends', auth: 'session', capability: 'owner_commit',
    review: { none: 'a test reaches only the owner\'s own verified address; nothing is committed to recipients' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const source = ctx.body['source'];
      if (typeof source !== 'string' || !SOURCES.includes(source as TestSourceKind)) throw badRequest('source must be draft, template or neutral');
      const sourceId = ctx.body['id'];
      if (source === 'neutral' ? sourceId !== undefined && sourceId !== null : !isUuid(sourceId)) throw badRequest('id must be the id of the draft or template');
      const verified = ctx.body['verifiedAddressId'];
      if (verified !== undefined && verified !== null && !isUuid(verified)) throw badRequest('verifiedAddressId must be an id');
      // `address`, `email`, `to`, `recipients`: a body naming a mailbox is refused, never ignored.
      for (const k of ['address', 'email', 'to', 'recipient', 'recipients']) {
        if (k in ctx.body) throw badRequest('a test send takes no address: use verifiedAddressId');
      }

      const out = await ctx.tenant((tx) => requestTestSend(tx, ctx.deps.queue, {
        tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, sourceKind: source as TestSourceKind,
        sourceId: source === 'neutral' ? null : (sourceId as string), verifiedAddressId: (verified as string | null | undefined) ?? null, at: ctx.now }));
      return { testSend: sent(out, source === 'draft' ? 'draft' : 'template') };
    },
  },
  {
    // The same test, for whoever is writing the draft, an editor included: to the address they sign in with and no other. There is
    // nothing to choose, so the body must be empty. The same limits, counted together with the owner's.
    method: 'POST', url: '/api/broadcasts/:id/test-to-me', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'broadcast',
    review: { none: 'a test reaches only the address of the person who asked; nothing is committed to recipients' },
    ownIdProbe: { body: { to: 'x' }, expectStatus: 400 },
    handler: async (ctx) => {
      const sourceId = idParam(ctx, 'draft');
      if (Object.keys(ctx.body ?? {}).length > 0) {
        if (!(await ctx.tenant((tx) => findBroadcast(tx, ctx.principal.tenantId, sourceId)))) throw notFound('draft');
        throw badRequest('this test takes no address and no other field');
      }
      return { testSend: sent(await ctx.tenant((tx) => requestTestSend(tx, ctx.deps.queue, {
        tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, sourceKind: 'draft', sourceId, verifiedAddressId: null, at: ctx.now })), 'draft') };
    },
  },
  {
    method: 'GET', url: '/api/test-sends/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'test_send',
    handler: async (ctx) => {
      const t = await ctx.tenant((tx) => getTestSend(tx, ctx.principal.tenantId, idParam(ctx, 'test send'), ctx.now,
        // An editor follows the tests they asked for. The owner's carry the owner's address.
        ctx.principal.role === 'owner' ? null : ctx.principal.user.id));
      if (!t) throw notFound('test send');
      return { testSend: t };
    },
  },
  {
    // "הגיע": the owner's click, stored. Owner-only; a typed "הגיע" anywhere else is ignored.
    method: 'POST', url: '/api/test-sends/:id/confirm', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'test_send',
    review: { none: 'the owner\'s own statement that the test arrived; it commits nothing to recipients' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'test send');
      const out = await ctx.tenant((tx) => confirmTestSend(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, id, at: ctx.now }));
      if (!out.ok) {
        if (out.reason === 'not_found') throw notFound('test send');
        throw new HttpError(409, 'test_send_not_sent', 'test_send_not_sent');
      }
      return { testSend: out.testSend };
    },
  },
];
