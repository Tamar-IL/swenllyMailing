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
  ADVERTISING_LABEL, applyAdvertisingLabel, containsOptOutInstruction, lintBroadcast,
  type LintFinding, type LintResult,
} from './filterLint.ts';
import { renderFooter, renderBroadcastBody } from './footer.ts';
import { broadcastSendDigest, canonicalJson, digestMatches } from '../../lib/reviewDigest.ts';
import { countSendable } from './materialize.ts';
import { readConfig } from '../preferences/config.ts';
import { LIVE_IDENTITY_SQL, type ApprovedIdentity } from '../tenant/approvedIdentity.ts';
import { countHandedOver } from './received.ts';
import type { EmailDesign } from '../design/model.ts';
import { EXAMPLE_ADDRESS_HE } from '../../i18n/writing.he.ts';
import { inboundAddress } from '../tenant/senderIdentity.ts';
import { conditionalFacts, designLintHtml } from '../design/content.ts';
import { knownGroups, prepareDesign, surroundingsOf } from '../design/service.ts';
import { knownFieldKeys } from '../people/fields.ts';
import { approveFiles, filesInMessage } from '../files/approve.ts';
import { checkTogether, parseUnfinished, settleUnfinished, type Unfinished } from '../design/unfinished.ts';
import { AudienceError, hasChoosableGroups, isAudiencePause, isResumablePause, resolveAudience, RESUMABLE_PAUSE_REASONS, sqlReasonList, type AudienceInput } from './audience.ts';

export { applyAdvertisingLabel };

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
  /** FT-2 M6: `null` = "not chosen", NEVER "everyone". */
  audienceKind: 'all' | 'group' | null;
  audienceGroupId: string | null;
  /** FT-2 B4: bumped by the database on every content or audience change. */
  contentVersion: number;
  sendLockedAt: Date | null;
  fromTemplateId: string | null;
  /** Provenance (FT2-AC-1): first written by the assistant. */
  aiAssisted: boolean;
  /** Set by the send job when it paused this broadcast for a cause the owner can clear by reviewing again. */
  pausedReason: string | null;
  /** The group this draft pointed at was deleted: choosing an audience is mandatory even with no group left (S-3). */
  audienceGroupGone: boolean;
  /** The group's membership version as this read saw it (null without a group); the digest binds it. */
  audienceMembershipVersion: number | null;
  /** A designed message: blocks, never markup. `bodyText` is derived from it; `null` = a plain-text message. */
  design: EmailDesign | null;
  /** Blocks of a draft that are not finished: kept, never rendered, and the send waits for them. */
  unfinished: Unfinished | null;
  /** How many of them. `null` = none; 0 = a designed message with nothing in it yet. */
  unfinishedCount: number | null;
  /** The second subject of an A/B send, or `null`. */
  subjectB: string | null;
  /** Set on a step of an automation: such a row is edited here but turned on and off by its automation only. */
  automationId: string | null;
  /** The send job is waiting out Shabbat or a festival until this instant. */
  heldUntil: Date | null;
  /** The sender details as they are now (what a review shows), and the copy taken when the message was approved. */
  liveIdentity: ApprovedIdentity;
  approvedIdentity: ApprovedIdentity | null;
  /** The owner's private name for this mailing. NOT content: not in the digest, never rendered. */
  internalName: string | null;
  folderId: string | null;
  /** The digest of what the send modal renders (doc 20 section 4.1), always computed from this row. */
  contentDigest: string;
};

/** A draft, or a broadcast the send job paused for a cause the owner clears by reviewing again (migration 0327). */
export const isReviewable = (b: Pick<BroadcastRow, 'status' | 'pausedReason'>): boolean =>
  b.status === 'draft' || (b.status === 'paused' && isResumablePause(b.pausedReason));

const COLUMNS = `id, tenant_id, subject, body_text, body_html, status::text AS status,
  lint_status::text AS lint_status, lint_findings, lint_warnings_acknowledged,
  has_advertising_label, has_sender_identification, has_optout_instructions,
  is_self_test, materialized_at, scheduled_at, started_at, completed_at, recipient_count,
  daily_cap, next_window_at, estimated_completion_at, cancelled_at, failure_reason,
  audience_kind::text AS audience_kind, audience_group_id, content_version, send_locked_at, from_template_id, ai_assisted, paused_reason, audience_group_gone,
  design, unfinished, unfinished_count, subject_b, automation_id, held_until, internal_name, folder_id, approved_identity, ${LIVE_IDENTITY_SQL} AS live_identity,
  (SELECT g.membership_version::text FROM groups g
    WHERE g.tenant_id = broadcasts.tenant_id AND g.id = broadcasts.audience_group_id) AS audience_membership_version`;

type RawBroadcast = {
  id: string; tenant_id: string; subject: string; body_text: string; body_html: string | null;
  status: string; lint_status: string; lint_findings: LintFinding[]; lint_warnings_acknowledged: boolean;
  has_advertising_label: boolean; has_sender_identification: boolean; has_optout_instructions: boolean;
  is_self_test: boolean; materialized_at: Date | null; scheduled_at: Date | null;
  started_at: Date | null; completed_at: Date | null; recipient_count: number;
  daily_cap: number | null; next_window_at: Date | null; estimated_completion_at: Date | null;
  cancelled_at: Date | null; failure_reason: string | null;
  audience_kind: string | null; audience_group_id: string | null; content_version: number;
  send_locked_at: Date | null; from_template_id: string | null; ai_assisted: boolean;
  audience_membership_version: string | null; paused_reason: string | null; audience_group_gone: boolean;
  design: EmailDesign | null; unfinished: Unfinished | null; unfinished_count: number | null; subject_b: string | null; automation_id: string | null;
  held_until: Date | null;
  approved_identity: ApprovedIdentity | null; live_identity: ApprovedIdentity;
  internal_name: string | null; folder_id: string | null;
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
  audienceKind: r.audience_kind as BroadcastRow['audienceKind'], audienceGroupId: r.audience_group_id,
  contentVersion: r.content_version, sendLockedAt: r.send_locked_at, fromTemplateId: r.from_template_id, aiAssisted: r.ai_assisted,
  pausedReason: r.paused_reason, audienceGroupGone: r.audience_group_gone,
  audienceMembershipVersion: r.audience_membership_version === null ? null : Number(r.audience_membership_version),
  design: r.design, unfinished: r.unfinished, unfinishedCount: r.unfinished_count, subjectB: r.subject_b, automationId: r.automation_id,
  heldUntil: r.held_until, internalName: r.internal_name, folderId: r.folder_id, approvedIdentity: r.approved_identity, liveIdentity: r.live_identity,
  contentDigest: broadcastSendDigest({
    id: r.id, contentVersion: r.content_version, subject: r.subject, bodyText: r.body_text,
    bodyHtml: r.body_html, audienceKind: r.audience_kind as BroadcastRow['audienceKind'],
    audienceGroupId: r.audience_group_id,
    audienceMembershipVersion: r.audience_membership_version === null ? null : Number(r.audience_membership_version),
    identity: r.live_identity,
    ...(r.design === null ? {} : { design: r.design }), ...(r.subject_b === null ? {} : { subjectB: r.subject_b }),
  }),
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
  /** Whether the mail provider can carry pictures inside a message; `false` makes L-01 refuse them before the send. */
  picturesSupported?: boolean;
};

/**
 * The token the LINT-TIME footer is rendered with. A footer is per-recipient, but the lint runs
 * before any recipient exists, so the shape — not any real person's token — is what is checked.
 * 26 base32 characters, so `containsOptOutInstruction` sees the real grammar.
 */
const LINT_PREVIEW_TOKEN = 'a'.repeat(26);

export async function findBroadcast(
  tx: Tx, tenantId: string, id: string, opts: { forUpdate?: boolean } = {},
): Promise<BroadcastRow | null> {
  const r = await tx.query<RawBroadcast>(
    `SELECT ${COLUMNS} FROM broadcasts WHERE tenant_id = $1 AND id = $2${opts.forUpdate ? ' FOR UPDATE' : ''}`,
    [tenantId, id]);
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
  /** Doc 20 M6: omitted/null = "not chosen". Validated against THIS tenant's owner-saved groups. */
  audience?: AudienceInput;
  /** FT2-AC-4 provenance: the template this draft was copied from (the draft never references it live). */
  fromTemplateId?: string | null;
  /** Untrusted design JSON. When present it IS the message: `bodyText` is derived and the one passed is ignored. */
  design?: unknown;
  /** Untrusted. See `design/unfinished.ts`. */
  unfinished?: unknown;
  platformMailDomain?: string;
  subjectB?: string | null;
  /** The page's own name for this message. A second create with the same one returns the draft the first one made. */
  clientKey?: string | null;
};

const labelledSubjectB = (raw: string | null | undefined, required: boolean): string | null =>
  (raw === null || raw === undefined || raw.trim() === '' ? null : applyAdvertisingLabel(raw, required).slice(0, 200));

/** `repeated`: the draft was there already and NOTHING of this request was written. */
export async function createDraft(tx: Tx, input: CreateDraftInput): Promise<BroadcastRow & { repeated?: true }> {
  const settings = broadcastSettings(input.tenant);
  const subject = applyAdvertisingLabel(input.subject, settings.advertisingLabel);
  const audience = input.audience
    ? await resolveAudience(tx, input.tenant.id, input.audience.kind, input.audience.groupId)
    : { kind: null, groupId: null };
  const designed = input.design === undefined || input.design === null ? null
    : await prepareDesign(tx, input.tenant, input.platformMailDomain ?? '', input.design, 'broadcast');
  const bodyText = designed?.bodyText ?? input.bodyText;
  const unfinished = settleUnfinished(parseUnfinished(input.unfinished, designed !== null), designed?.design ?? null, bodyText);
  checkTogether(designed?.design ?? null, unfinished);
  const r = await tx.query<RawBroadcast>(
    `INSERT INTO broadcasts (tenant_id, subject, body_text, body_html, is_self_test, created_by,
                             audience_kind, audience_group_id, from_template_id, design, subject_b, unfinished, client_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7::broadcast_audience_kind,$8,$9,$10::jsonb,$11,$12::jsonb,$13)
     ON CONFLICT (tenant_id, client_key) DO NOTHING RETURNING ${COLUMNS}`,
    [input.tenant.id, subject, bodyText, designed ? null : input.bodyHtml ?? null,
     input.isSelfTest ?? false, input.createdBy ?? null, audience.kind, audience.groupId,
     input.fromTemplateId ?? null, designed ? JSON.stringify(designed.design) : null, labelledSubjectB(input.subjectB, settings.advertisingLabel),
     unfinished === null ? null : JSON.stringify(unfinished), input.clientKey ?? null]);
  if (r.rows[0]) return toBroadcast(r.rows[0]);
  const first = await tx.query<RawBroadcast>(`SELECT ${COLUMNS} FROM broadcasts WHERE tenant_id = $1 AND client_key = $2`, [input.tenant.id, input.clientKey]);
  return { ...toBroadcast(first.rows[0]!), repeated: true };
}

export type UpdateDraftInput = {
  tenant: TenantRow;
  broadcastId: string;
  subject?: string;
  bodyText?: string;
  bodyHtml?: string | null;
  /** `undefined` = unchanged; `{kind:null,groupId:null}` clears the choice. */
  audience?: AudienceInput;
  /** `undefined` = unchanged; `null` turns the message back into plain text (the derived text stays). */
  design?: unknown;
  /** `undefined` = the stored ones stay (they belong to the owner, whoever else edits the design); a message made plain text has none. */
  unfinished?: unknown;
  /** The `content_version` the edit was made on. A draft that moved on since refuses it: the last save must not silently win. */
  baseVersion?: number;
  platformMailDomain?: string;
  subjectB?: string | null;
  /** An editor prepares drafts. Pointing a message the owner approved at other people is the owner's decision. */
  draftOnly?: boolean;
};

/**
 * Editing is a DRAFT-only operation. Once a broadcast is scheduled the body is what the cancel
 * window is about — changing it under a running send would mean two different messages went out
 * under one report.
 */
export async function updateDraft(tx: Tx, input: UpdateDraftInput): Promise<BroadcastRow> {
  const current = await findBroadcast(tx, input.tenant.id, input.broadcastId, { forUpdate: true });
  if (!current) throw new BroadcastGateError('broadcast not found', { broadcastId: input.broadcastId });
  if (input.draftOnly && current.status !== 'draft') throw new BroadcastGateError('only the owner can change this', { reason: 'owner_only' });
  const audienceOnly = input.subject === undefined && input.bodyText === undefined && input.bodyHtml === undefined
    && input.design === undefined && input.subjectB === undefined && input.unfinished === undefined;
  if (current.status !== 'draft' && !(current.status === 'paused' && isAudiencePause(current.pausedReason) && audienceOnly)) {
    throw new BroadcastGateError(`a ${current.status} broadcast cannot be edited`, { status: current.status });
  }
  // The send lock is read-only for the owner too (decision gates 76/77): while the review modal holds a version, a
  // PATCH is refused instead of silently dropping the lock under the open modal. The owner releases the lock
  // (`DELETE /send-lock`, which closing the modal does) and then edits. The database still clears the lock on any
  // content change that reaches it by another path (a group delete clearing a draft's audience), so a stale digest
  // can never be scheduled either way.
  if (current.sendLockedAt !== null) {
    throw new BroadcastGateError('the draft is locked for review; release the lock to edit it', { reason: 'send_locked', sendLockedAt: current.sendLockedAt.toISOString() });
  }
  const audience = input.audience === undefined
    ? { kind: current.audienceKind, groupId: current.audienceGroupId }
    : await resolveAudience(tx, input.tenant.id, input.audience.kind, input.audience.groupId);

  const settings = broadcastSettings(input.tenant);
  const subject = input.subject === undefined
    ? current.subject
    : applyAdvertisingLabel(input.subject, settings.advertisingLabel);
  // A designed message's text is derived. A text edit with no word about the design is an editor that does not know
  // there is one: refusing it is what stops the design from silently disagreeing with the text beside it.
  if (current.design !== null && input.design === undefined && (input.bodyText !== undefined || (input.bodyHtml ?? null) !== null)) {
    throw new BroadcastGateError('the draft is designed; edit its blocks, or send design: null to make it plain text', { reason: 'draft_is_designed' });
  }
  const designed = input.design === undefined || input.design === null ? null
    : await prepareDesign(tx, input.tenant, input.platformMailDomain ?? '', input.design, 'broadcast');
  const design = input.design === undefined ? current.design : designed?.design ?? null;
  const bodyText = designed?.bodyText ?? input.bodyText ?? current.bodyText;
  const unfinished = settleUnfinished(
    input.unfinished !== undefined ? parseUnfinished(input.unfinished, design !== null) : input.design === null ? null : current.unfinished, design, bodyText);
  checkTogether(design, unfinished);
  const bodyHtml = design !== null ? null : input.bodyHtml === undefined ? current.bodyHtml : input.bodyHtml;
  const subjectB = input.subjectB === undefined ? current.subjectB : labelledSubjectB(input.subjectB, settings.advertisingLabel);
  if (current.automationId !== null && (subjectB !== null || audience.kind !== null)) {
    throw new BroadcastGateError('an automation step has one subject and no audience of its own', { reason: 'automation_step' });
  }

  // CR-5: a PATCH that changes nothing is a no-op. It must not reset the lint or the acknowledgement while
  // the digest (and `content_version`) stay put: that would leave a digest the owner cannot act on.
  if (subject === current.subject && bodyText === current.bodyText && bodyHtml === current.bodyHtml
      && subjectB === current.subjectB && canonicalJson(design) === canonicalJson(current.design)
      && canonicalJson(unfinished) === canonicalJson(current.unfinished)
      && audience.kind === current.audienceKind && audience.groupId === current.audienceGroupId) {
    return current;
  }
  // After the no-op, so a save whose answer was lost on the way can simply be sent again.
  if (input.baseVersion !== undefined && input.baseVersion !== current.contentVersion) {
    throw new BroadcastGateError('the draft was changed elsewhere since this edit began', { reason: 'draft_changed', contentVersion: current.contentVersion });
  }

  // A job-paused broadcast keeps its lint (text unchanged; the table's CHECKs require it for every non-draft
  // status). Only a draft's edit invalidates the previous lint: the thing that goes out is the thing checked.
  const resetLint = current.status === 'draft';
  let r;
  try {
    r = await tx.query<RawBroadcast>(
      `UPDATE broadcasts
          SET subject = $3, body_text = $4, body_html = $5, design = $9::jsonb, subject_b = $10, unfinished = $11::jsonb,
              lint_status = CASE WHEN $8 THEN 'unchecked' ELSE lint_status END,
              lint_findings = CASE WHEN $8 THEN '[]'::jsonb ELSE lint_findings END,
              lint_warnings_acknowledged = CASE WHEN $8 THEN false ELSE lint_warnings_acknowledged END,
              lint_checked_at = CASE WHEN $8 THEN NULL ELSE lint_checked_at END,
              has_advertising_label = CASE WHEN $8 THEN false ELSE has_advertising_label END,
              has_sender_identification = CASE WHEN $8 THEN false ELSE has_sender_identification END,
              has_optout_instructions = CASE WHEN $8 THEN false ELSE has_optout_instructions END,
              audience_kind = $6::broadcast_audience_kind, audience_group_id = $7,
              audience_group_gone = CASE WHEN $6::text IS NOT NULL THEN false ELSE audience_group_gone END
        WHERE tenant_id = $1 AND id = $2
        RETURNING ${COLUMNS}`,
      [input.tenant.id, input.broadcastId, subject, bodyText, bodyHtml, audience.kind, audience.groupId, resetLint,
        design === null ? null : JSON.stringify(design), subjectB, unfinished === null ? null : JSON.stringify(unfinished)]);
  } catch (err) {
    // CR-7: the group vanished between the lookup and the write: a refusal, never a 500.
    if ((err as { code?: string }).code === '23503') throw new AudienceError('audience_group_unusable', 'the group is gone');
    throw err;
  }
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
    preferences: readConfig(tenant).enabled,
  });
}

/**
 * The footer as a screen shows it, before there is a reader: the address says it is an example, and says so beside it. Only
 * for eyes: the lint reads the footer with a token of the real shape, and a message is never sent with this one.
 */
export function exampleFooter(tenant: TenantRow, config: ComposeConfig): string {
  const address = inboundAddress(tenant.slug, config.platformMailDomain, { kind: 'unsub', token: 'example' });
  return footerFor(tenant, config, { unsubscribeToken: 'example', consentAt: null }).replace(address, () => `${address} ${EXAMPLE_ADDRESS_HE}`);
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
  /** ONE CLOCK: `lint_checked_at` is stamped from the injected clock, never `new Date()`. */
  at: Date,
  attachmentBytes: readonly number[] = [],
): Promise<LintOutcome> {
  const settings = broadcastSettings(tenant);
  const footer = footerFor(tenant, config, { unsubscribeToken: LINT_PREVIEW_TOKEN, consentAt: null });

  const around = surroundingsOf(tenant, config.platformMailDomain);
  const result = lintBroadcast({
    subject: broadcast.subject,
    subjectB: broadcast.subjectB,
    bodyText: broadcast.bodyText,
    // The HTML that will go out, not a stored copy of it: what is linted is what is rendered.
    designed: broadcast.design !== null,
    // A list that is already fixed goes on with the text it was approved with: nobody can edit that any more.
    samplesAllowed: broadcast.isSelfTest || broadcast.materializedAt !== null,
    unfinished: broadcast.unfinishedCount || (broadcast.bodyText.trim() === '' && broadcast.design === null ? 0 : null),
    bodyHtml: broadcast.design ? designLintHtml(broadcast.design, around) : broadcast.bodyHtml,
    replyAddress: around.replyAddress,
    ...(broadcast.design ? { conditional: conditionalFacts(broadcast.design, await knownGroups(tx, tenant.id, broadcast.design)) } : {}),
    attachmentBytes,
    ...(config.picturesSupported === undefined ? {} : { picturesSupported: config.picturesSupported }),
    advertisingLabelRequired: settings.advertisingLabel,
    senderIdentification: settings.senderIdentification,
    footerText: footer,
    linkAllowlist: config.linkAllowlist,
    attachmentMaxBytes: config.attachmentMaxBytes,
    fieldKeys: await knownFieldKeys(tx, tenant.id),
  });

  const labelling = {
    // What the recipient will see, read from the subject itself: nobody's setting decides it.
    advertisingLabel: broadcast.subject.trimStart().startsWith(ADVERTISING_LABEL)
      && (broadcast.subjectB === null || broadcast.subjectB.trimStart().startsWith(ADVERTISING_LABEL)),
    senderIdentification: settings.senderIdentification.trim() !== '',
    optoutInstructions: containsOptOutInstruction(footer),
  };

  // QA 78 M-1: only a DRAFT's stored lint and labelling facts may be rewritten. A paused, scheduled or sending row keeps
  // the facts it was scheduled with (its text is frozen; the table CHECK allows `false` labelling only on a draft), so a
  // re-lint after the owner changed a setting is computed and RETURNED (the schedule gate then refuses with
  // `lint_blocking` / `labelling_incomplete`) but never written, instead of failing the CHECK with a 500.
  if (broadcast.status === 'draft') await tx.query(
    `UPDATE broadcasts
        SET lint_status = $3::broadcast_lint_status, lint_findings = $4::jsonb, lint_checked_at = $5,
            has_advertising_label = $6, has_sender_identification = $7, has_optout_instructions = $8,
            -- An acknowledgement is of a SPECIFIC set of warnings. A re-lint that finds new ones
            -- must ask again, so the flag is cleared unless the findings are unchanged.
            lint_warnings_acknowledged = lint_warnings_acknowledged AND lint_findings = $4::jsonb
      WHERE tenant_id = $1 AND id = $2`,
    [tenant.id, broadcast.id, result.status, JSON.stringify(result.findings), at,
     labelling.advertisingLabel, labelling.senderIdentification, labelling.optoutInstructions]);

  return { ...result, labelling };
}

/**
 * UX §2.4: warnings are sendable only after an explicit acknowledgement checkbox.
 *
 * An acknowledgement is of a SPECIFIC text (doc 20 section 4.1): the row is locked, the digest of
 * what the owner's screen rendered is recomputed here, and a mismatch acknowledges nothing and
 * returns `content_changed`. A draft that is no longer a draft returns `not_draft`.
 */
export async function acknowledgeWarnings(
  tx: Tx, tenantId: string, broadcastId: string, contentDigest: string, at: Date, actorUserId?: string | null,
): Promise<'ok' | 'content_changed' | 'not_draft' | 'not_found'> {
  const b = await findBroadcast(tx, tenantId, broadcastId, { forUpdate: true });
  if (!b) return 'not_found';
  if (!isReviewable(b)) return 'not_draft';
  if (!digestMatches(contentDigest, b.contentDigest)) {
    await audit(tx, {
      tenantId, action: 'broadcast.send_refused', decision: 'denied', actorType: 'user',
      actorUserId: actorUserId ?? null, broadcastId, at, detail: { reason: 'content_changed', step: 'acknowledge' },
    });
    return 'content_changed';
  }
  await tx.query(
    `UPDATE broadcasts SET lint_warnings_acknowledged = true
      WHERE tenant_id = $1 AND id = $2 AND (status = 'draft' OR (status = 'paused' AND paused_reason IN ${sqlReasonList(RESUMABLE_PAUSE_REASONS)}))`, [tenantId, broadcastId]);
  await audit(tx, {
    tenantId, action: 'broadcast.acknowledged', decision: 'accepted', actorType: 'user',
    actorUserId: actorUserId ?? null, broadcastId, at, detail: { contentVersion: b.contentVersion },
  });
  return 'ok';
}

/**
 * Opening the send modal locks the draft version the modal rendered (decision B4). The digest alone is what
 * makes a stale commit impossible; the lock additionally makes the draft READ-ONLY while it is held:
 * `updateDraft` refuses a PATCH with 409 `broadcast_locked` (gates 76/77), for the owner as well as the
 * assistant. There is NO time comparison in SQL and no timeout: a stale lock (a closed tab) is cleared only by the
 * owner releasing it (`unlockSend`, i.e. closing the modal or the composer's unlock control), never by a timer.
 * A content change that reaches the row another way (a group delete clearing a draft's audience) still clears it
 * in the database, which also changes the digest.
 */
export async function lockForSend(
  tx: Tx, tenantId: string, broadcastId: string, contentDigest: string, at: Date, actorUserId: string,
): Promise<'ok' | 'content_changed' | 'not_draft' | 'not_found'> {
  const b = await findBroadcast(tx, tenantId, broadcastId, { forUpdate: true });
  if (!b) return 'not_found';
  if (!isReviewable(b)) return 'not_draft';
  if (!digestMatches(contentDigest, b.contentDigest)) return 'content_changed';
  await tx.query(`UPDATE broadcasts SET send_locked_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, broadcastId, at]);
  await audit(tx, {
    tenantId, action: 'broadcast.send_locked', decision: 'accepted', actorType: 'user',
    actorUserId, broadcastId, at, detail: { contentVersion: b.contentVersion },
  });
  return 'ok';
}

/** Closing the modal. Idempotent; only a draft has a lock. */
export async function unlockSend(
  tx: Tx, tenantId: string, broadcastId: string, at: Date, actorUserId: string,
): Promise<'ok' | 'not_draft' | 'not_found'> {
  const b = await findBroadcast(tx, tenantId, broadcastId, { forUpdate: true });
  if (!b) return 'not_found';
  // CR-8: closing the modal after the broadcast left draft is a no-op, not a conflict.
  if (!isReviewable(b)) return 'ok';
  if (b.sendLockedAt !== null) {
    await tx.query(`UPDATE broadcasts SET send_locked_at = NULL WHERE tenant_id = $1 AND id = $2`, [tenantId, broadcastId]);
    await audit(tx, {
      tenantId, action: 'broadcast.send_unlocked', decision: 'accepted', actorType: 'user',
      actorUserId, broadcastId, at, detail: {},
    });
  }
  return 'ok';
}

export type ScheduleInput = {
  tenant: TenantRow;
  broadcastId: string;
  /** The digest of what the owner's modal rendered (doc 20 section 4.1). Required, never optional. */
  contentDigest: string;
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

/** Refusals decided BEFORE the lint runs (FT-2): there is no lint outcome to carry. */
export type PreLintRefusal = 'content_changed' | 'audience_unchosen' | 'audience_group_unusable' | 'audience_empty';

export type ScheduleOutcome =
  | { ok: true; broadcast: BroadcastRow; sendAt: Date; jobId: string | null; lint: LintOutcome }
  /** `billing` carries the numbers a billing refusal names (needed vs remaining, the cap, …). */
  | { ok: false; reason: RefusalReason; lint: LintOutcome; billing?: BillingRefusal }
  | { ok: false; reason: PreLintRefusal; lint?: undefined; billing?: undefined };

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
  // The row lock is what makes the digest check meaningful: a concurrent writer either committed
  // first (the recomputed digest differs: refused below) or blocks until this commit and then
  // finds a broadcast that is no longer a draft.
  let broadcast = await findBroadcast(tx, tenant.id, input.broadcastId, { forUpdate: true });
  if (!broadcast) throw new BroadcastGateError('broadcast not found', { broadcastId: input.broadcastId });
  if (broadcast.audienceKind === 'group' && broadcast.audienceGroupId !== null) {
    // CR-2: take the group FOR SHARE BEFORE the digest check, then re-read, so the membership version the
    // digest saw, the one stored below, the sendable count and the reservation are one consistent snapshot:
    // a member change needs the group row (a trigger bumps its version), so it waits for this transaction.
    await tx.query(`SELECT 1 FROM groups WHERE tenant_id = $1 AND id = $2 FOR SHARE`, [tenant.id, broadcast.audienceGroupId]);
    broadcast = (await findBroadcast(tx, tenant.id, input.broadcastId, { forUpdate: true }))!;
  }
  if (broadcast.automationId !== null) {
    throw new BroadcastGateError('an automation step is turned on by its automation', { reason: 'automation_step' });
  }
  if (!isReviewable(broadcast)) {
    throw new BroadcastGateError(`a ${broadcast.status} broadcast cannot be sent again`, { status: broadcast.status });
  }

  const refuse = async (reason: PreLintRefusal, detail: Record<string, unknown> = {}): Promise<ScheduleOutcome> => {
    await audit(tx, {
      tenantId: tenant.id, action: 'broadcast.send_refused', decision: 'denied', actorType: 'user',
      actorUserId: input.actorUserId ?? null, broadcastId: broadcast.id, at, detail: { reason, ...detail },
    });
    return { ok: false, reason };
  };

  // B4: the owner commits exactly what they saw. Nothing is reserved or enqueued on a mismatch.
  if (!digestMatches(input.contentDigest, broadcast.contentDigest)) return refuse('content_changed');

  // M6: an explicit audience once the tenant has a choosable group. A self-test addresses only the
  // owner's own test rows, so it has no audience to choose.
  //
  // M-A: a send that is already MATERIALISED (a mid-send `owner_inactive` pause, or a legacy pause with a list) resumes
  // to its fixed recipient rows. The audience was decided when the list was built, so none of the audience gates apply
  // (exactly as the send job skips them once materialised), the billing reservation is the one it already holds, and
  // nobody is added: only recipients still `queued` are claimed, each with consent re-checked at the claim, and a row
  // already sent is never claimable again.
  const materialised = broadcast.materializedAt !== null;
  let audienceGroupId: string | null = null;
  if (!broadcast.isSelfTest && !materialised) {
    if (broadcast.audienceKind === null && (broadcast.audienceGroupGone || await hasChoosableGroups(tx, tenant.id))) return refuse('audience_unchosen');
    if (broadcast.audienceKind === 'group') {
      try {
        await resolveAudience(tx, tenant.id, 'group', broadcast.audienceGroupId);
      } catch {
        return refuse('audience_group_unusable');
      }
      audienceGroupId = broadcast.audienceGroupId;
      if (await countSendable(tx, tenant.id, at, audienceGroupId) === 0) return refuse('audience_empty');
    }
  }

  // ONE CLOCK: `at` is the owner-chosen send time (the route accepts one), not the instant of
  // this check, so the lint is stamped from the transaction's injected clock.
  const lint = await runLint(tx, tenant, broadcast, config, tx.now?.() ?? at, input.attachmentBytes ?? []);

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
  if (config.billingEnabled && !broadcast.isSelfTest && !materialised) {
    const reserved = await reserveBroadcastSends(tx, { tenantId: tenant.id, broadcastId: broadcast.id, at, audienceGroupId });
    if (!reserved.ok) {
      await audit(tx, {
        tenantId: tenant.id, action: 'billing.send_refused', decision: 'denied', actorType: 'user',
        actorUserId: input.actorUserId ?? null, broadcastId: broadcast.id,
        detail: { ...reserved.refusal },
      });
      return { ok: false, reason: reserved.refusal.reason, lint, billing: reserved.refusal };
    }
  }

  // The cancel window is counted from the click. A time the owner chose further ahead is kept exactly: 20:15 leaves at 20:15.
  const clicked = (tx.now?.() ?? at).getTime();
  const sendAt = new Date(input.immediate ? at.getTime() : Math.max(at.getTime(), clicked + config.cancelWindowSeconds * 1000));

  const updated = await tx.query<RawBroadcast>(
    `UPDATE broadcasts SET status = 'scheduled', scheduled_at = $3, send_locked_at = NULL, paused_reason = NULL,
            -- The details the digest above was checked against, not whatever the business says a moment later.
            approved_identity = $5::jsonb,
            -- M-1: the membership version the owner scheduled against; the send job compares it before materialising.
            -- A materialised send keeps the version it was scheduled with (its list is already fixed).
            scheduled_membership_version = CASE WHEN materialized_at IS NULL THEN $4 ELSE scheduled_membership_version END,
            -- The list the owner approved now: an answer a reader gives after this can only take them out of it (preferences/held.ts).
            approved_at = CASE WHEN materialized_at IS NULL THEN $6 ELSE approved_at END
      WHERE tenant_id = $1 AND id = $2 AND (status = 'draft' OR (status = 'paused' AND paused_reason IN ${sqlReasonList(RESUMABLE_PAUSE_REASONS)}))
      RETURNING ${COLUMNS}`,
    [tenant.id, broadcast.id, sendAt, broadcast.audienceMembershipVersion, JSON.stringify(broadcast.liveIdentity), tx.now?.() ?? at]);
  const row = updated.rows[0];
  if (!row) throw new BroadcastGateError('broadcast changed state while being scheduled');
  // Sending a message with an editor's file is the owner's approval of that file.
  await approveFiles(tx, { tenantId: tenant.id, userId: input.actorUserId ?? null, ids: filesInMessage(broadcast), at: tx.now?.() ?? at, by: 'broadcast' });

  const jobId = await queue.enqueue(tx, {
    kind: 'send_broadcast',
    tenantId: tenant.id,
    payload: { broadcastId: broadcast.id },
    idempotencyKey: `send_broadcast:${broadcast.id}`,
    // The wait is counted from NOW, not from `at`: `at` is the time the owner CHOSE, and measuring from it sent a
    // message scheduled for next week one minute after the click.
    delayMs: Math.max(0, sendAt.getTime() - (tx.now?.() ?? at).getTime()),
    // A broadcast that keeps failing must stop and be visible, not retry for a week. The handler
    // re-enqueues itself for the NEXT window, so this bounds consecutive failures, not duration.
    maxAttempts: 5,
  });

  await audit(tx, {
    tenantId: tenant.id, action: 'broadcast.scheduled', decision: 'accepted', actorType: 'user',
    actorUserId: input.actorUserId ?? null, broadcastId: broadcast.id,
    detail: {
      sendAt: sendAt.toISOString(), isSelfTest: broadcast.isSelfTest,
      contentVersion: broadcast.contentVersion, audienceKind: broadcast.audienceKind, resumedMaterialised: materialised,
      audienceGroupId: broadcast.audienceGroupId, lintStatus: lint.status, warnings: lint.warnings.map((f) => f.rule),
    },
  });

  return { ok: true, broadcast: toBroadcast(row), sendAt, jobId, lint };
}

/** The Hebrew-free one-line reason for each refusal, for a caller that wants to throw. */
const REFUSAL_MESSAGE: Record<RefusalReason | PreLintRefusal, string> = {
  content_changed: 'the broadcast changed since the owner reviewed it; nothing was sent (doc 20 section 4.1)',
  audience_unchosen: 'the owner must choose who receives this broadcast once groups exist; nothing was sent (M6)',
  audience_group_unusable: 'the chosen group is gone, archived or not saved by the owner; nothing was sent',
  audience_empty: 'the chosen group has no active subscribers; nothing was sent',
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
    ...(outcome.lint ? {
      blocking: outcome.lint.blocking, warnings: outcome.lint.warnings, labelling: outcome.lint.labelling,
    } : {}),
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
  const current = await tx.query<{ status: string; automation_id: string | null }>(
    `SELECT status::text AS status, automation_id FROM broadcasts WHERE tenant_id = $1 AND id = $2`, [tenantId, broadcastId]);
  const row = current.rows[0];
  if (!row) throw new BroadcastGateError('broadcast not found', { broadcastId });
  if (row.automation_id !== null) throw new BroadcastGateError('an automation step is stopped by its automation', { reason: 'automation_step' });

  const alreadySent = await countHandedOver(tx, tenantId, broadcastId);
  if (!['draft', 'scheduled', 'sending', 'paused'].includes(row.status)) {
    return { cancelled: false, alreadySent };
  }

  await tx.query(
    `UPDATE broadcasts SET status = 'cancelled', paused_reason = NULL, cancelled_at = $3, next_window_at = NULL, held_until = NULL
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
