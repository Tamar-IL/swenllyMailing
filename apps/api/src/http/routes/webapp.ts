/**
 * apps/api/src/http/routes/webapp.ts — serve the built React dashboard from the API process.
 *
 * Architecture §1: "built to static assets served by the same Fastify process" — one deployable,
 * one origin, one cookie. That is not only an ops convenience: a same-origin dashboard means the
 * session cookie needs no cross-site relaxation, no CORS, and no third-party domain in the
 * critical path. Founder question F5 (the buyer may be behind the same filter as their audience)
 * makes every extra domain a place the product can fail to load.
 *
 * Three properties this implementation has, and each is a real requirement rather than a default:
 *
 *  1. **It is registered only when the build exists.** In development Vite serves the app on its
 *     own port with HMR, and there is no `dist/`. Registering a catch-all that answered every
 *     unmatched path with a 404-shaped HTML page would turn an API typo into a confusing
 *     "page not found" instead of a JSON error.
 *  2. **`/api/**` never falls through to the SPA.** An unknown API path must be a JSON 404. A
 *     single-page app's catch-all silently answering `index.html` to a mistyped endpoint is how
 *     a frontend bug becomes an afternoon.
 *  3. **Hashed assets are immutable, `index.html` is never cached.** Vite fingerprints every
 *     asset filename, so `/assets/*` can be cached for a year; the entry document must not be,
 *     or a deploy is invisible until the browser feels like revalidating.
 *
 * `@fastify/static` rather than a hand-rolled reader: path traversal on a static route is a
 * solved problem and re-solving it here would be the wrong kind of independence.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { AppServer } from '../server.ts';
import type { Logger } from '../../lib/logger.ts';

export type WebappOptions = {
  /** Absolute path to `apps/web/dist`. */
  root: string;
  logger: Logger;
};

/** Returns true when the build was found and the routes were registered. */
export async function registerWebapp(app: AppServer, options: WebappOptions): Promise<boolean> {
  const indexPath = join(options.root, 'index.html');
  if (!existsSync(indexPath)) {
    options.logger.warn({ root: options.root }, 'webapp.not_built');
    return false;
  }

  await app.register(fastifyStatic, {
    root: options.root,
    // The SPA fallback below owns the "not a file" case; letting the plugin answer it would send
    // an HTML page for a missing API route too.
    wildcard: false,
    index: false,
    // Vite fingerprints every asset filename, so the bytes behind a URL never change.
    cacheControl: true,
    maxAge: 31_536_000_000,
    immutable: true,
  });

  // …with one exception, and it is the important one: the entry document must NOT be cached, or
  // a deploy stays invisible until the browser feels like revalidating. Enforced on the response
  // rather than per-route so it holds for `/`, `/index.html` and the SPA fallback alike.
  app.addHook('onSend', async (_request, reply, payload) => {
    const type = reply.getHeader('content-type');
    // A page that said `no-store` (a sign-up form, `forms.public.ts`) asked for more than this, not less.
    if (typeof type === 'string' && type.startsWith('text/html') && reply.getHeader('cache-control') !== 'no-store') {
      reply.header('cache-control', 'no-cache');
    }
    return payload;
  });

  const sendIndex = (_request: FastifyRequest, reply: FastifyReply) =>
    reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').sendFile('index.html');

  app.get('/', sendIndex);

  // The client router owns every other path. `/api/**` and `/hooks/**` are excluded so an
  // unknown endpoint stays a JSON 404 instead of quietly returning a web page (property 2).
  app.setNotFoundHandler((request, reply) => {
    const url = request.url.split('?')[0] ?? '';
    if (url.startsWith('/api/') || url.startsWith('/hooks/') || url === '/healthz') {
      return reply.code(404).send({ error: 'not_found' });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return reply.code(404).send({ error: 'not_found' });
    }
    return sendIndex(request, reply);
  });

  options.logger.info({ root: options.root }, 'webapp.serving');
  return true;
}
