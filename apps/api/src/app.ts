/**
 * apps/api/src/app.ts — `createApp({ config, ports, db, clock })` (architecture §7.4).
 *
 * Everything the process needs is assembled here from injected pieces, so a test can call
 * `createApp` directly with fake ports and a controllable clock: no HTTP server, no network and
 * no wall clock in a unit or acceptance test. `ROLE` decides only what is STARTED, never what is
 * BUILT — the same object graph exists in `web`, `worker` and `both`, which is what stops a
 * worker-only bug from being invisible in a web-only test.
 */
import { assertKeyringCoversDatabase } from './domain/import/keyring.ts';
import { assertProviderIdKeysCoverDatabase } from './domain/assistant/keyring.ts';
import type { Config } from './config.ts';
import type { Db } from './db/pool.ts';
import type { Clock } from './lib/clock.ts';
import { systemClock } from './lib/clock.ts';
import { createLogger, silentLogger, type Logger } from './lib/logger.ts';
import type { BuiltPorts } from './composition.ts';
import type { DriveConnectDeps } from './domain/integrations/driveConnect.ts';
import { revokeStorageCredentialHandler } from './jobs/handlers/revokeStorageCredential.ts';
import { customerCredentialCheckHandler } from './jobs/handlers/customerCredentialCheck.ts';
import { createQueue, type Queue } from './jobs/queue.ts';
import { checkPlanCapacity } from './domain/delivery/planCapacity.ts';
import { createWorker, type JobHandlers, type Worker } from './jobs/worker.ts';
import { processInboundHandler } from './jobs/handlers/processInbound.ts';
import { sendMailHandler } from './jobs/handlers/sendMail.ts';
import { sendBroadcastHandler } from './jobs/handlers/sendBroadcast.ts';
import { sendOwnerTestHandler } from './jobs/handlers/sendOwnerTest.ts';
import { applyDeliveryEventHandler } from './jobs/handlers/applyDeliveryEvent.ts';
import {
  purgeAssistantConversationsHandler, purgeJobsHandler, purgeOauthAuthorizationsHandler, purgeOutboundSendsHandler,
  purgePendingSubscribersHandler, purgeRateCountersHandler, purgeRawInboundHandler,
  purgeWebhookNoncesHandler,
} from './jobs/handlers/purge.ts';
import { importCommitHandler, importParseHandler, purgeImportRowsHandler, releaseHeldImportsHandler } from './jobs/handlers/importJobs.ts';
import { makeCommitGate } from './domain/import/service.ts';
import type { ImportDeps } from './domain/import/service.ts';
import { deliverFileHandler } from './jobs/handlers/deliverFile.ts';
import { laneCanaryHandler } from './jobs/handlers/laneCanary.ts';
import { createDefaultCanaryFetch } from './domain/delivery/canary.ts';
import { createLaneRegistry, type LaneRegistry } from './domain/delivery/lanes.ts';
import { createServer, type AppServer } from './http/server.ts';
import { registerInboundWebhook } from './http/routes/webhooks.inbound.ts';
import { registerDeliveryWebhook } from './http/routes/webhooks.delivery.ts';
import { registerOneClickUnsubscribe } from './http/routes/unsubscribe.oneclick.ts';
import { registerPublicForms } from './http/routes/forms.public.ts';
import { syncPreferenceGroupsHandler } from './jobs/handlers/preferences.ts';
import { creditFormYesHandler, joinFormGroupsHandler, processFormSignupHandler } from './jobs/handlers/forms.ts';
import { isSecureOrigin } from './http/cookies.ts';
import type { ComposeConfig } from './domain/broadcast/compose.ts';
import { registerRoutes } from './http/kernel.ts';
import { createAssistantRuntime } from './domain/assistant/runtime.ts';
import type { AssistantRuntime } from './domain/assistant/runtime.ts';
import { API_ROUTES } from './http/routes.manifest.ts';
import { registerWebapp } from './http/routes/webapp.ts';
import { newSubscribersNoticeHandler } from './jobs/handlers/newSubscribersNotice.ts';
import { sendDashboardMailHandler } from './jobs/handlers/sendDashboardMail.ts';
import { sendOwnerDigestHandler } from './jobs/handlers/digest.ts';
import { scheduleOwnerDigests } from './domain/digest/schedule.ts';
import { sweepAutomations } from './domain/automations/service.ts';
import { rescueStalled } from './domain/jobs/rescue.ts';
import { meteredOutbound } from './domain/delivery/meter.ts';
import { scheduleBillingSteps } from './domain/billing/schedule.ts';
import { billingRenewHandler } from './jobs/handlers/billingRenew.ts';
import { sendOperatorAlertHandler } from './jobs/handlers/sendOperatorAlert.ts';
import { postOperatorWebhookHandler } from './jobs/handlers/postOperatorWebhook.ts';
import { deliverWebhookHandler, purgeApiRecordsHandler } from './jobs/handlers/webhooks.ts';
import { registerV1Routes } from './http/v1/kernel.ts';
import { V1_ROUTES } from './http/v1/routes.manifest.ts';
import type { PipelineDeps } from './domain/inbound/pipeline.ts';
import { isDatabaseUnreachable } from './db/pool.ts';
import { hostname } from 'node:os';
import { resolve } from 'node:path';

export type App = {
  config: Config;
  db: Db;
  ports: BuiltPorts;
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
  /** The assistant runtime the routes use; exposed so a test can drive the production wiring (critic 95 n-2). */
  assistant: AssistantRuntime;
  /** Everything that must be true BEFORE anything starts; throws `ConfigError` (exit 78 in main.ts). */
  preflight: () => Promise<void>;
  listen: (opts?: ListenOptions) => Promise<void>;
  close: () => Promise<void>;
};

export type CreateAppOptions = {
  config: Config;
  db: Db;
  ports: BuiltPorts;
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

export type ListenOptions = {
  /** Backoff for re-running the keyring preflight while the database is unreachable at boot. */
  retry?: { initialMs?: number; maxMs?: number };
  /** Called when a RETRIED preflight runs and fails (a missing key): the process must exit. */
  onFatal?: (err: unknown) => void;
};

export function createApp(options: CreateAppOptions): App {
  const { config, db } = options;
  const clock = options.clock ?? systemClock;
  const logger = options.logger
    ?? (config.logLevel === 'silent' ? silentLogger() : createLogger({ level: config.logLevel }));

  const queue = createQueue(db, clock);
  // Every sender below gets the metered port: the daily limit counts everything the provider is given.
  const ports: BuiltPorts = { ...options.ports, outboundMail: meteredOutbound(options.ports.outboundMail, { db, clock, logger }) };

  const pipeline: PipelineDeps = {
    db, queue, clock, logger,
    config: {
      platformMailDomain: config.platformMailDomain,
      rate: config.rate,
      quarantineAuditCeiling: config.rate.quarantineAuditCeiling,
      pendingSubscriberTtlDays: config.limits.pendingSubscriberTtlDays,
      consentRetentionYears: config.limits.consentRetentionYears,
      authresultsVerified: config.inbound.authresultsVerified,
      authservId: config.inbound.authservId,
      alertQuarantineRateThreshold: config.alerts.quarantineRateThreshold,
      alertWindowSeconds: config.alerts.windowSeconds,
      imports: { thresholds: config.imports.breaker, hmac: config.imports.contactHmac },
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
    // RT5-06 (`docs/review/33-red-team-drive.md`): the Sharing Engine raises
    // `integration.drive_unavailable` through the SAME operator-alert chokepoint as everything
    // else, which needs the queue built above and the same dedupe window every other alert uses.
    queue, alertWindowSeconds: config.alerts.windowSeconds, logger,
  });
  const compose: ComposeConfig = {
    platformMailDomain: config.platformMailDomain,
    appBaseUrl: config.appBaseUrl,
    attachmentMaxBytes: config.limits.attachmentMaxBytes,
    linkAllowlist: config.broadcast.linkAllowlist,
    cancelWindowSeconds: config.broadcast.cancelWindowSeconds,
    billingEnabled: config.billing.enabled,
    picturesSupported: ports.outboundMail.senderCapabilities().inlinePictures === true,
  };

  const imports: ImportDeps = {
    queue, blobStore: ports.blobStore, scanner: ports.fileScanner, clock, cfg: config.imports,
    platformMailDomain: config.platformMailDomain, consentRetentionYears: config.limits.consentRetentionYears,
    pendingTtlDays: config.limits.pendingSubscriberTtlDays, billingEnabled: config.billing.enabled,
    alertWindowSeconds: config.alerts.windowSeconds,
  };

  const handlers: JobHandlers = {
    import_parse: importParseHandler({ db, imports }),
    import_commit: importCommitHandler({ db, imports }),
    release_held_imports: releaseHeldImportsHandler({ db, imports }),
    purge_import_rows: purgeImportRowsHandler({ db, imports, logger }),
    purge_assistant_conversations: purgeAssistantConversationsHandler({
      db, logger, clock, retentionDays: config.assistant.conversationRetentionDays,
    }),
    process_inbound: processInboundHandler(pipeline),
    process_form_signup: processFormSignupHandler({ db, queue, clock, logger, platformMailDomain: config.platformMailDomain, pendingTtlDays: config.limits.pendingSubscriberTtlDays }),
    join_form_groups: joinFormGroupsHandler({ db, queue, clock }),
    sync_preference_groups: syncPreferenceGroupsHandler({ db, queue, clock }),
    credit_form_yes: creditFormYesHandler({ db, clock }),
    send_mail: sendMailHandler({
      db, clock, outboundMail: ports.outboundMail, platformMailDomain: config.platformMailDomain,
      blobStore: ports.blobStore,
      pendingTtlDays: config.limits.pendingSubscriberTtlDays,
      billingEnabled: config.billing.enabled, restPause: config.broadcast.restPause,
      imports: {
        queue, commitEnabled: config.imports.commitEnabled, hmac: config.imports.contactHmac,
        thresholds: config.imports.breaker, alertWindowSeconds: config.alerts.windowSeconds,
      },
    }),
    deliver_file: deliverFileHandler({
      db, queue, clock, lanes,
      attachmentMaxBytes: config.limits.attachmentMaxBytes,
      softThreshold: config.limits.shareSoftThreshold,
      pacePerMinute: config.limits.sharePacePerMinute,
    }),
    send_owner_test: sendOwnerTestHandler({
      db, clock, outboundMail: ports.outboundMail, compose, lanes, blobStore: ports.blobStore,
    }),
    send_broadcast: sendBroadcastHandler({
      db, queue, clock, logger, outboundMail: ports.outboundMail, compose,
      lanes, blobStore: ports.blobStore, alertWindowSeconds: config.alerts.windowSeconds,
      pace: {
        windowStartHour: config.broadcast.windowStartHour,
        configDailyCap: config.broadcast.dailyCap,
        reservePercent: config.broadcast.reservePercent,
        sendBatch: config.broadcast.sendBatch,
        staleSendingMinutes: config.broadcast.staleSendingMinutes,
        maxSendAttempts: config.broadcast.maxSendAttempts,
      },
      restPause: config.broadcast.restPause,
    }),
    apply_delivery_event: applyDeliveryEventHandler({
      db, clock, logger, bounceSuppressionDays: config.broadcast.bounceSuppressionDays,
      queue, alertWindowSeconds: config.alerts.windowSeconds, breaker: config.imports.breaker,
    }),
    // Platform-to-owner mail: the link-free reset and reply-to verification codes (Phase 3).
    send_dashboard_mail: sendDashboardMailHandler({
      appBaseUrl: config.appBaseUrl, db, clock, outboundMail: ports.outboundMail, platformMailDomain: config.platformMailDomain,
      billingEnabled: config.billing.enabled, restPause: config.broadcast.restPause,
    }),
    new_subscribers_notice: newSubscribersNoticeHandler({ db, queue, clock }),
    purge_pending_subscribers: purgePendingSubscribersHandler({ db, logger, clock }),
    purge_raw_inbound: purgeRawInboundHandler({ db, logger, clock }),
    purge_webhook_nonces: purgeWebhookNoncesHandler({
      db, logger, clock, retentionSeconds: config.inbound.webhookNonceRetentionSeconds,
    }),
    purge_outbound_sends: purgeOutboundSendsHandler({
      db, logger, clock, ttlDays: config.limits.outboundSendsTtlDays, blobStore: ports.blobStore,
    }),
    // D9: the owner's daily digest — see `jobs/handlers/digest.ts`'s header.
    send_owner_digest: sendOwnerDigestHandler({ db, queue, appBaseUrl: config.appBaseUrl }),
    // Fix-round-4 follow-up: the `jobs` table's own retention (`docs/progress.md`).
    purge_jobs: purgeJobsHandler({
      db, logger, clock, ttlDays: config.limits.jobsTtlDays, purgeIntervalMs: config.worker.purgeIntervalMs,
    }),
    // RT4-07 (fix round 7B): rate_counters retention — migration 0009 defined the sweep,
    // nothing scheduled it until now.
    purge_rate_counters: purgeRateCountersHandler({
      db, logger, clock, ttlHours: config.limits.rateCountersTtlHours,
    }),
    // S-6 (critic) / advisor memo §5: the delivery-lane canary.
    lane_canary: laneCanaryHandler({
      db, clock, logger,
      publicLink: ports.publicLink, privateShare: ports.privateShare, outboundMail: ports.outboundMail,
      blobStore: ports.blobStore, platformMailDomain: config.platformMailDomain,
      lanes: config.lanes, recipientEmail: config.canary.recipientEmail,
      throughputFloorKBps: config.canary.throughputFloorKBps,
      fetch: createDefaultCanaryFetch(config.canary.fetchProxyUrl, {
        allowedHosts: config.canary.fetchAllowedHosts,
      }),
    }),
    // S-3 (`docs/review/25-critic.md`): operator alerting. Both handlers are always registered —
    // `sendOperatorAlertHandler` writes the audit row unconditionally and only SENDS when
    // `operatorEmail`/`webhookConfigured` says so, and `post_operator_webhook` simply never gets
    // enqueued when no webhook URL is configured (see that handler for why it is its own job).
    send_operator_alert: sendOperatorAlertHandler({
      db, queue, outboundMail: ports.outboundMail, platformMailDomain: config.platformMailDomain,
      operatorEmail: config.alerts.operatorEmail, webhookConfigured: config.alerts.webhookUrl !== null,
    }),
    ...(config.alerts.webhookUrl && config.alerts.webhookSecret ? {
      post_operator_webhook: postOperatorWebhookHandler({
        webhookUrl: config.alerts.webhookUrl, webhookSecret: config.alerts.webhookSecret, clock,
      }),
    } : {}),
    // Drive connection tier — always registered (cheap: no-ops the moment there is nothing to
    // revoke/check) so a deployment that flips GOOGLE_CONNECT_ENABLED on later needs no worker
    // redeploy; the routes that ENQUEUE these jobs are themselves gated on the flag.
    revoke_storage_credential: revokeStorageCredentialHandler({
      db, clock, logger, queue, kms: ports.kms, oauth: ports.driveOAuth,
      alertWindowSeconds: config.alerts.windowSeconds,
    }),
    customer_credential_check: customerCredentialCheckHandler({
      db, clock, logger, queue, kms: ports.kms, oauth: ports.driveOAuth,
      quota: ports.driveQuota, quotaHeadroomBytes: config.driveConnect.quotaHeadroomBytes,
      alertWindowSeconds: config.alerts.windowSeconds,
    }),
    deliver_webhook: deliverWebhookHandler({ db, clock, queue, kms: ports.webhookKms, http: ports.webhookHttp }),
    purge_api_records: purgeApiRecordsHandler({ db, clock, logger }),
    purge_oauth_authorizations: purgeOauthAuthorizationsHandler({ db, logger, clock }),
    // Subscription billing (§5.1). Registered only when billing is on: with BILLING_ENABLED=false
    // nothing may charge, so there is no handler for a stray job to reach.
    ...(config.billing.enabled ? {
      billing_renew: billingRenewHandler({
        db, payment: ports.payment, vatRateBp: config.billing.vatRateBp, clock, logger,
      }),
    } : {}),
  };

  const worker = createWorker({
    queue, handlers, logger, clock,
    // The lease holder's name (E2). `hostname:pid` is unique per process, which is what makes it
    // a usable fencing token: a restarted process never inherits the dead one's identity.
    workerId: `${hostname()}:${process.pid}`,
    batchSize: config.worker.batchSize,
    idleMs: config.worker.idleMs,
    staleAfterMs: config.worker.staleAfterMs,
    // C-2: the four retention purge kinds, scheduled beside the reaper — see `jobs/worker.ts`'s
    // file header for why a scheduler cannot itself be a job.
    purgeIntervalMs: config.worker.purgeIntervalMs,
    purgeKinds: [
      'purge_pending_subscribers', 'purge_raw_inbound', 'purge_webhook_nonces', 'purge_outbound_sends',
      'purge_jobs',
      // RT4-07 (fix round 7B): the fifth (sixth, with purge_jobs) kind — was defined in SQL
      // since migration 0009 and scheduled by nothing; see `jobs/handlers/purge.ts`'s own comment.
      'purge_rate_counters',
      // Drive connection tier: harmless (a no-op DELETE) even when the flag is off, exactly like
      // the four original purges above — no reason to condition a silent sweep on the feature flag.
      'purge_oauth_authorizations',
      // FT-2: staged rows 72h, held list 30 days, committed rows 24h after the last invite, tombstones 24 months.
      'purge_import_rows',
      // FT-2 Phase 4: assistant conversations past their retention (doc 20 §6.8).
      'purge_assistant_conversations',
      'purge_api_records',
    ],
    // An account may keep four of the twenty places busy, and start ten a second on average.
    sideLane: { kind: 'deliver_webhook', size: 20, perTenant: 4, perMinute: 600 },
    // D9: same tick-driven-scheduler shape as the purge kinds above, but per-tenant local-hour
    // scheduling needs its own decision function rather than a shared window index — see
    // `domain/digest/schedule.ts`'s header.
    digestCheckIntervalMs: config.worker.digestCheckIntervalMs,
    scheduleDigests: (now) => scheduleOwnerDigests(db, queue, now),
    automationCheckIntervalMs: config.broadcast.automationCheckIntervalMs,
    rescueCheckIntervalMs: config.broadcast.rescueCheckIntervalMs,
    rescueStalled: async (now) => {
      await rescueStalled(db, queue, now, {
        alertWindowSeconds: config.alerts.windowSeconds,
        onError: (tenantId, err) => logger.error({ tenantId, err: err instanceof Error ? err.message : String(err) }, 'rescue.failed'),
      });
    },
    sweepAutomations: (now) => sweepAutomations(db, queue, now, {
      billingEnabled: config.billing.enabled, restPause: config.broadcast.restPause, alertWindowSeconds: config.alerts.windowSeconds,
      onError: (tenantId, err, automationId) => logger.error({ tenantId, automationId, err: err instanceof Error ? err.message : String(err) }, 'automations.sweep_failed'),
    }),
    ...(config.billing.enabled ? {
      billingCheckIntervalMs: config.billing.checkIntervalMs,
      scheduleBilling: async (now: Date) => { await scheduleBillingSteps(db, queue, now); },
    } : {}),
    // S-6 (critic): the delivery-lane canary — SEPARATE interval/switch from the purges above,
    // default OFF (`config.canary.intervalMs` is 0 unless an operator sets `CANARY_INTERVAL_MS`).
    // See `jobs/worker.ts`'s `canaryIntervalMs` option comment for why this is not just another
    // `purgeKinds` entry: a canary has real, observable provider side effects a silent purge
    // sweep does not.
    canaryIntervalMs: config.canary.intervalMs,
    // §5.3: the per-customer credential check rides the SAME window-keyed mechanism and the SAME
    // default-off switch as the lane canary — a real provider call (Google's token endpoint), so
    // it inherits `lane_canary`'s "an operator deliberately enables this" contract rather than
    // getting its own always-on interval. Gated additionally on the feature flag: scheduling it
    // while GOOGLE_CONNECT_ENABLED=false would just enumerate zero rows forever, harmlessly, but
    // there is no reason to pay even that when the tier is off.
    canaryKinds: config.driveConnect.enabled ? ['lane_canary', 'customer_credential_check'] : ['lane_canary'],
    // S-3: reaper/tick-failure alerting — see `jobs/worker.ts`'s `alerts` option doc comment.
    alerts: { windowSeconds: config.alerts.windowSeconds },
    // Should-fix 2: only meaningful when `tick()` actually runs (ROLE=worker|both, via
    // `listen()`'s `worker.start()` below) — see `jobs/worker.ts`'s option doc comment.
    livenessFilePath: config.worker.livenessFilePath,
  });

  // Boot preflight state. False in every test that calls `inject` without `listen()`; `listen()` sets
  // it only on the path where the datastore was unreachable at boot (see `listen` below).
  let preflightPending = false;
  let closing = false;
  let retryTimer: NodeJS.Timeout | null = null;

  const http = createServer({
    logger, maxBodyBytes: config.inbound.maxBodyBytes,
    secureOrigin: isSecureOrigin(config), trustProxy: config.trustProxy,
    db, role: config.role, workerStatus: { lastTickAt: () => worker.lastTickAt() },
    ready: () => !preflightPending,
  });
  registerInboundWebhook(http, {
    db, queue, clock, logger,
    inboundMail: ports.inboundMail,
    pathSecret: config.inbound.webhookPathSecret,
    rawInboundTtlDays: config.limits.rawInboundTtlDays,
  });
  registerDeliveryWebhook(http, {
    db, queue, clock, logger,
    providers: ports.outboundProviders,
    pathSecret: config.delivery.webhookPathSecret,
    alertWindowSeconds: config.alerts.windowSeconds,
  });
  registerOneClickUnsubscribe(http, { db, queue, clock, logger });
  registerPublicForms(http, { db, queue, clock, logger, blobStore: ports.blobStore, sessionSecret: config.sessionSecret,
    platformMailDomain: config.platformMailDomain, pendingTtlDays: config.limits.pendingSubscriberTtlDays });

  // The dashboard API. Every entry comes from the manifest, which is what makes the AC-D2
  // isolation test table-driven and what makes `test/arch/routes.test.ts` able to fail the build
  // on a route registered anywhere else (architecture §5, §8).
  // Drive connection tier's route deps — always built (cheap, no I/O) so `handleCallback`'s own
  // state-machine work is identical whether or not the flag is on; the ROUTES themselves 404 on
  // `config.driveConnect.enabled === false` (security review #11), never this object's absence.
  const driveConnect: DriveConnectDeps = {
    db, clock, queue, oauth: ports.driveOAuth, kms: ports.kms,
    pkceSecret: config.driveConnect.pkceSecret, stateTtlSeconds: config.driveConnect.stateTtlSeconds,
    quota: ports.driveQuota, quotaHeadroomBytes: config.driveConnect.quotaHeadroomBytes,
    alertWindowSeconds: config.alerts.windowSeconds,
  };

  const assistant = createAssistantRuntime({ config, db, clock, llm: ports.llm, commitGate: makeCommitGate(db, imports), logger });
  registerRoutes(http, { config, db, clock, logger, queue, ports, lanes, compose, pipeline, driveConnect, imports, assistant, webhookKms: ports.webhookKms }, API_ROUTES);
  // The public API: its own door, its own key, its own list (`http/v1/kernel.ts`).
  registerV1Routes(http, { config, db, clock, logger, queue, ports, lanes, compose, pipeline, driveConnect, imports, assistant, webhookKms: ports.webhookKms }, V1_ROUTES);

  const NIL_UUID = '00000000-0000-0000-0000-000000000000';
  const ASSISTANT_ROLE = 'swenlly_assistant';

  async function keyringPreflight(): Promise<void> {
    // QA B-1: a keyring that lost a key id the database still references refuses to start.
    await assertKeyringCoversDatabase(db, config.imports.contactHmac, clock);
    // The assistant's provider-id keys likewise: dropping one a live conversation records would change that owner's provider ids.
    if (config.providers.llm === 'openai') await assertProviderIdKeysCoverDatabase(db, config.assistant.providerIdKeys);
  }

  /**
   * 97 S-1: every credential the process holds for an enabled feature is opened once at boot. `/healthz` pings only the app
   * pool, so a wrong, missing or unwired `swenlly_assistant` login would otherwise boot green and fail every owner turn.
   * `SELECT 1` needs no grant, and the nil tenant matches no row, so this works under the role's RLS and reads nothing.
   * A connection or authentication failure is rethrown as is, so `listen()` takes its "preflight pending" path (503 `not_ready`);
   * a missing pool is a `ConfigError` (`withAssistant` throws one), which `listen()` turns into exit 78.
   */
  async function assistantLoginPreflight(): Promise<void> {
    if (!config.assistant.enabled) return;
    try {
      await db.withAssistant(NIL_UUID, null, (tx) => tx.query('SELECT 1'));
    } catch (err) {
      if (isDatabaseUnreachable(err)) logger.warn({ err: String(err), role: ASSISTANT_ROLE }, 'boot.assistant_login_unreachable');
      throw err;
    }
  }

  /** The boot interlocks, in one place so `listen()`'s first attempt, its retries and `preflight()` cannot diverge. */
  async function bootPreflight(): Promise<void> {
    await keyringPreflight();
    await assistantLoginPreflight();
  }

  async function preflight(): Promise<void> {
    await ports.outboundMail.preflight?.();
    await bootPreflight();
  }

  async function warnAboutPlanCapacity(): Promise<void> {
    if (!config.billing.enabled) return;
    try {
      const quota = ports.outboundMail.senderCapabilities().dailyBudget;
      for (const w of await checkPlanCapacity(db, { quota, reservePercent: config.broadcast.reservePercent })) {
        logger.warn(w, 'boot.provider_quota_cannot_carry_plans');
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'boot.plan_capacity_check_failed');
    }
  }

  async function startRoles(): Promise<void> {
    await warnAboutPlanCapacity();
    if (config.role === 'worker' || config.role === 'both') {
      worker.start();
      logger.info({ role: config.role }, 'worker.started');
    }
  }

  return {
    config, db, ports, clock, logger, queue, worker, http, pipeline, lanes, compose, assistant,
    inboundWebhookPath: `/hooks/inbound/${config.inbound.webhookPathSecret}`,
    deliveryWebhookPath: `/hooks/delivery/${config.delivery.webhookPathSecret}`,

    preflight,

    async listen(opts: ListenOptions = {}) {
      // R20-3: the provider account's own configuration is checked BEFORE anything starts. For SES
      // this refuses to start if the configuration set would add tracking, or has no bounce/
      // complaint path to us; it throws `ConfigError`, which `main.ts` turns into exit 78. Every
      // adapter that can verify its account implements `preflight`, so the entrance is generic.
      await ports.outboundMail.preflight?.();
      // S-7 (critic) vs QA B-1, both kept. The keyring checks are fail-closed interlocks: nothing
      // that depends on those keys (any request but /healthz, the worker) runs until they pass. But
      // a database that is unreachable or missing is not a failed check — the check could not run —
      // and must be a live process answering /healthz 503, not a boot crash. So: a check that RUNS
      // and fails (ConfigError) rejects here, as before (main.ts exits 78); a connection-level error
      // starts the listener in the "preflight pending" state (all routes but /healthz answer 503, the
      // worker is not started) and retries with backoff until the check can run. If it then fails,
      // `onFatal` fires (main.ts: log, exit 78); if it passes, the app becomes ready.
      let pending = false;
      try {
        await bootPreflight();
      } catch (err) {
        if (!isDatabaseUnreachable(err)) throw err;
        pending = true;
        preflightPending = true;
        logger.warn({ err: String(err) }, 'boot.preflight_pending_database_unreachable');
      }
      if (config.role === 'web' || config.role === 'both') {
        // Registered here rather than at build time: `createApp` is called by every test, and a
        // catch-all route that swallows unmatched paths would change what an API test observes.
        // A listening process is the only context where serving the SPA is the right behaviour.
        await registerWebapp(http, { root: webRoot, logger });
        await http.listen({ port: config.port, host: '0.0.0.0' });
        logger.info({ port: config.port, role: config.role }, 'http.listening');
      }
      if (!pending) { await startRoles(); return; }
      let delay = opts.retry?.initialMs ?? 1000;
      const maxDelay = opts.retry?.maxMs ?? 15000;
      const attempt = async (): Promise<void> => {
        retryTimer = null;
        if (closing) return;
        try {
          await bootPreflight();
        } catch (err) {
          if (closing) return;
          if (isDatabaseUnreachable(err)) {
            delay = Math.min(delay * 2, maxDelay);
            retryTimer = setTimeout(() => { void attempt(); }, delay);
            return;
          }
          logger.error({ err: String(err) }, 'boot.preflight_failed');
          if (opts.onFatal) opts.onFatal(err); else throw err;
          return;
        }
        preflightPending = false;
        logger.info({}, 'boot.preflight_passed');
        await startRoles();
      };
      retryTimer = setTimeout(() => { void attempt(); }, delay);
    },

    async close() {
      closing = true;
      if (retryTimer) clearTimeout(retryTimer);
      await worker.stop();
      await http.close().catch(() => {});
      await db.close();
    },
  };
}
