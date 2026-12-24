/**
 * apps/api/src/jobs/handlers/sendBroadcast.ts — the paced broadcast sender (AC-B1, AC-B3, AC-S4,
 * decision F6).
 *
 * One job per broadcast, re-enqueued for the next window while work remains. The loop:
 *
 *   0  the broadcast is still sendable            cancelled/sent/paused ⇒ stop, no side effect
 *   1  materialise the recipient list (once)      AC-B1 / AC-S4, `domain/broadcast/materialize`
 *   2  skip anyone who left ACTIVE or got suppressed since materialisation
 *   3  compute this window's budget (F6)          0 left ⇒ record the ETA and re-enqueue
 *   4  for each recipient, up to the budget and the per-run batch:
 *        a  claim it (queued → sending), COMMIT   the DB refuses the move for a non-ACTIVE row
 *        b  hand it to the provider               no transaction is open across this call
 *        c  mark sent + write the send log        one transaction, so the log cannot drift
 *   5  nothing left ⇒ `sent`; otherwise re-enqueue for the next window
 *
 * WHY STEP 4a COMMITS BEFORE 4b. Holding a database transaction open across a provider round trip
 * would put a network timeout inside a lock. The cost is that a crash between (b) and (c) leaves a
 * row in `sending`: at-least-once with a BOUNDED duplicate window, as 0010's comment says. The
 * alternative — send first, record after — has the same window and loses the ability to say how
 * many times a person could have received the message. `send_attempts` is the bound.
 *
 * WHY IT IS NOT PARALLEL. At a 300/day cap the queue is nowhere near the bottleneck, and serial
 * execution means a failing acceptance test reproduces in the order the log shows.
 */
import { reserveBroadcastSends } from '../../domain/billing/entitlements.ts';
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import { deferDelayMs, type Queue } from '../queue.ts';
import type { Db, Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import type { BlobStorePort, OutboundMailPort } from '../../ports/types.ts';
import { isProviderError, ProviderSuspendedError, RateLimitedError, TransientError } from '../../lib/errors.ts';
import { raiseOperatorAlertStandalone } from '../../domain/alerts/alerts.ts';
import {
  BREAKER, evaluateBreaker, measureTenant, pauseTenantOutbound, readProviderHalt, recordProviderHalt,
  releaseRecipient,
} from '../../domain/broadcast/outboundGate.ts';
import { audit } from '../../domain/audit/log.ts';
import { raiseAnomaly } from '../../domain/audit/anomalies.ts';
import { noticeAutomationPaused, noticeBroadcastOver, noticeBroadcastStuck, noticeSendingStopped } from '../../domain/mail/ownerNotices.ts';
import { withApprovedIdentity } from '../../domain/tenant/approvedIdentity.ts';
import { findTenantById, type TenantRow } from '../../domain/tenant/resolveAddress.ts';
import { requireAccount } from '../../domain/billing/account.ts';
import { SENDING_STATES } from '../../domain/billing/lifecycle.ts';
import { sendTimeRefusal, type SendTimeRefusal } from '../../domain/broadcast/audience.ts';
import { findBroadcast, type BroadcastRow, type ComposeConfig } from '../../domain/broadcast/compose.ts';
import {
  claimNextRecipient, countRemaining, countSendable, failExhaustedRecipients, heldAtClaim, materializeRecipients,
  skipInactiveRecipients, skipSuppressedRecipients,
} from '../../domain/broadcast/materialize.ts';
import { estimateSend, releaseRoom, reserveRoom, sendingCapacity, type SendingDeps } from '../../domain/delivery/capacity.ts';
import {
  buildBroadcastMessage, recordPaceState, recordSend, recordSendFailure,
} from '../../domain/broadcast/send.ts';
import { pictureWeight } from '../../domain/design/model.ts';
import { loadMessagePictures, PictureMissing } from '../../domain/pictures/service.ts';
import { resolveBroadcastPlaceholders } from '../../domain/broadcast/placeholders.ts';
import { laneSettingsFor } from '../../domain/files/deliver.ts';
import type { LaneRegistry } from '../../domain/delivery/lanes.ts';
import { restUntil } from '../../lib/restTimes.ts';
import { pauseAutomation } from '../../domain/automations/service.ts';
import { applyExits, droppedAtClaim } from '../../domain/automations/sweep.ts';
import { HANDED_OVER_SQL, countHandedOver } from '../../domain/broadcast/received.ts';

export type SendBroadcastDeps = {
  db: Db;
  queue: Queue;
  clock: Clock;
  logger: Logger;
  outboundMail: OutboundMailPort;
  compose: ComposeConfig;
  /** ADV3: resolves `{{swenlly:file:...}}` against the CURRENT lane state, at send time. */
  lanes: LaneRegistry;
  blobStore: BlobStorePort;
  /** R20-5/R20-6: the operator-alert dedupe window (`ALERT_WINDOW_SECONDS`) — one page per window. */
  alertWindowSeconds: number;
  pace: {
    windowStartHour: number;
    configDailyCap: number;
    sendBatch: number;
    staleSendingMinutes: number;
    maxSendAttempts: number;
    reservePercent: number;
  };
  /** `BROADCAST_REST_PAUSE`: wait out Shabbat and the festivals. */
  restPause: boolean;
};

export type SendBroadcastPayload = { broadcastId: string };

/** How long a broadcast waits before re-reading a stop switch. A halt is urgent to clear; a tenant
 *  pause needs an operator's review first, so it is re-read less often. */
const LAPSED_RECHECK_MS = 3_600_000;
const HALT_RECHECK_MS = 15 * 60_000;
const TENANT_PAUSE_RECHECK_MS = 60 * 60_000;

export function sendBroadcastHandler(deps: SendBroadcastDeps): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as SendBroadcastPayload;
    if (!payload?.broadcastId || !job.tenantId) {
      throw new Error('send_broadcast: payload must carry broadcastId, and the job a tenantId');
    }
    const at = deps.clock.now();
    const tenantId = job.tenantId;

    const tenant = await deps.db.withSystem((tx) => findTenantById(tx, tenantId));
    if (!tenant) throw new Error(`send_broadcast: tenant ${tenantId} no longer exists`);

    const log = deps.logger.child({ tenantId, broadcastId: payload.broadcastId, jobKind: 'send_broadcast' });

    // ---- 0. still sendable? -----------------------------------------------------------------
    const start = await deps.db.withTenant(tenantId, async (tx) => {
      const broadcast = await findBroadcast(tx, tenantId, payload.broadcastId);
      if (!broadcast) return null;
      if (['cancelled', 'sent', 'paused', 'failed'].includes(broadcast.status)) return { broadcast, go: false };
      // A step whose automation was paused is a draft again: people already queued wait for the automation to resume.
      if (broadcast.automationId !== null && broadcast.status !== 'sending') return { broadcast, go: false };
      return { broadcast, go: true };
    });
    if (!start) throw new Error(`send_broadcast: broadcast ${payload.broadcastId} no longer exists`);
    if (!start.go) {
      log.info({ status: start.broadcast.status }, 'broadcast.not_sendable');
      return;
    }

    // The owner chose a time: a job that arrives early (a redelivery, a clock step) waits for it.
    if (start.broadcast.status === 'scheduled' && start.broadcast.scheduledAt !== null && start.broadcast.scheduledAt > at) {
      await holdUntil(deps, tenantId, payload.broadcastId, at, start.broadcast.scheduledAt.getTime() - at.getTime());
      return;
    }

    // Shabbat and festivals. Checked before every batch, so a paced send stops for it midway and picks up after it.
    const rest = deps.restPause ? restUntil(at) : null;
    if (rest !== null || start.broadcast.heldUntil !== null) {
      await deps.db.withTenant(tenantId, (tx) => tx.query(
        `UPDATE broadcasts SET held_until = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, payload.broadcastId, rest]));
    }
    if (rest !== null) {
      log.info({ until: rest.toISOString() }, 'broadcast.held_rest');
      await holdUntil(deps, tenantId, payload.broadcastId, at, rest.getTime() - at.getTime());
      return;
    }

    // The provider said wait: a job that comes early (a sweep, a resume) waits too, without asking the provider.
    const refusedUntil = await deps.db.withTenant(tenantId, async (tx) => (await tx.query<{ until: Date }>(
      `SELECT waiting_until AS until FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND waiting_reason = 'refused' AND waiting_until > $3`,
      [tenantId, payload.broadcastId, at])).rows[0]?.until ?? null);
    if (refusedUntil !== null) {
      await reEnqueue(deps, tenantId, payload.broadcastId, refusedUntil, `send_broadcast:${payload.broadcastId}:hold:${refusedUntil.toISOString()}`);
      return;
    }

    // ---- 0b. the stop switches (R20-5, R20-6) --------------------------------------------------
    // Before ANY side effect: a broadcast held here has not claimed, materialised or sent anything.
    if (await holdIfStopped(deps, tenant, payload.broadcastId, at, log)) return;

    // ---- 1-2. materialise, then prune ------------------------------------------------------
    const prepared = await deps.db.withTenant(tenantId, async (tx) => {
      let broadcast = (await findBroadcast(tx, tenantId, payload.broadcastId))!;
      if (['cancelled', 'sent', 'paused', 'failed'].includes(broadcast.status)) return { stopped: true as const, broadcast };
      if (broadcast.automationId !== null) {
        // The automation's row lock first (the sweep and a pause take it too), then the row as it is under that lock.
        await tx.query(`SELECT 1 FROM automations WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE`, [tenantId, broadcast.automationId]);
        broadcast = (await findBroadcast(tx, tenantId, payload.broadcastId))!;
        if (broadcast.status !== 'sending') return { stopped: true as const, broadcast };
        // A message can wait a whole festival here. Whoever asked for the file, or joined the group that ends the series, in between gets nothing.
        await applyExits(tx, tenantId, broadcast.automationId!, at);
        // A lapsed account sends nothing new, and an automation's queue is never "already sending": it waits for payment.
        if (deps.compose.billingEnabled && !SENDING_STATES.includes((await requireAccount(tx, tenantId)).state)) {
          return { stopped: true as const, broadcast, lapsed: true as const };
        }
      }
      // CR-2: the group's membership is locked FOR SHARE for the rest of THIS transaction, so the check below
      // and the materialisation read one snapshot: a member change waits for it (its trigger needs the group row).
      if (broadcast.materializedAt === null && broadcast.audienceKind === 'group' && broadcast.audienceGroupId !== null) {
        await tx.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND id = $2 FOR SHARE`, [tenantId, broadcast.audienceGroupId]);
        broadcast = (await findBroadcast(tx, tenantId, payload.broadcastId))!;
      }
      // P2-4a: the gate's owner and audience checks, again, at send time, in the transaction that materialises.
      // A refusal PAUSES the broadcast (nothing is sent, the owner can cancel it), is audited and told to the
      // owner; it never guesses. The owner check runs on every run; the audience checks only before the list exists.
      const refusal = await sendTimeRefusal(tx, {
        tenantId, broadcastId: broadcast.id, audienceKind: broadcast.audienceKind, audienceGroupId: broadcast.audienceGroupId,
        isSelfTest: broadcast.isSelfTest, materialized: broadcast.materializedAt !== null, at,
      }, countSendable);
      if (refusal && broadcast.automationId !== null) {
        const paused = await pauseAutomation(tx, { tenantId, id: broadcast.automationId, at, actorUserId: null, reason: refusal });
        if (paused && refusal !== 'owner_inactive') {
          const a = await tx.query<{ name: string }>(`SELECT name FROM automations WHERE tenant_id = $1 AND id = $2`, [tenantId, broadcast.automationId]);
          await noticeAutomationPaused(tx, deps.queue, tenant, broadcast.automationId, a.rows[0]?.name ?? '', refusal, at);
        }
        return { stopped: true as const, broadcast };
      }
      if (refusal) {
        await pauseForRefusal(deps, tx, tenant, broadcast, refusal, at);
        return { stopped: true as const, broadcast };
      }
      // The plan is asked again when a message leaves: it may have been scheduled in another billing period, for a list
      // that has grown since. The reservation moves to the period it is really sent in.
      if (deps.compose.billingEnabled && !broadcast.isSelfTest && broadcast.materializedAt === null) {
        const reserved = await reserveBroadcastSends(tx, { tenantId, broadcastId: broadcast.id, at, audienceGroupId: broadcast.audienceKind === 'group' ? broadcast.audienceGroupId : null });
        if (!reserved.ok) {
          await pauseForRefusal(deps, tx, tenant, broadcast, 'plan_limit', at);
          return { stopped: true as const, broadcast };
        }
      }
      if (broadcast.materializedAt === null) {
        await materializeRecipients(tx, {
          tenantId, broadcastId: broadcast.id, isSelfTest: broadcast.isSelfTest, at,
          // The group the owner saved on the row (M6), never anything from a request.
          audienceGroupId: broadcast.audienceKind === 'group' ? broadcast.audienceGroupId : null,
        });
      }
      const skippedInactive = await skipInactiveRecipients(tx, tenantId, broadcast.id);
      const skippedSuppressed = await skipSuppressedRecipients(tx, tenantId, broadcast.id, at);
      // A row that is counted as remaining but can never be claimed again would stall the
      // broadcast forever. Retire it here, before anything counts on `remaining` meaning "work
      // that can still be done".
      await failExhaustedRecipients(tx, tenantId, broadcast.id, at, {
        staleAfter: new Date(at.getTime() - deps.pace.staleSendingMinutes * 60_000),
        maxAttempts: deps.pace.maxSendAttempts,
      });

      if (broadcast.status === 'scheduled') {
        await tx.query(
          `UPDATE broadcasts SET status='sending', started_at=COALESCE(started_at,$3)
            WHERE tenant_id=$1 AND id=$2 AND status='scheduled'`, [tenantId, broadcast.id, at]);
        await audit(tx, {
          tenantId, action: 'broadcast.started', decision: 'accepted', actorType: 'system',
          broadcastId: broadcast.id, detail: { recipients: await countRemaining(tx, tenantId, broadcast.id) },
        });
      }
      const remaining = await countRemaining(tx, tenantId, broadcast.id);
      return { broadcast: (await findBroadcast(tx, tenantId, broadcast.id))!, remaining, skippedInactive, skippedSuppressed };
    });

    if ('stopped' in prepared) {
      if ('lapsed' in prepared) await holdUntil(deps, tenantId, payload.broadcastId, at, LAPSED_RECHECK_MS);
      log.info({ status: 'paused' }, 'broadcast.send_refused');
      return;
    }

    // ---- 3. this window's budget (F6) -------------------------------------------------------
    // Everything the provider was given counts, not only mailings (`domain/delivery/capacity.ts`).
    const sending: SendingDeps = {
      db: deps.db, outboundMail: deps.outboundMail, billingEnabled: deps.compose.billingEnabled ?? false, windowStartHour: deps.pace.windowStartHour,
      configDailyCap: deps.pace.configDailyCap, reservePercent: deps.pace.reservePercent,
    };
    const capacity = await sendingCapacity(sending, tenantId, at, prepared.broadcast.id);
    const estimate = estimateSend(capacity, prepared.remaining, at, 0);
    const plan = { budget: capacity.roomToday, nextWindowAt: capacity.windowEndsAt };

    if (prepared.remaining === 0) {
      await complete(deps, tenant, prepared.broadcast, at);
      log.info({ skipped: prepared.skippedInactive + prepared.skippedSuppressed }, 'broadcast.completed');
      return;
    }

    await deps.db.withTenant(tenantId, (tx) => recordPaceState(tx, tenantId, prepared.broadcast.id, {
      cap: capacity.dailyLimit,
      nextWindowAt: plan.nextWindowAt,
      estimatedCompletionAt: estimate.finishAt,
    }));

    // Another batch holds the room right now and may give some back: look again soon, not tomorrow.
    if (plan.budget === 0 && capacity.held > 0) {
      await lookAgainSoon(deps, tenantId, prepared.broadcast.id);
      return;
    }

    if (plan.budget === 0) {
      await pauseUntilNextWindow(deps, tenantId, prepared.broadcast, plan.nextWindowAt, at, prepared.remaining);
      log.info({ nextWindowAt: plan.nextWindowAt.toISOString(), remaining: prepared.remaining }, 'broadcast.paced');
      return;
    }

    // ---- 4. send, up to the budget and the per-run batch -------------------------------------
    const staleAfter = new Date(at.getTime() - deps.pace.staleSendingMinutes * 60_000);
    const holdMs = deps.pace.staleSendingMinutes * 60_000;
    // Taken BEFORE anyone is claimed, given back after the batch: two workers never spend the same room.
    const hold = await reserveRoom(sending, tenantId, at, Math.min(plan.budget, deps.pace.sendBatch, prepared.remaining), holdMs);
    if (hold.id === null) {
      await lookAgainSoon(deps, tenantId, prepared.broadcast.id);
      return;
    }
    const holdId = hold.id;
    const allowance = hold.n;
    let sent = 0;
    let failed = 0;
    try {

    // ADV3, at SEND time rather than at compose time: `buildBroadcastMessage` (send.ts) never
    // called `resolveLanePlaceholders`, so a stored `{{swenlly:file:...}}` token reached every
    // recipient as literal text — the bug this resolves. Resolved ONCE per batch, not once per
    // recipient: the placeholder text does not vary by recipient, only the footer does, and a
    // multi-day paced send (F6) re-resolves on its NEXT batch, so a kill switch flipped mid-send
    // is honoured within one window rather than needing the draft to be re-saved.
    const tenantLanes = { ...laneSettingsFor(tenant, { attachmentMaxBytes: deps.compose.attachmentMaxBytes }), carriedBytes: pictureWeight(prepared.broadcast.design) };
    const resolved = allowance > 0
      ? await deps.db.withTenant(tenantId, (tx) => resolveBroadcastPlaceholders(
          tx, tenantId, tenantLanes, { registry: deps.lanes, blobStore: deps.blobStore },
          prepared.broadcast.bodyText, prepared.broadcast.bodyHtml))
      : null;
    const resolvedBroadcast: BroadcastRow = {
      ...prepared.broadcast, ...(resolved ? { bodyText: resolved.bodyText, bodyHtml: resolved.bodyHtml } : {}),
    };

    // The sender details the owner approved this message with, not what the business has been renamed to since.
    const sender = withApprovedIdentity(tenant, prepared.broadcast.approvedIdentity);

    // Before anyone is claimed: a picture that is missing or changed stops the whole batch, not one reader after another.
    let pictures: Awaited<ReturnType<typeof loadMessagePictures>> | undefined;
    if (allowance > 0) {
      try {
        pictures = await deps.db.withTenant(tenantId, (tx) => loadMessagePictures(tx, deps.blobStore, tenantId, prepared.broadcast.design));
      } catch (err) {
        // Trying again cannot bring it back, so the owner is told instead of a mailing that says "sending" for ever.
        if (!(err instanceof PictureMissing)) throw err;
        await deps.db.withTenant(tenantId, async (tx) => {
          const now = await findBroadcast(tx, tenantId, prepared.broadcast.id, { forUpdate: true });
          if (now?.status !== 'sending') return;   // cancelled or paused meanwhile: that decision stands
          if (now.automationId !== null) await pauseAutomation(tx, { tenantId, id: now.automationId, at, actorUserId: null, reason: 'picture_missing' });
          else await pauseForRefusal(deps, tx, tenant, now, 'picture_missing', at);
        });
        log.error({ ...err.detail }, 'broadcast.picture_missing');
        return;
      }
    }

    for (let i = 0; i < allowance; i++) {
      const automationId = prepared.broadcast.automationId;
      const recipient = await deps.db.withTenant(tenantId, async (tx) => {
        // The same order of locks as above and as the sweep: the automation, then the row.
        if (automationId !== null) await tx.query(`SELECT 1 FROM automations WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE`, [tenantId, automationId]);
        const claimed = await claimNextRecipient(tx, tenantId, prepared.broadcast.id, deps.clock.now(), { staleAfter, maxAttempts: deps.pace.maxSendAttempts });
        if (claimed === null) return null;
        if (automationId !== null && await droppedAtClaim(tx, tenantId, automationId, claimed.id, claimed.subscriberId, deps.clock.now())) return 'left' as const;
        return await heldAtClaim(tx, tenantId, claimed.id, deps.clock.now()) ? 'left' as const : claimed;
      });
      if (!recipient) break;
      if (recipient === 'left') { i--; continue; }   // nothing was sent, and the row is no longer in the queue

      const message = buildBroadcastMessage({
        tenant: sender, broadcast: resolvedBroadcast, recipient, config: deps.compose,
        ...(resolved ? { files: resolved.files, attachmentByFile: resolved.attachmentByFile } : {}),
        ...(pictures ? { pictures } : {}),
      });

      try {
        message.meter = { ...message.meter!, holdId, holdMs };
        const { providerMessageId } = await deps.outboundMail.send(message);
        await deps.db.withTenant(tenantId, (tx) => recordSend(tx, {
          tenantId, broadcastId: prepared.broadcast.id, recipient,
          provider: deps.outboundMail.provider, providerMessageId, at: deps.clock.now(),
        }));
        sent++;
      } catch (err) {
        // R20-5: the provider paused the WHOLE ACCOUNT. This recipient did nothing wrong and neither
        // will the next one: put it back untouched (no attempt spent), record the halt, page once,
        // and stop. Falling through to `recordSendFailure` would burn the queue into `failed`.
        if (err instanceof ProviderSuspendedError) {
          await deps.db.withTenant(tenantId, (tx) => releaseRecipient(tx, tenantId, recipient.id));
          await haltForSuspension(deps, tenant, prepared.broadcast.id, err, at);
          log.error({ sent, reason: err.detail['reason'] ?? null }, 'broadcast.provider_suspended');
          return;
        }
        // "Too many for now", or the provider is down (5xx, timeout, no connection): nobody's failure. The person goes
        // back untouched and the mailing waits. A refusal of this address is not this, and fails at once below.
        if (err instanceof RateLimitedError || err instanceof TransientError) {
          await deps.db.withTenant(tenantId, async (tx) => {
            await releaseRecipient(tx, tenantId, recipient.id);
            // A timeout may hide an accepted message, and one address may keep failing: it goes to the back of the line.
            if (err instanceof TransientError) await tx.query(`UPDATE broadcast_recipients SET queued_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, recipient.id, deps.clock.now()]);
          });
          await waitForProvider(deps, tenantId, prepared.broadcast.id, err, deps.clock.now(), sent > 0);
          if (err instanceof TransientError) await raiseSendFailureAnomaly(deps, tenantId, prepared.broadcast.id, at, `${err.name}: ${err.message}`);
          log.warn({ sent, retryAfterMs: err.retryAfterMs }, 'broadcast.provider_wait');
          return;
        }
        const retryable = isProviderError(err) && err.retryable;
        const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        await deps.db.withTenant(tenantId, (tx) => recordSendFailure(tx, {
          tenantId, broadcastId: prepared.broadcast.id, recipient, reason, retryable,
          at: deps.clock.now(), maxAttempts: deps.pace.maxSendAttempts,
        }));
        failed++;
        log.warn({ retryable, err: reason }, 'broadcast.recipient_failed');

        // A retryable refusal is the provider telling us to stop for now — a rate limit or an
        // outage. Continuing would burn every remaining recipient's attempt budget against a
        // provider that is not listening. Re-throwing hands the backoff to the queue, which
        // already knows how to wait, and the recipient is back in `queued` for the next pass.
        if (retryable) {
          await raiseSendFailureAnomaly(deps, tenantId, prepared.broadcast.id, at, reason);
          // The last try: nothing will pick this send up again, so the owner has to hear it from us.
          if (job.attempts >= job.maxAttempts) {
            await deps.db.withTenant(tenantId, async (tx) =>
              noticeBroadcastStuck(tx, deps.queue, tenant, prepared.broadcast, await countHandedOver(tx, tenantId, prepared.broadcast.id), at));
          }
          throw err;
        }
      }
    }

    } finally {
      await releaseRoom(deps.db, holdId);
    }

    if (sent > 0) {
      await deps.db.withTenant(tenantId, (tx) => tx.query(
        `UPDATE broadcasts SET limit_hits = 0, limit_since = NULL, waiting_until = NULL, waiting_reason = NULL, rescues = 0, rescued_at = NULL WHERE tenant_id = $1 AND id = $2`,
        [tenantId, prepared.broadcast.id]));
    }

    // ---- 5. finished, or more to do ---------------------------------------------------------
    const remainingNow = await deps.db.withTenant(tenantId, (tx) =>
      countRemaining(tx, tenantId, prepared.broadcast.id));
    log.info({ sent, failed, remaining: remainingNow }, 'broadcast.batch_done');

    if (remainingNow === 0) {
      await complete(deps, tenant, prepared.broadcast, deps.clock.now());
      return;
    }

    // Still work to do. Out of budget ⇒ wait for the next window (F6). Otherwise this was only
    // the per-run batch limit, so continue immediately.
    const budgetLeft = Math.max(0, plan.budget - sent);
    if (budgetLeft === 0) {
      await pauseUntilNextWindow(deps, tenantId, prepared.broadcast, plan.nextWindowAt, at, remainingNow);
      return;
    }

    if (sent === 0 && failed === 0) {
      // Budget left, work left, and nothing moved: every remaining recipient is temporarily
      // unclaimable (in flight on another worker, or `sending` and not yet stale). Continuing
      // immediately would be a hot loop against the database. Wait out the stale window instead —
      // by then `failExhaustedRecipients` above can retire whatever is genuinely stuck.
      const retryAt = new Date(deps.clock.epochMs() + deps.pace.staleSendingMinutes * 60_000);
      log.warn({ remaining: remainingNow, retryAt: retryAt.toISOString() }, 'broadcast.no_progress');
      await reEnqueue(deps, tenantId, prepared.broadcast.id, retryAt,
        `send_broadcast:${prepared.broadcast.id}:retry:${retryAt.toISOString()}`);
      return;
    }

    // The continuation's key is keyed on PROGRESS, not on the clock. `jobs_idempotency` covers
    // queued AND running rows, so a broadcast-scoped key would collide with the very job making
    // the call and silently drop the continuation — and a clock-scoped one collides whenever two
    // runs share an instant, which is every run under a manual clock. `remaining` decreases
    // monotonically, so it can never equal the running job's own key, and two duplicate runs from
    // the same state dedupe to one, which is exactly the intent.
    await reEnqueue(deps, tenantId, prepared.broadcast.id, deps.clock.now(),
      `send_broadcast:${prepared.broadcast.id}:remaining:${remainingNow}`);
  };
}

/**
 * R20-5 / R20-6: is a stop switch set — or does the breaker trip now? If so the broadcast WAITS
 * (re-enqueued, nothing claimed or sent) and the caller returns. The tenant row was read at the top
 * of the job, so a pause set by an earlier run is seen here without another query; the provider
 * halt is read fresh because it is written by whichever job hit the suspension first.
 */
async function holdIfStopped(
  deps: SendBroadcastDeps, tenant: TenantRow, broadcastId: string, at: Date, log: Logger,
): Promise<boolean> {
  const halt = await deps.db.withSystem((tx) => readProviderHalt(tx, deps.outboundMail.provider));
  if (halt) {
    log.warn({ provider: halt.provider, haltedAt: halt.haltedAt.toISOString() }, 'broadcast.held_provider_halt');
    await holdUntil(deps, tenant.id, broadcastId, at, HALT_RECHECK_MS);
    return true;
  }
  if (tenant.outboundPausedAt) {
    log.warn({ pausedAt: tenant.outboundPausedAt.toISOString() }, 'broadcast.held_tenant_paused');
    await holdUntil(deps, tenant.id, broadcastId, at, TENANT_PAUSE_RECHECK_MS);
    return true;
  }

  const verdict = evaluateBreaker(await deps.db.withTenant(tenant.id,
    (tx) => measureTenant(tx, tenant.id, at, tenant.outboundResumedAt)));
  if (!verdict.tripped) return false;

  const newlyPaused = await deps.db.withSystem(async (tx) => {
    const set = await pauseTenantOutbound(tx, tenant.id, verdict.reason, at);
    if (set) {
      await audit(tx, {
        tenantId: tenant.id, action: 'outbound.tenant_breaker_tripped', decision: 'denied', actorType: 'system',
        detail: { metric: verdict.metric, rate: verdict.rate, threshold: verdict.threshold, reason: verdict.reason,
          minSample: BREAKER.minSample },
      });
      await noticeSendingStopped(tx, deps.queue, tenant, verdict, at);
    }
    return set;
  });
  if (newlyPaused) {
    await raiseOperatorAlertStandalone(deps.queue, {
      class: 'outbound.tenant_breaker', tenantId: tenant.id,
      subject: `outbound breaker tripped for tenant ${tenant.slug}: ${verdict.reason}`,
      detail: {
        slug: tenant.slug, metric: verdict.metric, rate: verdict.rate, threshold: verdict.threshold, mail: verdict.mail,
        count: verdict.count, sends: verdict.sends,
        resume: `npx tsx scripts/tenant-settings.ts --resume-outbound ${tenant.slug} --operator "<name, ticket>" --reason "<what you checked>"`,
      },
    }, at, deps.alertWindowSeconds);
  }
  log.warn({ metric: verdict.metric, rate: verdict.rate }, 'broadcast.breaker_tripped');
  await holdUntil(deps, tenant.id, broadcastId, at, TENANT_PAUSE_RECHECK_MS);
  return true;
}

/**
 * The provider's limit, as the provider says it. Its real reset time is unknown, so: its own `retry-after` first, then
 * longer and longer waits (up to an hour) for as long as nothing gets through. Never a loop, never a dead job, and after a
 * day without a single message the operator hears of it.
 */
async function waitForProvider(
  deps: SendBroadcastDeps, tenantId: string, broadcastId: string, err: RateLimitedError | TransientError, at: Date, progressed: boolean,
): Promise<void> {
  const { runAt, since, hits } = await deps.db.withTenant(tenantId, async (tx) => {
    const r = (await tx.query<{ limit_hits: number; limit_since: Date | null; waiting_until: Date | null }>(
      `SELECT limit_hits, limit_since, waiting_until FROM broadcasts WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, broadcastId])).rows[0]!;
    const hits = progressed ? 1 : r.limit_hits + 1;
    // After a gap (paused, held for Shabbat, out of the day's room) nobody was trying: the clock starts again.
    const since = progressed || r.waiting_until === null || at.getTime() - r.waiting_until.getTime() > 2 * 3_600_000 ? at : r.limit_since ?? at;
    const runAt = new Date(at.getTime() + deferDelayMs(err.retryAfterMs, hits));
    await tx.query(
      `UPDATE broadcasts SET limit_hits = $3, limit_since = $4, waiting_until = $5, waiting_reason = 'refused',
              next_window_at = NULL, estimated_completion_at = NULL
        WHERE tenant_id = $1 AND id = $2`, [tenantId, broadcastId, hits, since, runAt]);
    if (hits === 1) {
      await audit(tx, { tenantId, action: 'broadcast.waiting_limit', decision: 'noop', actorType: 'system', broadcastId,
        at, detail: { until: runAt.toISOString() } });
    }
    return { runAt, since, hits };
  });
  if (at.getTime() - since.getTime() >= 86_400_000) {
    await raiseOperatorAlertStandalone(deps.queue, {
      class: 'broadcast.stalled', tenantId, subject: 'a mailing has been refused by the provider\'s limit for over a day',
      detail: { broadcastId, refusals: hits, since: since.toISOString() },
    }, at, deps.alertWindowSeconds);
  }
  await reEnqueue(deps, tenantId, broadcastId, runAt, `send_broadcast:${broadcastId}:hold:${runAt.toISOString()}`);
}

/**
 * R20-5: record the platform halt and page the operator. The alert is deduped per window by the
 * alert chokepoint itself, so a second broadcast (or a second worker) hitting the same suspension
 * does not page twice; the halt row is `ON CONFLICT DO NOTHING` for the same reason.
 */
async function haltForSuspension(
  deps: SendBroadcastDeps, tenant: TenantRow, broadcastId: string, err: ProviderSuspendedError, at: Date,
): Promise<void> {
  const provider = deps.outboundMail.provider;
  const reason = typeof err.detail['reason'] === 'string' ? err.detail['reason'] : 'sending_paused';
  await deps.db.withSystem(async (tx) => {
    const created = await recordProviderHalt(tx, { provider, reason, detail: { ...err.detail, broadcastId }, at });
    if (created) {
      await audit(tx, {
        tenantId: null, action: 'outbound.provider_suspended', decision: 'denied', actorType: 'system',
        detail: { provider, reason, firstSeenOn: tenant.slug },
      });
    }
  });
  await raiseOperatorAlertStandalone(deps.queue, {
    class: 'outbound.provider_suspended', tenantId: null,
    subject: `${provider} paused sending for the whole account; all broadcasts are halted`,
    detail: { provider, reason },
  }, at, deps.alertWindowSeconds);
  await holdUntil(deps, tenant.id, broadcastId, at, HALT_RECHECK_MS);
}

/** Wait, then look again. The key is the RUN-AT instant, never the clock window: a window key could
 *  equal the running job's own key and silently drop the continuation (see `reEnqueue`). */
async function holdUntil(
  deps: SendBroadcastDeps, tenantId: string, broadcastId: string, at: Date, ms: number,
): Promise<void> {
  const runAt = new Date(at.getTime() + ms);
  await deps.db.withTenant(tenantId, (tx) => tx.query(
    `UPDATE broadcasts SET limit_hits = 0, limit_since = NULL, waiting_until = NULL, waiting_reason = NULL WHERE tenant_id = $1 AND id = $2`,
    [tenantId, broadcastId]));
  // A re-check has one key per time slot, so several jobs waiting on the same switch (an automation keeps making them)
  // fold into one. The next slot is always a later one, so a job never collides with its own key.
  const key = ms === HALT_RECHECK_MS || ms === TENANT_PAUSE_RECHECK_MS ? `slot${ms}:${Math.floor(runAt.getTime() / ms)}` : runAt.toISOString();
  await reEnqueue(deps, tenantId, broadcastId, runAt, `send_broadcast:${broadcastId}:hold:${key}`);
}

async function complete(
  deps: SendBroadcastDeps, tenant: TenantRow, broadcast: BroadcastRow, at: Date,
): Promise<void> {
  const tenantId = tenant.id;
  // A step of an automation is never finished: more people become due.
  if (broadcast.automationId !== null) return;
  await deps.db.withTenant(tenantId, async (tx) => {
    const over = await tx.query(
      `UPDATE broadcasts SET status='sent', completed_at=$3, next_window_at=NULL,
              estimated_completion_at=$3
        WHERE tenant_id=$1 AND id=$2 AND status IN ('sending','scheduled')`,
      [tenantId, broadcast.id, at]);
    const counts = await tx.query<{ sent: string; failed: string; skipped: string }>(
      `SELECT count(*) FILTER (WHERE status IN ${HANDED_OVER_SQL})::text AS sent,
              count(*) FILTER (WHERE status = 'failed')::text  AS failed,
              count(*) FILTER (WHERE status = 'skipped')::text AS skipped
         FROM broadcast_recipients WHERE tenant_id=$1 AND broadcast_id=$2`,
      [tenantId, broadcast.id]);
    await audit(tx, {
      tenantId, action: 'broadcast.completed', decision: 'accepted', actorType: 'system',
      broadcastId: broadcast.id,
      detail: {
        sent: Number(counts.rows[0]?.sent ?? '0'),
        failed: Number(counts.rows[0]?.failed ?? '0'),
        skipped: Number(counts.rows[0]?.skipped ?? '0'),
      },
    });
    const n = counts.rows[0];
    if (over.rowCount && !broadcast.isSelfTest) {
      await noticeBroadcastOver(tx, deps.queue, tenant, broadcast, { sent: Number(n?.sent ?? '0'), failed: Number(n?.failed ?? '0'), skipped: Number(n?.skipped ?? '0') }, at);
    }
  });
}

/**
 * F6, made visible. The broadcast stays `sending` — it is not paused by a person and it is not
 * an error — and the row carries the two dates UX §2.5 renders as
 * "נשלחו 300 מתוך 1,000. השליחה נמשכת מחר ב-08:00…". A silent multi-day spinner is the exact
 * distrust this design exists to prevent, so the wait is an audited event, not a gap in the log.
 */
async function pauseUntilNextWindow(
  deps: SendBroadcastDeps, tenantId: string, broadcast: BroadcastRow,
  nextWindowAt: Date, at: Date, remaining: number,
): Promise<void> {
  await deps.db.withTenant(tenantId, (tx) => tx.query(
    `UPDATE broadcasts SET limit_hits = 0, limit_since = NULL, waiting_until = $3, waiting_reason = 'window', next_window_at = $3
      WHERE tenant_id = $1 AND id = $2`, [tenantId, broadcast.id, nextWindowAt]));
  await deps.db.withTenant(tenantId, async (tx) => {
    await audit(tx, {
      tenantId, action: 'broadcast.paced', decision: 'accepted', actorType: 'system',
      broadcastId: broadcast.id,
      detail: { remaining, nextWindowAt: nextWindowAt.toISOString(), at: at.toISOString() },
    });
  });
  await reEnqueue(deps, tenantId, broadcast.id, nextWindowAt,
    // One continuation per window, whichever job schedules it.
    `send_broadcast:${broadcast.id}:window:${nextWindowAt.toISOString()}`);
}

/**
 * A send-time refusal: pause with a reason code (always one, migration 0328), release the billing reservation while
 * nothing is materialised (S-2: a paused send must not hold quota), audit, and tell the owner by mail and in-app
 * (`pausedReason`, `outcomes.sent`). All in the caller's transaction, so the pause and the notice commit together.
 */
async function pauseForRefusal(
  deps: SendBroadcastDeps, tx: Tx, tenant: TenantRow, broadcast: BroadcastRow, refusal: SendTimeRefusal, at: Date,
): Promise<void> {
  await tx.query(
    `UPDATE broadcasts SET status = 'paused', next_window_at = NULL, paused_reason = $3
      WHERE tenant_id = $1 AND id = $2`, [tenant.id, broadcast.id, refusal]);
  if (broadcast.materializedAt === null) {
    await tx.query(`UPDATE billing_send_reservations SET reserved = 0 WHERE tenant_id = $1 AND broadcast_id = $2`, [tenant.id, broadcast.id]);
  }
  const handedOver = await countHandedOver(tx, tenant.id, broadcast.id);
  // This one cannot go on, so it keeps only what it used of the plan.
  if (refusal === 'picture_missing') await tx.query(`UPDATE billing_send_reservations SET reserved = LEAST(reserved, $3) WHERE tenant_id = $1 AND broadcast_id = $2`, [tenant.id, broadcast.id, handedOver]);
  await audit(tx, {
    tenantId: tenant.id, action: 'broadcast.send_refused', decision: 'denied', actorType: 'system', broadcastId: broadcast.id,
    at, detail: { reason: refusal, step: 'send_time' },
  });
  // A disabled owner is not mailed; the in-app state and the audit row carry it.
  if (refusal === 'owner_inactive') return;
  await deps.queue.enqueue(tx, {
    kind: 'send_dashboard_mail', tenantId: tenant.id,
    payload: {
      templateId: 'broadcast_paused_notice', to: tenant.ownerEmail, at: at.toISOString(), tenantId: tenant.id,
      tenantName: tenant.displayName, broadcastSubject: broadcast.subject, sentCount: handedOver, reason: refusal,
    },
    idempotencyKey: `paused_notice:${broadcast.id}:${at.toISOString()}`,
    maxAttempts: 3,
  });
}

/**
 * Re-enqueue the continuation. The KEY is the caller's, because the right dedupe rule differs by
 * reason — see the three call sites. What is common to all three: the key must never equal the
 * key of the job making the call, since `jobs_idempotency` covers `running` rows too and the
 * enqueue would silently become a no-op, stranding the broadcast in `sending` forever.
 */
async function reEnqueue(
  deps: SendBroadcastDeps, tenantId: string, broadcastId: string, runAt: Date, idempotencyKey: string,
): Promise<void> {
  // ONE waiting job per mailing: an earlier one already covers this wait, and replaces any later one.
  await deps.db.withSystem(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('next:' || $1))`, [broadcastId]);
    const mine = `tenant_id = $1 AND kind = 'send_broadcast' AND state = 'queued' AND payload ->> 'broadcastId' = $2`;
    if ((await tx.query(`SELECT 1 FROM jobs WHERE ${mine} AND run_after <= $3 LIMIT 1`, [tenantId, broadcastId, runAt])).rowCount) return;
    await tx.query(`UPDATE jobs SET state = 'done', completed_at = $3 WHERE ${mine}`, [tenantId, broadcastId, deps.clock.now()]);
    await deps.queue.enqueue(tx, {
      kind: 'send_broadcast', tenantId, payload: { broadcastId }, idempotencyKey,
      delayMs: Math.max(0, runAt.getTime() - deps.clock.epochMs()), maxAttempts: 5,
    });
  });
}

async function lookAgainSoon(deps: SendBroadcastDeps, tenantId: string, broadcastId: string): Promise<void> {
  const runAt = new Date(deps.clock.epochMs() + 60_000);
  await reEnqueue(deps, tenantId, broadcastId, runAt, `send_broadcast:${broadcastId}:held:${runAt.toISOString()}`);
}

/**
 * A provider refusal that stopped the run. Surfaced as a dashboard anomaly rather than only a log
 * line, because a broadcast that quietly stops halfway is the failure UX §2.5 exists to prevent:
 * the owner must be able to see that it stalled and why, not infer it from a number that stopped
 * moving.
 */
async function raiseSendFailureAnomaly(
  deps: SendBroadcastDeps, tenantId: string, broadcastId: string, at: Date, reason: string,
): Promise<void> {
  await deps.db.withSystem((tx) => raiseAnomaly(tx, {
    tenantId, kind: 'broadcast.send_failed', scopeKey: `broadcast:${broadcastId}`,
    severity: 'warn', detail: { at: at.toISOString(), reason: reason.slice(0, 500) },
  }, at));
}
