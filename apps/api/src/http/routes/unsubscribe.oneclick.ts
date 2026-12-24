/**
 * apps/api/src/http/routes/unsubscribe.oneclick.ts — the https half of `List-Unsubscribe` (F1).
 *
 * RFC 8058 one-click. `List-Unsubscribe-Post: List-Unsubscribe=One-Click` is only meaningful
 * beside an **https** URI (RFC 8058 §3.1), so emitting the Post header with a mailto-only list
 * would be decoration. This route is what makes it true.
 *
 * Three properties, each of which the RFC or the threat model forces:
 *
 *   1. **POST only.** RFC 8058 §3.1: a GET must never unsubscribe, because link scanners,
 *      prefetchers and antivirus proxies follow GETs. A GET here answers 405.
 *   2. **No session, no CSRF token.** The caller is Gmail's servers, not a browser with our
 *      cookie. The 128-bit single-purpose token in the path IS the authorisation, exactly as it
 *      is for the `+unsub-<token>@` address the same header offers.
 *   3. **The same domain action as the inbound path.** It calls `handleUnsubscribe` — the module
 *      that already owns AC-B3's inbound half — rather than a second implementation. There is one
 *      unsubscribe in this system and one place it is written down.
 *
 * DELIBERATELY NOT A HUMAN-FACING PAGE. Decision A9 stands: no message we send asks a person to
 * open a URL, because a link on an unwhitelisted domain does not load for this audience. This
 * endpoint is machine-to-machine, invisible to the recipient, and the printed `+unsub-` address
 * in the footer remains the control a person actually uses.
 *
 * FLAGGED TO appsec-engineer: an unauthenticated, state-changing POST whose only credential is a
 * bearer token in a URL path. The blast radius is bounded to "one person stops receiving mail",
 * which is the fail-safe direction, and the token is single-purpose by the address grammar — but
 * it is worth a second pair of eyes, particularly on token-in-URL logging.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppServer } from '../server.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import { correlationId, isToken } from '../../lib/ids.ts';
import type { Queue } from '../../jobs/queue.ts';
import { handleUnsubscribe } from '../../domain/subscribe/unsubscribe.ts';
import { findTenantBySlug } from '../../domain/tenant/resolveAddress.ts';

export type OneClickUnsubscribeDeps = {
  db: Db;
  queue: Queue;
  clock: Clock;
  logger: Logger;
};

export function registerOneClickUnsubscribe(app: AppServer, deps: OneClickUnsubscribeDeps): void {
  // RFC 8058 §3.1: the GET must not act. Answering 405 rather than 404 says the resource exists
  // and this method is wrong, which is the honest answer to a scanner.
  app.get('/u/:slug/:token', async (_request: FastifyRequest, reply: FastifyReply) =>
    reply.code(405).header('allow', 'POST').send({ error: 'method not allowed' }));

  app.post('/u/:slug/:token', async (request: FastifyRequest, reply: FastifyReply) => {
    const requestId = correlationId();
    const log = deps.logger.child({ requestId, route: 'unsubscribe.oneclick' });
    const at = deps.clock.now();
    const { slug, token } = request.params as { slug: string; token: string };

    // A malformed token is answered exactly like an unknown one. The response must not tell a
    // caller whether a token is live — that is the same rule the confirm path obeys.
    if (!token || !isToken(token) || !/^[a-z0-9-]{1,63}$/i.test(slug ?? '')) {
      log.warn('oneclick.malformed_token');
      return reply.code(404).send({ error: 'not found' });
    }

    const tenant = await deps.db.withSystem((tx) => findTenantBySlug(tx, (slug ?? '').toLowerCase()));
    // Whatever the business's status: suspended or closed, a person can still leave.
    if (!tenant) {
      log.info('oneclick.unknown_tenant');
      return reply.code(404).send({ error: 'not found' });
    }

    const outcome = await deps.db.withTenant(tenant.id, (tx) => handleUnsubscribe(tx, deps.queue, {
      tenant,
      // The token is scoped to the tenant by the lookup, so a token from tenant A presented on
      // tenant B's path resolves to nobody — the same tenant-scoped read every other path uses.
      token,
      // The token identifies the person exactly; there is no `From` to trust on an HTTP request,
      // which is precisely why the token path exists (UX §4.8 note 1).
      fromAddress: '',
      dmarc: 'none',
      inboundMessageId: null,
      at,
      source: 'one_click',
    }));

    log.info({ tenantId: tenant.id, outcome: outcome.kind }, 'oneclick.applied');
    // 200 for every resolvable token, including one already unsubscribed: the mail provider is
    // asking us to stop, and "we already had" is a success from where it is standing.
    return reply.code(200).send({ ok: true });
  });
}
