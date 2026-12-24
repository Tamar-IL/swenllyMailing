/**
 * apps/api/src/http/v1/routes.manifest.ts — the public API, as data. `docs/api/openapi-v1.json` describes exactly this list
 * (`test/unit/api-v1-contract.test.ts` compares them), and `test/arch/routes.test.ts` refuses a served `/api/v1` route that is not here.
 *
 * WHAT IS MISSING IS THE DESIGN. No route sends, schedules, resumes, activates, approves, lifts a suppression, sets a status,
 * or says that a person has already agreed.
 */
import { listCampaigns, TABS, type CampaignRow, type CampaignTab } from '../../domain/dashboard/campaigns.ts';
import { audit } from '../../domain/audit/log.ts';
import type { AudienceInput } from '../../domain/broadcast/audience.ts';
import { createDraft } from '../../domain/broadcast/compose.ts';
import { markUnsubscribed } from '../../domain/dashboard/subscribers.ts';
import { changeMembership, createGroup, listGroups, previewMembership, type GroupView } from '../../domain/groups/service.ts';
import { listFields } from '../../domain/people/fields.ts';
import { listPeople, readFilter, type PeopleRow } from '../../domain/people/list.ts';
import { editSubscriber } from '../../domain/people/profile.ts';
import { takeInvitePlace } from '../../domain/publicapi/invites.ts';
import { addPerson } from '../../domain/publicapi/add.ts';
import { ADDS_PER_HOUR, countRequest } from '../../domain/publicapi/limits.ts';
import { readPerson, type PersonFacts } from '../../domain/publicapi/people.ts';
import { readMailing, type MailingFacts } from '../../domain/publicapi/mailings.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { ok, refuse, V1Error, type V1Ctx, type V1Route } from './kernel.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAGE_MAX = 100;
export const SUBJECT_MAX = 200;
export const TEXT_MAX = 100_000;

const id = (ctx: V1Ctx): string => { const v = ctx.params['id'] ?? ''; if (!UUID.test(v)) throw new V1Error('not_found'); return v.toLowerCase(); };
const uuidOrNull = (v: unknown, property: string): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !UUID.test(v)) throw new V1Error('invalid_parameter', { property });
  return v.toLowerCase();
};
const query = (ctx: V1Ctx, name: string): string | null => {
  const v = ctx.query[name];
  if (v === undefined || v === '') return null;
  if (typeof v !== 'string') throw new V1Error('invalid_parameter', { property: name });
  return v;
};
const limit = (ctx: V1Ctx): number => {
  const v = query(ctx, 'limit');
  if (v === null) return 50;
  if (!/^\d{1,3}$/.test(v) || Number(v) < 1 || Number(v) > PAGE_MAX) throw new V1Error('invalid_parameter', { property: 'limit' });
  return Number(v);
};
/** Our lists answer a cursor they cannot read with a refusal that names it. */
const withCursor = async <T>(run: () => Promise<T>): Promise<T> => {
  try { return await run(); } catch (err) {
    if ((err as { detail?: { field?: string } }).detail?.field === 'cursor') throw new V1Error('invalid_cursor');
    throw err;
  }
};
/** Who did it is a person (the key's owner); which key it was is written beside the domain's own row. */
const note = (ctx: V1Ctx, operation: string, subjectType: string, subjectId: string | null, more: { groupId?: string } = {}): Promise<void> =>
  audit(ctx.tx, { tenantId: ctx.key.tenantId, action: 'api.write', decision: 'accepted', actorType: 'user', actorUserId: ctx.key.userId,
    subjectType, subjectId, at: ctx.now, detail: { keyId: ctx.key.keyId, operation, ...more } });

const person = (r: PersonFacts | PeopleRow) => ({
  id: r.id, email: r.email, name: r.name, status: r.status.toLowerCase(), created_at: r.createdAt, joined_at: r.activatedAt, unsubscribed_at: r.unsubscribedAt,
  groups: r.groups.map((g) => ({ id: g.id, name: g.name })), fields: r.fields,
});
const onePerson = async (ctx: V1Ctx, personId: string) => {
  const p = await readPerson(ctx.tx, ctx.key.tenantId, personId);
  if (!p) throw new V1Error('not_found');
  return person(p);
};
const group = (g: GroupView) => ({ id: g.id, name: g.name, automatic: g.rule !== null, people: g.members, active: g.active, pending: g.pending, created_at: g.createdAt });
const STATE: Record<CampaignTab, string> = { sent: 'sent', drafts: 'draft', outbox: 'outbox', archive: 'archived' };
/** The same numbers the owner's own screen shows. There is no opens or clicks number, because none is measured. */
const mailing = (m: MailingFacts | CampaignRow) => ({
  id: m.id, subject: m.subject, name: m.internalName, status: m.status, created_at: m.createdAt, scheduled_at: m.scheduledAt, started_at: m.startedAt, finished_at: m.completedAt,
  audience: { kind: m.audience.kind, group_id: m.audience.groupId },
  numbers: m.results === null ? null : { sent: m.results.sent, bounced: m.results.bounced, complained: m.results.complained,
    unsubscribed_within_7_days: m.results.unsubscribed, file_requests_within_7_days: m.results.fileRequests },
});

export const V1_ROUTES: readonly V1Route[] = [
  {
    method: 'GET', url: '/api/v1/account', auth: 'key', scope: 'read', capability: 'read',
    handler: async (ctx) => {
      const t = (await findTenantById(ctx.tx, ctx.key.tenantId))!;
      return ok({ name: t.displayName, permissions: ctx.key.scopes });
    },
  },
  {
    method: 'GET', url: '/api/v1/subscribers', auth: 'key', scope: 'read', capability: 'read',
    handler: async (ctx) => {
      const status = query(ctx, 'status'), groupId = uuidOrNull(query(ctx, 'group_id'), 'group_id');
      if (status !== null && !['active', 'pending', 'unsubscribed', 'bounced'].includes(status)) throw new V1Error('invalid_parameter', { property: 'status' });
      const filter = await readFilter(ctx.tx, ctx.key.tenantId, {
        status: status?.toUpperCase() ?? null, q: query(ctx, 'search') ?? '', conditions: groupId ? [{ kind: 'group', op: 'in', groupId }] : [] });
      const page = await withCursor(() => listPeople(ctx.tx, ctx.key.tenantId, filter, { sort: 'newest', cursor: query(ctx, 'cursor'), limit: limit(ctx), at: ctx.now }));
      return ok({ data: page.rows.map(person), next_cursor: page.nextCursor });
    },
  },
  {
    method: 'GET', url: '/api/v1/subscribers/:id', auth: 'key', scope: 'read', capability: 'read', resourceParam: 'id', resource: 'subscriber',
    handler: async (ctx) => ok(await onePerson(ctx, id(ctx))),
  },
  {
    method: 'POST', url: '/api/v1/subscribers', auth: 'key', scope: 'subscribers', capability: 'prepare',
    accepts: ['email', 'name', 'consent', 'fields', 'group_id'],
    handler: async (ctx) => {
      const c = ctx.body['consent'];
      if (c === null || typeof c !== 'object' || Array.isArray(c)) throw new V1Error('consent_required');
      const consent = c as Record<string, unknown>;
      const extra = Object.keys(consent).find((k) => !['attest', 'basis', 'note'].includes(k));
      if (extra !== undefined) throw new V1Error('unknown_property', { property: `consent.${extra.slice(0, 60)}` });
      const groupId = uuidOrNull(ctx.body['group_id'], 'group_id');
      const out = await addPerson(ctx.tx, ctx.deps.imports, {
        tenantId: ctx.key.tenantId, userId: ctx.key.userId, ownerEmail: ctx.key.userEmail, email: ctx.body['email'], name: ctx.body['name'],
        consent: { attest: consent['attest'], basis: consent['basis'], note: consent['note'] },
        fields: ctx.body['fields'], groupId,
        reserveAdd: async () => {
          const r = await ctx.deps.db.withSystem((tx) => countRequest(tx, `apiadd:${ctx.key.tenantId}`, ADDS_PER_HOUR, 3600, ctx.now));
          if (!r.allowed) throw new V1Error('rate_limited', { retry_after: r.retryAfterSeconds });
          const day = await ctx.deps.db.withSystem((tx) => takeInvitePlace(tx, ctx.deps.imports.queue, ctx.key.tenantId, ctx.now));
          if (day.used > day.room) throw new V1Error('invite_limit', { retry_after: day.retryAfterSeconds });
        },
      });
      if (out.kind === 'left') return refuse('left_the_list', { subscriber_id: out.id, status: out.status.toLowerCase() });
      if (out.kind === 'refused') return refuse(out.code);
      if (out.kind === 'exists') return ok({ result: 'already_on_list', id: out.id, status: out.status.toLowerCase() });
      await note(ctx, 'subscriber.invite', 'subscriber', null, groupId === null ? {} : { groupId: groupId.toLowerCase() });
      return ok({ result: 'invited', email: out.email, status: 'pending' }, 202);
    },
  },
  {
    method: 'PATCH', url: '/api/v1/subscribers/:id', auth: 'key', scope: 'subscribers', capability: 'prepare', resourceParam: 'id', resource: 'subscriber',
    accepts: ['name', 'fields'],
    handler: async (ctx) => {
      const personId = id(ctx);
      const done = await editSubscriber(ctx.tx, { tenantId: ctx.key.tenantId, userId: ctx.key.userId, id: personId, body: ctx.body, at: ctx.now });
      if (!done) throw new V1Error('not_found');
      await note(ctx, 'subscriber.update', 'subscriber', personId);
      return ok(await onePerson(ctx, personId));
    },
  },
  {
    method: 'POST', url: '/api/v1/subscribers/:id/unsubscribe', auth: 'key', leaves: true, scope: 'subscribers', capability: 'prepare', resourceParam: 'id', resource: 'subscriber',
    handler: async (ctx) => {
      const personId = id(ctx);
      await onePerson(ctx, personId);
      await markUnsubscribed(ctx.tx, ctx.deps.queue, { tenantId: ctx.key.tenantId, subscriberId: personId, actorUserId: ctx.key.userId, actorEmail: ctx.key.userEmail, at: ctx.now });
      await note(ctx, 'subscriber.unsubscribe', 'subscriber', personId);
      return ok(await onePerson(ctx, personId));
    },
  },
  {
    method: 'GET', url: '/api/v1/groups', auth: 'key', scope: 'read', capability: 'read',
    handler: async (ctx) => {
      const all = (await listGroups(ctx.tx, ctx.key.tenantId)).filter((g) => g.ownerSaved);
      const cursor = query(ctx, 'cursor');
      const from = cursor === null ? 0 : all.findIndex((g) => g.id === cursor) + 1;
      if (cursor !== null && from === 0) throw new V1Error('invalid_cursor');
      const n = limit(ctx), page = all.slice(from, from + n);
      return ok({ data: page.map(group), next_cursor: from + n < all.length ? page[page.length - 1]!.id : null });
    },
  },
  {
    method: 'POST', url: '/api/v1/groups', auth: 'key', scope: 'subscribers', capability: 'prepare', accepts: ['name'],
    handler: async (ctx) => {
      const g = await createGroup(ctx.tx, { tenantId: ctx.key.tenantId, userId: ctx.key.userId, name: ctx.body['name'], reserved: ctx.deps.config.imports.groupReservedWords, at: ctx.now });
      await note(ctx, 'group.create', 'group', g.id);
      return ok(group(g), 201);
    },
  },
  {
    method: 'POST', url: '/api/v1/groups/:id/people', auth: 'key', scope: 'subscribers', capability: 'prepare', resourceParam: 'id', resource: 'group',
    accepts: ['add', 'remove'],
    handler: async (ctx) => {
      const groupId = id(ctx), { add, remove } = ctx.body;
      const base = { tenantId: ctx.key.tenantId, groupId, add: add ?? [], remove: remove ?? [] };
      const seen = await previewMembership(ctx.tx, base);
      const done = await changeMembership(ctx.tx, { ...base, userId: ctx.key.userId, reviewDigest: seen.reviewDigest, at: ctx.now });
      if (!done.ok) throw new V1Error('server_error');
      await note(ctx, 'group.people', 'group', groupId);
      return ok({ added: done.effect.added, already_in: done.effect.alreadyIn, removed: done.effect.removed, not_in: done.effect.notIn });
    },
  },
  {
    method: 'GET', url: '/api/v1/fields', auth: 'key', scope: 'read', capability: 'read',
    handler: async (ctx) => ok({ data: (await listFields(ctx.tx, ctx.key.tenantId)).map((f) => ({ id: f.id, name: f.name, kind: f.kind, created_at: f.createdAt })), next_cursor: null }),
  },
  {
    method: 'GET', url: '/api/v1/mailings', auth: 'key', scope: 'read', capability: 'read',
    handler: async (ctx) => {
      const state = query(ctx, 'state') ?? 'sent';
      const tab = TABS.find((t) => STATE[t] === state);
      if (!tab) throw new V1Error('invalid_parameter', { property: 'state' });
      const page = await withCursor(() => listCampaigns(ctx.tx, ctx.key.tenantId, ctx.now, {
        tab, sort: 'newest', filters: { q: null, audience: null, folder: null, from: null, to: null }, cursor: query(ctx, 'cursor'), limit: limit(ctx) }));
      return ok({ data: page.rows.map(mailing), next_cursor: page.nextCursor });
    },
  },
  {
    method: 'GET', url: '/api/v1/mailings/:id', auth: 'key', scope: 'read', capability: 'read', resourceParam: 'id', resource: 'broadcast',
    handler: async (ctx) => {
      const m = await readMailing(ctx.tx, ctx.key.tenantId, id(ctx));
      if (!m) throw new V1Error('not_found');
      return ok(mailing(m));
    },
  },
  {
    /** A DRAFT, whatever the body says. It carries the `[פרסומת]` mark, the owner's footer and the unsubscribe words like any other, and waits for the owner. */
    method: 'POST', url: '/api/v1/mailings', auth: 'key', scope: 'drafts', capability: 'prepare', accepts: ['subject', 'text', 'audience'],
    handler: async (ctx) => {
      const { subject, text, audience } = ctx.body;
      if (typeof subject !== 'string' || subject.trim() === '') throw new V1Error('subject_required');
      if (typeof text !== 'string' || text.trim() === '') throw new V1Error('content_required');
      if (subject.length > SUBJECT_MAX || text.length > TEXT_MAX) throw new V1Error('content_too_long', { property: subject.length > SUBJECT_MAX ? 'subject' : 'text' });
      if (/[\r\n]/.test(subject)) throw new V1Error('invalid_parameter', { property: 'subject' });
      const a = audience ?? null;
      if (a !== null && (typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some((k) => k !== 'kind' && k !== 'group_id'))) throw new V1Error('invalid_parameter', { property: 'audience' });
      const to = a as { kind?: unknown; group_id?: unknown } | null;
      const tenant = (await findTenantById(ctx.tx, ctx.key.tenantId))!;
      const draft = await createDraft(ctx.tx, {
        tenant, subject, bodyText: text, createdBy: ctx.key.userId, platformMailDomain: ctx.deps.compose.platformMailDomain,
        // Checked against this account's groups inside `createDraft`; what does not fit is a refusal there.
        ...(to === null ? {} : { audience: { kind: to.kind, groupId: to.group_id ?? null } as AudienceInput }),
      });
      await note(ctx, 'mailing.draft', 'broadcast', draft.id);
      return ok(mailing((await readMailing(ctx.tx, ctx.key.tenantId, draft.id))!), 201);
    },
  },
];

export const v1RouteKeys = (): string[] => V1_ROUTES.map((r) => `${r.method} ${r.url}`);
