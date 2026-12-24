/**
 * apps/api/src/http/routes/imports.ts — FT-2 Phase 1a contact import API (doc 20 section 2).
 *
 * Owner-commit routes (`ready`, `commit`, `manual`) are review-bound: the body must echo the
 * `reviewDigest` of the card the owner actually saw (R6), and a stale card is `409 review_changed`.
 * `consentBasis` is a closed enum; `verbal` is `400 invalid_consent_basis` on every route that takes
 * one. The rows API never names why an address will not be invited (R1): suppressed,
 * previously_invited and platform_blocked are ONE class, `not_invitable`.
 *
 * A tenant id never comes from the request; `ctx.tenant()` closes over the session's.
 */
import type { Tx } from '../../db/pool.ts';
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { HttpError, badRequest, notFound } from '../kernel.ts';
import { boundaryOf, parseMultipart } from '../../lib/multipart.ts';
import { CONSENT_BASES, ATTESTATION_TEXT_HE, ATTESTATION_VERSION } from '../../domain/import/attestation.ts';
import {
  ImportError, batchView, batchViewPlanned, type BatchRow, retryStalled, batchViewFull, cancelBatch, createFromBytes, groupPanel, listOpenBatches, listRows, loadBatch, manualAdd,
  manualPreview, markReady, overrideEncoding, saveMapping, setRowExcluded, setSkippedGroups, startCommit, updateExisting, uploadWithBlobCleanup,
} from '../../domain/import/service.ts';

import { contentChanged, requireDigest } from '../reviewGuard.ts';
import { requireOwner } from './ft2Shared.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const batchId = (ctx: Ctx): string => { const v = ctx.params['id'] ?? ''; if (!UUID.test(v)) throw notFound('import'); return v; };

/** Domain errors become the HTTP error the contract names. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (err) {
    if (err instanceof ImportError) throw new HttpError(err.status, err.code, err.message, err.detail);
    throw err;
  }
}

/** The batch with what it says about the pace of the invitations: every screen that shows a list reads this one. */
const planned = (ctx: Ctx, tx: Tx, b: BatchRow) => batchViewPlanned(tx, ctx.deps.imports, ctx.principal.tenantId, b);

const refusal = (reason: string, detail?: Record<string, unknown>): never => {
  throw new HttpError(409, reason, reason, detail ?? {});
};

const one = (v: string | string[] | undefined): string | null => (Array.isArray(v) ? v[0] : v) ?? null;

export const IMPORT_ROUTES: readonly DashboardRoute[] = [
  {
    method: 'GET', url: '/api/imports/config', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const c = ctx.deps.config.imports;
      return {
        commitEnabled: c.commitEnabled, xlsxEnabled: c.xlsxEnabled, stagedTtlHours: c.stagedTtlHours,
        readyTtlDays: c.readyTtlDays, inviteGraceMinutes: c.inviteGraceMinutes, pendingTtlDays: ctx.deps.imports.pendingTtlDays, maxRows: c.maxRows, maxBytes: c.maxBytesCsv, maxBytesXlsx: c.maxBytesXlsx,
        consentBasisOptions: [...CONSENT_BASES], attestationVersion: ATTESTATION_VERSION, attestationText: ATTESTATION_TEXT_HE,
      };
    },
  },
  {
    method: 'POST', url: '/api/imports', auth: 'session', capability: 'owner_commit', bodyMode: 'raw',
    review: { none: 'uploads a file into a staging batch; nothing is imported until the owner commits a reviewed digest' },
    // Refused from Content-Length before the body is buffered; 64 KiB covers multipart framing.
    bodyLimit: (deps) => Math.max(deps.config.imports.maxBytesCsv, deps.config.imports.maxBytesXlsx) + 64 * 1024,
    // `?kind=csv|xlsx` is the client's declaration of what it is sending: a CSV is refused at the CSV cap before buffering.
    earlyBodyLimit: (deps, q) => {
      const c = deps.config.imports; const k = Array.isArray(q['kind']) ? q['kind'][0] : q['kind'];
      return (k === 'csv' ? c.maxBytesCsv : k === 'xlsx' ? c.maxBytesXlsx : Math.max(c.maxBytesCsv, c.maxBytesXlsx)) + 64 * 1024;
    },
    handler: async (ctx) => {
      const ct = ctx.request.headers['content-type'];
      const boundary = boundaryOf((Array.isArray(ct) ? ct[0] : ct) ?? null);
      if (!boundary) throw badRequest('expected multipart/form-data with a boundary');
      const raw = ctx.request.body;
      if (!Buffer.isBuffer(raw) || raw.length === 0) throw badRequest('no file body received');
      let file;
      try { file = parseMultipart(raw, boundary, { maxFields: 5, maxFiles: 1 }).files[0]; }
      catch (err) { throw badRequest(err instanceof Error ? err.message : 'could not read the upload'); }
      if (!file) throw badRequest('the upload carried no file');
      return guarded(() => uploadWithBlobCleanup((fn) => ctx.tenant(fn), ctx.deps.imports, async (tx, onBlob) => batchView(
        await createFromBytes(tx, ctx.deps.imports, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id,
          source: 'file_csv', filename: file.filename, bytes: file.content }, onBlob), ctx.deps.imports)));
    },
  },
  {
    method: 'POST', url: '/api/imports/paste', auth: 'session', capability: 'owner_commit',
    review: { none: 'stages pasted rows; nothing is imported until the owner commits a reviewed digest' },
    handler: async (ctx) => {
      const text = ctx.body['text'];
      if (typeof text !== 'string' || text.trim() === '') throw badRequest('text is required');
      const source = ctx.body['source'] === 'chat_paste' ? 'chat_paste' : 'paste_card';
      return guarded(() => uploadWithBlobCleanup((fn) => ctx.tenant(fn), ctx.deps.imports, async (tx, onBlob) => batchView(
        await createFromBytes(tx, ctx.deps.imports, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id,
          source, filename: null, bytes: Buffer.from(text, 'utf8') }, onBlob), ctx.deps.imports)));
    },
  },
  {
    method: 'GET', url: '/api/imports', auth: 'session', capability: 'read',
    handler: async (ctx) => ctx.tenant(async (tx) => ({ imports: await listOpenBatches(tx, ctx.deps.imports, ctx.principal.tenantId) })),
  },
  {
    method: 'GET', url: '/api/imports/:id', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'import',
    handler: async (ctx) => ctx.tenant(async (tx) => {
      const b = await loadBatch(tx, ctx.principal.tenantId, batchId(ctx));
      if (!b) throw notFound('import');
      return batchViewFull(tx, ctx.deps.imports, ctx.principal.tenantId, b);
    }),
  },
  {
    method: 'POST', url: '/api/imports/:id/retry', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'import', ownIdProbe: { body: {}, expectStatus: 409 },
    review: { none: 'runs again a step the owner already asked for, after its job stopped; nothing new is decided' },
    handler: async (ctx) => guarded(() => ctx.tenant(async (tx) => batchView(await retryStalled(tx, ctx.deps.imports,
      { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, batchId: batchId(ctx), ownerEmail: ctx.principal.user.email }), ctx.deps.imports))),
  },
  {
    method: 'GET', url: '/api/imports/:id/groups', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'import',
    handler: async (ctx) => guarded(() => ctx.tenant(async (tx) => ({ groups: await groupPanel(tx, ctx.deps.imports, ctx.principal.tenantId, batchId(ctx)) }))),
  },
  {
    method: 'POST', url: '/api/imports/:id/groups', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'import', ownIdProbe: { body: { skip: [] }, expectStatus: 409 },
    review: { none: 'chooses which groups of a STAGED batch are skipped; the ready digest binds the result' },
    handler: async (ctx) => guarded(() => ctx.tenant(async (tx) => planned(ctx, tx, 
      await setSkippedGroups(tx, ctx.deps.imports, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, batchId: batchId(ctx), skip: ctx.body['skip'] })))),
  },
  {
    method: 'POST', url: '/api/imports/:id/exclude', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'import', ownIdProbe: { body: { rowNo: 1, excluded: true }, expectStatus: 409 },
    review: { none: 'excludes a row of a STAGED batch; the ready digest binds the result' },
    handler: async (ctx) => guarded(() => ctx.tenant(async (tx) => planned(ctx, tx, 
      await setRowExcluded(tx, ctx.deps.imports, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, batchId: batchId(ctx),
        rowNo: ctx.body['rowNo'], excluded: ctx.body['excluded'], ownerEmail: ctx.principal.user.email })))),
  },
  {
    method: 'POST', url: '/api/imports/:id/encoding', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'import', ownIdProbe: { body: { encoding: 'utf-8' }, expectStatus: 409 },
    review: { none: 're-decodes a STAGED batch; the ready digest binds the result' },
    // The answer carries the re-read `sample`, so the owner sees at once whether the text is fixed (QA 69 F-1).
    handler: async (ctx) => guarded(() => ctx.tenant(async (tx) => batchViewFull(tx, ctx.deps.imports, ctx.principal.tenantId,
      await overrideEncoding(tx, ctx.deps.imports, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, batchId: batchId(ctx), encoding: ctx.body['encoding'] })))),
  },
  {
    method: 'GET', url: '/api/imports/:id/rows', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'import',
    handler: async (ctx) => ctx.tenant(async (tx) => {
      const id = batchId(ctx);
      if (!(await loadBatch(tx, ctx.principal.tenantId, id))) throw notFound('import');
      const page = Number(one(ctx.query['page']) ?? '1');
      return guarded(async () => listRows(tx, ctx.principal.tenantId, id, one(ctx.query['class']), Number.isInteger(page) && page > 0 ? page : 1, 50, one(ctx.query['q'])));
    }),
  },
  {
    method: 'POST', url: '/api/imports/:id/mapping', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'import', ownIdProbe: { expectStatus: 400 },
    review: { none: 'maps columns of a STAGED batch; the ready digest binds the result' },
    handler: async (ctx) => guarded(() => ctx.tenant(async (tx) => planned(ctx, tx, 
      await saveMapping(tx, ctx.deps.imports, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, batchId: batchId(ctx),
        mapping: ctx.body['mapping'] ?? ctx.body, ownerEmail: ctx.principal.user.email })))),
  },
  {
    // Details of people already on the list, from this file. No status, consent, invitation or group changes.
    method: 'POST', url: '/api/imports/:id/update-existing', auth: 'session', capability: 'owner_commit', review: 'digest', resourceParam: 'id', resource: 'import', ownIdProbe: { expectStatus: 400 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = batchId(ctx);
      if (!(await ctx.tenant((tx) => loadBatch(tx, ctx.principal.tenantId, id)))) throw notFound('import');
      const reviewDigest = requireDigest(ctx.body, 'reviewDigest');
      const out = await guarded(() => ctx.tenant((tx) => updateExisting(tx, ctx.deps.imports, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, batchId: id, reviewDigest })));
      if (!out.ok) throw contentChanged('review_changed');
      return { people: out.people };
    },
  },
  {
    method: 'POST', url: '/api/imports/:id/ready', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'import', ownIdProbe: { expectStatus: 400 },
    review: { digestInDomain: 'markReady' },
    handler: async (ctx) => guarded(() => ctx.tenant(async (tx) => {
      const r = await markReady(tx, ctx.deps.imports, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id,
        batchId: batchId(ctx), body: ctx.body, ownerEmail: ctx.principal.user.email });
      return r.ok ? planned(ctx, tx, r.batch) : { reviewChanged: true, batch: await planned(ctx, tx, r.batch) };
    })).then((out) => {
      if ((out as { reviewChanged?: boolean }).reviewChanged) throw new HttpError(409, 'review_changed', 'review_changed', { batch: (out as { batch: unknown }).batch as Record<string, unknown> });
      return out;
    }),
  },
  {
    method: 'POST', url: '/api/imports/:id/commit', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'import', ownIdProbe: { expectStatus: 409 },
    review: { digestInDomain: 'startCommit' },
    handler: async (ctx) => {
      const out = await guarded(() => ctx.tenant((tx) => startCommit(tx, ctx.deps.imports, { tenantId: ctx.principal.tenantId,
        userId: ctx.principal.user.id, batchId: batchId(ctx), reviewDigest: ctx.body['reviewDigest'], ownerEmail: ctx.principal.user.email })));
      if (out.ok) { ctx.reply.code(202); return batchView(out.batch, ctx.deps.imports); }
      if (out.reason === 'review_changed') throw new HttpError(409, 'review_changed', 'review_changed', { batch: batchView(out.batch, ctx.deps.imports) });
      return refusal(out.reason, out.detail);
    },
  },
  {
    method: 'DELETE', url: '/api/imports/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'import',
    review: { none: 'cancels a staging batch; no subscriber is added' },
    handler: async (ctx) => guarded(() => ctx.tenant(async (tx) => batchView(
      await cancelBatch(tx, ctx.deps.imports, ctx.principal.tenantId, ctx.principal.user.id, batchId(ctx)), ctx.deps.imports))),
  },
  {
    method: 'POST', url: '/api/subscribers/manual/preview', auth: 'session', capability: 'owner_commit',
    review: { none: 'read-only preview of one manual add; commits nothing' },
    handler: async (ctx) => guarded(() => ctx.tenant((tx) => manualPreview(tx, ctx.deps.imports, {
      tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, ownerEmail: ctx.principal.user.email, body: ctx.body }))),
  },
  {
    method: 'POST', url: '/api/subscribers/manual', auth: 'session', capability: 'owner_commit',
    review: { digestInDomain: 'manualAdd' },
    handler: async (ctx) => {
      const out = await guarded(() => ctx.tenant((tx) => manualAdd(tx, ctx.deps.imports, {
        tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, ownerEmail: ctx.principal.user.email, body: ctx.body })));
      if (out.ok) { ctx.reply.code(202); return batchView(out.batch, ctx.deps.imports); }
      return refusal(out.reason, { ...(out.class ? { class: out.class } : {}), ...(out.detail ?? {}) });
    },
  },
];
