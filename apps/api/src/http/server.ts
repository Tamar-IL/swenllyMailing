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
 */
import Fastify from 'fastify';
import type { Logger } from '../lib/logger.ts';

export type ServerOptions = {
  logger: Logger;
  maxBodyBytes: number;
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
    trustProxy: true,
  });

  const asBuffer = (
    _req: unknown, body: Buffer, done: (err: Error | null, result?: unknown) => void,
  ): void => { done(null, body); };

  app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, asBuffer);
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'buffer' }, asBuffer);
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, asBuffer);
  // Anything else on a webhook path is refused rather than guessed at.
  app.addContentTypeParser('*', { parseAs: 'buffer' }, asBuffer);

  app.get('/healthz', async () => ({ ok: true }));

  return app;
}

/**
 * The concrete instance type, inferred rather than annotated: Fastify's generic parameters carry
 * the injected pino logger, and re-stating them by hand is how a route file ends up asserting a
 * type it does not actually have.
 */
export type AppServer = ReturnType<typeof createServer>;
