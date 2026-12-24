/**
 * apps/api/src/http/routes/pictures.ts — the picture library and the brand.
 *
 * A picture goes in as bytes and comes out as bytes the server rebuilt (`domain/pictures/inspect.ts`), only to a signed-in
 * user of the account that owns it. There is no public address for a picture: a message carries its own copy.
 */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { badRequest, HttpError, notFound } from '../kernel.ts';
import { createIpGate, type IpGate } from '../ipGate.ts';
import { NotFoundError } from '../../lib/errors.ts';
import { boundaryOf, parseMultipart } from '../../lib/multipart.ts';
import { readBrand, saveBrand } from '../../domain/brand/service.ts';
import { PICTURE_LIMITS } from '../../domain/pictures/inspect.ts';
import { addPicture, findPicture, listPictures, readPicture, removePicture, updatePicture, UPLOADS_PER_HOUR } from '../../domain/pictures/service.ts';
import { idParam, requireOwner, toHttp, withRefusals } from './ft2Shared.ts';

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? '';
const PAGE = 60;
/** What the screens need to say before the owner hits a wall. `sendable`: the mail provider in use can carry pictures. */
const limits = (ctx: Ctx) => ({
  pictureBytes: PICTURE_LIMITS.bytes, messageBytes: PICTURE_LIMITS.messageBytes, perTenant: PICTURE_LIMITS.perTenant,
  sendable: ctx.deps.compose.picturesSupported !== false,
});

/** Per account, one counter per app: the same shape as the storage-connect gate in `dashboard.ts`. */
const gates = new WeakMap<object, IpGate>();
const uploadGate = (ctx: Ctx): IpGate => {
  const key = ctx.deps.config as unknown as object;
  let gate = gates.get(key);
  if (!gate) gates.set(key, gate = createIpGate({ limit: UPLOADS_PER_HOUR, windowMs: 60 * 60_000 }));
  return gate;
};

export const PICTURE_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/pictures', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const offset = Math.min(Math.max(Math.trunc(Number(one(ctx.query['offset']))) || 0, 0), 100_000);
      const found = await ctx.tenant((tx) => listPictures(tx, ctx.principal.tenantId, { q: one(ctx.query['q']).trim().slice(0, 100), offset, limit: PAGE }));
      return { ...found, hasMore: offset + found.pictures.length < found.total, limits: limits(ctx) };
    },
  },
  {
    method: 'POST', url: '/api/pictures', auth: 'session', capability: 'owner_commit', bodyMode: 'raw',
    bodyLimit: () => PICTURE_LIMITS.bytes * 4,   // a phone photo sent without the browser's own shrinking gets a kind answer, not a cut line
    review: { none: 'the owner adds a picture they are looking at; nothing is sent' },
    handler: async (ctx) => {
      requireOwner(ctx);
      if (!uploadGate(ctx).allow(ctx.principal.tenantId, ctx.now)) throw new HttpError(429, 'picture_uploads_paused', 'too many pictures in one hour');
      const header = ctx.request.headers['content-type'];
      const boundary = boundaryOf((Array.isArray(header) ? header[0] : header) ?? null);
      const raw = ctx.request.body;
      if (!boundary || !Buffer.isBuffer(raw) || raw.length === 0) throw badRequest('expected multipart/form-data with a picture');
      let parsed;
      try { parsed = parseMultipart(raw, boundary, { maxFields: 5, maxFiles: 1 }); } catch { throw badRequest('could not read the upload'); }
      const file = parsed.files[0];
      if (!file) throw badRequest('the upload carried no picture');
      const field = (k: string): string => parsed.fields.get(k) ?? '';
      try {
        return { picture: await addPicture((fn) => ctx.tenant(fn), ctx.deps.ports.blobStore, {
          tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, bytes: file.content,
          name: field('name') || file.filename, altText: field('altText'), at: ctx.now,
        }) };
      } catch (err) { throw toHttp(err) ?? err; }
    },
  },
  {
    method: 'GET', url: '/api/pictures/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'picture',
    handler: async (ctx) => {
      const found = await ctx.tenant((tx) => readPicture(tx, ctx.principal.tenantId, idParam(ctx, 'picture')));
      if (!found) throw notFound('picture');
      return found;
    },
  },
  {
    method: 'GET', url: '/api/pictures/:id/image', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'picture',
    ownIdProbe: { expectStatus: 404 },   // the seeded row has no bytes; `integration/pictures.test.ts` reads a real one
    handler: async (ctx) => {
      const row = await ctx.tenant((tx) => findPicture(tx, ctx.principal.tenantId, idParam(ctx, 'picture')));
      if (!row) throw notFound('picture');
      // Kept by the browser, but asked for again every time: after signing out, a shared computer shows none of them.
      const tag = `"${row.sha256}"`;
      ctx.reply.header('cache-control', 'private, no-cache');
      ctx.reply.header('etag', tag);
      ctx.reply.header('vary', 'cookie');
      if (one(ctx.request.headers['if-none-match']) === tag) { ctx.reply.code(304); return ''; }
      const bytes = await ctx.deps.ports.blobStore.get({ key: row.blobKey }).catch((err: unknown) => { if (err instanceof NotFoundError) throw notFound('picture'); throw err; });
      // The type is the one the server found in the bytes, never what was uploaded with them.
      ctx.reply.header('content-type', row.contentType);
      ctx.reply.header('x-content-type-options', 'nosniff');
      ctx.reply.header('content-security-policy', "default-src 'none'; sandbox");
      ctx.reply.header('cross-origin-resource-policy', 'same-origin');
      ctx.reply.header('content-disposition', 'inline');
      return bytes;
    },
  },
  {
    method: 'PATCH', url: '/api/pictures/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'picture',
    review: { none: 'the library name and default words of the owner\'s own picture; messages keep the words they were written with' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'picture');
      return { picture: await withRefusals(ctx, (tx) => updatePicture(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, id, name: ctx.body['name'], altText: ctx.body['altText'], at: ctx.now })) };
    },
  },
  {
    method: 'DELETE', url: '/api/pictures/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'picture',
    review: { none: 'takes a picture out of the library; every message that has it keeps it' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'picture');
      const out = await withRefusals(ctx, (tx) => removePicture(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, id, at: ctx.now }));
      // After the commit: a crash here leaves an unreferenced blob, never a message without its picture.
      if (out.blobKey) await ctx.deps.ports.blobStore.delete({ key: out.blobKey }).catch((err: unknown) => ctx.deps.logger.warn({ err: String(err) }, 'picture blob not deleted'));
      return { removed: true, kept: out.kept };
    },
  },
  {
    method: 'GET', url: '/api/brand', auth: 'session', capability: 'read',
    handler: async (ctx) => ctx.tenant((tx) => readBrand(tx, ctx.principal.tenantId)),
  },
  {
    method: 'PATCH', url: '/api/brand', auth: 'session', capability: 'owner_commit',
    review: { none: 'the look of messages started from now on; existing ones change only when the owner applies it to them' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const b = ctx.body;
      return { saved: true, brand: await withRefusals(ctx, (tx) => saveBrand(tx, {
        tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, palette: b['palette'], accent: b['accent'] ?? null,
        font: b['font'], masthead: b['masthead'], logoPictureId: b['logoPictureId'] ?? null, at: ctx.now })) };
    },
  },
];
