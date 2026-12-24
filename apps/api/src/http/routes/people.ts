/**
 * apps/api/src/http/routes/people.ts — the subscribers area: the owner's fields, one person's details, bulk actions, the
 * selected export, history, clean-up numbers and ready-made smart groups.
 *
 * Every write here is the owner's. A bulk action is review-bound: the preview counts on the server and the commit
 * refuses if the people or the effect moved. Answers are codes and numbers; the client words them.
 */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { notFound } from '../kernel.ts';
import { toCsv } from '../../lib/csvExport.ts';
import { commitBulk, exportPeople, previewBulk } from '../../domain/people/bulk.ts';
import { createField, deleteField, fieldUse, listFields, MAX_FIELDS, renameField } from '../../domain/people/fields.ts';
import { HISTORY_KINDS, listHistory, type HistoryKind } from '../../domain/people/history.ts';
import { editSubscriber, readProfile } from '../../domain/people/profile.ts';
import { acceptSuggestion, listSuggestions, readCleanup } from '../../domain/people/suggestions.ts';
import { readUiLang } from '../../domain/auth/uiLang.ts';
import { GroupError } from '../../domain/groups/service.ts';
import { contentChanged, requireDigest } from '../reviewGuard.ts';
import { idParam, requireOwner, withRefusals } from './ft2Shared.ts';

const one = (v: string | string[] | undefined): string | null => (Array.isArray(v) ? v[0] : v) ?? null;
const who = (ctx: Ctx) => ({ tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, at: ctx.now });
const fields = async (ctx: Ctx) => ({ fields: await ctx.tenant((tx) => listFields(tx, ctx.principal.tenantId)), max: MAX_FIELDS });

export async function sendExport(ctx: Ctx, selection: unknown): Promise<string> {
  requireOwner(ctx);
  const lang = await readUiLang(ctx.deps.db, ctx.principal.user.id) ?? 'he';
  const out = await withRefusals(ctx, (tx) => exportPeople(tx, { ...who(ctx), selection, lang }));
  ctx.reply.header('content-type', 'text/csv; charset=utf-8');
  ctx.reply.header('content-disposition', 'attachment; filename="subscribers.csv"');
  return toCsv(out.header, out.rows);
}

export const PEOPLE_ROUTES: readonly DashboardRoute[] = [
  { method: 'GET', url: '/api/subscriber-fields', auth: 'session', capability: 'read', handler: fields },
  {
    method: 'POST', url: '/api/subscriber-fields', auth: 'session', capability: 'owner_commit',
    review: { none: 'the owner names a new empty field; no message and no recipient changes' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const { id } = await withRefusals(ctx, (tx) => createField(tx, { ...who(ctx), name: ctx.body['name'], kind: ctx.body['kind'] }));
      return { id, ...await fields(ctx) };
    },
  },
  {
    method: 'PATCH', url: '/api/subscriber-fields/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'subscriber_field',
    ownIdProbe: { body: { name: 'עיר מגורים' }, expectStatus: 200 },
    review: { none: 'the owner renames their own field; the old name keeps working in messages already written' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'field');
      // Existence first: another account's field is a 404 whatever name came with it.
      if (!(await ctx.tenant((tx) => fieldUse(tx, ctx.principal.tenantId, id)))) throw notFound('field');
      if (!(await withRefusals(ctx, (tx) => renameField(tx, { ...who(ctx), id, name: ctx.body['name'] })))) throw notFound('field');
      return fields(ctx);
    },
  },
  {
    method: 'GET', url: '/api/subscriber-fields/:id/use', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'subscriber_field',
    handler: async (ctx) => {
      const use = await ctx.tenant((tx) => fieldUse(tx, ctx.principal.tenantId, idParam(ctx, 'field')));
      if (!use) throw notFound('field');
      return use;
    },
  },
  {
    method: 'DELETE', url: '/api/subscriber-fields/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'subscriber_field',
    // The sweep names no count, which is never the count on record.
    ownIdProbe: { expectStatus: 409 },
    review: { none: 'the body carries the number of people the owner was shown; a different number is 409 review_changed' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const out = await withRefusals(ctx, (tx) => deleteField(tx, { ...who(ctx), id: idParam(ctx, 'field'), expectedPeople: ctx.body['people'] }));
      if (!out) throw notFound('field');
      return { deleted: true, ...out };
    },
  },
  {
    method: 'PATCH', url: '/api/subscribers/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'subscriber',
    review: { none: 'the owner edits their own details about a person; address, status and consent are not editable' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = idParam(ctx, 'subscriber');
      const profile = await withRefusals(ctx, async (tx) =>
        ((await editSubscriber(tx, { ...who(ctx), id, body: ctx.body })) ? readProfile(tx, ctx.principal.tenantId, id, true) : null));
      if (!profile) throw notFound('subscriber');
      return { profile };
    },
  },
  {
    method: 'POST', url: '/api/subscribers/bulk/preview', auth: 'session', capability: 'owner_commit',
    review: { none: 'read-only count of what a bulk action would change; commits nothing' },
    handler: async (ctx) => { requireOwner(ctx); return withRefusals(ctx, (tx) => previewBulk(tx, ctx.principal.tenantId, ctx.body, ctx.now)); },
  },
  {
    method: 'POST', url: '/api/subscribers/bulk', auth: 'session', capability: 'owner_commit', review: 'digest',
    handler: async (ctx) => {
      requireOwner(ctx);
      const reviewDigest = requireDigest(ctx.body, 'reviewDigest');
      const out = await commitBulk((fn) => withRefusals(ctx, fn), { ...who(ctx), userEmail: ctx.principal.user.email, body: ctx.body, reviewDigest });
      if (!out.ok) throw contentChanged('review_changed');
      if (out.failure !== undefined) ctx.request.log.error({ err: out.failure, remaining: out.remaining }, 'subscribers.bulk_incomplete');
      return { effect: out.effect, remaining: out.remaining };
    },
  },
  {
    // A POST because a selection does not fit an address, and because the whole list leaving the system is logged.
    method: 'POST', url: '/api/subscribers/export', auth: 'session', capability: 'owner_commit',
    review: { none: 'the owner downloads their own list; nothing changes, and the download is logged' },
    handler: (ctx) => { requireOwner(ctx); return sendExport(ctx, ctx.body['selection'] ?? {}); },
  },
  {
    method: 'GET', url: '/api/subscribers/history', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const kind = one(ctx.query['kind']);
      return withRefusals(ctx, (tx) => {
        if (kind !== null && !HISTORY_KINDS.includes(kind as HistoryKind)) throw new GroupError(400, 'filter_invalid', { field: 'kind' });
        return listHistory(tx, ctx.principal.tenantId, { kind: kind as HistoryKind | null, before: one(ctx.query['cursor']) });
      });
    },
  },
  {
    method: 'GET', url: '/api/subscribers/cleanup', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const days = Number(one(ctx.query['days']) ?? '180');
      return ctx.tenant((tx) => readCleanup(tx, ctx.principal.tenantId, Number.isInteger(days) && days >= 30 && days <= 3650 ? days : 180, ctx.now));
    },
  },
  {
    method: 'GET', url: '/api/group-suggestions', auth: 'session', capability: 'read',
    handler: async (ctx) => ({ suggestions: await ctx.tenant((tx) => listSuggestions(tx, ctx.principal.tenantId, ctx.now)) }),
  },
  {
    method: 'POST', url: '/api/group-suggestions', auth: 'session', capability: 'owner_commit',
    review: { none: 'creates the owner\'s own smart group from a rule the server owns; the send review shows and binds its people' },
    handler: async (ctx) => {
      requireOwner(ctx);
      return withRefusals(ctx, (tx) => acceptSuggestion(tx, { ...who(ctx), key: ctx.body['key'], name: ctx.body['name'], reserved: ctx.deps.config.imports.groupReservedWords }));
    },
  },
];
