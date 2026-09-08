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
import { sendBroadcastHandler } from './jobs/handlers/sendBroadcast.ts';
import { applyDeliveryEventHandler } from './jobs/handlers/applyDeliveryEvent.ts';
import {
  purgeOutboundSendsHandler, purgePendingSubscribersHandler, purgeRawInboundHandler,
  purgeWebhookNoncesHandler,
} from './jobs/handlers/purge.ts';
import { deliverFileHandler } from './jobs/handlers/deliverFile.ts';
import { createLaneRegistry, type LaneRegistry } from './domain/delivery/lanes.ts';
import { createServer, type AppServer } from './http/server.ts';
import { registerInboundWebhook } from './http/routes/webhooks.inbound.ts';
import { registerDeliveryWebhook } from './http/routes/webhooks.delivery.ts';
import { registerOneClickUnsubscribe } from './http/routes/unsubscribe.oneclick.ts';
import type { ComposeConfig } from './domain/broadcast/compose.ts';
import type { PipelineDeps } from './domain/inbound/pipeline.ts';
import { hostname } from 'node:os';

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
  /** ADV3: the only object that knows which provider backs which audience. */
  lanes: LaneRegistry;
  /** The unguessable webhook path this instance answers on (§6.1 step 7). */
  inboundWebhookPath: string;
  /** The delivery-event webhook path, same pattern (Phase 4, AC-B5). */
  deliveryWebhookPath: string;
  /** Everything the composer and the send path need that is not on the tenant row. */
  compose: ComposeConfig;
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

  // The lane registry carries BOTH halves of the ADV3 kill switch: the global switches from
  // config here, and the per-tenant columns at every call (`laneSettingsFor`).
  const lanes = createLaneRegistry({
    db, clock,
    publicLink: ports.publicLink,
    privateShare: ports.privateShare,
    blobStore: ports.blobStore,
    outboundMail: ports.outboundMail,
    lanes: config.lanes,
    sharing: {
      softThreshold: config.limits.shareSoftThreshold,
      pacePerMinute: config.limits.sharePacePerMinute,
    },
  });
  const compose: ComposeConfig = {
    platformMailDomain: config.platformMailDomain,
    appBaseUrl: config.appBaseUrl,
    attachmentMaxBytes: config.limits.attachmentMaxBytes,
    linkAllowlist: config.broadcast.linkAllowlist,
    cancelWindowSeconds: config.broadcast.cancelWindowSeconds,
  };

  const handlers: JobHandlers = {
    process_inbound: processInboundHandler(pipeline),
    send_mail: sendMailHandler({
      db, clock, outboundMail: ports.outboundMail, platformMailDomain: config.platformMailDomain,
      blobStore: ports.blobStore,
    }),
    deliver_file: deliverFileHandler({
      db, queue, clock, lanes,
      attachmentMaxBytes: config.limits.attachmentMaxBytes,
      softThreshold: config.limits.shareSoftThreshold,
      pacePerMinute: config.limits.sharePacePerMinute,
    }),
    send_broadcast: sendBroadcastHandler({
      db, queue, clock, logger, outboundMail: ports.outboundMail, compose,
      pace: {
        windowStartHour: config.broadcast.windowStartHour,
        configDailyCap: config.broadcast.dailyCap,
        sendBatch: config.broadcast.sendBatch,
        staleSendingMinutes: config.broadcast.staleSendingMinutes,
        maxSendAttempts: config.broadcast.maxSendAttempts,
      },
    }),
    apply_delivery_event: applyDeliveryEventHandler({
      db, clock, logger, bounceSuppressionDays: config.broadcast.bounceSuppressionDays,
    }),
    purge_pending_subscribers: purgePendingSubscribersHandler({ db, logger }),
    purge_raw_inbound: purgeRawInboundHandler({ db, logger }),
    purge_webhook_nonces: purgeWebhookNoncesHandler({ db, logger }),
    purge_outbound_sends: purgeOutboundSendsHandler({
      db, logger, ttlDays: config.limits.outboundSendsTtlDays,
    }),
  };

  const worker = createWorker({
    queue, handlers, logger, clock,
    // The lease holder's name (E2). `hostname:pid` is unique per process, which is what makes it
    // a usable fencing token: a restarted process never inherits the dead one's identity.
    workerId: `${hostname()}:${process.pid}`,
    batchSize: config.worker.batchSize,
    idleMs: config.worker.idleMs,
    staleAfterMs: config.worker.staleAfterMs,
  });

  const http = createServer({ logger, maxBodyBytes: config.inbound.maxBodyBytes });
  registerInboundWebhook(http, {
    db, queue, clock, logger,
    inboundMail: ports.inboundMail,
    pathSecret: config.inbound.webhookPathSecret,
    rawInboundTtlDays: config.limits.rawInboundTtlDays,
  });
  registerDeliveryWebhook(http, {
    db, queue, clock, logger,
    outboundMail: ports.outboundMail,
    pathSecret: config.delivery.webhookPathSecret,
  });
  registerOneClickUnsubscribe(http, { db, queue, clock, logger });

  return {
    config, db, ports, clock, logger, queue, worker, http, pipeline, lanes, compose,
    inboundWebhookPath: `/hooks/inbound/${config.inbound.webhookPathSecret}`,
    deliveryWebhookPath: `/hooks/delivery/${config.delivery.webhookPathSecret}`,

    async listen() {
      if (config.role === 'web' || config.role === 'both') {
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
