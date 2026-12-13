/**
 * apps/api/src/domain/broadcast/compose.ts — the composer model and the SEND GATE
 * (AC-B4, AC-B6, UX §2.4).
 *
 * Three things happen here and nowhere else:
 *
 *   1. **Draft state.** Create and edit a broadcast while it is a draft; nothing else may change
 *      once it has left draft, because a message already going out is not editable.
 *   2. **The lint (AC-B4).** `runLint` is the SERVER-AUTHORITATIVE pass of UX §2.4: it renders
 *      the footer that will really be appended, runs the eleven rules against the real body, and
 *      writes the result to the row. The composer runs the same pure function client-side for
 *      instant feedback; this one is the one that decides.
 *   3. **The labelling gate (AC-B6 / decision D4).** Israeli Amendment 40 requires an advertising
 *      label, identification of the sender, and opt-out instructions. All three are computed from
 *      what the message ACTUALLY contains — not from a settings flag — and written to the three
 *      boolean columns 0007 turned into a CHECK constraint. So the database, not this file, is
 *      the thing that finally refuses an unlabelled send.
 *
 * The 60-second cancel window (UX §2.4) is implemented as `status='scheduled'` plus a delayed
 * job, so "cancel" is a state change that happens before the first message leaves rather than a
 * race against a running loop.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import { broadcastSettings } from '../tenant/settings.ts';
import { audit } from '../audit/log.ts';
import { reserveBroadcastSends, type BillingRefusal } from '../billing/entitlements.ts';
import { AppError } from '../../lib/errors.ts';
import {
  ADVERTISING_LABEL, containsOptOutInstruction, lintBroadcast,
  type LintFinding, type LintResult,
} from './filterLint.ts';
import { renderFooter, renderBroadcastBody } from './footer.ts';

export type BroadcastStatus =
  'draft' | 'scheduled' | 'sending' | 'paused' | 'sent' | 'cancelled' | 'failed';

export type BroadcastRow = {
  id: string;
  tenantId: string;
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  status: BroadcastStatus;
  lintStatus: 'unchecked' | 'warn' | 'pass';
  lintFindings: LintFinding[];
  lintWarningsAcknowledged: boolean;
  hasAdvertisingLabel: boolean;
  hasSenderIdentification: boolean;
  hasOptoutInstructions: boolean;
  isSelfTest: boolean;
  materializedAt: Date | null;
  scheduledAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  recipientCount: number;
  dailyCap: number | null;
  nextWindowAt: Date | null;
  estimatedCompletionAt: Date | null;
  cancelledAt: Date | null;
  failureReason: string | null;
};

const COLUMNS = `id, tenant_id, subject, body_text, body_html, status::text AS status,
  lint_status::text AS lint_status, lint_findings, lint_warnings_acknowledged,
  has_advertising_label, has_sender_identification, has_optout_instructions,
  is_self_test, materialized_at, scheduled_at, started_at, completed_at, recipient_count,
  daily_cap, next_window_at, estimated_completion_at, cancelled_at, failure_reason`;

type RawBroadcast = {
  id: string; tenant_id: string; subject: string; body_text: string; body_html: string | null;
  status: string; lint_status: string; lint_findings: LintFinding[]; lint_warnings_acknowledged: boolean;
  has_advertising_label: boolean; has_sender_identification: boolean; has_optout_instructions: boolean;
  is_self_test: boolean; materialized_at: Date | null; scheduled_at: Date | null;
  started_at: Date | null; completed_at: Date | null; recipient_count: number;
  daily_cap: number | null; next_window_at: Date | null; estimated_completion_at: Date | null;
  cancelled_at: Date | null; failure_reason: string | null;
};

const toBroadcast = (r: RawBroadcast): BroadcastRow => ({
  id: r.id, tenantId: r.tenant_id, subject: r.subject, bodyText: r.body_text, bodyHtml: r.body_html,
  status: r.status as BroadcastStatus,
  lintStatus: r.lint_status as BroadcastRow['lintStatus'],
  lintFindings: r.lint_findings ?? [],
  lintWarningsAcknowledged: r.lint_warnings_acknowledged,
  hasAdvertisingLabel: r.has_advertising_label,
  hasSenderIdentification: r.has_sender_identification,
  hasOptoutInstructions: r.has_optout_instructions,
  isSelfTest: r.is_self_test,
  materializedAt: r.materialized_at, scheduledAt: r.scheduled_at, startedAt: r.started_at,
  completedAt: r.completed_at, recipientCount: r.recipient_count,
  dailyCap: r.daily_cap, nextWindowAt: r.next_window_at,
  estimatedCompletionAt: r.estimated_completion_at,
  cancelledAt: r.cancelled_at, failureReason: r.failure_reason,
});

/** A rejected composer action. Carries the findings so the UI can render the rail. */
export class BroadcastGateError extends AppError {
  constructor(message: string, detail: Record<string, unknown> = {}) {
    super('broadcast_gate', message, detail);
  }
}

export type ComposeConfig = {
  platformMailDomain: string;
  appBaseUrl: string;
  attachmentMaxBytes: number;
  linkAllowlist: readonly string[];
  cancelWindowSeconds: number;
  /**
   * `BILLING_ENABLED` (`docs/06-prd-subscription-billing.md`). When true, the send gate also
   * enforces the billing state and reserves the broadcast against the plan's period quota (§5.2,
   * §5.3). Optional so a caller that predates billing reads as "off" rather than failing to build.
   */
  billingEnabled?: boolean;
};

/**
 * The token the LINT-TIME footer is rendered with. A footer is per-recipient, but the lint runs
 * before any recipient exists, so the shape — not any real person's token — is what is checked.
 * 26 base32 characters, so `containsOptOutInstruction` sees the real grammar.
 */
const LINT_PREVIEW_TOKEN = 'a'.repeat(26);

export async function findBroadcast(tx: Tx, tenantId: string, id: string): Promise<BroadcastRow | null> {
  const r = await tx.query<RawBroadcast>(
    `SELECT ${COLUMNS} FROM broadcasts WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
  const row = r.rows[0];
  return row ? toBroadcast(row) : null;
}

export type CreateDraftInput = {
  tenant: TenantRow;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  /** D12: a self-test addresses ONLY the owner's own `is_test` rows. */
  isSelfTest?: boolean;
  createdBy?: string | null;
};

/**
 * UX §2.4 item 2: when commercial labelling is on, the subject is PREFIXED with a locked,
 * non-editable chip. Applying it here rather than trusting the client is what makes L-09
 * ("prefix removed by paste") a real check instead of a formality.
 */
export function applyAdvertisingLabel(subject: string, required: boolean): string {
  const trimmed = subject.trim();
  if (!required) return trimmed;
  return trimmed.startsWith(ADVERTISING_LABEL) ? trimmed : `${ADVERTISING_LABEL} ${trimmed}`.trim();
}

export async function createDraft(tx: Tx, input: CreateDraftInput): Promise<BroadcastRow> {
  const settings = broadcastSettings(input.tenant);
  const subject = applyAdvertisingLabel(input.subject, settings.advertisingLabel);
  const r = await tx.query<RawBroadcast>(
    `INSERT INTO broadcasts (tenant_id, subject, body_text, body_html, is_self_test, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${COLUMNS}`,
    [input.tenant.id, subject, input.bodyText, input.bodyHtml ?? null,
     input.isSelfTest ?? false, input.createdBy ?? null]);
  return toBroadcast(r.rows[0]!);
}

export type UpdateDraftInput = {
  tenant: TenantRow;
  broadcastId: string;
  subject?: string;
  bodyText?: string;
  bodyHtml?: string | null;
};

/**
 * Editing is a DRAFT-only operation. Once a broadcast is scheduled the body is what the cancel
 * window is about — changing it under a running send would mean two different messages went out
 * under one report.
 */
export async function updateDraft(tx: Tx, input: UpdateDraftInput): Promise<BroadcastRow> {
  const current = await findBroadcast(tx, input.tenant.id, input.broadcastId);
  if (!current) throw new BroadcastGateError('broadcast not found', { broadcastId: input.broadcastId });
  if (current.status !== 'draft') {
    throw new BroadcastGateError(`a ${current.status} broadcast cannot be edited`, { status: current.status });
  }

  const settings = broadcastSettings(input.tenant);
  const subject = input.subject === undefined
    ? current.subject
    : applyAdvertisingLabel(input.subject, settings.advertisingLabel);

  const r = await tx.query<RawBroadcast>(
    `UPDATE broadcasts
        SET subject = $3, body_text = $4, body_html = $5,
            -- Any edit invalidates the previous lint. Re-checking is not optional: the whole
            -- point of AC-B4 is that the thing that goes out is the thing that was checked.
            lint_status = 'unchecked', lint_findings = '[]'::jsonb,
            lint_warnings_acknowledged = false, lint_checked_at = NULL,
            has_advertising_label = false, has_sender_identification = false,
            has_optout_instructions = false
      WHERE tenant_id = $1 AND id = $2
      RETURNING ${COLUMNS}`,
    [input.tenant.id, input.broadcastId, subject,
     input.bodyText ?? current.bodyText,
     input.bodyHtml === undefined ? current.bodyHtml : input.bodyHtml]);
  return toBroadcast(r.rows[0]!);
}

/**
 * The exact footer that will be appended to a real message, rendered for one recipient. Used by
 * the send path and — with `LINT_PREVIEW_TOKEN` — by the lint, so the two cannot diverge.
 */
export function footerFor(
  tenant: TenantRow, config: ComposeConfig,
  recipient: { unsubscribeToken: string; consentAt: Date | null },
): string {
  const settings = broadcastSettings(tenant);
  return renderFooter({
    ownerName: tenant.displayName,
    ownerContact: settings.senderIdentification,
    tenantSlug: tenant.slug,
    platformMailDomain: config.platformMailDomain,
    unsubscribeToken: recipient.unsubscribeToken,
    consentAt: recipient.consentAt,
    consentMode: tenant.consentMode,
    extraText: settings.unsubscribeExtraText,
  });
}

export type LintOutcome = LintResult & {
  /** AC-B6, as three separate facts because the schema stores them as three columns. */
  labelling: { advertisingLabel: boolean; senderIdentification: boolean; optoutInstructions: boolean };
};

/**
 * Run the lint over a broadcast and PERSIST the outcome. Returns the findings so the composer can
 * render the rail; the row is what the send gate later reads.
 */
export async function runLint(
  tx: Tx, tenant: TenantRow, broadcast: BroadcastRow, config: ComposeConfig,
  attachmentBytes: readonly number[] = [],
): Promise<LintOutcome> {
  const settings = broadcastSettings(tenant);
  const footer = footerFor(tenant, config, { unsubscribeToken: LINT_PREVIEW_TOKEN, consentAt: null });

  const result = lintBroadcast({
    subject: broadcast.subject,
    bodyText: broadcast.bodyText,
    bodyHtml: broadcast.bodyHtml,
    attachmentBytes,
    advertisingLabelRequired: settings.advertisingLabel,
    senderIdentification: settings.senderIdentification,
    footerText: footer,
    linkAllowlist: config.linkAllowlist,
    attachmentMaxBytes: config.attachmentMaxBytes,
  });

  const labelling = {
    // Not "the toggle is on" — "the subject the recipient will see actually carries the label".
    // A tenant with labelling switched off has no advertising label, which is why the send gate
    // below treats that as an explicit, audited decision rather than a silent pass.
    advertisingLabel: broadcast.subject.trimStart().startsWith(ADVERTISING_LABEL),
    senderIdentification: settings.senderIdentification.trim() !== '',
    optoutInstructions: containsOptOutInstruction(footer),
  };

  await tx.query(
    `UPDATE broadcasts
        SET lint_status = $3::broadcast_lint_status, lint_findings = $4::jsonb, lint_checked_at = $5,
            has_advertising_label = $6, has_sender_identification = $7, has_optout_instructions = $8,
            -- An acknowledgement is of a SPECIFIC set of warnings. A re-lint that finds new ones
            -- must ask again, so the flag is cleared unless the findings are unchanged.
            lint_warnings_acknowledged = lint_warnings_acknowledged AND lint_findings = $4::jsonb
      WHERE tenant_id = $1 AND id = $2`,
    [tenant.id, broadcast.id, result.status, JSON.stringify(result.findings), new Date(),
     labelling.advertisingLabel, labelling.senderIdentification, labelling.optoutInstructions]);

  return { ...result, labelling };
}

/** UX §2.4: warnings are sendable only after an explicit acknowledgement checkbox. */
export async function acknowledgeWarnings(tx: Tx, tenantId: string, broadcastId: string): Promise<void> {
  await tx.query(
    `UPDATE broadcasts SET lint_warnings_acknowledged = true
      WHERE tenant_id = $1 AND id = $2 AND status = 'draft'`, [tenantId, broadcastId]);
}

export type ScheduleInput = {
  tenant: TenantRow;
  broadcastId: string;
  at: Date;
  config: ComposeConfig;
  actorUserId?: string | null;
  attachmentBytes?: readonly number[];
  /** Skips the cancel window. Only the self-test path uses it; a real send always gets the window. */
  immediate?: boolean;
};

export type RefusalReason =
  | 'lint_blocking' | 'warnings_not_acknowledged' | 'labelling_incomplete'
  | BillingRefusal['reason'];

export type ScheduleOutcome =
  | { ok: true; broadcast: BroadcastRow; sendAt: Date; jobId: string | null; lint: LintOutcome }
  /** `billing` carries the numbers a billing refusal names (needed vs remaining, the cap, …). */
  | { ok: false; reason: RefusalReason; lint: LintOutcome; billing?: BillingRefusal };

/**
 * The send gate. Re-lints (the client's result is advisory), refuses a blocking finding, refuses
 * unacknowledged warnings, refuses a missing AC-B6 duty, then schedules.
 *
 * A REFUSAL IS A RETURN VALUE, NOT A THROW, and that is a bug fixed rather than a style choice.
 * Throwing rolled the whole transaction back — which discarded the two things a refused send must
 * leave behind: the lint findings the composer is supposed to display, and the
 * `broadcast.send_refused` audit row that makes "the send did not happen" visible rather than
 * merely absent. `audit/log.ts` rule 1 says every gate decision writes a row *including the ones
 * that do nothing*; a decision that erases its own evidence breaks that rule silently. The
 * caller turns an `ok: false` into a `BroadcastGateError` if it wants an exception; the record
 * is already committed by then.
 *
 * A success commits in ONE transaction with the enqueue, so there is no state in which a
 * broadcast is `scheduled` and no job exists to send it, or a job exists for a broadcast that was
 * never gated.
 */
export async function scheduleSend(
  tx: Tx, queue: Queue, input: ScheduleInput,
): Promise<ScheduleOutcome> {
  const { tenant, config, at } = input;
  const broadcast = await findBroadcast(tx, tenant.id, input.broadcastId);
  if (!broadcast) throw new BroadcastGateError('broadcast not found', { broadcastId: input.broadcastId });
  if (broadcast.status !== 'draft') {
    throw new BroadcastGateError(`a ${broadcast.status} broadcast cannot be sent again`, { status: broadcast.status });
  }

  const lint = await runLint(tx, tenant, broadcast, config, input.attachmentBytes ?? []);

  if (!lint.sendable) {
    await audit(tx, {
      tenantId: tenant.id, action: 'broadcast.send_refused', decision: 'denied', actorType: 'user',
      actorUserId: input.actorUserId ?? null, broadcastId: broadcast.id,
      detail: { reason: 'lint_blocking', rules: lint.blocking.map((f) => f.rule) },
    });
    return { ok: false, reason: 'lint_blocking', lint };
  }

  if (lint.warnings.length > 0 && !(await warningsAcknowledged(tx, tenant.id, broadcast.id))) {
    await audit(tx, {
      tenantId: tenant.id, action: 'broadcast.send_refused', decision: 'denied', actorType: 'user',
      actorUserId: input.actorUserId ?? null, broadcastId: broadcast.id,
      detail: { reason: 'warnings_not_acknowledged', rules: lint.warnings.map((f) => f.rule) },
    });
    return { ok: false, reason: 'warnings_not_acknowledged', lint };
  }

  // AC-B6 / D4. The three duties are checked here so the refusal names WHICH one is missing; the
  // CHECK constraint underneath is the thing that makes it impossible to bypass this function.
  const missing = Object.entries(lint.labelling).filter(([, ok]) => !ok).map(([k]) => k);
  if (missing.length > 0) {
    await audit(tx, {
      tenantId: tenant.id, action: 'broadcast.send_refused', decision: 'denied', actorType: 'user',
      actorUserId: input.actorUserId ?? null, broadcastId: broadcast.id,
      detail: { reason: 'labelling_incomplete', missing },
    });
    return { ok: false, reason: 'labelling_incomplete', lint };
  }

  // Billing (§5.2/§5.3), LAST of the gates on purpose: a broadcast that the lint or AC-B6 would
  // refuse anyway must not take a quota reservation first. Self-tests are exempt (D12 — the
  // owner's own test addresses; see `billing/entitlements.ts`'s header). The reservation row is
  // written on THIS transaction, so it commits with the `scheduled` flip below or not at all.
  if (config.billingEnabled && !broadcast.isSelfTest) {
    const reserved = await reserveBroadcastSends(tx, { tenantId: tenant.id, broadcastId: broadcast.id, at });
    if (!reserved.ok) {
      await audit(tx, {
        tenantId: tenant.id, action: 'billing.send_refused', decision: 'denied', actorType: 'user',
        actorUserId: input.actorUserId ?? null, broadcastId: broadcast.id,
        detail: { ...reserved.refusal },
      });
      return { ok: false, reason: reserved.refusal.reason, lint, billing: reserved.refusal };
    }
  }

  const sendAt = new Date(at.getTime() + (input.immediate ? 0 : config.cancelWindowSeconds * 1000));

  const updated = await tx.query<RawBroadcast>(
    `UPDATE broadcasts SET status = 'scheduled', scheduled_at = $3
      WHERE tenant_id = $1 AND id = $2 AND status = 'draft'
      RETURNING ${COLUMNS}`,
    [tenant.id, broadcast.id, sendAt]);
  const row = updated.rows[0];
  if (!row) throw new BroadcastGateError('broadcast changed state while being scheduled');

  const jobId = await queue.enqueue(tx, {
    kind: 'send_broadcast',
    tenantId: tenant.id,
    payload: { broadcastId: broadcast.id },
    idempotencyKey: `send_broadcast:${broadcast.id}`,
    delayMs: Math.max(0, sendAt.getTime() - at.getTime()),
    // A broadcast that keeps failing must stop and be visible, not retry for a week. The handler
    // re-enqueues itself for the NEXT window, so this bounds consecutive failures, not duration.
    maxAttempts: 5,
  });

  await audit(tx, {
    tenantId: tenant.id, action: 'broadcast.scheduled', decision: 'accepted', actorType: 'user',
    actorUserId: input.actorUserId ?? null, broadcastId: broadcast.id,
    detail: {
      sendAt: sendAt.toISOString(), isSelfTest: broadcast.isSelfTest,
      lintStatus: lint.status, warnings: lint.warnings.map((f) => f.rule),
    },
  });

  return { ok: true, broadcast: toBroadcast(row), sendAt, jobId, lint };
}

/** The Hebrew-free one-line reason for each refusal, for a caller that wants to throw. */
const REFUSAL_MESSAGE: Record<RefusalReason, string> = {
  lint_blocking: 'the filter-safety lint blocks this broadcast (AC-B4)',
  warnings_not_acknowledged: 'the filter-safety warnings have not been acknowledged (AC-B4)',
  labelling_incomplete:
    'a broadcast must carry the advertising label, the sender identification and opt-out instructions (AC-B6)',
  billing_inactive: 'sending is paused until the account is paid (billing §5.2)',
  trial_review_pending: "a trial account's first broadcast waits for operator approval (billing §5.4)",
  subscriber_limit_exceeded: 'the list is above the plan limit plus the soft overage (billing §5.3)',
  send_quota_exceeded: "this broadcast needs more sends than the plan's period has left (billing §5.3)",
};

/**
 * Turn a refusal into an exception, AFTER its transaction has committed. The HTTP layer calls
 * this; the domain does not, because the domain has to finish writing the record first.
 */
export function gateError(outcome: Extract<ScheduleOutcome, { ok: false }>): BroadcastGateError {
  return new BroadcastGateError(REFUSAL_MESSAGE[outcome.reason], {
    reason: outcome.reason,
    blocking: outcome.lint.blocking,
    warnings: outcome.lint.warnings,
    labelling: outcome.lint.labelling,
    ...(outcome.billing ? { billing: outcome.billing } : {}),
  });
}

async function warningsAcknowledged(tx: Tx, tenantId: string, broadcastId: string): Promise<boolean> {
  const r = await tx.query<{ ack: boolean }>(
    `SELECT lint_warnings_acknowledged AS ack FROM broadcasts WHERE tenant_id=$1 AND id=$2`,
    [tenantId, broadcastId]);
  return r.rows[0]?.ack === true;
}

/**
 * UX §2.4's 60-second countdown, and the "stop the rest" control on a multi-day send. A cancel
 * during the window means NOTHING was sent; a cancel mid-flight stops every message that has not
 * left. Messages already accepted by the provider cannot be recalled, and the report says so
 * rather than implying otherwise.
 */
export async function cancelBroadcast(
  tx: Tx, tenantId: string, broadcastId: string, at: Date, actorUserId?: string | null,
): Promise<{ cancelled: boolean; alreadySent: number }> {
  const current = await tx.query<{ status: string; sent: string }>(
    `SELECT b.status::text AS status,
            (SELECT count(*)::text FROM broadcast_recipients r
              WHERE r.tenant_id = b.tenant_id AND r.broadcast_id = b.id
                AND r.status IN ('sent','delivered','bounced','complained')) AS sent
       FROM broadcasts b WHERE b.tenant_id = $1 AND b.id = $2`, [tenantId, broadcastId]);
  const row = current.rows[0];
  if (!row) throw new BroadcastGateError('broadcast not found', { broadcastId });

  const alreadySent = Number(row.sent);
  if (!['draft', 'scheduled', 'sending', 'paused'].includes(row.status)) {
    return { cancelled: false, alreadySent };
  }

  await tx.query(
    `UPDATE broadcasts SET status = 'cancelled', cancelled_at = $3, next_window_at = NULL
      WHERE tenant_id = $1 AND id = $2`, [tenantId, broadcastId, at]);
  // A queued recipient that will now never be addressed is `skipped`, with the reason recorded —
  // the report's "מי לא קיבל" column reads this, and "we cancelled" is a reason an owner needs.
  await tx.query(
    `UPDATE broadcast_recipients SET status = 'skipped', skip_reason = 'broadcast_cancelled'
      WHERE tenant_id = $1 AND broadcast_id = $2 AND status = 'queued'`, [tenantId, broadcastId]);

  await audit(tx, {
    tenantId, action: 'broadcast.cancelled', decision: 'accepted', actorType: 'user',
    actorUserId: actorUserId ?? null, broadcastId,
    detail: { previousStatus: row.status, alreadySent },
  });
  return { cancelled: true, alreadySent };
}

export { toBroadcast, COLUMNS as BROADCAST_COLUMNS };
export type { RawBroadcast };
