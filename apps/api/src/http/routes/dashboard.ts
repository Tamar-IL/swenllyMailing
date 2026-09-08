/**
 * apps/api/src/http/routes/dashboard.ts — every tenant-scoped endpoint the dashboard reads.
 *
 * One file rather than seven, because these handlers are uniformly thin: parse a couple of query
 * parameters, open `ctx.tenant()`, call one function in `domain/dashboard/**`, return it. The
 * logic that would justify splitting them lives in the domain modules. Splitting HTTP glue by
 * screen would put a two-line handler in its own file and make the manifest — the thing an
 * AC-D2 reviewer actually needs to read — impossible to see at once.
 *
 * **Every handler runs inside `ctx.tenant()`.** There is no exception and no escape hatch: the
 * `Ctx` type does not expose `db`, so a handler cannot open an unscoped transaction even by
 * mistake. That, plus the fact that `ctx.tenant()` takes no tenant argument, is the whole of
 * AC-D2's application-layer story — the rest is RLS underneath (architecture §5).
 *
 * The Hebrew lives in the client. Nothing below returns a sentence.
 */
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { badRequest, notFound } from '../kernel.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import {
  readActionStrip, readChecklist, readHeartbeat, readHomeCounters, readLastActivityAt,
} from '../../domain/dashboard/home.ts';
import { FEED_ACTIONS, findSentMessage, readFeed, readSubscriberTimeline, type FeedCategory } from '../../domain/dashboard/feed.ts';
import {
  findSubscriber, listSubscribers, markUnsubscribed, readConsentProof,
  SUBSCRIBER_STATUSES, type SubscriberStatus,
} from '../../domain/dashboard/subscribers.ts';
import { listBroadcasts, readBroadcastReport } from '../../domain/dashboard/broadcasts.ts';
import {
  listFiles, readFileDetail, readFileLedger, readFileLedgerSummary,
} from '../../domain/dashboard/files.ts';
import {
  approveRequest, listApprovals, listInbound, listQuarantine, readInboundFootnote, rejectRequest,
} from '../../domain/dashboard/inbound.ts';
import {
  confirmReplyToChange, patchSettings, readSettings, requestReplyToChange,
} from '../../domain/dashboard/settings.ts';
import { readArmedAt, readSelfTest, startSelfTest } from '../../domain/dashboard/selfTest.ts';
import { buildOutbound } from '../../domain/mail/send.ts';
import type { TemplateId } from '../../domain/mail/templates.ts';
import { TEMPLATE_IDS } from '../../domain/mail/templates.ts';
import { csrfTokenFor } from '../cookies.ts';

const one = (v: string | string[] | undefined): string | null =>
  (Array.isArray(v) ? v[0] : v) ?? null;

const intParam = (v: string | string[] | undefined, dflt: number): number => {
  const n = Number(one(v));
  return Number.isInteger(n) && n > 0 ? n : dflt;
};

/** A UUID that is not a UUID is a 404, not a 500 from Postgres's `invalid input syntax`. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidParam = (ctx: Ctx, name: string, what: string): string => {
  const v = ctx.params[name] ?? '';
  if (!UUID.test(v)) throw notFound(what);
  return v;
};

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const bool = (v: unknown): boolean => v === true;

export const DASHBOARD_ROUTES: readonly DashboardRoute[] = [
  // -------------------------------------------------------------------------------------------
  // identity + the global header (UX §1.1)
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/auth/me', auth: 'session',
    handler: async (ctx) => {
      const tenant = await ctx.tenant((tx) => findTenantById(tx, ctx.principal.tenantId));
      if (!tenant) throw notFound('tenant');
      const domain = ctx.deps.config.platformMailDomain;
      return {
        user: {
          id: ctx.principal.user.id,
          email: ctx.principal.user.email,
          displayName: ctx.principal.user.displayName,
        },
        tenant: {
          id: tenant.id, slug: tenant.slug, displayName: tenant.displayName,
          ownerEmail: tenant.ownerEmail, consentMode: tenant.consentMode,
        },
        // The header's subscribe address is the product's signup form (§1.1), so it ships with
        // identity rather than being fetched by the one screen that happens to need it.
        addresses: {
          subscribe: `cust-${tenant.slug}+subscribe@${domain}`,
          bare: `cust-${tenant.slug}@${domain}`,
        },
        csrfToken: csrfTokenFor(ctx.principal.sessionKey, ctx.deps.config.sessionSecret),
      };
    },
  },

  /** L7 — the heartbeat, polled by the header. Cheap on purpose: one indexed `max()`. */
  {
    method: 'GET', url: '/api/heartbeat', auth: 'session',
    handler: (ctx) => ctx.tenant((tx) => readHeartbeat(tx, ctx.now)),
  },

  // -------------------------------------------------------------------------------------------
  // Home (UX §2.1)
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/home', auth: 'session',
    handler: async (ctx) => ctx.tenant(async (tx) => {
      const tenant = await findTenantById(tx, ctx.principal.tenantId);
      if (!tenant) throw notFound('tenant');
      // Sequential, not Promise.all: `tx` is ONE pooled client, and `pg` serialises concurrent
      // queries on a single client with a deprecation warning (removed in pg 9). Parallelism
      // here would buy nothing anyway — a single connection executes one statement at a time.
      const counters = await readHomeCounters(tx, ctx.now);
      const heartbeat = await readHeartbeat(tx, ctx.now);
      const actionStrip = await readActionStrip(tx, ctx.now);
      const checklist = await readChecklist(tx, tenant.ownerEmail);
      const lastActivityAt = await readLastActivityAt(tx, FEED_ACTIONS);
      return { counters, heartbeat, actionStrip, checklist, lastActivityAt,
        consentMode: tenant.consentMode };
    }),
  },

  {
    method: 'GET', url: '/api/activity', auth: 'session',
    handler: (ctx) => {
      const category = one(ctx.query['category']) as FeedCategory | null;
      const cursor = one(ctx.query['cursor']);
      return ctx.tenant((tx) => readFeed(tx, {
        category: category && ['subscribe', 'broadcast', 'file', 'blocked'].includes(category)
          ? category : null,
        cursor,
        limit: intParam(ctx.query['limit'], 40),
      }));
    },
  },

  /**
   * L3 — the verbatim echo. The message is RE-RENDERED from its template id and the instant it
   * was sent, exactly as `send_mail` renders it, rather than read from a stored copy: the queue
   * and the audit log are deliberately not a second, unretained copy of a message body
   * (`domain/mail/send.ts`). What the owner sees is therefore what we sent, produced the same
   * way, and it cannot drift into a paraphrase.
   */
  {
    method: 'GET', url: '/api/activity/messages/:id', auth: 'session',
    resourceParam: 'id', resource: 'audit',
    handler: async (ctx) => ctx.tenant(async (tx) => {
      const id = ctx.params['id'] ?? '';
      if (!/^\d{1,19}$/.test(id)) throw notFound('message');
      const sent = await findSentMessage(tx, id);
      if (!sent) throw notFound('message');
      if (!(TEMPLATE_IDS as string[]).includes(sent.template)) {
        // A template we cannot render is not an error to hide: say the echo is unavailable and
        // keep the metadata, rather than 500-ing on a message another phase introduced.
        return { available: false, template: sent.template, to: sent.to, at: sent.at.toISOString() };
      }
      const tenant = await findTenantById(tx, ctx.principal.tenantId);
      if (!tenant) throw notFound('tenant');
      const message = buildOutbound(tenant, ctx.deps.config.platformMailDomain, {
        templateId: sent.template as TemplateId,
        to: sent.to ?? '', tenantId: tenant.id, replyTo: { kind: 'bare' },
        at: sent.at.toISOString(),
        params: { pendingTtlDays: ctx.deps.config.limits.pendingSubscriberTtlDays },
      }, ctx.deps.clock);
      return {
        available: true, template: sent.template, to: sent.to, at: sent.at.toISOString(),
        subject: message.subject, textBody: message.textBody,
        fromName: message.fromName, fromAddress: message.fromAddress, replyTo: message.replyTo,
      };
    }),
  },

  // -------------------------------------------------------------------------------------------
  // Subscribers (UX §2.2, §2.3)
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/subscribers', auth: 'session',
    handler: (ctx) => {
      const status = one(ctx.query['status']);
      if (status && !(SUBSCRIBER_STATUSES as readonly string[]).includes(status)) {
        throw badRequest(`status must be one of ${SUBSCRIBER_STATUSES.join(', ')}`);
      }
      return ctx.tenant((tx) => listSubscribers(tx, {
        status: (status as SubscriberStatus | null) ?? null,
        search: one(ctx.query['q']),
        cursor: one(ctx.query['cursor']),
        limit: intParam(ctx.query['limit'], 50),
      }));
    },
  },

  {
    method: 'GET', url: '/api/subscribers/:id', auth: 'session',
    resourceParam: 'id', resource: 'subscriber',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'subscriber');
      return ctx.tenant(async (tx) => {
        const subscriber = await findSubscriber(tx, id);
        if (!subscriber) throw notFound('subscriber');
        // One connection, one statement at a time — see the note in the `/api/home` handler.
        const proof = await readConsentProof(tx, id);
        const timeline = await readSubscriberTimeline(tx, id);
        return { subscriber, proof, timeline };
      });
    },
  },

  /**
   * AC-S3's evidence object on its own route, because the printable certificate is a distinct
   * artifact the owner may hand to a third party — it must be reachable, and printable, without
   * the timeline and the row actions around it.
   */
  {
    method: 'GET', url: '/api/subscribers/:id/consent-proof', auth: 'session',
    resourceParam: 'id', resource: 'subscriber',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'subscriber');
      return ctx.tenant(async (tx) => {
        const tenant = await findTenantById(tx, ctx.principal.tenantId);
        const proof = await readConsentProof(tx, id);
        if (!proof || !tenant) throw notFound('subscriber');
        return {
          proof,
          // Printed in the certificate header and footer (visual §7): the business the record
          // belongs to, and when this copy was produced.
          tenant: { displayName: tenant.displayName, slug: tenant.slug },
          producedAt: ctx.now.toISOString(),
        };
      });
    },
  },

  /** F1's third leg — the one-click "mark as removed" (UX §2.2, decision F1). */
  {
    method: 'POST', url: '/api/subscribers/:id/unsubscribe', auth: 'session',
    resourceParam: 'id', resource: 'subscriber',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'subscriber');
      const result = await ctx.tenant((tx) => markUnsubscribed(tx, ctx.deps.queue, {
        tenantId: ctx.principal.tenantId, subscriberId: id,
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email, at: ctx.now,
      }));
      if (result.kind === 'not_found') throw notFound('subscriber');
      return result;
    },
  },

  // -------------------------------------------------------------------------------------------
  // Broadcasts (UX §2.5) — read only; Phase 4 owns every write path
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/broadcasts', auth: 'session',
    handler: (ctx) => ctx.tenant((tx) => listBroadcasts(tx, {
      cursor: one(ctx.query['cursor']), limit: intParam(ctx.query['limit'], 50),
    })),
  },

  {
    method: 'GET', url: '/api/broadcasts/:id', auth: 'session',
    resourceParam: 'id', resource: 'broadcast',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'broadcast');
      const report = await ctx.tenant((tx) => readBroadcastReport(tx, id));
      if (!report) throw notFound('broadcast');
      return report;
    },
  },

  // -------------------------------------------------------------------------------------------
  // Files (UX §2.6, §2.7) — read only; Phases 5-7 own upload and delivery
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/files', auth: 'session',
    handler: (ctx) => ctx.tenant(async (tx) => ({
      files: await listFiles(tx, intParam(ctx.query['limit'], 100)),
    })),
  },

  {
    method: 'GET', url: '/api/files/:id', auth: 'session',
    resourceParam: 'id', resource: 'file',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'file');
      return ctx.tenant(async (tx) => {
        const file = await readFileDetail(
          tx, id, ctx.principal.tenantSlug, ctx.deps.config.platformMailDomain);
        if (!file) throw notFound('file');
        return { file, summary: await readFileLedgerSummary(tx, id) };
      });
    },
  },

  /** AC-F7 for one file: "who has received this file". */
  {
    method: 'GET', url: '/api/files/:id/recipients', auth: 'session',
    resourceParam: 'id', resource: 'file',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'file');
      return ctx.tenant(async (tx) => {
        const file = await readFileDetail(
          tx, id, ctx.principal.tenantSlug, ctx.deps.config.platformMailDomain);
        if (!file) throw notFound('file');
        const decision = one(ctx.query['decision']) as 'sent' | 'pending' | 'denied' | null;
        return {
          summary: await readFileLedgerSummary(tx, id),
          rows: await readFileLedger(tx, { fileId: id, decision }),
        };
      });
    },
  },

  /** The same ledger across every file — §2.7's global `יומן קבצים`. */
  {
    method: 'GET', url: '/api/file-log', auth: 'session',
    handler: (ctx) => ctx.tenant(async (tx) => ({
      summary: await readFileLedgerSummary(tx, null),
      rows: await readFileLedger(tx, {
        decision: one(ctx.query['decision']) as 'sent' | 'pending' | 'denied' | null,
        limit: intParam(ctx.query['limit'], 200),
      }),
    })),
  },

  // -------------------------------------------------------------------------------------------
  // Inbound log, quarantine, approval queue (UX §2.8)
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/inbound', auth: 'session',
    handler: (ctx) => ctx.tenant(async (tx) => {
      const limit = intParam(ctx.query['limit'], 100);
      const all = await listInbound(tx, limit);
      const quarantine = await listQuarantine(tx, limit);
      const approvals = await listApprovals(tx, limit);
      const footnote = await readInboundFootnote(tx, ctx.now);
      // All three tabs in one response: the nav badge needs the approval count on every screen,
      // and the tab counts have to agree with the rows behind them.
      return { all, quarantine, approvals, footnote };
    }),
  },

  {
    method: 'POST', url: '/api/inbound/approvals/:id/approve', auth: 'session',
    resourceParam: 'id', resource: 'file_request',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'request');
      const result = await ctx.tenant((tx) => approveRequest(tx, {
        tenantId: ctx.principal.tenantId, requestId: id, remember: bool(ctx.body['remember']),
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email, at: ctx.now,
      }, ctx.deps.deliverFileRequest));
      if (result.kind === 'not_found') throw notFound('request');
      return result;
    },
  },

  {
    method: 'POST', url: '/api/inbound/approvals/:id/reject', auth: 'session',
    resourceParam: 'id', resource: 'file_request',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'request');
      const result = await ctx.tenant((tx) => rejectRequest(tx, {
        tenantId: ctx.principal.tenantId, requestId: id,
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email, at: ctx.now,
      }));
      if (result.kind === 'not_found') throw notFound('request');
      return result;
    },
  },

  // -------------------------------------------------------------------------------------------
  // Settings (UX §2.9)
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/settings', auth: 'session',
    handler: async (ctx) => {
      const view = await ctx.tenant((tx) => readSettings(
        tx, ctx.principal.tenantId, ctx.deps.config.platformMailDomain, ctx.now));
      if (!view) throw notFound('tenant');
      return view;
    },
  },

  {
    method: 'PATCH', url: '/api/settings', auth: 'session',
    handler: async (ctx) => {
      const b = ctx.body;
      const result = await ctx.tenant((tx) => patchSettings(tx, {
        tenantId: ctx.principal.tenantId,
        patch: {
          ...(str(b['displayName']) !== undefined ? { displayName: str(b['displayName'])! } : {}),
          ...(str(b['senderIdentityLine']) !== undefined
            ? { senderIdentityLine: str(b['senderIdentityLine'])! } : {}),
          ...(typeof b['commercialLabel'] === 'boolean'
            ? { commercialLabel: b['commercialLabel'] } : {}),
          ...(str(b['unsubscribeIntro']) !== undefined
            ? { unsubscribeIntro: str(b['unsubscribeIntro'])! } : {}),
          ...('welcomeText' in b
            ? { welcomeText: str(b['welcomeText']) ?? null } : {}),
        },
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email,
      }, ctx.deps.config.platformMailDomain, ctx.now));
      if (!result.ok) throw badRequest('invalid settings', { errors: result.errors });
      return result.settings;
    },
  },

  /** §2.9A: the reply-to address moves only after a code mailed to it comes back. */
  {
    method: 'POST', url: '/api/settings/reply-to/request', auth: 'session',
    handler: async (ctx) => {
      const proposed = str(ctx.body['email']) ?? '';
      const result = await ctx.tenant(async (tx) => {
        const tenant = await findTenantById(tx, ctx.principal.tenantId);
        if (!tenant) throw notFound('tenant');
        return requestReplyToChange(tx, ctx.deps.queue, {
          tenantId: tenant.id, tenantName: tenant.displayName, currentEmail: tenant.ownerEmail,
          proposed, actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email,
          at: ctx.now,
        });
      });
      if (!result.ok) throw badRequest(result.reason);
      return { ok: true, proposed: result.proposed, expiresAt: result.expiresAt.toISOString() };
    },
  },

  {
    method: 'POST', url: '/api/settings/reply-to/confirm', auth: 'session',
    handler: async (ctx) => {
      const result = await ctx.tenant((tx) => confirmReplyToChange(tx, {
        tenantId: ctx.principal.tenantId, code: str(ctx.body['code']) ?? '',
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email, at: ctx.now,
      }));
      if (!result.ok) throw badRequest(result.reason);
      return result;
    },
  },

  // -------------------------------------------------------------------------------------------
  // The self-test (L2) — UX §2.1A, visual §4.13
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/self-test', auth: 'session',
    handler: (ctx) => ctx.tenant(async (tx) => {
      const tenant = await findTenantById(tx, ctx.principal.tenantId);
      if (!tenant) throw notFound('tenant');
      return readSelfTest(tx, {
        tenantId: tenant.id, tenantSlug: tenant.slug, ownerEmail: tenant.ownerEmail,
        platformMailDomain: ctx.deps.config.platformMailDomain,
        armedAt: await readArmedAt(tx, tenant.id), now: ctx.now,
      });
    }),
  },

  /**
   * Arming the self-test sends NOTHING. We cannot mail from the owner's own mailbox, and the
   * whole point is that they watch their own message arrive (§2.1A step 2). This records the
   * instant they said "I am watching now" so the narration shows this run, not last week's.
   */
  {
    method: 'POST', url: '/api/self-test', auth: 'session',
    handler: (ctx) => ctx.tenant(async (tx) => {
      const tenant = await findTenantById(tx, ctx.principal.tenantId);
      if (!tenant) throw notFound('tenant');
      const armedAt = await startSelfTest(tx, {
        tenantId: tenant.id, actorUserId: ctx.principal.user.id,
        actorEmail: ctx.principal.user.email, at: ctx.now,
      });
      return readSelfTest(tx, {
        tenantId: tenant.id, tenantSlug: tenant.slug, ownerEmail: tenant.ownerEmail,
        platformMailDomain: ctx.deps.config.platformMailDomain, armedAt, now: ctx.now,
      });
    }),
  },
];
