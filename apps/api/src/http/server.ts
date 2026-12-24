/**
 * apps/api/src/http/server.ts — the Fastify instance.
 *
 * The one non-obvious decision, and it is the §6.1 one: the body of the inbound webhook is
 * captured as RAW BYTES and parsed only afterwards, inside the provider adapter. A streaming
 * multipart plugin would consume the body as it arrives, which inverts the documented order
 * ("capture the raw body first; nothing downstream may parse before the signature verifies").
 * So every content type this server accepts on a webhook route is parsed as a Buffer here, and
 * the adapter owns the multipart reading.
 *
 * `bodyLimit` is the 30 MB cap of §6.1 step 1. Over it, Fastify answers 413 before a byte
 * reaches our code — no parse, no job, no allocation we chose.
 *
 * AppSec M-1: security response headers. This is a same-origin SPA with zero third-party script
 * or style hosts (visual §13.5(a): no CDN, no webfont host — the buyer may sit behind the same
 * filter as their audience) and, per the built `apps/web/dist/index.html`, zero inline `<script>`
 * content — Vite emits only `<script type="module" src="/assets/...">`. That is what lets the
 * policy below be strict rather than a compromise: no `unsafe-inline`/`unsafe-eval` anywhere, no
 * nonce or hash needed because there is nothing inline to allow. (React's `style={{...}}` prop
 * sets properties through the CSSOM, not an HTML `style=""` attribute or a `<style>` block, so it
 * is not restricted by `style-src` either — verified against the built CSS, which carries no
 * inline style and self-hosts every `@font-face` from `/fonts/*`, same origin.)
 * `scripts/boot-check.sh` asserts these headers AND greps the built `index.html` for an inline
 * script, so a future change that reintroduces one fails the boot check instead of the CSP
 * silently blocking the app in a browser.
 */
import Fastify from 'fastify';
import fastifyHelmet from '@fastify/helmet';
import type { Logger } from '../lib/logger.ts';
import type { Db } from '../db/pool.ts';
import { readLatestLaneHealth } from '../domain/delivery/canary.ts';

export type ServerOptions = {
  logger: Logger;
  maxBodyBytes: number;
  /**
   * S-7 (critic, `docs/review/25-critic.md`): `/healthz` runs `db.ping()` — a trivial query
   * against the app pool — and answers 503 when it throws. Before this, `/healthz` answered from
   * the HTTP layer alone and never touched the pool, so a process pointed at a nonexistent
   * database booted, listened, and reported healthy: "the process is up" and "the process can
   * work" were the same green. CLAUDE.md §3: "a gate that has never been observed to fail has not
   * been tested" — `scripts/boot-check.sh` now proves this endpoint CAN fail before proving
   * anything else.
   */
  db: Db;
  /** Reported in a healthy `/healthz` body only when `role` includes `worker` — a web-only
   *  instance has no worker loop to report on, and reporting `null` there would look like a
   *  stalled worker rather than "there isn't one here". Also gates the additive
   *  `worker.laneHealth` field (S-6, delivery-lane canary) for the same reason. */
  role: 'web' | 'worker' | 'both';
  /**
   * False while the boot preflight (keyring interlocks) has not yet been able to run: every route but
   * `/healthz` answers 503 and `/healthz` reports not-ready. Absent = always ready (tests that never `listen()`).
   */
  ready?: () => boolean;
  workerStatus?: { lastTickAt: () => number | null };
  /**
   * HSTS is a promise the browser holds us to on every FUTURE visit, including one over plain
   * http — sending it when this instance is not actually reachable over https (dev, most test
   * runs) would be a lie the browser enforces. Pass `isSecureOrigin(config)` (`http/cookies.ts`,
   * already the load-bearing check for the `__Host-` cookie prefix) so the same origin rule
   * governs both.
   */
  secureOrigin: boolean;
  /**
   * AppSec M-2. See the deployment note at the top of `http/ipGate.ts` for what this does and
   * does not protect: trusting `X-Forwarded-For` is only correct when EVERY hop between the
   * client and this process is a proxy we control that overwrites (not appends-and-forwards) that
   * header — otherwise a client can set it directly and mint itself a fresh per-IP rate-limit
   * bucket on every request. Config-driven (`TRUST_PROXY`, default off) rather than the previous
   * unconditional `true`, because "true" was a topology assumption baked in as if it were always
   * safe.
   */
  trustProxy: boolean;
};

export function createServer(options: ServerOptions) {
  const app = Fastify({
    loggerInstance: options.logger,
    bodyLimit: options.maxBodyBytes,
    // We log deliberately, with our own redaction rules — Fastify's own per-request lines would
    // bypass them and put a recipient address in the sink. Fastify 5 emits a deprecation notice
    // for this option (its replacement, `logController`, is not in 5.12's types); the notice is
    // cosmetic and changing LOGGING SEMANTICS to silence a warning would be the wrong trade.
    // Revisit when the app moves to Fastify 6.
    disableRequestLogging: true,
    trustProxy: options.trustProxy,
  });

  // Registered without an `await`: Fastify resolves the plugin tree before the first `listen`,
  // `inject` or `ready()` settles, which is the same reason `registerWebapp`'s own plugin
  // registration is safe to reason about independently of call order here. Applied globally
  // (webhooks included) — none of these headers touch the request body, so §6.1's raw-capture
  // order is untouched.
  app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'none'"],
        objectSrc: ["'none'"],
        // No inline script anywhere in the build (see the header note) — plain 'self', no
        // unsafe-inline, no nonce/hash needed because there is nothing inline to allow.
        scriptSrc: ["'self'"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'"],
        connectSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    // Belt and braces alongside `frame-ancestors 'none'` above: browsers that predate CSP
    // frame-ancestors support still get the clickjacking defence via the legacy header.
    xFrameOptions: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    // X-Content-Type-Options: nosniff — helmet's default (`xContentTypeOptions: true`); stated
    // explicitly so a reviewer sees the decision rather than infers the default.
    xContentTypeOptions: true,
    strictTransportSecurity: options.secureOrigin
      ? { maxAge: 15_552_000, includeSubDomains: true }
      : false,
  });

  // The last resort, for routes outside the kernel. A database or library error names columns and values, so it goes to the log only.
  // Fastify's own refusals (a body too large, a bad address) keep their code and words.
  app.setErrorHandler((err: { statusCode?: number; message?: string; code?: string }, req, reply) => {
    const status = typeof err.statusCode === 'number' && err.statusCode >= 400 ? err.statusCode : 500;
    if (status < 500) return reply.code(status).send({ error: err.code ?? 'bad_request', message: err.message });
    options.logger.error({ err: err.message, route: req.routeOptions?.url ?? null }, 'http.unhandled');
    return reply.code(status).send({ error: 'internal_error' });
  });

  /**
   * Every route the instance ends up serving, collected as it is registered.
   *
   * `printRoutes()` renders a radix TREE — a child row prints only the suffix its parent did not
   * — so reconstructing full paths from it means re-implementing the tree walk in a regex, and
   * getting that subtly wrong would weaken the AC-D2 gate silently rather than loudly.
   * `apps/api/test/arch/routes.test.ts` compares this list against the route manifest, so the
   * accuracy of that comparison is the reason this array exists in production code.
   */
  const registeredRoutes: { method: string; url: string }[] = [];
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) registeredRoutes.push({ method, url: route.url });
  });

  const asBuffer = (
    _req: unknown, body: Buffer, done: (err: Error | null, result?: unknown) => void,
  ): void => { done(null, body); };

  app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, asBuffer);
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'buffer' }, asBuffer);
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, asBuffer);
  // R20-4: Amazon SNS posts its JSON envelope as `text/plain`. Fastify's built-in text parser hands
  // the route a decoded STRING, which the delivery route would read as an empty body; the SNS
  // signature is computed over fields of the parsed envelope, so the raw bytes are what is kept.
  app.addContentTypeParser('text/plain', { parseAs: 'buffer' }, asBuffer);
  // Anything else on a webhook path is refused rather than guessed at.
  app.addContentTypeParser('*', { parseAs: 'buffer' }, asBuffer);

  if (options.ready) {
    const ready = options.ready;
    app.addHook('onRequest', async (req, reply) => {
      if (ready() || req.url.split('?')[0] === '/healthz') return;
      reply.header('retry-after', '5').code(503);
      return reply.send({ error: 'not_ready' });
    });
  }

  app.get('/healthz', async (_req, reply) => {
    if (options.ready && !options.ready()) {
      reply.code(503);
      return { ok: false, error: 'preflight pending' };
    }
    try {
      await options.db.ping();
    } catch {
      reply.code(503);
      return { ok: false, error: 'database unreachable' };
    }
    // S-6 (critic) / advisor memo §5: additive — the latest delivery-lane canary result per
    // lane, so an operator sees "the filtered-internet lane has been failing for 3 hours"
    // without opening the dashboard. Best-effort: a query failure here must never turn a
    // healthy process's `/healthz` into a 503 — this is a monitoring SURFACE, not the liveness
    // check itself (`db.ping()` above is still the only thing that can fail this endpoint).
    let laneHealth: Awaited<ReturnType<typeof readLatestLaneHealth>> | undefined;
    if (options.role !== 'web') {
      laneHealth = await readLatestLaneHealth(options.db).catch(() => undefined);
    }
    const worker = options.role !== 'web' && options.workerStatus
      ? {
          lastTickAt: options.workerStatus.lastTickAt(),
          ...(laneHealth ? { laneHealth } : {}),
        }
      : undefined;
    return { ok: true, ...(worker ? { worker } : {}) };
  });

  return Object.assign(app, { registeredRoutes });
}

/**
 * The concrete instance type, inferred rather than annotated: Fastify's generic parameters carry
 * the injected pino logger, and re-stating them by hand is how a route file ends up asserting a
 * type it does not actually have.
 */
export type AppServer = ReturnType<typeof createServer>;
