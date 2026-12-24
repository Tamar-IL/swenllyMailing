/**
 * apps/api/src/http/kernel.ts — how a dashboard request becomes a tenant-scoped transaction.
 *
 * Every `/api/**` route in this application is declared as data (a `DashboardRoute`) and
 * registered by one function. That is not tidiness; it is what makes the AC-D2 gate possible:
 * `test/acceptance/AC-D2.tenant-isolation.test.ts` walks the manifest and drives EVERY route
 * carrying a resource id with tenant A's session against tenant B's id. A route that is
 * registered without appearing in the manifest fails `test/arch/routes.test.ts`, so a new
 * endpoint cannot quietly escape the isolation test.
 *
 * THE PIPELINE, in order, and the order is the security property:
 *
 *   1. CSRF        state-changing verbs require `X-Swenlly-CSRF`; with a session it must MATCH.
 *   2. session     cookie → `sessions` → `users` → `tenant_members` → tenant_id.
 *   3. withTenant  every handler runs inside it. There is no other way to reach tenant data.
 *
 * **A tenant id never comes from the request.** Not from a body, not from a query string, not
 * from a header. `ctx.tenant()` closes over the id the SESSION resolved to, and handlers are
 * given no way to name a different one. That is why a cross-tenant probe returns 404 rather than
 * 403: the row is not hidden by a check the handler performs, it is invisible to the transaction
 * the handler runs in (architecture §5). A 403 would confirm the id exists.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppServer } from './server.ts';
import type { AssistantRuntime } from '../domain/assistant/runtime.ts';
import type { Config } from '../config.ts';
import type { Db, Tx } from '../db/pool.ts';
import type { Clock } from '../lib/clock.ts';
import type { Logger } from '../lib/logger.ts';
import type { Queue } from '../jobs/queue.ts';
import type { KeyManagementPort } from '../ports/kms.ts';
import type { Ports } from '../ports/types.ts';
import type { LaneRegistry } from '../domain/delivery/lanes.ts';
import type { ComposeConfig } from '../domain/broadcast/compose.ts';
import type { PipelineDeps } from '../domain/inbound/pipeline.ts';
import type { ImportDeps } from '../domain/import/service.ts';
import type { DriveConnectDeps } from '../domain/integrations/driveConnect.ts';
import { AppError } from '../lib/errors.ts';
import { resolveSession, type AuthPrincipal } from '../domain/auth/identity.ts';
import { sessionKey as hashSession } from '../lib/secrets.ts';
import type { FileDeliveryHook } from '../domain/dashboard/inbound.ts';
import { csrfTokenFor, readCookie, SESSION_COOKIE } from './cookies.ts';
import { asksWhichMessage, mayReach, worksOn } from './editorAccess.ts';
import { isUuid } from './routes/ft2Shared.ts';

export class HttpError extends AppError {
  readonly status: number;
  constructor(status: number, code: string, message: string, detail: Record<string, unknown> = {}) {
    super(code, message, detail);
    this.status = status;
  }
}

export const notFound = (what = 'resource') => new HttpError(404, 'not_found', `no such ${what}`);
export const badRequest = (message: string, detail: Record<string, unknown> = {}) =>
  new HttpError(400, 'bad_request', message, detail);
export const roleRefused = () => new HttpError(403, 'role_refused', 'your role in this business does not include this');
export const unauthorized = () => new HttpError(401, 'unauthorized', 'sign in required');

export type DashboardDeps = {
  config: Config;
  db: Db;
  clock: Clock;
  logger: Logger;
  queue: Queue;
  ports: Ports;
  /** ADV3: the file-upload route needs it to build the two-button block on the way out. */
  lanes: LaneRegistry;
  /** Everything the broadcast write path needs that is not on the tenant row (attachment ceiling, link allowlist, the cancel window). */
  compose: ComposeConfig;
  /** S-3, item 2: the quarantine-release route reuses `pipeline.ts`'s `dispatch` verbatim (stage
   *  ⑤) — this is the SAME object `processInbound` runs on, not a second copy of its config. */
  pipeline: PipelineDeps;
  /**
   * Phase 6's file delivery, injected when it exists. See
   * `domain/dashboard/inbound.ts` → `FileDeliveryHook`: without it, approving a queued request
   * upgrades the trust basis and says so, rather than claiming a send that did not happen.
   */
  deliverFileRequest?: FileDeliveryHook;
  /**
   * Drive connection tier (architecture §1). Always present so a route need not null-check it —
   * `app.ts` composes it whenever `GOOGLE_CONNECT_ENABLED` is configured at all (the routes
   * themselves 404 on `config.driveConnect.enabled === false`, security review #11); `undefined`
   * only in a hand-built test `DashboardDeps` that never touches these routes.
   */
  driveConnect?: DriveConnectDeps;
  /** FT-2: the import service's dependencies (`domain/import/service.ts`). */
  imports: ImportDeps;
  /** Seals the signing secrets of outgoing webhooks. */
  webhookKms: KeyManagementPort;
  /** FT-2 Phase 4: the assistant runtime; `null` only in a hand-built test deps that never touches the assistant routes. */
  assistant?: AssistantRuntime | null;
};

export type Ctx = {
  deps: DashboardDeps;
  principal: AuthPrincipal;
  request: FastifyRequest;
  reply: FastifyReply;
  now: Date;
  params: Record<string, string>;
  query: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
  /** The ONLY door to tenant data. Scoped to the session's tenant; takes no tenant argument. */
  tenant: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
};

/** A route that does not require a session (login, reset). `principal` is null. */
export type PublicCtx = Omit<Ctx, 'principal' | 'tenant'> & { principal: AuthPrincipal | null };

/**
 * `quarantine_dismiss` is a SEPARATE kind from `quarantine`, not a naming quirk: release and
 * dismiss are mutually exclusive dispositions of the SAME row (migration 0110's own CHECK), so
 * AC-D2's "answers 200 for the caller's own id" smoke test — one shared id per kind, every route
 * of that kind exercised against it — cannot satisfy both from one fixture row. Two kinds, two
 * rows, exactly as `test/acceptance/AC-D2.tenant-isolation.test.ts`'s fixture seeds them.
 */
export type ResourceKind =
  | 'subscriber' | 'import' | 'broadcast' | 'file' | 'file_request' | 'audit' | 'quarantine' | 'quarantine_dismiss'
  | 'group' | 'template' | 'test_send' | 'assistant_turn' | 'automation' | 'team_member' | 'team_invite' | 'picture' | 'campaign_folder' | 'subscriber_field' | 'signup_form'
  | 'api_key' | 'webhook';

/**
 * Doc 20 section 4.1: how an owner-commit route proves the owner committed what they SAW.
 *  - `'digest'`: the handler reads the digest the screen echoed with `requireDigest()` and the
 *    domain recomputes it inside the committing transaction, after the row lock (409 on mismatch).
 *    `test/arch/review.test.ts` fails the build when a `digest` handler does not call `requireDigest`.
 *  - `{ digestInDomain: fn }`: the digest is compared inside the domain function `fn` (the import routes, which
 *    answer a missing or stale digest as 409 `review_changed`, a contract older than this field); the arch test
 *    checks the handler calls `fn(` and that `fn`'s body recomputes a digest.
 *  - `{ none: why }`: no review preceded this call (cancel, delete, an owner editing their own text,
 *    a read-only preview). A `none` on a route that names a broadcast, template, group or import
 *    must also be on `http/reviewNone.allowlist.ts`.
 */
export type ReviewPolicy = 'digest' | { none: string } | { digestInDomain: string };

/**
 * What a route lets its caller do (FT-2 INV-AI-1, doc 20 section 6.4). `read` changes no state; `prepare` is the assistant's
 * lane (writes only things the owner must still approve); `owner_commit` is everything else. The assistant principal is a
 * database role with no HTTP session, so this tag is the written boundary the arch test checks against the table of
 * owner-commit routes: a non-GET route may never be tagged `read`, and every `owner_commit` route has a row.
 */
export type RouteCapability = 'read' | 'prepare' | 'owner_commit';

export type DashboardRoute = {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  url: string;
  auth: 'session';
  capability: RouteCapability;
  /**
   * The path parameter naming a tenant-scoped row, and what kind it is. Both are read by the
   * AC-D2 test, which uses `resource` to look up an id belonging to the OTHER tenant.
   */
  resourceParam?: string;
  resource?: ResourceKind;
  /**
   * `'json'` (the default) parses `request.body` as JSON, exactly as every dashboard route has so
   * far. `'raw'` is the file-upload route's escape hatch: its body is `multipart/form-data`, not
   * JSON, so `ctx.body` is left `{}` and the handler reads the raw `Buffer` off `ctx.request`
   * itself (`server.ts` already captures every content type as a Buffer, for the same reason the
   * inbound webhook does — nothing may parse before the route decides how).
   */
  bodyMode?: 'json' | 'raw';
  /** Per-route request size cap in bytes; Fastify answers 413 from Content-Length before buffering. */
  bodyLimit?: (deps: DashboardDeps) => number;
  /**
   * A tighter cap chosen per request from the (untrusted) query, answered 413 from Content-Length before the body
   * is buffered. A client can only LOWER its own limit this way; the real check stays where the bytes are classified.
   */
  earlyBodyLimit?: (deps: DashboardDeps, query: Record<string, string | string[] | undefined>) => number;
  /**
   * AC-D2's "the SAME routes answer for the caller's own id" smoke test expects 200. A route that
   * needs a real body (a mapping, an attestation) cannot answer 200 to an empty one, so it names the
   * body to send and the status that proves the handler was REACHED and rejected on its merits.
   */
  ownIdProbe?: { body?: Record<string, unknown>; expectStatus: number };
  /** Required (by the arch test) on every state-changing route of the broadcast, group, template and test-send families. */
  review?: ReviewPolicy;
  handler: (ctx: Ctx) => Promise<unknown>;
};

export type PublicRoute = {
  method: 'GET' | 'POST';
  url: string;
  auth: 'public';
  handler: (ctx: PublicCtx) => Promise<unknown>;
};

export type AnyRoute = DashboardRoute | PublicRoute;

const asRecord = (v: unknown): Record<string, unknown> =>
  (v !== null && typeof v === 'object' && !Array.isArray(v)) ? v as Record<string, unknown> : {};

/**
 * Fastify is configured (server.ts) to hand every content type through as a Buffer, because the
 * inbound webhook must see raw bytes before anything parses them. The dashboard therefore parses
 * its own JSON — with an explicit size ceiling, since a body this size is already a bug.
 */
function parseJsonBody(request: FastifyRequest): Record<string, unknown> {
  const raw = request.body;
  if (raw === undefined || raw === null) return {};
  if (Buffer.isBuffer(raw)) {
    if (raw.length === 0) return {};
    if (raw.length > 1_000_000) throw badRequest('request body too large');
    try {
      return asRecord(JSON.parse(raw.toString('utf8')));
    } catch {
      throw badRequest('request body must be JSON');
    }
  }
  return asRecord(raw);
}

export const CSRF_HEADER = 'x-swenlly-csrf';
/**
 * The business the page believes it is showing. It can only REFUSE (409 `business_changed`), never choose: the business a
 * request acts in comes from the session alone.
 */
export const BUSINESS_HEADER = 'x-swenlly-business';
const header = (request: FastifyRequest, name: string): string | null => {
  const v = request.headers[name];
  return (Array.isArray(v) ? v[0] : v) || null;
};

/**
 * CSRF, architecture §7.1: `SameSite=Lax` plus a header a cross-site form cannot set.
 *
 * Two tiers, and the weaker one is deliberate. A request WITH a session must present the token
 * derived from that session, so a leaked-cookie-plus-forged-form attack fails. Login and reset
 * have no session yet, so there is no token to match; they require the header to be PRESENT,
 * which is still enough — an HTML form cannot set a custom header at all, and a cross-origin
 * `fetch` that tries is stopped by the preflight this server never answers (no CORS plugin is
 * registered, on purpose). That closes login-CSRF without inventing a pre-session token store.
 */
function checkCsrf(request: FastifyRequest, principal: AuthPrincipal | null, secret: string): void {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return;
  const token = header(request, CSRF_HEADER);
  if (!token) {
    throw new HttpError(403, 'csrf_missing', 'missing CSRF header');
  }
  // A page that names its business must hold the token of THAT business; whether it is still the active one is asked next.
  if (principal && token !== csrfTokenFor(principal.sessionKey, secret, header(request, BUSINESS_HEADER) ?? principal.tenantId)) {
    throw new HttpError(403, 'csrf_invalid', 'invalid CSRF token');
  }
}

export function registerRoutes(app: AppServer, deps: DashboardDeps, routes: readonly AnyRoute[]): void {
  for (const route of routes) {
    app.route({
      method: route.method,
      url: route.url,
      ...('bodyLimit' in route && route.bodyLimit ? { bodyLimit: route.bodyLimit(deps) } : {}),
      ...('earlyBodyLimit' in route && route.earlyBodyLimit ? {
        onRequest: async (request: FastifyRequest, reply: FastifyReply) => {
          const limit = route.earlyBodyLimit!(deps, (request.query ?? {}) as Record<string, string | string[] | undefined>);
          const declared = Number(request.headers['content-length']);
          if (Number.isFinite(declared) && declared > limit) return reply.code(413).send({ error: 'file_too_large', message: 'file_too_large', maxBytes: limit });
          return undefined;
        },
      } : {}),
      handler: async (request: FastifyRequest, reply: FastifyReply) => {
        const now = deps.clock.now();
        // Every dashboard answer is the signed-in owner's own data (subscribers, import rows): never stored by a cache or a back button.
        if (route.auth === 'session') reply.header('cache-control', 'no-store');
        try {
          const rawSessionId = readCookie(request.headers.cookie, SESSION_COOKIE(deps.config));
          const principal = rawSessionId
            ? await resolveSession(deps.db, hashSession(rawSessionId), now)
            : null;

          checkCsrf(request, principal, deps.config.sessionSecret);

          if (route.auth === 'session') {
            if (!principal) throw unauthorized();
            const claimed = header(request, BUSINESS_HEADER);
            if (claimed !== null && claimed !== principal.tenantId) throw new HttpError(409, 'business_changed', 'another business was opened in this browser');
            // The one role check that covers every route, reads included: whoever is not an owner reaches what `editorAccess.ts` names for them and nothing else.
            if (!mayReach(principal, route.method, route.url)) {
              if (principal.role === 'member' && principal.areas === null) throw new HttpError(403, 'owner_only', 'only the account owner can do this');
              throw roleRefused();
            }
            const messageId = (request.params as Record<string, string> | undefined)?.['id'] ?? '';
            if (asksWhichMessage(principal, route.method, route.url) && isUuid(messageId)) {
              const m = await deps.db.withTenant(principal.tenantId, async (tx) => (await tx.query<{ automation_id: string | null }>(
                `SELECT automation_id FROM broadcasts WHERE tenant_id = $1 AND id = $2`, [principal.tenantId, messageId])).rows[0], principal.user.id);
              if (m && !worksOn(principal, m.automation_id)) throw roleRefused();
            }
          }

          const base = {
            deps, request, reply, now,
            params: (request.params ?? {}) as Record<string, string>,
            query: (request.query ?? {}) as Record<string, string | string[] | undefined>,
            // 'raw' routes (the multipart upload) parse their own body off `request.body`
            // directly; running it through the JSON parser would throw on the first non-JSON byte.
            body: route.auth === 'session' && route.bodyMode === 'raw' ? {} : parseJsonBody(request),
          };

          if (route.auth === 'public') {
            const result = await route.handler({ ...base, principal });
            return reply.send(result ?? { ok: true });
          }

          if (!principal) throw unauthorized();

          const ctx: Ctx = {
            ...base,
            principal,
            // RT4-05 (fix round 7B): the acting user rides along, additively (`db/pool.ts`'s
            // optional third `withTenant` parameter) — sets `app.user_id` for
            // `tenant_members`' owner-only WITH CHECK to read via `app_current_user()`.
            tenant: (fn) => deps.db.withTenant(principal.tenantId, fn, principal.user.id),
          };
          const result = await route.handler(ctx);
          return reply.send(result ?? { ok: true });
        } catch (err) {
          return sendError(deps.logger, reply, err, route.url);
        }
      },
    });
  }
}

/**
 * One error shape for the whole API, and one rule: an unexpected error is a 500 with NO detail.
 * A stack trace or a Postgres message in a response body is a free map of the schema, and the
 * error text of a constraint violation names columns. Everything deliberate is an `HttpError`
 * and says exactly what it means.
 */
function sendError(logger: Logger, reply: FastifyReply, err: unknown, route: string) {
  if (err instanceof HttpError) {
    const wait = err.detail['retryAfterSeconds'];
    if (err.status === 429 && typeof wait === 'number') reply.header('retry-after', String(wait));   // standard header beside the body field
    return reply.code(err.status).send({ error: err.code, message: err.message, ...err.detail });
  }
  logger.error({
    route, err: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
  }, 'api.unhandled');
  return reply.code(500).send({ error: 'internal_error' });
}
