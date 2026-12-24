/**
 * apps/api/src/http/v1/kernel.ts — how a request with an API key becomes a tenant-scoped transaction.
 *
 * A SECOND DOOR, NOT A SECOND KIND OF SESSION. This pipeline never reads a cookie, and the dashboard's never reads
 * `Authorization`. So a browser that is signed in cannot be led into a key route, a key opens no dashboard route, and there is
 * no CSRF question here: a browser cannot attach this header to a forged request, and no CORS answer invites it to try.
 *
 * THE ORDER: key → rate → scope → body → one transaction for the whole request, the idempotency record included.
 *
 * NOTHING HERE LOGS A HEADER. An unexpected error logs the route's pattern and the error, never the request.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppServer } from '../server.ts';
import type { DashboardDeps, ResourceKind } from '../kernel.ts';
import type { Tx } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { checkApiKey, type KeyPrincipal, type Scope } from '../../domain/apikeys/service.ts';
import { claimIdempotency, IDEMPOTENCY_KEY, requestHash, settleIdempotency } from '../../domain/publicapi/idempotency.ts';
import { countRequest, REQUESTS_PER_MINUTE } from '../../domain/publicapi/limits.ts';
import { FROM_DOMAIN, V1_ERRORS, type V1ErrorCode } from './errors.ts';

export const V1_BODY_LIMIT = 256 * 1024;

export class V1Error extends AppError {
  readonly status: number;
  constructor(code: V1ErrorCode, detail: Record<string, unknown> = {}) { super(code, V1_ERRORS[code][1], detail); this.status = V1_ERRORS[code][0]; }
}

export type V1Ctx = {
  deps: DashboardDeps; key: KeyPrincipal; tx: Tx; now: Date;
  params: Record<string, string>; query: Record<string, string | string[] | undefined>; body: Record<string, unknown>;
};
/** A refusal that must still COMMIT what the domain wrote about it (a metered look, an audit row) is returned, not thrown. */
export type V1Answer = { status: number; body: unknown };
export const ok = (body: unknown, status = 200): V1Answer => ({ status, body });
export const refuse = (code: V1ErrorCode, detail: Record<string, unknown> = {}): V1Answer =>
  ({ status: V1_ERRORS[code][0], body: { error: code, message: V1_ERRORS[code][1], ...detail } });

export type V1Route = {
  method: 'GET' | 'POST' | 'PATCH';
  url: `/api/v1/${string}`;
  auth: 'key';
  scope: Scope;
  /** There is no `owner_commit` here, and the type is the reason: a key prepares, the owner commits. */
  capability: 'read' | 'prepare';
  /** Takes one person off the list: answered in every standing of the business (suspended, closed). Nothing else may say so. */
  leaves?: true;
  resourceParam?: string;
  resource?: ResourceKind;
  /** For the isolation test: what to send so that the caller's OWN id answers 2xx. */
  ownIdProbe?: { body?: Record<string, unknown> };
  /** The only properties the body may have. One that is not here is refused by name: `status: "active"` must not pass in silence. */
  accepts?: readonly string[];
  handler: (ctx: V1Ctx) => Promise<V1Answer>;
};

const BEARER = /^Bearer ([\x21-\x7e]{1,200})$/i;

function readBody(request: FastifyRequest, accepts: readonly string[]): { raw: string; body: Record<string, unknown> } {
  const raw = Buffer.isBuffer(request.body) ? request.body.toString('utf8') : '';
  let body: unknown = {};
  if (raw.trim() !== '') { try { body = JSON.parse(raw); } catch { throw new V1Error('invalid_json'); } }
  // A NUL cannot be stored as text; said here once instead of as a database error in five places.
  if (body === null || typeof body !== 'object' || Array.isArray(body) || raw.includes('\\u0000')) throw new V1Error('invalid_json');
  const extra = Object.keys(body).find((k) => !accepts.includes(k));
  if (extra !== undefined) throw new V1Error('unknown_property', { property: extra.slice(0, 60) });
  return { raw, body: body as Record<string, unknown> };
}

/** Every value in the address, whatever its name: a NUL cannot be stored or compared as text, and the database would answer with an error of its own. */
function refuseNul(request: FastifyRequest): void {
  for (const group of [request.params, request.query]) for (const [name, value] of Object.entries((group ?? {}) as Record<string, unknown>)) {
    if ([name, ...(Array.isArray(value) ? value : [value])].some((v) => String(v).includes('\0'))) throw new V1Error('invalid_parameter', { property: name.replaceAll('\0', '').slice(0, 60) });
  }
}

export function registerV1Routes(app: AppServer, deps: DashboardDeps, routes: readonly V1Route[]): void {
  for (const route of routes) {
    app.route({
      method: route.method, url: route.url, bodyLimit: V1_BODY_LIMIT,
      handler: async (request: FastifyRequest, reply: FastifyReply) => {
        const now = deps.clock.now();
        reply.header('cache-control', 'no-store');
        try {
          const header = request.headers.authorization;
          const presented = typeof header === 'string' ? BEARER.exec(header)?.[1] : undefined;
          if (!presented) throw new V1Error('key_missing');
          const key = await deps.db.withSystem(async (tx) => {
            const check = await checkApiKey(tx, presented, now, route.leaves === true);
            if (!check.ok) return check;
            const rate = await countRequest(tx, `apikey:${check.principal.keyId}`, REQUESTS_PER_MINUTE, 60, now);
            return { ...check, rate };
          });
          if (!key.ok) throw new V1Error(key.code);
          reply.header('x-ratelimit-limit', String(key.rate.limit)).header('x-ratelimit-remaining', String(key.rate.remaining));
          if (!key.rate.allowed) throw new V1Error('rate_limited', { retry_after: key.rate.retryAfterSeconds });
          if (!key.principal.scopes.includes(route.scope)) throw new V1Error('scope_missing', { scope: route.scope });

          refuseNul(request);
          const write = route.method !== 'GET';
          const { raw, body } = write ? readBody(request, route.accepts ?? []) : { raw: '', body: {} };
          const given = request.headers['idempotency-key'];
          const idemKey = write && given !== undefined ? String(given) : null;
          if (idemKey !== null && !IDEMPOTENCY_KEY.test(idemKey)) throw new V1Error('idempotency_key_invalid');
          const { tenantId, keyId, userId } = key.principal;

          const answer = await deps.db.withTenant(tenantId, async (tx) => {
            const id = idemKey === null ? null : { tenantId, keyId, idemKey };
            if (id) {
              const claim = await claimIdempotency(tx, { ...id, hash: requestHash(route.method, request.url, raw), at: now });
              if (claim.kind === 'mismatch') return refuse('idempotency_mismatch');
              if (claim.kind === 'replay') { reply.header('idempotency-replayed', 'true'); return ok(claim.response, claim.status); }
            }
            const out = await route.handler({
              deps, key: key.principal, tx, now, body,
              params: (request.params ?? {}) as Record<string, string>,
              query: (request.query ?? {}) as Record<string, string | string[] | undefined>,
            });
            if (id) await settleIdempotency(tx, id, out.status, out.body);
            return out;
          }, userId);
          return reply.code(answer.status).send(answer.body);
        } catch (err) { return sendV1Error(deps, reply, err, route.url); }
      },
    });
  }
}

function sendV1Error(deps: DashboardDeps, reply: FastifyReply, err: unknown, route: string) {
  let e = err instanceof V1Error ? err : null;
  if (!e && err instanceof AppError && FROM_DOMAIN[err.code]) {
    // The field in question is safe to name; the rest of a domain detail is written for the dashboard.
    const field = err.detail['field'] ?? err.detail['fieldId'];
    e = new V1Error(FROM_DOMAIN[err.code]!, { ...(typeof field === 'string' ? { property: field } : {}), ...(err.code === 'rate_limited' ? { retry_after: 3600 } : {}) });
  }
  if (!e) {
    deps.logger.error({ route, err: err instanceof Error ? `${err.name}: ${err.message}` : String(err) }, 'api_v1.unhandled');
    e = new V1Error('server_error');
  }
  if (e.status === 401) reply.header('www-authenticate', 'Bearer');
  if (typeof e.detail['retry_after'] === 'number') reply.header('retry-after', String(e.detail['retry_after']));
  return reply.code(e.status).send({ error: e.code, message: e.message, ...e.detail });
}
