/**
 * apps/api/src/http/routes/dashboard.ts — every tenant-scoped endpoint the dashboard reads AND
 * (as of the integration step, decision C2) the two write paths that were still missing: file
 * upload and the broadcast composer's create/update/lint/schedule/cancel calls.
 *
 * Most handlers here are uniformly thin: parse a couple of query parameters, open `ctx.tenant()`,
 * call one function in `domain/dashboard/**` or `domain/broadcast/**`, return it. The logic that
 * would justify splitting them lives in the domain modules. Splitting HTTP glue by screen would
 * put a two-line handler in its own file and make the manifest — the thing an AC-D2 reviewer
 * actually needs to read — impossible to see at once.
 *
 * **Every handler reaches tenant data only through `ctx.tenant()`**, which takes no tenant
 * argument and closes over the id the SESSION resolved to — that, plus RLS underneath, is AC-D2's
 * whole application-layer story (architecture §5). The ONE exception, and it is deliberate rather
 * than a crack in that rule: `uploadFile()` (`domain/files/upload.ts`) manages its OWN several
 * transactions internally (bytes committed before the best-effort public-link step, exactly like
 * `domain/files/deliver.ts`'s `deliverFileRequest` hook already does), so the upload route calls
 * it with `ctx.deps.db` directly rather than threading one `ctx.tenant()` transaction through a
 * function that was never written to take one. Every transaction `uploadFile` opens is still a
 * `db.withTenant(tenantId, ...)` call keyed on `ctx.principal.tenantId` — the isolation property
 * is unchanged; only which line of code opens the transaction differs from the rest of this file.
 *
 * The Hebrew lives in the client. Nothing below returns a sentence.
 */
import { readUiLang } from '../../domain/auth/uiLang.ts';
import { estimateSend, sendingCapacity } from '../../domain/delivery/capacity.ts';
import { sendingDeps } from './sending.ts';
import type { Ctx, DashboardRoute } from '../kernel.ts';
import { HttpError, badRequest, notFound } from '../kernel.ts';
import { lookerOf, mayReach, worksOn, seesPeople } from '../editorAccess.ts';
import type { Tx } from '../../db/pool.ts';
import type { Config } from '../../config.ts';
import { raiseApprovalWait } from '../../domain/alerts/alerts.ts';
import { uploadEntitlement } from '../../domain/billing/entitlements.ts';
import { loadAccount } from '../../domain/billing/account.ts';
import { readBillingView } from '../../domain/billing/view.ts';
import { cancelAccount } from '../../domain/billing/renewal.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { parseTenantSettings } from '../../domain/tenant/settings.ts';
import {
  forRole, readActionStrip, readChecklist, readHeartbeat, readHomeCounters, readLastActivityAt,
} from '../../domain/dashboard/home.ts';
import { FEED_ACTIONS, findSentMessage, readFeed, readSubscriberTimeline, type FeedCategory } from '../../domain/dashboard/feed.ts';
import { listPeople, readFilter, SORTS, type Sort } from '../../domain/people/list.ts';
import { readProfile } from '../../domain/people/profile.ts';
import { withRefusals } from './ft2Shared.ts';
import {
  findSubscriber, markUnsubscribed, readConsentProof,
  SUBSCRIBER_STATUSES, type SubscriberStatus,
} from '../../domain/dashboard/subscribers.ts';
import { listBroadcasts, readBroadcastReport, withoutPeople, withoutWords } from '../../domain/dashboard/broadcasts.ts';
import {
  changeFile, FileChangeError, listFiles, readFileDetail, readFileLedger, readFileLedgerSummary, readFileUsage,
} from '../../domain/dashboard/files.ts';
import {
  approveRequest, listApprovals, listInbound, listQuarantine, readInboundFootnote, rejectRequest,
  summarizeQuarantineDiagnostics,
} from '../../domain/dashboard/inbound.ts';
import { bulkReleaseQuarantine, dismissQuarantine, releaseQuarantine } from '../../domain/inbound/release.ts';
import {
  confirmReplyToChange, patchSettings, SWITCHES, TEXT_FIELDS, readSettings, requestReplyToChange,
} from '../../domain/dashboard/settings.ts';
import { readArmedAt, readSelfTest, startSelfTest } from '../../domain/dashboard/selfTest.ts';
import { buildOutbound } from '../../domain/mail/send.ts';
import type { TemplateId } from '../../domain/mail/templates.ts';
import { TEMPLATE_IDS } from '../../domain/mail/templates.ts';
import { csrfTokenFor } from '../cookies.ts';
import { boundaryOf, parseMultipart } from '../../lib/multipart.ts';
import { preparePublicLink, UploadFileLimitExceededError, UploadQuotaExceededError, uploadFile } from '../../domain/files/upload.ts';
import { approveFiles } from '../../domain/files/approve.ts';
import { findFileById } from '../../db/repositories/files.ts';
import { attachmentHeader } from '../../lib/attachmentName.ts';
import { NotFoundError } from '../../lib/errors.ts';
import { laneSettingsFor } from '../../domain/files/deliver.ts';
import {
  BroadcastGateError, acknowledgeWarnings, cancelBroadcast, createDraft, findBroadcast,
  lockForSend, runLint, scheduleSend, unlockSend, updateDraft,
} from '../../domain/broadcast/compose.ts';
import { handoverOf, markReady, returnDraft, RETURN_NOTE_MAX } from '../../domain/broadcast/ready.ts';
import { DesignRefused } from '../../domain/design/service.ts';
import { UnfinishedRefused } from '../../domain/design/unfinished.ts';
import { groupsOf } from '../../domain/design/model.ts';
import { refreshSmartGroup } from '../../domain/groups/rules.ts';
import { restUntil } from '../../lib/restTimes.ts';
import { AudienceError, hasChoosableGroups, isResumablePause, type AudienceInput } from '../../domain/broadcast/audience.ts';
import { countHandedOver, countQueued } from '../../domain/broadcast/received.ts';
import { countExcluded, countSendable } from '../../domain/broadcast/materialize.ts';
import { requireDigest, contentChanged } from '../reviewGuard.ts';
import { isUuid, requireOwner, toHttp } from './ft2Shared.ts';
import {
  disconnect as disconnectDrive, handleCallback, readStatus as readDriveStatus, startConnect,
} from '../../domain/integrations/driveConnect.ts';
import { hasEverConnectedDrive } from '../../db/repositories/storageAccounts.ts';
import { createIpGate, type IpGate } from '../ipGate.ts';

/**
 * `updateDraft`/`scheduleSend`/`cancelBroadcast` throw a `BroadcastGateError` only for a state
 * problem the caller here has ALREADY ruled out with an explicit `findBroadcast` 404 check first
 * — "a scheduled broadcast cannot be edited", say. So by the time one of these throws, the row
 * exists and the conflict is real: a 409, not a 404 and not a 500. A LINT REFUSAL is not this:
 * `scheduleSend` returns `{ ok: false, ... }` rather than throwing (compose.ts's own docstring,
 * "a refusal is a return value, not a throw"), so it reaches the client as a plain 200 carrying
 * the refusal — exactly like the approval-queue and unsubscribe routes already return
 * `{ kind: 'not_found' }`-shaped results rather than an HTTP error for an ordinary outcome.
 */
const broadcastConflict = (err: unknown): never => {
  const mapped = err instanceof AudienceError || err instanceof DesignRefused || err instanceof UnfinishedRefused ? toHttp(err) : null;
  if (mapped) throw mapped;
  if (err instanceof BroadcastGateError) {
    // Deleted between the lookup and the row lock.
    if (err.message === 'broadcast not found') throw notFound('broadcast');
    // A locked draft has its own code so the composer can say what to do (release the lock) rather than "conflict".
    const code = { send_locked: 'broadcast_locked', draft_is_designed: 'draft_is_designed', draft_changed: 'draft_changed', automation_step: 'automation_step' }[String(err.detail['reason'])];
    throw new HttpError(409, code ?? 'broadcast_conflict', err.message, err.detail);
  }
  throw err;
};

/**
 * AppSec L-3. `uploadFile` throws BEFORE writing a single byte (see its file header), so mapping
 * the error here loses nothing — there is no partial write to explain away. `413` (Payload Too
 * Large — the byte quota) and `409` (Conflict — the file-count ceiling, a state fact about the
 * tenant rather than about this one request's size) match the two ways an upload can be refused
 * for a reason that is not this request's own fault.
 */
const uploadQuotaConflict = (err: unknown): never => {
  if (err instanceof UploadQuotaExceededError) throw new HttpError(413, err.code, err.message, err.detail);
  if (err instanceof UploadFileLimitExceededError) throw new HttpError(409, err.code, err.message, err.detail);
  throw err;
};

/**
 * Billing (§5.2, AC-Q7): the storage limit is the PLAN's, capped by the platform-wide
 * `UPLOAD_QUOTA_BYTES_PER_TENANT` ceiling (which stays the AppSec L-3 backstop). With billing off
 * it is exactly the pre-billing config value. A tenant whose billing state forbids new uploads
 * (SUSPENDED, TRIAL_EXPIRED, CANCELED) gets a 402 naming that state — existing files keep working.
 */
async function uploadLimits(
  tx: Tx, tenantId: string, config: Config,
): Promise<{ bytesQuota: number; maxFiles: number }> {
  const base = { bytesQuota: config.limits.uploadQuotaBytesPerTenant, maxFiles: config.limits.uploadMaxFilesPerTenant };
  if (!config.billing.enabled) return base;
  const entitlement = await uploadEntitlement(tx, tenantId);
  if (!entitlement.ok) {
    throw new HttpError(402, 'billing_inactive', 'new uploads are paused until the account is paid', {
      state: entitlement.state,
    });
  }
  return { ...base, bytesQuota: Math.min(base.bytesQuota, entitlement.storageBytes) };
}

const pick = <K extends string>(b: Record<string, unknown>, keys: readonly K[], type: 'string' | 'boolean'): Partial<Record<K, never>> =>
  Object.fromEntries(keys.filter((k) => typeof b[k] === type).map((k) => [k, b[k]])) as Partial<Record<K, never>>;

const one = (v: string | string[] | undefined): string | null =>
  (Array.isArray(v) ? v[0] : v) ?? null;

const intParam = (v: string | string[] | undefined, dflt: number): number => {
  const n = Number(one(v));
  return Number.isInteger(n) && n > 0 ? n : dflt;
};

/** 409 for an address the business's own mail may not go to; 400, with the reason, for the rest. */
const replyToRefused = (reason: string): HttpError =>
  reason === 'address_not_an_owner' ? new HttpError(409, 'address_not_an_owner', 'this address belongs to somebody of the team who is not an owner') : badRequest(reason);

/** A UUID that is not a UUID is a 404, not a 500 from Postgres's `invalid input syntax`. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidParam = (ctx: Ctx, name: string, what: string): string => {
  const v = ctx.params[name] ?? '';
  if (!UUID.test(v)) throw notFound(what);
  return v.toLowerCase();   // one id, one spelling: ids are also compared as text (a design's pictures)
};

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * FT-2 M6: the audience is an explicit `{audienceKind, audienceGroupId}` pair (`all` | `group` | null).
 * Absent keys leave it unchanged; `audienceKind: null` clears the choice. A bare `audienceGroupId` with
 * no kind is refused by `resolveAudience` (it never means "everyone", and never means a group by itself).
 */
const audienceFrom = (body: Record<string, unknown>): { audience?: AudienceInput } => {
  if (!('audienceKind' in body) && !('audienceGroupId' in body)) return {};
  return { audience: { kind: (body['audienceKind'] ?? null) as AudienceInput['kind'], groupId: (body['audienceGroupId'] ?? null) as string | null } };
};
const bool = (v: unknown): boolean => v === true;

/**
 * L5 (`docs/review/33-red-team-drive.md`): a per-tenant connect-attempt gate, same shape as
 * `http/routes/auth.ts`'s per-IP login/reset gates — `http/ipGate.ts`'s counter is generic over
 * its key, so this reuses it verbatim with `tenantId` in place of an IP address. Scoped to the
 * `config` object (one per `createApp`, per that file's own comment) rather than module-level, so
 * one test app's connect storm cannot throttle another's in the same process.
 */
const DRIVE_CONNECT_GATE_WINDOW_MS = 60 * 60_000;
const DRIVE_CONNECT_ATTEMPTS_PER_TENANT = 10;
const driveConnectGatesByConfig = new WeakMap<object, IpGate>();
function driveConnectGateFor(ctx: Ctx): IpGate {
  const key = ctx.deps.config as unknown as object;
  let gate = driveConnectGatesByConfig.get(key);
  if (!gate) {
    gate = createIpGate({ limit: DRIVE_CONNECT_ATTEMPTS_PER_TENANT, windowMs: DRIVE_CONNECT_GATE_WINDOW_MS });
    driveConnectGatesByConfig.set(key, gate);
  }
  return gate;
}

export const DASHBOARD_ROUTES: readonly DashboardRoute[] = [
  // -------------------------------------------------------------------------------------------
  // identity + the global header (UX §1.1)
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/auth/me', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const tenant = await ctx.tenant((tx) => findTenantById(tx, ctx.principal.tenantId));
      if (!tenant) throw notFound('tenant');
      const domain = ctx.deps.config.platformMailDomain;
      return {
        user: {
          id: ctx.principal.user.id,
          email: ctx.principal.user.email,
          displayName: ctx.principal.user.displayName,
          role: ctx.principal.role, areas: ctx.principal.areas,
          uiLang: await readUiLang(ctx.deps.db, ctx.principal.user.id),
        },
        tenant: {
          id: tenant.id, slug: tenant.slug, displayName: tenant.displayName,
          // The owner's own address, for whoever writes a mailing that answers go to.
          ownerEmail: mayReach(ctx.principal, 'GET', '/api/settings') ? tenant.ownerEmail : '', consentMode: tenant.consentMode,
          assistantEnabled: Boolean(ctx.deps.assistant?.enabled) && ctx.principal.role === 'owner',
          timezone: parseTenantSettings(tenant.settings).timezone,
        },
        // The header's subscribe address is the product's signup form (§1.1), so it ships with
        // identity rather than being fetched by the one screen that happens to need it.
        addresses: {
          subscribe: `cust-${tenant.slug}+subscribe@${domain}`,
          bare: `cust-${tenant.slug}@${domain}`,
        },
        csrfToken: csrfTokenFor(ctx.principal.sessionKey, ctx.deps.config.sessionSecret, ctx.principal.tenantId),
      };
    },
  },

  /** L7 — the heartbeat, polled by the header. Cheap on purpose: one indexed `max()`. */
  {
    method: 'GET', url: '/api/heartbeat', auth: 'session', capability: 'read',
    handler: (ctx) => ctx.tenant((tx) => readHeartbeat(tx, ctx.now)),
  },

  // -------------------------------------------------------------------------------------------
  // Home (UX §2.1)
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/home', auth: 'session', capability: 'read',
    handler: async (ctx) => ctx.tenant(async (tx) => {
      const tenant = await findTenantById(tx, ctx.principal.tenantId);
      if (!tenant) throw notFound('tenant');
      // Sequential, not Promise.all: `tx` is ONE pooled client, and `pg` serialises concurrent
      // queries on a single client with a deprecation warning (removed in pg 9). Parallelism
      // here would buy nothing anyway — a single connection executes one statement at a time.
      const counters = await readHomeCounters(tx, ctx.principal.tenantId, ctx.now);
      const heartbeat = await readHeartbeat(tx, ctx.now);
      const actionStrip = forRole(await readActionStrip(tx, ctx.now), lookerOf(ctx.principal));
      const checklist = await readChecklist(tx, tenant.ownerEmail);
      const lastActivityAt = await readLastActivityAt(tx, FEED_ACTIONS);
      return { counters, heartbeat, actionStrip, checklist, lastActivityAt,
        consentMode: tenant.consentMode };
    }),
  },

  {
    method: 'GET', url: '/api/activity', auth: 'session', capability: 'read',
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
    method: 'GET', url: '/api/activity/messages/:id', auth: 'session', capability: 'read',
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
      // QA-02 (`docs/review/24-qa.md` §2): this used to hardcode `replyTo: { kind: 'bare' }`,
      // which is wrong for every template except the one that happens to be bare — a direct
      // misstatement of what the system actually did, on the one screen built to prove it truthfully.
      // A row from before this fix carries no recorded slot at all; rather than guess `bare` again
      // for it, the echo says so honestly instead of reconstructing a value it cannot back.
      if (!sent.replyTo) {
        return {
          available: false, template: sent.template, to: sent.to, at: sent.at.toISOString(),
          reason: 'reply_to_not_recorded',
        };
      }
      const tenant = await findTenantById(tx, ctx.principal.tenantId);
      if (!tenant) throw notFound('tenant');
      const message = buildOutbound(tenant, ctx.deps.config.platformMailDomain, {
        templateId: sent.template as TemplateId,
        to: sent.to ?? '', tenantId: tenant.id, replyTo: sent.replyTo,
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
    method: 'GET', url: '/api/subscribers', auth: 'session', capability: 'read',
    handler: (ctx) => {
      const status = one(ctx.query['status']);
      if (status && !(SUBSCRIBER_STATUSES as readonly string[]).includes(status)) {
        throw badRequest(`status must be one of ${SUBSCRIBER_STATUSES.join(', ')}`);
      }
      const sort = one(ctx.query['sort']) ?? 'newest';
      if (!(SORTS as readonly string[]).includes(sort)) throw badRequest(`sort must be one of ${SORTS.join(', ')}`);
      // `conditions`: the smart-group conditions, as JSON. One language for "who", in the list and in a group.
      let conditions: unknown = null;
      const raw = one(ctx.query['conditions']);
      if (raw) { try { conditions = JSON.parse(raw); } catch { throw badRequest('conditions must be JSON'); } }
      return withRefusals(ctx, async (tx) => listPeople(tx, ctx.principal.tenantId,
        await readFilter(tx, ctx.principal.tenantId, { status: status || null, q: one(ctx.query['q']), conditions }),
        { sort: sort as Sort, cursor: one(ctx.query['cursor']), limit: intParam(ctx.query['limit'], 50), at: ctx.now }));
    },
  },

  {
    method: 'GET', url: '/api/subscribers/:id', auth: 'session', capability: 'read',
    resourceParam: 'id', resource: 'subscriber',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'subscriber');
      return ctx.tenant(async (tx) => {
        const subscriber = await findSubscriber(tx, id);
        if (!subscriber) throw notFound('subscriber');
        // One connection, one statement at a time — see the note in the `/api/home` handler.
        const proof = await readConsentProof(tx, id);
        const timeline = await readSubscriberTimeline(tx, id);
        const profile = (await readProfile(tx, ctx.principal.tenantId, id, ctx.principal.role === 'owner'))!;
        return { subscriber, proof, timeline, profile };
      });
    },
  },

  /**
   * AC-S3's evidence object on its own route, because the printable certificate is a distinct
   * artifact the owner may hand to a third party — it must be reachable, and printable, without
   * the timeline and the row actions around it.
   */
  {
    method: 'GET', url: '/api/subscribers/:id/consent-proof', auth: 'session', capability: 'read',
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
    method: 'POST', url: '/api/subscribers/:id/unsubscribe', auth: 'session', capability: 'owner_commit',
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
  // Broadcasts (UX §2.4, §2.5). C2 (integration step): create/update/lint/schedule/cancel are the
  // write path the composer needs — every one of them wires to the real Phase-4 domain functions
  // in `domain/broadcast/compose.ts` (`createDraft`, `updateDraft`, `runLint`,
  // `acknowledgeWarnings`, `scheduleSend`, `cancelBroadcast`); nothing below re-implements the
  // send gate, the lint, or the 60-second cancel window.
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/broadcasts', auth: 'session', capability: 'read',
    handler: (ctx) => ctx.tenant((tx) => listBroadcasts(tx, {
      cursor: one(ctx.query['cursor']), limit: intParam(ctx.query['limit'], 50),
    })),
  },

  {
    method: 'GET', url: '/api/broadcasts/:id', auth: 'session', capability: 'read',
    resourceParam: 'id', resource: 'broadcast',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'broadcast');
      const report = await ctx.tenant((tx) => readBroadcastReport(tx, id));
      // A draft is not a report. An automation's message stays a `draft` row while it is sent, so what counts is whether it reached anybody.
      if (!report || (report.status === 'draft' && report.alreadyReceived === 0 && !worksOn(ctx.principal, report.automationId))) throw notFound('broadcast');
      // Its words may have been changed since, and nobody approved those: they are for whoever works on it.
      const shown = report.status === 'draft' && !worksOn(ctx.principal, report.automationId) ? withoutWords(report) : report;
      return seesPeople(ctx.principal) ? shown : withoutPeople(shown);
    },
  },

  /** UX §2.4: a new draft. No id in the URL — there is nothing yet to isolate a tenant against. */
  {
    method: 'POST', url: '/api/broadcasts', auth: 'session', capability: 'owner_commit',
    review: { none: 'creates a new draft the owner is typing; nothing is sent' },
    handler: (ctx) => { return ctx.tenant(async (tx) => {
      const tenant = await findTenantById(tx, ctx.principal.tenantId);
      if (!tenant) throw notFound('tenant');
      const bodyText = str(ctx.body['bodyText']) ?? '';
      const design = ctx.body['design'] ?? null;
      const unfinished = ctx.body['unfinished'] ?? null;
      const clientKey = ctx.body['clientKey'] ?? null;
      if (clientKey !== null && !isUuid(clientKey)) throw badRequest('clientKey must be an id');
      if (bodyText.trim() === '' && design === null && unfinished === null) throw badRequest('bodyText is required');
      try {
        return await createDraft(tx, {
          tenant, subject: str(ctx.body['subject']) ?? '', bodyText,
          bodyHtml: str(ctx.body['bodyHtml']) ?? null,
          isSelfTest: bool(ctx.body['isSelfTest']), createdBy: ctx.principal.user.id, clientKey,
          design, unfinished, subjectB: str(ctx.body['subjectB']) ?? null, platformMailDomain: ctx.deps.compose.platformMailDomain,
          ...audienceFrom(ctx.body),
        });
      } catch (err) { return broadcastConflict(err); }
    }); },
  },

  /** UX §2.4: editing is a DRAFT-only operation; `updateDraft` itself enforces that. */
  {
    method: 'PATCH', url: '/api/broadcasts/:id', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'broadcast',
    review: { none: 'the owner edits their own draft; the database bumps the version and drops lint, acknowledgement and lock' },
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'broadcast');
      return ctx.tenant(async (tx) => {
        const tenant = await findTenantById(tx, ctx.principal.tenantId);
        if (!tenant) throw notFound('tenant');
        if (!(await findBroadcast(tx, tenant.id, id))) throw notFound('broadcast');
        try {
          return await updateDraft(tx, {
            tenant, broadcastId: id,
            ...('subject' in ctx.body ? { subject: str(ctx.body['subject']) ?? '' } : {}),
            ...('bodyText' in ctx.body ? { bodyText: str(ctx.body['bodyText']) ?? '' } : {}),
            ...('bodyHtml' in ctx.body ? { bodyHtml: str(ctx.body['bodyHtml']) ?? null } : {}),
            ...('design' in ctx.body ? { design: ctx.body['design'] ?? null } : {}),
            ...('unfinished' in ctx.body ? { unfinished: ctx.body['unfinished'] ?? null } : {}),
            ...(typeof ctx.body['baseVersion'] === 'number' ? { baseVersion: ctx.body['baseVersion'] } : {}),
            ...('subjectB' in ctx.body ? { subjectB: str(ctx.body['subjectB']) ?? null } : {}),
            platformMailDomain: ctx.deps.compose.platformMailDomain,
            draftOnly: ctx.principal.role !== 'owner',
            ...audienceFrom(ctx.body),
          });
        } catch (err) {
          if (err instanceof BroadcastGateError && err.detail['reason'] === 'owner_only') throw new HttpError(403, 'owner_only', 'only the account owner can do this');
          return broadcastConflict(err);
        }
      });
    },
  },

  /**
   * UX §2.4 pane C, run on demand (the composer's instant-feedback rail, backed by the SAME
   * server-authoritative pass `scheduleSend` re-runs at the real send gate). Persists the outcome
   * on the row, same as the client-side lint's server counterpart always has.
   */
  {
    method: 'POST', url: '/api/broadcasts/:id/lint', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'broadcast',
    review: { none: 'runs and stores the filter lint; commits no content and sends nothing' },
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'broadcast');
      return ctx.tenant(async (tx) => {
        const tenant = await findTenantById(tx, ctx.principal.tenantId);
        if (!tenant) throw notFound('tenant');
        const broadcast = await findBroadcast(tx, tenant.id, id);
        if (!broadcast) throw notFound('broadcast');
        return runLint(tx, tenant, broadcast, ctx.deps.compose, ctx.now);
      });
    },
  },

  /** UX §2.4: the lint-rail acknowledgement checkbox, of a SPECIFIC finding set (compose.ts). */
  {
    method: 'POST', url: '/api/broadcasts/:id/acknowledge-warnings', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'broadcast',
    review: 'digest', ownIdProbe: { body: { contentDigest: 'f'.repeat(64) }, expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = uuidParam(ctx, 'id', 'broadcast');
      // Existence first (a 404 for another tenant's id whatever the body), then the digest.
      if (!(await ctx.tenant((tx) => findBroadcast(tx, ctx.principal.tenantId, id)))) throw notFound('broadcast');
      const contentDigest = requireDigest(ctx.body);
      const outcome = await ctx.tenant((tx) => acknowledgeWarnings(tx, ctx.principal.tenantId, id, contentDigest, ctx.now, ctx.principal.user.id));
      if (outcome === 'content_changed') throw contentChanged();
      if (outcome === 'not_draft') throw new HttpError(409, 'broadcast_conflict', 'only a draft can be acknowledged');
      if (outcome === 'not_found') throw notFound('broadcast');
      return { ok: true };
    },
  },

  /**
   * UX §2.4's `שליחה` — the send gate. `at` defaults to now, so the ordinary composer call reads
   * `{}` and gets the standard 60-second cancel window; the self-test path (not built at this
   * route yet) is the only caller that would ever pass `immediate`.
   *
   * A LINT/LABELLING REFUSAL comes back as a normal 200 (`{ ok: false, reason, lint }`) — see the
   * note by `broadcastConflict` above — so the composer can render the rail from it directly. Only
   * a genuine STATE conflict (already scheduled, broadcast gone) is an HTTP error.
   */
  {
    method: 'POST', url: '/api/broadcasts/:id/schedule', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'broadcast',
    review: 'digest', ownIdProbe: { body: { contentDigest: 'f'.repeat(64) }, expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = uuidParam(ctx, 'id', 'broadcast');
      // B4: the owner commits exactly what the send modal rendered. The digest is REQUIRED (a missing
      // one is 400), and the domain recomputes it under the row lock (a stale one is 409, nothing sent).
      const exists = await ctx.tenant((tx) => findBroadcast(tx, ctx.principal.tenantId, id));
      if (!exists) throw notFound('broadcast');
      const contentDigest = requireDigest(ctx.body);
      const atRaw = str(ctx.body['at']);
      const at = atRaw ? new Date(atRaw) : ctx.now;
      if (Number.isNaN(at.getTime())) throw badRequest('at must be a valid date');
      if (at.getTime() < ctx.now.getTime() - 5 * 60_000) throw badRequest('at is in the past');
      if (at.getTime() > ctx.now.getTime() + 366 * 86_400_000) throw badRequest('at is more than a year away');

      const outcome = await ctx.tenant(async (tx) => {
        const tenant = await findTenantById(tx, ctx.principal.tenantId);
        if (!tenant) throw notFound('tenant');
        try {
          const out = await scheduleSend(tx, ctx.deps.queue, {
            tenant, broadcastId: id, contentDigest, at, config: ctx.deps.compose,
            actorUserId: ctx.principal.user.id, immediate: bool(ctx.body['immediate']),
          });
          if (!out.ok && out.reason === 'trial_review_pending') await raiseApprovalWait(tx, ctx.deps.queue, tenant.id, 'broadcast', ctx.now, ctx.deps.config.alerts.windowSeconds);
          return out;
        } catch (err) {
          return broadcastConflict(err);
        }
      });
      // After the commit, so the `broadcast.send_refused` audit row survives the refusal.
      if (!outcome.ok && outcome.reason === 'content_changed') throw contentChanged();
      return outcome;
    },
  },

  /**
   * What the send modal renders, in ONE read: the content, the audience (who really receives and who
   * does not), and the digest the screen must echo on `send-lock`, `acknowledge-warnings` and
   * `schedule`. The screen must render from THIS payload, never from local editor state.
   */
  {
    method: 'GET', url: '/api/broadcasts/:id/review', auth: 'session', capability: 'read',
    resourceParam: 'id', resource: 'broadcast',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'broadcast');
      const review = await ctx.tenant(async (tx) => {
        let b = await findBroadcast(tx, ctx.principal.tenantId, id);
        if (!b) throw notFound('broadcast');
        // Smart groups are brought up to date HERE, before the digest is read: the owner reviews today's list, and the
        // digest then binds exactly that list.
        const smart = [...(b.audienceGroupId ? [b.audienceGroupId] : []), ...(b.design ? groupsOf(b.design) : [])];
        if (b.status === 'draft' && b.sendLockedAt === null && smart.length > 0) {
          for (const g of [...new Set(smart)].sort()) await refreshSmartGroup(tx, b.tenantId, g, ctx.now);
          b = (await findBroadcast(tx, b.tenantId, id))!;
        }
        const group = b.audienceGroupId
          ? (await tx.query<{ name: string; archived_at: Date | null }>(
              `SELECT name::text AS name, archived_at FROM groups WHERE tenant_id = $1 AND id = $2`, [b.tenantId, b.audienceGroupId])).rows[0] ?? null
          : null;
        const groupId = b.audienceKind === 'group' && !b.isSelfTest ? b.audienceGroupId : null;
        return {
          id: b.id, status: b.status, pausedReason: b.pausedReason, resumable: b.status === 'paused' && isResumablePause(b.pausedReason),
          alreadyReceived: await countHandedOver(tx, b.tenantId, b.id), remaining: await countQueued(tx, b.tenantId, b.id), contentVersion: b.contentVersion, contentDigest: b.contentDigest,
          subject: b.subject, bodyText: b.bodyText, bodyHtml: b.bodyHtml, design: b.design, unfinished: b.unfinished, subjectB: b.subjectB,
          internalName: b.internalName,
          automationId: b.automationId, scheduledAt: b.scheduledAt?.toISOString() ?? null,
          restUntil: ctx.deps.config.broadcast.restPause ? restUntil(ctx.now)?.toISOString() ?? null : null,
          sendLockedAt: b.sendLockedAt?.toISOString() ?? null, ...(await handoverOf(tx, b.tenantId, b.id)), fromTemplateId: b.fromTemplateId, aiAssisted: b.aiAssisted,
          audience: {
            kind: b.audienceKind, groupId: b.audienceGroupId, groupName: group?.name ?? null,
            groupArchived: group?.archived_at != null,
            groupGone: b.audienceGroupGone,
            // Doc 21 8.5: once a choosable group exists the audience must be picked explicitly.
            choiceRequired: !b.isSelfTest && await hasChoosableGroups(tx, b.tenantId),
            sendable: await countSendable(tx, b.tenantId, ctx.now, groupId),
            excluded: await countExcluded(tx, b.tenantId, ctx.now, groupId),
          },
        };
      });
      // How long this send will take at today's limit, said BEFORE the owner commits. A test send is one message.
      const capacity = await sendingCapacity(sendingDeps(ctx), ctx.principal.tenantId, ctx.now, id);
      const people = review.status === 'draft' ? review.audience.sendable : review.remaining;
      const estimate = estimateSend(capacity, people, ctx.now);
      return { ...review, pace: { ...estimate, people, finishAt: estimate.finishAt?.toISOString() ?? null, dailyLimit: capacity.dailyLimit } };
    },
  },

  /** Opening the send modal: locks the draft version the modal rendered (decision B4). */
  {
    method: 'POST', url: '/api/broadcasts/:id/send-lock', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'broadcast',
    review: 'digest', ownIdProbe: { body: { contentDigest: 'f'.repeat(64) }, expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = uuidParam(ctx, 'id', 'broadcast');
      if (!(await ctx.tenant((tx) => findBroadcast(tx, ctx.principal.tenantId, id)))) throw notFound('broadcast');
      const contentDigest = requireDigest(ctx.body);
      const outcome = await ctx.tenant((tx) => lockForSend(tx, ctx.principal.tenantId, id, contentDigest, ctx.now, ctx.principal.user.id));
      if (outcome === 'content_changed') throw contentChanged();
      if (outcome === 'not_draft') throw new HttpError(409, 'broadcast_conflict', 'only a draft can be locked');
      if (outcome === 'not_found') throw notFound('broadcast');
      return { ok: true, sendLockedAt: ctx.now.toISOString() };
    },
  },

  /** "Ready for your approval" (`domain/broadcast/ready.ts`). A request to look: nothing about sending reads it. */
  {
    method: 'POST', url: '/api/broadcasts/:id/ready', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'broadcast',
    review: { none: 'asks an owner to look at a draft; approves and sends nothing' },
    ownIdProbe: { body: { contentVersion: 999_999 }, expectStatus: 409 },
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'broadcast');
      const version = ctx.body['contentVersion'];
      const outcome = await ctx.tenant(async (tx) => {
        const tenant = await findTenantById(tx, ctx.principal.tenantId);
        if (!tenant || !(await findBroadcast(tx, tenant.id, id))) return 'not_found';
        if (typeof version !== 'number' || !Number.isInteger(version)) throw badRequest('contentVersion must be the version on the screen');
        return markReady(tx, ctx.deps.queue, { tenant, broadcastId: id, contentVersion: version, userId: ctx.principal.user.id, at: ctx.now });
      });
      if (outcome === 'not_found') throw notFound('broadcast');
      if (outcome === 'content_changed') throw contentChanged();
      if (outcome === 'draft_unfinished') throw new HttpError(409, 'draft_unfinished', 'draft_unfinished');
      if (outcome === 'not_draft') throw new HttpError(409, 'broadcast_conflict', 'only a draft can be ready');
      return ctx.tenant((tx) => handoverOf(tx, ctx.principal.tenantId, id));
    },
  },

  {
    method: 'POST', url: '/api/broadcasts/:id/return', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'broadcast',
    review: { none: 'gives a draft back to whoever prepared it; commits no content' },
    ownIdProbe: { expectStatus: 409 },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = uuidParam(ctx, 'id', 'broadcast');
      const raw = ctx.body['note'] ?? '';
      const note = typeof raw === 'string' ? raw.normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === '\n' ? c : '')).trim() : null;
      const outcome = await ctx.tenant(async (tx) => {
        const tenant = await findTenantById(tx, ctx.principal.tenantId);
        if (!tenant || !(await findBroadcast(tx, tenant.id, id))) return 'not_found';
        if (note === null || note.length > RETURN_NOTE_MAX) throw badRequest(`note must be text of at most ${RETURN_NOTE_MAX} characters`);
        return returnDraft(tx, ctx.deps.queue, { tenant, broadcastId: id, note, userId: ctx.principal.user.id, at: ctx.now });
      });
      if (outcome === 'not_found') throw notFound('broadcast');
      if (outcome === 'not_ready') throw new HttpError(409, 'not_ready', 'not_ready');
      return ctx.tenant((tx) => handoverOf(tx, ctx.principal.tenantId, id));
    },
  },

  /** Closing the modal. Idempotent. */
  {
    method: 'DELETE', url: '/api/broadcasts/:id/send-lock', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'broadcast',
    review: { none: 'releases a lock; commits no content' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = uuidParam(ctx, 'id', 'broadcast');
      const outcome = await ctx.tenant((tx) => unlockSend(tx, ctx.principal.tenantId, id, ctx.now, ctx.principal.user.id));
      if (outcome === 'not_found') throw notFound('broadcast');
      return { ok: true };
    },
  },

  /** UX §2.4's 60-second `[ביטול שליחה]`, and §2.5's "stop the rest" on a multi-day paced send. */
  {
    method: 'POST', url: '/api/broadcasts/:id/cancel', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'broadcast',
    review: { none: 'stops mail; nothing was reviewed' },
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'broadcast');
      return ctx.tenant(async (tx) => {
        if (!(await findBroadcast(tx, ctx.principal.tenantId, id))) throw notFound('broadcast');
        try { return await cancelBroadcast(tx, ctx.principal.tenantId, id, ctx.now, ctx.principal.user.id); }
        catch (err) { return broadcastConflict(err); }
      });
    },
  },

  // -------------------------------------------------------------------------------------------
  // Files (UX §2.6, §2.7). C2 (integration step): upload is the write path this section was
  // missing — everything else here was already read-only in Phases 5-7.
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/files', auth: 'session', capability: 'read',
    handler: (ctx) => ctx.tenant(async (tx) => ({
      ...await listFiles(tx, {
        limit: intParam(ctx.query['limit'], 100), offset: intParam(ctx.query['offset'], 0),
        q: one(ctx.query['q']) ?? '', hidden: one(ctx.query['hidden']) === '1',
      }),
      // AppSec L-3: additive — so the Files screen can show usage against the quota the upload
      // route enforces, rather than an owner discovering the ceiling only by hitting a 413.
      usage: await readFileUsage(tx, ctx.principal.tenantId, await (async () => {
        // The limit shown is the one the upload route enforces — the plan's, under billing.
        const account = ctx.deps.config.billing.enabled ? await loadAccount(tx, ctx.principal.tenantId) : null;
        return {
          bytesQuota: Math.min(ctx.deps.config.limits.uploadQuotaBytesPerTenant,
            account?.plan.storageBytes ?? Number.POSITIVE_INFINITY),
          fileCountLimit: ctx.deps.config.limits.uploadMaxFilesPerTenant,
        };
      })()),
      // Drive connection tier / UX §4.1: gates the drive-source badge — a tenant that has never
      // connected sees no new UI anywhere in Files.
      driveEverConnected: await hasEverConnectedDrive(tx, ctx.principal.tenantId),
    })),
  },

  /**
   * UX §2.6's upload flow, steps 1-3 of the "three-step progress narration" folded into one call
   * (the client renders all three as complete once this resolves, or shows step 2 as
   * `not_built`→`failed` from `steps.publicLink` — the SAME partial-success shape
   * `GET /api/files/:id` already returns via `readFileDetail`, so the response here IS the block
   * "exactly as the files screen expects": `file.paths.publicLink` / `file.paths.requestAddress`
   * are the two buttons, `file.readiness` is the honest partial-success state).
   *
   * `multipart/form-data`, so this is the one dashboard route that does NOT go through the JSON
   * body parser (`bodyMode: 'raw'`) — `server.ts` already captures every content type as a raw
   * `Buffer`, exactly the way the inbound webhook needs it, and this route reads that Buffer
   * itself with the SAME hand-rolled parser the webhook uses (`lib/multipart.ts`).
   */
  {
    method: 'POST', url: '/api/files', auth: 'session', capability: 'owner_commit', bodyMode: 'raw',
    handler: async (ctx) => {
      const contentTypeHeader = ctx.request.headers['content-type'];
      const contentType = Array.isArray(contentTypeHeader) ? contentTypeHeader[0] : contentTypeHeader;
      const boundary = boundaryOf(contentType ?? null);
      if (!boundary) throw badRequest('expected multipart/form-data with a boundary');

      const raw = ctx.request.body;
      if (!Buffer.isBuffer(raw) || raw.length === 0) throw badRequest('no file body received');

      let parsed;
      try {
        // One file, a handful of fields at most — the same shape §6.1's bound protects the
        // webhook with, applied here because an authenticated caller's browser is still a client
        // that can send a malformed request, not because this caller is untrusted.
        parsed = parseMultipart(raw, boundary, { maxFields: 20, maxFiles: 1 });
      } catch (err) {
        throw badRequest(err instanceof Error ? err.message : 'could not read the upload');
      }
      const uploaded = parsed.files[0];
      if (!uploaded) throw badRequest('the upload carried no file');

      const tenant = await ctx.tenant((tx) => findTenantById(tx, ctx.principal.tenantId));
      if (!tenant) throw notFound('tenant');
      const settings = laneSettingsFor(tenant, {
        attachmentMaxBytes: ctx.deps.config.limits.attachmentMaxBytes,
      });

      // See the file header: `uploadFile` manages its own transactions (bytes committed before
      // the best-effort lane-preparation step), so it is handed `ctx.deps.db` rather than a
      // single `ctx.tenant()` transaction — every one of ITS transactions is still keyed on
      // `tenant.id`, which came from the session, not from anything in this request.
      const quota = await ctx.tenant((tx) => uploadLimits(tx, tenant.id, ctx.deps.config));
      const result = await uploadFile(
        {
          db: ctx.deps.db, clock: ctx.deps.clock, blobStore: ctx.deps.ports.blobStore, lanes: ctx.deps.lanes,
          quota,
        },
        {
          tenantId: tenant.id, name: uploaded.filename, bytes: uploaded.content,
          contentType: uploaded.contentType || null, createdBy: ctx.principal.user.id, tenant: settings,
          waitsForOwner: ctx.principal.role !== 'owner',
        },
      ).catch(uploadQuotaConflict);

      return ctx.tenant(async (tx) => {
        const file = await readFileDetail(
          tx, result.file.id, ctx.principal.tenantSlug, ctx.deps.config.platformMailDomain);
        if (!file) throw notFound('file');
        return {
          file, summary: await readFileLedgerSummary(tx, result.file.id),
          steps: result.steps, publicLinkError: result.publicLinkError,
        };
      });
    },
  },

  {
    method: 'GET', url: '/api/files/:id', auth: 'session', capability: 'read',
    resourceParam: 'id', resource: 'file',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'file');
      return ctx.tenant(async (tx) => {
        const file = await readFileDetail(
          tx, id, ctx.principal.tenantSlug, ctx.deps.config.platformMailDomain);
        if (!file) throw notFound('file');
        return {
          file, summary: await readFileLedgerSummary(tx, id),
          driveEverConnected: await hasEverConnectedDrive(tx, ctx.principal.tenantId),
        };
      });
    },
  },

  {
    // A name on the list, or off the list and back. What was sent keeps working: nothing here touches a link or an address.
    method: 'PATCH', url: '/api/files/:id', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'file',
    review: { none: 'renames a file or moves it in or out of the list; links and request addresses are untouched' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = uuidParam(ctx, 'id', 'file');
      const { name, hidden } = ctx.body;
      if ((name !== undefined && typeof name !== 'string') || (hidden !== undefined && typeof hidden !== 'boolean')) throw badRequest('name must be text and hidden must be true or false');
      try {
        const file = await ctx.tenant((tx) => changeFile(tx, { tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id, id, at: ctx.now, ...(name === undefined ? {} : { name }), ...(hidden === undefined ? {} : { hidden }) }));
        if (!file) throw notFound('file');
        return { file: { id, ...file } };
      } catch (err) {
        if (err instanceof FileChangeError) throw new HttpError(err.status, err.code, err.code);
        throw err;
      }
    },
  },

  {
    // The bytes, for an owner deciding about a file somebody else added: before this they could only approve it unseen. Always
    // saved, never opened here: whatever is in it, it does not run as a page of ours. The type the uploader claimed is not repeated.
    method: 'GET', url: '/api/files/:id/download', auth: 'session', capability: 'read', resourceParam: 'id', resource: 'file',
    ownIdProbe: { expectStatus: 404 },   // the seeded row has no bytes; `integration/file-download.test.ts` reads a real one
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = uuidParam(ctx, 'id', 'file');
      const file = await ctx.tenant((tx) => findFileById(tx, ctx.principal.tenantId, id));
      if (!file || file.status !== 'active') throw notFound('file');
      const bytes = await ctx.deps.ports.blobStore.get({ key: file.blobKey }).catch((err: unknown) => { if (err instanceof NotFoundError) throw notFound('file'); throw err; });
      ctx.reply.header('content-type', 'application/octet-stream');
      ctx.reply.header('content-disposition', attachmentHeader(file.name));
      ctx.reply.header('x-content-type-options', 'nosniff');
      ctx.reply.header('content-security-policy', "default-src 'none'; sandbox");
      ctx.reply.header('cross-origin-resource-policy', 'same-origin');
      ctx.reply.header('cache-control', 'no-store');
      return bytes;
    },
  },

  {
    // A file an editor added gets its request address and, best effort, its link. Approving one that is already published changes nothing.
    method: 'POST', url: '/api/files/:id/approve', auth: 'session', capability: 'owner_commit', resourceParam: 'id', resource: 'file',
    review: { none: 'publishes one file whose bytes cannot change after the upload; only its name and place on the list can, and only by an owner' },
    handler: async (ctx) => {
      requireOwner(ctx);
      const id = uuidParam(ctx, 'id', 'file');
      const tenantId = ctx.principal.tenantId;
      const { file, tenant, approved } = await ctx.tenant(async (tx) => {
        const approved = await approveFiles(tx, { tenantId, userId: ctx.principal.user.id, ids: [id], at: ctx.now, by: 'file' });
        return { approved, file: await findFileById(tx, tenantId, id), tenant: await findTenantById(tx, tenantId) };
      });
      if (!file || file.status !== 'active' || !tenant) throw notFound('file');
      if (approved.length > 0) {
        await preparePublicLink({ db: ctx.deps.db, lanes: ctx.deps.lanes }, file, laneSettingsFor(tenant, { attachmentMaxBytes: ctx.deps.config.limits.attachmentMaxBytes }));
      }
      return { file: await ctx.tenant((tx) => readFileDetail(tx, id, ctx.principal.tenantSlug, ctx.deps.config.platformMailDomain)) };
    },
  },

  /** AC-F7 for one file: "who has received this file". */
  {
    method: 'GET', url: '/api/files/:id/recipients', auth: 'session', capability: 'read',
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
    method: 'GET', url: '/api/file-log', auth: 'session', capability: 'read',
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
    method: 'GET', url: '/api/inbound', auth: 'session', capability: 'read',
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
    method: 'POST', url: '/api/inbound/approvals/:id/approve', auth: 'session', capability: 'owner_commit',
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
    method: 'POST', url: '/api/inbound/approvals/:id/reject', auth: 'session', capability: 'owner_commit',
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

  /**
   * S-3, item 1 (`docs/review/25-critic.md`): the observe-only bring-up diagnostic. Tenant-scoped
   * only — see `domain/dashboard/inbound.ts`'s module comment on why no platform-level variant
   * exists in this codebase's current auth model.
   */
  {
    method: 'GET', url: '/api/inbound/diagnostics', auth: 'session', capability: 'read',
    handler: (ctx) => ctx.tenant((tx) => summarizeQuarantineDiagnostics(
      tx, intParam(ctx.query['hours'], 24), ctx.now, ctx.deps.config.inbound.authservId,
      ctx.deps.config.inbound.authresultsVerified)),
  },

  /**
   * S-3, item 2: the quarantine-release path. See `domain/inbound/release.ts`'s module header for
   * the full reasoning (what this overrides, what it never touches, and how it reconciles with
   * UX §2.8's "no approve action" rule for the DIFFERENT, cheaper control that rule is about).
   * `resourceParam`/`resource: 'quarantine'` puts this under the AC-D2 sweep like every other
   * resource route.
   */
  {
    method: 'POST', url: '/api/inbound/quarantine/:id/release', auth: 'session', capability: 'owner_commit',
    resourceParam: 'id', resource: 'quarantine',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'quarantine');
      const result = await releaseQuarantine(ctx.deps.pipeline, {
        tenantId: ctx.principal.tenantId, quarantineId: id,
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email, at: ctx.now,
      });
      if (result.kind === 'not_found') throw notFound('quarantine');
      if (result.kind === 'body_purged') {
        throw new HttpError(409, 'body_purged',
          'the raw message body has already been purged (A4\'s short TTL) — this message cannot be replayed');
      }
      if (result.kind === 'already_dismissed') {
        throw new HttpError(409, 'already_dismissed', 'this row was already dismissed, not released');
      }
      if (result.kind === 'address_no_longer_resolves') {
        throw new HttpError(409, 'address_no_longer_resolves',
          'the recipient address no longer resolves to this tenant the same way it did on arrival');
      }
      return result;
    },
  },

  {
    method: 'POST', url: '/api/inbound/quarantine/:id/dismiss', auth: 'session', capability: 'owner_commit',
    // A DIFFERENT resource kind than /release, on purpose — see kernel.ts's `ResourceKind` doc.
    resourceParam: 'id', resource: 'quarantine_dismiss',
    handler: async (ctx) => {
      const id = uuidParam(ctx, 'id', 'quarantine');
      const result = await dismissQuarantine(ctx.deps.db, {
        tenantId: ctx.principal.tenantId, quarantineId: id,
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email, at: ctx.now,
      });
      if (result.kind === 'not_found') throw notFound('quarantine');
      if (result.kind === 'already_released') {
        throw new HttpError(409, 'already_released', 'this row was already released, not dismissed');
      }
      return result;
    },
  },

  /**
   * RT3-03 (AI red team, pass 3) / critic §7(a)6, S-3 gap 3: bulk release. Deliberately carries NO
   * `resourceParam`/`resource` — it names no single row, so the AC-D2 single-id sweep does not
   * (and could not) drive it; isolation instead comes from the SAME place every other route here
   * gets it: `ctx.tenant()` scopes every query this call makes to the caller's own tenant via RLS,
   * and `domain/inbound/release.ts#bulkReleaseQuarantine` never takes a tenant id from the body.
   * `RT3-08`-style pinning of that property lives in this round's own regression file.
   */
  {
    method: 'POST', url: '/api/inbound/quarantine/release', auth: 'session', capability: 'owner_commit',
    handler: async (ctx) => {
      const windowHours = intParam(ctx.body['windowHours'] as string | undefined, 24);
      const senderDomain = str(ctx.body['senderDomain']) ?? null;
      const result = await bulkReleaseQuarantine(ctx.deps.pipeline, {
        tenantId: ctx.principal.tenantId, windowHours, senderDomain,
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email, at: ctx.now,
      });
      // RT4-01 rule 3: bulk release refuses outright before the live-verification procedure has
      // been recorded (`docs/30-runbook.md` §2) — see `release.ts`'s own amendment for why.
      if (result.kind === 'blocked') {
        throw new HttpError(409, 'bulk_requires_verified_authresults',
          'bulk release requires INBOUND_AUTHRESULTS_VERIFIED=true — release rows one at a time '
          + 'until the live verification procedure (docs/30-runbook.md §2) has been completed');
      }
      const { kind: _kind, ...body } = result;
      return body;
    },
  },

  // -------------------------------------------------------------------------------------------
  // Settings (UX §2.9)
  // -------------------------------------------------------------------------------------------
  // -------------------------------------------------------------------------------------------
  // Subscription billing (`docs/06-prd-subscription-billing.md` AC-BD1, AC-X3). Read the owner's
  // own account; cancel it. Both are tenant-scoped by the session like every route here. With
  // BILLING_ENABLED=false the read still answers (the account exists — AC-P1) and says so.
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/billing', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const enabled = ctx.deps.config.billing.enabled;
      return ctx.tenant(async (tx) => {
        const view = await readBillingView(tx, ctx.principal.tenantId);
        if (!view) throw notFound('billing account');
        // The number the upload route measures against, and the limit it enforces (the plan's, under the platform's own ceiling).
        const quota = ctx.deps.config.limits.uploadQuotaBytesPerTenant;
        const files = await readFileUsage(tx, ctx.principal.tenantId, { bytesQuota: enabled ? Math.min(quota, view.usage.storage.limitBytes) : quota, fileCountLimit: ctx.deps.config.limits.uploadMaxFilesPerTenant });
        return { enabled, ...view, usage: { ...view.usage, storage: { usedBytes: files.bytesUsed, limitBytes: files.bytesQuota } } };
      });
    },
  },

  {
    // AC-X3: cancel from the dashboard. `confirm: true` is required in the body — the composer's
    // own "are you sure" step, made a server-side fact rather than a client courtesy.
    method: 'POST', url: '/api/billing/cancel', auth: 'session', capability: 'owner_commit',
    handler: async (ctx) => {
      if (!ctx.deps.config.billing.enabled) {
        throw new HttpError(409, 'billing_disabled', 'billing is not enabled in this environment');
      }
      if (ctx.body['confirm'] !== true) throw badRequest('cancel requires {"confirm": true}');
      // The tenant id comes from the SESSION, never the request; the write itself runs on the system
      // pool because swenlly_app may only read billing (AppSec H1).
      const outcome = await cancelAccount(
        ctx.deps.db, ctx.principal.tenantId, ctx.now, { type: 'user', userId: ctx.principal.user.id });
      return outcome.ok
        ? { ok: true, effectiveAt: outcome.effectiveAt.toISOString() }
        : { ok: false, reason: outcome.reason };
    },
  },

  {
    method: 'GET', url: '/api/settings', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const view = await ctx.tenant((tx) => readSettings(
        tx, ctx.principal.tenantId, ctx.deps.config.platformMailDomain, ctx.now));
      if (!view) throw notFound('tenant');
      return view;
    },
  },

  {
    method: 'PATCH', url: '/api/settings', auth: 'session', capability: 'owner_commit',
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
          ...(typeof b['digestEnabled'] === 'boolean'
            ? { digestEnabled: b['digestEnabled'] } : {}),
          ...(typeof b['digestHourLocal'] === 'number'
            ? { digestHourLocal: b['digestHourLocal'] } : {}),
          ...pick(b, TEXT_FIELDS, 'string'), ...pick(b, SWITCHES, 'boolean'),
        },
        ...(b['approvedMessages'] === 'keep' || b['approvedMessages'] === 'update' ? { approvedMessages: b['approvedMessages'] } : {}),
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email,
      }, ctx.deps.config.platformMailDomain, ctx.now));
      if (!result.ok && 'messages' in result) {
        throw new HttpError(409, 'approved_messages_affected', 'messages you already approved carry the old details', { messages: result.messages });
      }
      if (!result.ok) throw badRequest('invalid settings', { errors: result.errors });
      return result.settings;
    },
  },

  /** §2.9A: the reply-to address moves only after a code mailed to it comes back. */
  {
    method: 'POST', url: '/api/settings/reply-to/request', auth: 'session', capability: 'owner_commit',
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
      if (!result.ok) throw replyToRefused(result.reason);
      return { ok: true, proposed: result.proposed, expiresAt: result.expiresAt.toISOString() };
    },
  },

  {
    method: 'POST', url: '/api/settings/reply-to/confirm', auth: 'session', capability: 'owner_commit',
    handler: async (ctx) => {
      const result = await ctx.tenant((tx) => confirmReplyToChange(tx, {
        tenantId: ctx.principal.tenantId, code: str(ctx.body['code']) ?? '',
        actorUserId: ctx.principal.user.id, actorEmail: ctx.principal.user.email, at: ctx.now,
      }));
      if (!result.ok) throw replyToRefused(result.reason);
      return result;
    },
  },

  // -------------------------------------------------------------------------------------------
  // The self-test (L2) — UX §2.1A, visual §4.13
  // -------------------------------------------------------------------------------------------
  {
    method: 'GET', url: '/api/self-test', auth: 'session', capability: 'read',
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
    method: 'POST', url: '/api/self-test', auth: 'session', capability: 'owner_commit',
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

  // -------------------------------------------------------------------------------------------
  // Customer-connected Google Drive (`docs/design/17-…md` §1.2, UX §2/§3).
  // GOOGLE_CONNECT_ENABLED=false (the default) 404s all four — security review #11 — rather than
  // returning a 200 body that says the feature is off, per the orchestrator's contract
  // reconciliation: a disabled feature must look, to a client, exactly like a route that does not
  // exist, not like one that exists and reports itself off.
  // -------------------------------------------------------------------------------------------
  //
  // L5 (`docs/review/33-red-team-drive.md`): before this, nothing bounded `/connect` at all, and
  // every completed connect leaves a permanent `storage_accounts` row (plus a live vault secret,
  // per RT5-03's fix) — a connect/disconnect/swap storm was bounded only by the owner's patience.
  // Reuses `http/ipGate.ts`'s fixed-window counter (`http/routes/auth.ts`'s own pattern for the
  // login/reset routes) keyed on TENANT rather than IP: this route only fires for an already
  // signed-in session, so the tenant id is the meaningful "who" here, not the caller's address.
  {
    method: 'GET', url: '/api/integrations/drive', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      if (!ctx.deps.config.driveConnect.enabled) throw notFound('route');
      return ctx.tenant((tx) => readDriveStatus(tx, ctx.principal.tenantId, ctx.now));
    },
  },

  {
    method: 'POST', url: '/api/integrations/drive/connect', auth: 'session', capability: 'owner_commit',
    handler: async (ctx) => {
      if (!ctx.deps.config.driveConnect.enabled || !ctx.deps.driveConnect) throw notFound('route');
      if (!driveConnectGateFor(ctx).allow(ctx.principal.tenantId, ctx.now)) {
        throw new HttpError(429, 'too_many_attempts', 'too many connect attempts — try again later');
      }
      const result = await startConnect(ctx.deps.driveConnect, {
        tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id,
        sessionKey: ctx.principal.sessionKey,
      });
      return { authorizeUrl: result.authorizeUrl, expiresAt: result.expiresAt.toISOString() };
    },
  },

  /**
   * Google's own redirect target — a top-level cross-site GET navigation (`SameSite=Lax` still
   * carries the session cookie; `state` alone carries the CSRF burden here, per the kernel's own
   * `checkCsrf` comment). Always replies 303 to a FIXED internal path with no data from the
   * request threaded into it beyond the closed `outcome` enum (security review #2: no open
   * redirect, ever) — orchestrator contract: `/settings?drive=<outcome>`.
   */
  {
    method: 'GET', url: '/api/integrations/drive/callback', auth: 'session', capability: 'read',
    handler: async (ctx) => {
      const target = (outcome: string) => {
        ctx.reply.code(303).header('location', `/settings?drive=${outcome}`);
        return { ok: true };
      };
      if (!ctx.deps.config.driveConnect.enabled || !ctx.deps.driveConnect) return target('error');
      const result = await handleCallback(ctx.deps.driveConnect, {
        tenantId: ctx.principal.tenantId, userId: ctx.principal.user.id,
        sessionKey: ctx.principal.sessionKey,
        code: one(ctx.query['code']), state: one(ctx.query['state']), error: one(ctx.query['error']),
      });
      if (result.kind === 'connected') return target('connected');
      if (result.kind === 'access_denied') return target('access_denied');
      if (result.kind === 'scope_refused') return target('scope_refused');
      if (result.kind === 'admin_blocked') return target('admin_blocked');
      // RT6-03/R15-3 (`docs/review/35-red-team-drive-pass2.md`): architecture §1.6's "already
      // connected to another tenant" refusal — closed `?drive=` enum, one new member.
      if (result.kind === 'already_connected') return target('already_connected');
      return target('error');
    },
  },

  {
    method: 'POST', url: '/api/integrations/drive/disconnect', auth: 'session', capability: 'owner_commit',
    handler: async (ctx) => {
      if (!ctx.deps.config.driveConnect.enabled || !ctx.deps.driveConnect) throw notFound('route');
      const result = await disconnectDrive(ctx.deps.driveConnect, {
        tenantId: ctx.principal.tenantId, actorUserId: ctx.principal.user.id,
      });
      if (!result.ok) throw new HttpError(409, 'not_connected', 'no Drive account is connected');
      return { ok: true };
    },
  },
];
