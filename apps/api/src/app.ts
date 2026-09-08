/**
 * apps/api/src/app.ts — `createApp({ config, ports, db, clock })` (architecture §7.4).
 *
 * Everything the process needs is assembled here from injected pieces, so a test can call
 * `createApp` directly with fake ports and a controllable clock: no HTTP server, no network and
 * no wall clock in a unit or acceptance test. `ROLE` decides only what is STARTED, never what is
 * BUILT — the same object graph exists in `web`, `worker` and `both`, which is what stops a
 * worker-only bug from being invisible in a web-only test.
 */
import type { Config } from './config.ts';
import type { Db } from './db/pool.ts';
import type { Clock } from './lib/clock.ts';
import { systemClock } from './lib/clock.ts';
import { createLogger, silentLogger, type Logger } from './lib/logger.ts';
import type { Ports } from './ports/types.ts';
import { createQueue, type Queue } from './jobs/queue.ts';
import { createWorker, type JobHandlers, type Worker } from './jobs/worker.ts';
import { processInboundHandler } from './jobs/handlers/processInbound.ts';
import { sendMailHandler } from './jobs/handlers/sendMail.ts';
import {
  purgePendingSubscribersHandler, purgeRawInboundHandler, purgeWebhookNoncesHandler,
} from './jobs/handlers/purge.ts';
import { createServer, type AppServer } from './http/server.ts';
import { registerInboundWebhook } from './http/routes/webhooks.inbound.ts';
import { registerRoutes } from './http/kernel.ts';
import { API_ROUTES } from './http/routes.manifest.ts';
import { registerWebapp } from './http/routes/webapp.ts';
import { sendDashboardMailHandler } from './jobs/handlers/sendDashboardMail.ts';
import type { PipelineDeps } from './domain/inbound/pipeline.ts';
import { hostname } from 'node:os';
import { resolve } from 'node:path';

export type App = {
  config: Config;
  db: Db;
  ports: Ports;
  clock: Clock;
  logger: Logger;
  queue: Queue;
  worker: Worker;
  http: AppServer;
  pipeline: PipelineDeps;
  /** The unguessable webhook path this instance answers on (§6.1 step 7). */
  inboundWebhookPath: string;
  listen: () => Promise<void>;
  close: () => Promise<void>;
};

export type CreateAppOptions = {
  config: Config;
  db: Db;
  ports: Ports;
  clock?: Clock;
  logger?: Logger;
};

/**
 * `apps/web/dist`, resolved from this file rather than from `process.cwd()`: the process is
 * started from the repo root in development and from wherever the container's WORKDIR is in
 * production, and a relative asset root that depends on the working directory is a deploy that
 * works on one machine.
 */
const webRoot = resolve(import.meta.dirname, '../../web/dist');

export function createApp(options: CreateAppOptions): App {
  const { config, db, ports } = options;
  const clock = options.clock ?? systemClock;
  const logger = options.logger
    ?? (config.logLevel === 'silent' ? silentLogger() : createLogger({ level: config.logLevel }));

  const queue = createQueue(db, clock);

  const pipeline: PipelineDeps = {
    db, queue, clock, logger,
    config: {
      platformMailDomain: config.platformMailDomain,
      rate: config.rate,
      pendingSubscriberTtlDays: config.limits.pendingSubscriberTtlDays,
      consentRetentionYears: config.limits.consentRetentionYears,
    },
  };

  const handlers: JobHandlers = {
    process_inbound: processInboundHandler(pipeline),
    send_mail: sendMailHandler({
      db, clock, outboundMail: ports.outboundMail, platformMailDomain: config.platformMailDomain,
    }),
    // Platform-to-owner mail: the link-free reset and reply-to verification codes (Phase 3).
    send_dashboard_mail: sendDashboardMailHandler({
      db, clock, outboundMail: ports.outboundMail, platformMailDomain: config.platformMailDomain,
    }),
    purge_pending_subscribers: purgePendingSubscribersHandler({ db, logger }),
    purge_raw_inbound: purgeRawInboundHandler({ db, logger }),
    purge_webhook_nonces: purgeWebhookNoncesHandler({ db, logger }),
  };

  const worker = createWorker({
    queue, handlers, logger,
    workerId: `${hostname()}:${process.pid}`,
    batchSize: config.worker.batchSize,
    idleMs: config.worker.idleMs,
    sleep: (ms) => clock.sleep(ms),
  });

  const http = createServer({ logger, maxBodyBytes: config.inbound.maxBodyBytes });
  registerInboundWebhook(http, {
    db, queue, clock, logger,
    inboundMail: ports.inboundMail,
    pathSecret: config.inbound.webhookPathSecret,
    rawInboundTtlDays: config.limits.rawInboundTtlDays,
  });

  // The dashboard API. Every entry comes from the manifest, which is what makes the AC-D2
  // isolation test table-driven and what makes `test/arch/routes.test.ts` able to fail the build
  // on a route registered anywhere else (architecture §5, §8).
  registerRoutes(http, { config, db, clock, logger, queue, ports }, API_ROUTES);

  return {
    config, db, ports, clock, logger, queue, worker, http, pipeline,
    inboundWebhookPath: `/hooks/inbound/${config.inbound.webhookPathSecret}`,

    async listen() {
      if (config.role === 'web' || config.role === 'both') {
        // Registered here rather than at build time: `createApp` is called by every test, and a
        // catch-all route that swallows unmatched paths would change what an API test observes.
        // A listening process is the only context where serving the SPA is the right behaviour.
        await registerWebapp(http, { root: webRoot, logger });
        await http.listen({ port: config.port, host: '0.0.0.0' });
        logger.info({ port: config.port, role: config.role }, 'http.listening');
      }
      if (config.role === 'worker' || config.role === 'both') {
        worker.start();
        logger.info({ role: config.role }, 'worker.started');
      }
    },

    async close() {
      await worker.stop();
      await http.close().catch(() => {});
      await db.close();
    },
  };
}
