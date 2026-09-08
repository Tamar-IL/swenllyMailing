/**
 * apps/api/src/domain/inbound/pipeline.ts — the async half of the inbound path (architecture §2).
 *
 *   ① TENANT RESOLVE   unresolvable ──▶ DROP + audit                       (AC-I1)
 *   ② AUTH GATE        not a verified pass ──▶ QUARANTINE, zero side effects (AC-I2)
 *   ③ RATE GATE        over limit ──▶ DROP + anomaly, no reply              (AC-I4)
 *   ④ INTENT CLASSIFY  address-first; the body is low-trust
 *   ⑤ DISPATCH
 *
 * The ORDER is the security property, not an implementation detail. The gates come before
 * anything that can act, so there is no state of this program in which a spoofed message has
 * produced a side effect and is then rolled back.
 *
 * The pool boundary is the second security property. Stages ① to ④ run on the SYSTEM pool, which
 * holds no GRANT on `subscribers`, `files`, `consent_records` or any other tenant table — so the
 * pre-dispatch path is structurally incapable of touching tenant data. Only ⑤ opens
 * `withTenant()`, and only after the tenant has been resolved and the message authenticated.
 *
 * Every terminal outcome writes an audit row, including the ones that do nothing: "nothing
 * happened" is the outcome the owner needs to see (AC-D1) and the auditor needs proved (AC-I2).
 */
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import { emailFor } from '../../lib/logger.ts';
import { hashEmail } from '../../lib/ids.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit } from '../audit/log.ts';
import { raiseAnomaly } from '../audit/anomalies.ts';
import { loadInbound, quarantine, setInboundState } from '../../db/repositories/inbound.ts';
import { resolveAddress, type TenantRow } from '../tenant/resolveAddress.ts';
import { evaluateAuthGate } from './authGate.ts';
import { checkRate, type RateLimits } from './rateGate.ts';
import { classify, intentLabel, type Intent } from './classify.ts';
import { handleSubscribe } from '../subscribe/subscribe.ts';
import { handleConfirm } from '../subscribe/confirm.ts';
import { handleUnsubscribe } from '../subscribe/unsubscribe.ts';

export type PipelineConfig = {
  platformMailDomain: string;
  rate: RateLimits;
  pendingSubscriberTtlDays: number;
  consentRetentionYears: number;
};

export type PipelineDeps = {
  db: Db;
  queue: Queue;
  clock: Clock;
  logger: Logger;
  config: PipelineConfig;
};

export type PipelineOutcome =
  | { kind: 'dropped'; reason: string }
  | { kind: 'quarantined'; reason: string }
  | { kind: 'rate_limited'; scopes: string[] }
  | { kind: 'processed'; intent: string; detail: string }
  | { kind: 'missing' };

export async function processInbound(deps: PipelineDeps, inboundMessageId: string): Promise<PipelineOutcome> {
  const { db, clock, config } = deps;
  const at = clock.now();

  const message = await db.withSystem((tx) => loadInbound(tx, inboundMessageId));
  if (!message) return { kind: 'missing' };

  const log = deps.logger.child({ inboundMessageId, ...(emailFor(message.fromAddress) ?? {}) });

  // ---- ① TENANT RESOLVE -----------------------------------------------------------------
  const resolution = await db.withSystem((tx) => resolveAddress(tx, message.recipient, config.platformMailDomain));
  if (!resolution.ok) {
    await db.withSystem(async (tx) => {
      await setInboundState(tx, inboundMessageId, { status: 'dropped' });
      await audit(tx, {
        tenantId: null, action: 'inbound.dropped', decision: 'dropped', actorType: 'inbound',
        actorEmail: message.fromAddress, dmarcResult: message.auth.dmarc,
        inboundMessageId, detail: { reason: resolution.reason, recipient: message.recipient },
      });
      await raiseAnomaly(tx, {
        tenantId: null, kind: 'inbound.unresolvable', scopeKey: `recipient:${message.recipient}`,
        severity: 'info', detail: { reason: resolution.reason },
      }, at);
    });
    log.info({ reason: resolution.reason }, 'inbound.dropped');
    return { kind: 'dropped', reason: resolution.reason };
  }

  const tenant = resolution.tenant;
  const tenantLog = log.child({ tenantId: tenant.id });

  // ---- ② AUTH GATE ----------------------------------------------------------------------
  const gate = evaluateAuthGate(message.auth, message.fromDomain);
  if (!gate.ok) {
    await db.withSystem(async (tx) => {
      await setInboundState(tx, inboundMessageId, { status: 'quarantined', tenantId: tenant.id });
      await quarantine(tx, {
        inboundMessageId, tenantId: tenant.id, fromAddress: message.fromAddress,
        auth: message.auth, reason: `${gate.reason}: ${gate.detail}`,
      });
      await audit(tx, {
        tenantId: tenant.id, action: 'inbound.quarantined', decision: 'quarantined', actorType: 'inbound',
        actorEmail: message.fromAddress, dmarcResult: message.auth.dmarc,
        inboundMessageId, detail: { reason: gate.reason, detail: gate.detail, authSource: message.auth.source },
      });
      await raiseAnomaly(tx, {
        tenantId: tenant.id, kind: 'inbound.quarantined',
        scopeKey: `sender:${message.fromAddress ? hashEmail(message.fromAddress) : 'unknown'}`,
        severity: 'warn', detail: { reason: gate.reason, dmarc: message.auth.dmarc },
      }, at);
    });
    // NO MAIL IS SENT. The purported sender is the victim of the spoof, not its author.
    tenantLog.warn({ reason: gate.reason, dmarc: message.auth.dmarc }, 'inbound.quarantined');
    return { kind: 'quarantined', reason: gate.reason };
  }

  // ---- ③ RATE GATE ----------------------------------------------------------------------
  // Runs before classification so a bombing run is dropped cheaply, and keyed so that tenant A
  // being over limit cannot consume tenant B's budget (AC-I4).
  const rate = await db.withSystem((tx) => checkRate(tx, {
    senderEmail: message.fromAddress,
    tenantId: tenant.id,
    // Phase 1 scopes the per-file limit on the request TOKEN. The token maps 1:1 to a file and
    // is the only file identity available before `withTenant()`; Phase 6 resolves it to
    // `file:<fileId>` once the token lookup exists.
    fileId: resolution.slot.kind === 'file' ? resolution.slot.token : null,
  }, config.rate, at));

  if (!rate.allowed) {
    await db.withSystem(async (tx) => {
      await setInboundState(tx, inboundMessageId, { status: 'dropped', tenantId: tenant.id });
      await audit(tx, {
        tenantId: tenant.id, action: 'inbound.rate_limited', decision: 'dropped', actorType: 'inbound',
        actorEmail: message.fromAddress, dmarcResult: message.auth.dmarc, inboundMessageId,
        detail: { breached: rate.breached.map((b) => ({ scope: b.name, count: b.count, limit: b.limit })) },
      });
      await raiseAnomaly(tx, {
        tenantId: tenant.id, kind: 'inbound.rate_limited',
        scopeKey: rate.breached[0]?.key ?? 'unknown', severity: 'warn',
        detail: { scopes: rate.breached.map((b) => b.name) },
      }, at);
    });
    // No bounce and no auto-reply: the address on a bombing run is usually forged.
    tenantLog.warn({ scopes: rate.breached.map((b) => b.name) }, 'inbound.rate_limited');
    return { kind: 'rate_limited', scopes: rate.breached.map((b) => b.name) };
  }

  // ---- ④ INTENT CLASSIFY ----------------------------------------------------------------
  const body = message.strippedText ?? message.textBody ?? '';
  const intent = classify(resolution.slot, body);

  // ---- ⑤ DISPATCH -----------------------------------------------------------------------
  const detail = await dispatch(deps, { tenant, intent, message, body, at });

  await db.withSystem((tx) => setInboundState(tx, inboundMessageId, {
    status: 'processed', tenantId: tenant.id, intent: intentLabel(intent),
  }));
  tenantLog.info({ intent: intentLabel(intent), detail }, 'inbound.processed');
  return { kind: 'processed', intent: intentLabel(intent), detail };
}

type DispatchInput = {
  tenant: TenantRow;
  intent: Intent;
  message: NonNullable<Awaited<ReturnType<typeof loadInbound>>>;
  body: string;
  at: Date;
};

async function dispatch(deps: PipelineDeps, input: DispatchInput): Promise<string> {
  const { db, queue, config } = deps;
  const { tenant, intent, message, body, at } = input;
  const from = message.fromAddress ?? '';

  // Per-tenant overrides fall back to the config default; NULL in the column means "use the
  // config default", which is why the columns are nullable rather than defaulted (data model §2).
  const ttlDays = tenant.pendingSubscriberTtlDays ?? config.pendingSubscriberTtlDays;
  const retentionYears = tenant.consentRetentionYears ?? config.consentRetentionYears;

  return db.withTenant(tenant.id, async (tx) => {
    switch (intent.kind) {
      case 'subscribe': {
        const r = await handleSubscribe(tx, queue, {
          tenant, email: from, rawText: body, dmarc: message.auth.dmarc,
          inboundMessageId: message.id, at, pendingTtlDays: ttlDays,
          consentRetentionYears: retentionYears, source: intent.source,
        });
        return r.kind;
      }
      case 'confirm': {
        const r = await handleConfirm(tx, queue, {
          tenant, token: intent.token, fromAddress: from, rawText: body,
          dmarc: message.auth.dmarc, inboundMessageId: message.id, at,
        });
        return r.kind;
      }
      case 'unsubscribe': {
        const r = await handleUnsubscribe(tx, queue, {
          tenant, token: intent.token, fromAddress: from, dmarc: message.auth.dmarc,
          inboundMessageId: message.id, at, source: intent.source,
        });
        return r.kind;
      }
      case 'file': {
        // Phase 6 owns the file-request action. Until it lands, the honest state is "classified,
        // authenticated, rate-gated, and deliberately not acted on" — recorded, not silently
        // swallowed and not faked into a success.
        await audit(tx, {
          tenantId: tenant.id, action: 'inbound.unhandled', decision: 'noop', actorType: 'inbound',
          actorEmail: from, dmarcResult: message.auth.dmarc, inboundMessageId: message.id,
          trustBasis: 'unknown', detail: { intent: 'file', phase: 'Phase 6 — file-request action' },
        });
        return 'unhandled_file_request';
      }
      case 'unknown': {
        await audit(tx, {
          tenantId: tenant.id, action: 'inbound.unhandled', decision: 'noop', actorType: 'inbound',
          actorEmail: from, dmarcResult: message.auth.dmarc, inboundMessageId: message.id,
          detail: { reason: 'no readable intent on the bare address' },
        });
        return 'unknown_intent';
      }
    }
  });
}
