/**
 * apps/api/test/helpers/assertAudit.ts — read the trail the product is judged on.
 *
 * Several acceptance criteria are about what DID NOT happen (AC-I2 "no subscribe, no file
 * share"; AC-I4 "drops further messages"). Asserting an absence needs a positive record that the
 * decision was taken, or a green test only proves the code never ran. That record is
 * `audit_log`, so these helpers exist to make "prove the refusal" as easy as "prove the action".
 */
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.ts';

export type AuditRow = {
  action: string;
  decision: string | null;
  actorEmail: string | null;
  actorUserId: string | null;
  trustBasis: string | null;
  dmarcResult: string | null;
  subscriberId: string | null;
  inboundMessageId: string | null;
  detail: Record<string, unknown>;
};

/** Every audit row, oldest first. Read on the SYSTEM pool so pre-resolution rows are included. */
export async function auditRows(db: Db, tenantId?: string | null): Promise<AuditRow[]> {
  return db.withSystem(async (tx) => {
    const r = await tx.query<{
      action: string; decision: string | null; actor_email: string | null; actor_user_id: string | null;
      trust_basis: string | null; dmarc_result: string | null;
      subscriber_id: string | null; inbound_message_id: string | null; detail: Record<string, unknown>;
    }>(
      tenantId === undefined
        ? `SELECT action, decision, actor_email::text AS actor_email, actor_user_id, trust_basis,
                  dmarc_result::text AS dmarc_result,
                  subscriber_id, inbound_message_id, detail FROM audit_log ORDER BY id`
        : `SELECT action, decision, actor_email::text AS actor_email, actor_user_id, trust_basis,
                  dmarc_result::text AS dmarc_result,
                  subscriber_id, inbound_message_id, detail FROM audit_log
             WHERE tenant_id IS NOT DISTINCT FROM $1 ORDER BY id`,
      tenantId === undefined ? [] : [tenantId]);
    return r.rows.map((row) => ({
      action: row.action, decision: row.decision, actorEmail: row.actor_email,
      actorUserId: row.actor_user_id, trustBasis: row.trust_basis,
      dmarcResult: row.dmarc_result, subscriberId: row.subscriber_id,
      inboundMessageId: row.inbound_message_id, detail: row.detail ?? {},
    }));
  });
}

export async function auditActions(db: Db, tenantId?: string | null): Promise<string[]> {
  return (await auditRows(db, tenantId)).map((r) => r.action);
}

export async function assertAudited(db: Db, action: string, tenantId?: string | null): Promise<AuditRow> {
  const rows = await auditRows(db, tenantId);
  const row = rows.find((r) => r.action === action);
  assert.ok(row, `expected an audit row for ${action}; saw: ${rows.map((r) => r.action).join(', ') || '(none)'}`);
  return row;
}

export async function assertNotAudited(db: Db, action: string, tenantId?: string | null): Promise<void> {
  const rows = await auditRows(db, tenantId);
  assert.equal(rows.filter((r) => r.action === action).length, 0,
    `expected NO audit row for ${action}, but found one`);
}

export type AnomalyRow = { kind: string; severity: string; scopeKey: string | null; occurrences: number };

export async function anomalies(db: Db): Promise<AnomalyRow[]> {
  return db.withSystem(async (tx) => {
    const r = await tx.query<{ kind: string; severity: string; scope_key: string | null; occurrences: number }>(
      `SELECT kind, severity::text AS severity, scope_key, occurrences FROM anomalies ORDER BY first_seen_at, kind`);
    return r.rows.map((row) => ({
      kind: row.kind, severity: row.severity, scopeKey: row.scope_key, occurrences: row.occurrences,
    }));
  });
}

/** Subscriber rows for one tenant, read through RLS exactly as the application would. */
export async function subscribers(db: Db, tenantId: string): Promise<
  { email: string; status: string; isTest: boolean; confirmToken: string | null; unsubscribeToken: string }[]
> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{
      email: string; status: string; is_test: boolean; confirm_token: string | null; unsubscribe_token: string;
    }>(`SELECT email::text AS email, status::text AS status, is_test, confirm_token, unsubscribe_token
          FROM subscribers ORDER BY created_at, email`);
    return r.rows.map((row) => ({
      email: row.email, status: row.status, isTest: row.is_test,
      confirmToken: row.confirm_token, unsubscribeToken: row.unsubscribe_token,
    }));
  });
}

export async function consentRecords(db: Db, tenantId: string): Promise<
  { email: string; state: string; mode: string; requestRawText: string; confirmationRawText: string | null;
    requestDmarc: string; confirmationDmarc: string | null; confirmedAt: Date | null }[]
> {
  return db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{
      email: string; state: string; mode: string; request_raw_text: string; confirmation_raw_text: string | null;
      request_dmarc: string; confirmation_dmarc: string | null; confirmed_at: Date | null;
    }>(`SELECT email::text AS email, state::text AS state, mode::text AS mode, request_raw_text,
               confirmation_raw_text, request_dmarc::text AS request_dmarc,
               confirmation_dmarc::text AS confirmation_dmarc, confirmed_at
          FROM consent_records ORDER BY created_at`);
    return r.rows.map((row) => ({
      email: row.email, state: row.state, mode: row.mode,
      requestRawText: row.request_raw_text, confirmationRawText: row.confirmation_raw_text,
      requestDmarc: row.request_dmarc, confirmationDmarc: row.confirmation_dmarc,
      confirmedAt: row.confirmed_at,
    }));
  });
}

export type QuarantinedRow = {
  id: string; tenantId: string | null; inboundMessageId: string;
  reason: string; dmarc: string; authSource: string;
  // S-3, item 1/2 (`docs/review/25-critic.md`) — the diagnostic and release/dismiss columns
  // added by migration 0110. Optional in shape only for callers that predate this feature; every
  // row written after it carries them.
  wouldHaveBeen: string | null; observedAuthservId: string | null; configuredAuthservId: string | null;
  releasedAt: Date | null; releasedBy: string | null; dismissedAt: Date | null; dismissedBy: string | null;
};

export async function quarantined(db: Db): Promise<QuarantinedRow[]> {
  return db.withSystem(async (tx) => {
    const r = await tx.query<{
      id: string; tenant_id: string | null; inbound_message_id: string;
      reason: string; dmarc: string; auth_source: string;
      would_have_been: string | null; observed_authserv_id: string | null; configured_authserv_id: string | null;
      released_at: Date | null; released_by: string | null; dismissed_at: Date | null; dismissed_by: string | null;
    }>(
      `SELECT id, tenant_id, inbound_message_id, reason, dmarc::text AS dmarc, auth_source::text AS auth_source,
              would_have_been, observed_authserv_id, configured_authserv_id,
              released_at, released_by, dismissed_at, dismissed_by
         FROM inbound_quarantine ORDER BY created_at`);
    return r.rows.map((row) => ({
      id: row.id, tenantId: row.tenant_id, inboundMessageId: row.inbound_message_id,
      reason: row.reason, dmarc: row.dmarc, authSource: row.auth_source,
      wouldHaveBeen: row.would_have_been, observedAuthservId: row.observed_authserv_id,
      configuredAuthservId: row.configured_authserv_id,
      releasedAt: row.released_at, releasedBy: row.released_by,
      dismissedAt: row.dismissed_at, dismissedBy: row.dismissed_by,
    }));
  });
}

export async function inboundStatuses(db: Db): Promise<{ recipient: string; status: string; intent: string | null }[]> {
  return db.withSystem(async (tx) => {
    const r = await tx.query<{ recipient: string; status: string; intent: string | null }>(
      `SELECT recipient, status::text AS status, intent FROM inbound_messages ORDER BY created_at`);
    return r.rows;
  });
}
