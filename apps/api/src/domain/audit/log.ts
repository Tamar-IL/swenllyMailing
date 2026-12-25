/**
 * apps/api/src/domain/audit/log.ts — the append-only decision record (AC-F7, PRD §9).
 *
 * `audit_log` is append-only by GRANT and by trigger; this module is the only writer. Two rules
 * a reviewer should be able to check by reading the call sites:
 *
 *   1. **Every gate decision writes a row, including the ones that do nothing.** A dropped
 *      message, a quarantined message and a rate-limited message each produce a row, because
 *      "nothing happened" is precisely the outcome the owner needs to be able to see (AC-D1)
 *      and the auditor needs to be able to prove (AC-I2).
 *   2. **The action namespace is a closed list.** `<subject>.<verb>` strings drift into
 *      unqueryable free text the moment they are typed inline at call sites.
 */
import type { Tx } from '../../db/pool.ts';
import type { Verdict } from '../../ports/types.ts';

export type AuditAction =
  // inbound gates
  | 'inbound.received'
  | 'inbound.dropped'          // AC-I1 unresolvable local-part
  | 'inbound.quarantined'      // AC-I2 auth gate
  | 'inbound.rate_limited'     // AC-I4
  | 'inbound.unhandled'        // classified, but this phase has no action for it
  | 'webhook.rejected'         // AC-I3 signature / freshness
  | 'webhook.replayed'         // AC-I3 nonce collision
  // S-3 (`docs/review/25-critic.md`): the quarantine-release path and operator alerting.
  | 'inbound.quarantine_released'   // an operator override re-ran the pipeline for one message
  | 'inbound.quarantine_dismissed'  // an operator closed a quarantine row with no action
  | 'alert.raised'                  // `domain/alerts/alerts.ts` — always written, even with no
                                     // OPERATOR_ALERT_EMAIL/WEBHOOK_URL configured
  // subscribe / consent
  | 'subscribe.requested'
  | 'subscribe.already_active'
  | 'subscribe.already_active_ack_sent'   // B4: the reply that makes the decision above visible
  | 'subscribe.suppressed'
  | 'subscribe.refused_platform_domain'   // R21-1: an address on our own mail domain is never a subscriber
  | 'subscribe.confirmation_sent'
  | 'subscribe.confirmed'
  | 'subscribe.clarification_sent'
  | 'subscribe.clarification_suppressed'
  | 'subscribe.welcome_sent'
  | 'subscribe.purged'
  // FT-2 Phase 1a — contact import. Every owner step and every automated decision about an
  // imported person leaves a row; none carries an address in `detail`.
  | 'import.uploaded' | 'import.parsed' | 'import.parse_failed' | 'import.mapped' | 'import.ready'
  | 'import.commit_asked' | 'import.commit_ask_dropped' | 'import.committed' | 'import.invite_scheduled' | 'import.invite_skipped'
  | 'import.confirmed' | 'import.not_requested' | 'import.declined' | 'import.reply_ignored'
  | 'import.halted' | 'import.expired' | 'import.cancelled' | 'import.low_confirmation' | 'import.manual_previewed'
  | 'import.row_excluded' | 'import.row_restored' | 'import.groups_set' | 'import.encoding_overridden'
  | 'import.manual_added' | 'import.manual_refused'
  | 'mail.refused_imported_pending'
  | 'consent.recorded'
  | 'unsubscribe.applied'
  | 'unsubscribe.unknown'
  | 'unsubscribe.test_link'          // the placeholder removal address of a test mail was used: nothing changes
  | 'unsubscribe.token_sender_mismatch'
  // the preference centre by mail (`domain/preferences/`)
  | 'preference.settings_changed'
  | 'preference.menu_sent'
  | 'preference.changed'
  | 'preference.unclear'
  | 'preference.ignored'
  // files, lanes and the Sharing Engine (Phases 5-7). AC-F7 reads this namespace.
  | 'file.uploaded'
  | 'file.lane_prepared'
  | 'file.published'
  | 'file_request.received'
  | 'file_request.confirm_sent'          // A3: an unknown requester must confirm first
  | 'file_request.confirm_pending'
  | 'file_request.confirmed'
  | 'file_request.confirm_wrong_sender'  // the token was forwarded; the mailbox was not
  | 'file_request.confirm_unreadable'
  | 'file_request.confirm_noop'
  | 'file_request.rejected'
  | 'file_request.rejection_suppressed'  // UX §4.7: one refusal per sender per hour
  | 'file_request.denied'
  | 'file_share.granted'                 // AC-F7's primary row
  | 'file_copy.rotated'                  // AC-F5: the copy swap, visible as `עותק N`
  // outbound
  | 'mail.sent'
  | 'mail.failed'
  | 'mail.expired_dropped'        // a code mail that could not leave before its code expired
  | 'mail.skipped_stale'          // the person's state changed while the mail waited
  | 'broadcast.waiting_limit'     // the provider said wait
  | 'broadcast.rescued' | 'import.retried'           // the safety net restarted a mailing with no job
  // broadcast (Phase 4)
  | 'broadcast.scheduled'
  | 'broadcast.send_refused'       // AC-B4 lint / AC-B6 labelling gate
  | 'broadcast.cancelled'
  | 'broadcast.materialized'       // AC-B1 / AC-S4 segmentation
  | 'broadcast.started'
  | 'broadcast.paced'              // F6: out of daily budget, resuming next window
  | 'broadcast.completed'
  | 'broadcast.recipient_failed'
  // delivery events and suppression (AC-B5, A7)
  | 'delivery.recorded'
  | 'delivery.unmatched'
  | 'suppression.applied'
  // S-6 (critic) / advisor memo §5: the delivery-lane canary. One row per lane per scheduled run.
  | 'delivery.lane_canary_checked'
  // ---- dashboard (Phase 3/8). Added by the frontend engineer; additive to the closed list. ----
  // Auth events carry `tenant_id = NULL` when they happen before a tenant is resolved (a failed
  // login has no tenant by definition), so they are deliberately NOT part of the owner-facing
  // activity feed — they are the operator's trail, read on the system pool.
  | 'auth.login'
  | 'auth.login_failed'
  | 'auth.logout'
  | 'auth.reset_requested'
  | 'auth.reset_failed'
  | 'auth.reset_completed'
  // Owner actions taken IN the dashboard. UX §2.9: "every change writes to the audit log with
  // actor + timestamp", which is why each of these carries `actorUserId`.
  | 'dashboard.subscriber_unsubscribed'   // F1's third leg — the one-click "mark as removed"
  | 'dashboard.settings_changed'
  | 'dashboard.reply_to_verification_requested'
  | 'dashboard.reply_to_verified'
  | 'dashboard.self_test_started'
  | 'file_request.approved'               // the §2.8 approval queue
  | 'file_request.rejected'
  // S-5 (critic final pass, `docs/review/29-critic-final.md`): a support-assisted change made by
  // an OPERATOR, not the tenant's own dashboard user — `consent_mode` (D8) and
  // `unknown_requester_policy` (A3), via `scripts/tenant-settings.ts`. Distinct from
  // `dashboard.settings_changed` (which always carries `actorUserId`) precisely because there is
  // no dashboard user here: the operator identity is a typed string in `detail.operator`.
  | 'tenant.settings_changed_by_operator'
  // RT4-09 (fix round 7B): the same accountability shape as the action above, for
  // `scripts/create-tenant.ts` — records which database the provisioning run actually landed in
  // (`detail.resolvedDatabaseTarget`), so an operator shell that reaches the wrong one leaves a
  // row that says so, wherever it lands.
  | 'tenant.provisioned_by_operator'
  // Drive connection tier (architecture §2.4/§2.5). `detail` carries storageAccountId,
  // accountEmail, grantedScopes, outcome — NEVER a token (the sentinel-scan gate,
  // `DR-SEC.no-token-in-output.test.ts`, is what proves that in practice).
  | 'integration.connected'
  | 'integration.connect_denied'
  | 'integration.connect_scope_refused'
  | 'integration.disconnected'
  | 'integration.token_rotated'
  | 'integration.revoked_by_provider'
  | 'integration.revoke_failed'
  | 'integration.drive_degraded'
  // R16-1: the quota probe showed free space and cleared a `storage_quota_exceeded` degradation.
  | 'integration.drive_quota_recovered'
  // R16-6: a token was discarded locally WITHOUT a /revoke because a live row (any tenant) still
  // depends on the same Google grant. `detail` carries `{ reason }` only.
  | 'integration.grant_discarded_not_revoked'
  | 'integration.degradation_cleared_by_operator'
  // R20-5 / R20-6 (SES): the provider paused the whole account (a platform halt), and a tenant's own
  // rolling bounce/complaint rate tripped the breaker. Both are cleared only by an operator, which
  // leaves the matching `*_cleared` / `*_resumed` row with the operator's typed reason.
  | 'outbound.provider_suspended'
  | 'outbound.provider_halt_cleared'
  | 'outbound.tenant_breaker_tripped'
  /** A mail to the owner that is sent once in a while, not once for each event: this row is what the next one looks for. */
  | 'owner.notice_sent'
  | 'outbound.tenant_resumed'
  | 'mail.refused_standing'
  | 'tenant.daily_limit_set'
  // Subscription billing (`docs/06-prd-subscription-billing.md`, AC-A1). Every state change, every
  // charge attempt and every operator action on an account writes one of these. `detail` carries
  // states, plan codes, agorot amounts and the provider's charge REFERENCE — never card data (§8).
  | 'billing.trial_expired'
  | 'billing.charge_succeeded'
  | 'billing.charge_declined'
  // A provider charge SUCCEEDED but the account moved before it could be applied (renewal.ts step 3).
  // Money moved with no state change: reconciliation and support must act on this row.
  | 'billing.charge_unapplied'
  | 'billing.suspended'
  | 'billing.canceled'
  | 'billing.cancel_requested'
  | 'billing.plan_started'
  | 'billing.payment_method_attached'
  | 'billing.sends_approved'
  // The send gate refused a broadcast for a billing reason (§5.2/§5.3) — written even though
  // nothing was sent, per this file's rule 1, under the same `broadcast.send_refused` decision
  // shape as the lint refusals.
  | 'billing.send_refused'
  // FT-2 Phase 2: groups, templates, the send-modal lock and the test send. No row carries an
  // address or a subscriber list: counts and ids only.
  | 'group.created' | 'group.renamed' | 'group.saved' | 'group.archived' | 'group.deleted'
  | 'group.members_changed' | 'group.members_refused' | 'group.rule_changed'
  | 'automation.created' | 'automation.changed' | 'automation.activated' | 'automation.refused' | 'automation.paused' | 'automation.deleted' | 'automation.enrolled' | 'automation.left' | 'automation.acted'
  | 'broadcast.duplicated' | 'automation.duplicated' | 'subscribers.exported'
  | 'broadcast.deleted' | 'broadcast.archived' | 'broadcast.unarchived' | 'broadcast.renamed' | 'broadcast.ready' | 'broadcast.returned' | 'broadcast.moved'
  | 'campaign_folder.created' | 'campaign_folder.renamed' | 'campaign_folder.deleted'
  | 'subscribers.bulk_action' | 'subscriber.edited'
  | 'subscriber_field.created' | 'subscriber_field.renamed' | 'subscriber_field.deleted' | 'subscriber_field.refused' | 'import.fields_updated'
  // Sign-up forms. A dropped request carries its reason and never the address: nobody has shown it is theirs.
  | 'signup_form.created' | 'signup_form.published' | 'signup_form.renamed' | 'signup_form.status_changed' | 'signup_form.deleted'
  | 'signup_form.request_mailed' | 'signup_form.request_dropped' | 'signup_form.request_declined' | 'signup_form.details_confirmed'
  | 'template.created' | 'template.updated' | 'template.saved' | 'template.deleted'
  | 'picture.added' | 'picture.changed' | 'picture.removed' | 'brand.changed' | 'file.renamed' | 'file.hidden' | 'file.restored'
  | 'template.refused' | 'template.used'
  | 'broadcast.send_locked' | 'broadcast.send_unlocked' | 'broadcast.acknowledged'
  | 'testsend.queued' | 'testsend.refused' | 'testsend.sent' | 'testsend.failed' | 'testsend.confirmed'
  // FT-2 Phase 3: the owner chose to skip a setup step, or took the choice back. Step name only.
  | 'setup.step_skipped' | 'setup.step_unskipped' | 'setup.mode_set'
  // The public API and the outgoing webhooks. Names, scopes, hosts and ids only; never a key, a secret or an address of a person.
  | 'api_key.created' | 'api_key.revoked' | 'api.write'
  | 'webhook_endpoint.created' | 'webhook_endpoint.changed' | 'webhook_endpoint.deleted' | 'webhook_endpoint.secret_rotated'
  | 'api_invites.paused' | 'api_invites.resumed'
  | 'webhook_endpoint.paused' | 'webhook_endpoint.resumed' | 'webhook_endpoint.tested'
  // FT-2 Phase 4: the owner's own assistant off-switch, and clearing the conversation. No chat text in either.
  | 'assistant.owner_switch_set' | 'assistant.conversation_cleared'
  // The team, and one person in several businesses. No address in `detail`: the subject id is the person or the invitation.
  | 'team.invited' | 'team.invite_resent' | 'team.invite_cancelled' | 'team.joined' | 'team.role_changed' | 'team.removed'
  | 'auth.business_switched'
  // What the owner chose for messages that were already approved when the sender details changed.
  | 'broadcast.approved_identity_kept' | 'broadcast.approved_identity_updated'
  // Somebody who had already been removed answered why, in one word. Changes nothing else.
  | 'unsubscribe.reason_recorded';

export type AuditDecision = 'granted' | 'denied' | 'quarantined' | 'dropped' | 'accepted' | 'noop';

export type AuditEntry = {
  tenantId: string | null;
  action: AuditAction;
  decision?: AuditDecision;
  actorType: 'system' | 'user' | 'inbound';
  actorUserId?: string | null;
  actorEmail?: string | null;
  dmarcResult?: Verdict | null;
  trustBasis?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
  fileId?: string | null;
  subscriberId?: string | null;
  broadcastId?: string | null;
  inboundMessageId?: string | null;
  detail?: Record<string, unknown>;
  /** Explicit override of `occurred_at`; normally omitted (the injected clock, else `now()`). */
  at?: Date;
};

/**
 * Write one audit row on the caller's transaction. Deliberately takes a `Tx`: an audit row that
 * commits separately from the decision it records can outlive a rollback, or fail to exist after
 * one — and either way the log stops being evidence.
 */
export async function audit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, action, decision, actor_type, actor_user_id, actor_email,
        dmarc_result, trust_basis, subject_type, subject_id, file_id, subscriber_id, broadcast_id,
        inbound_message_id, detail, occurred_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb, COALESCE($16::timestamptz, now()))`,
    [
      entry.tenantId, entry.action, entry.decision ?? null, entry.actorType,
      entry.actorUserId ?? null, entry.actorEmail ?? null,
      entry.dmarcResult ?? null, entry.trustBasis ?? null,
      entry.subjectType ?? null, entry.subjectId ?? null, entry.fileId ?? null,
      entry.subscriberId ?? null, entry.broadcastId ?? null, entry.inboundMessageId ?? null,
      JSON.stringify(entry.detail ?? {}),
      // R16-11 / QA4-07: the injected clock, at the one chokepoint; `now()` only without one.
      entry.at ?? tx.now?.() ?? null,
    ],
  );
}

/**
 * L-6: a `*.refused` row is written at most once per (tenant, action, reason) per minute, so a client that
 * hammers a refused route cannot fill the audit log. ONE CLOCK: the window is measured from `entry.at`
 * (the caller's injected clock), both for the cutoff and for the stored `occurred_at`.
 */
export const REFUSAL_THROTTLE_MS = 60_000;
export async function auditRefusalThrottled(tx: Tx, entry: AuditEntry & { at: Date; detail: { reason: string } }): Promise<boolean> {
  const since = new Date(entry.at.getTime() - REFUSAL_THROTTLE_MS);
  const seen = await tx.query(
    `SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = $2 AND detail->>'reason' = $3
        AND occurred_at > $4 AND occurred_at <= $5 LIMIT 1`,
    [entry.tenantId, entry.action, entry.detail.reason, since, entry.at]);
  if ((seen.rowCount ?? 0) > 0) return false;
  await audit(tx, entry);
  return true;
}

/** Read the audit trail for one subscriber. Used by the D6 "send the clarification once" rule. */
export async function countAudit(
  tx: Tx,
  where: { tenantId: string; action: AuditAction; subscriberId?: string; actorEmail?: string },
): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit_log
      WHERE tenant_id = $1 AND action = $2
        AND ($3::uuid  IS NULL OR subscriber_id = $3::uuid)
        AND ($4::citext IS NULL OR actor_email  = $4::citext)`,
    [where.tenantId, where.action, where.subscriberId ?? null, where.actorEmail ?? null],
  );
  return Number(r.rows[0]?.n ?? '0');
}
