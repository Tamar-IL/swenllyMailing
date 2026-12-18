/**
 * apps/api/src/domain/setup/service.ts — reading the setup state and storing the owner's skip choices
 * (FT-2 Phase 3, doc 20 section 5). Every call runs on the caller's tenant transaction.
 *
 * ONE CLOCK: `at` (the injected clock) stamps the skip row and the audit row, and is the `now` the pure
 * derivation compares against. No `now()` in SQL.
 */
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { assistantEffectivelyEnabled, type ControlsEnv } from '../assistant/controls.ts';
import { deriveSetupState, effectiveSetupMode, isSetupMode, isSetupStep, type SetupFacts, type SetupMode, type SetupState, type SetupStep } from './state.ts';

type FactsRow = {
  recipients_done_count: number; recipients_expired_count: number;
  recipients_staged_expires_at: Date | null; recipients_ready_expires_at: Date | null;
  groups_done_count: number; groups_pending_count: number;
  templates_done_count: number; templates_pending_count: number; drafts_count: number;
  test_done_count: number; test_pending_count: number;
  recipients_saved_total: number; recipients_confirmed_total: number; recipients_expired_at: Date | null;
  templates_latest_name: string | null;
  active_subscribers_count: number; recipients_ready_count: number; recipients_open_batch_id: string | null;
  test_pending_id: string | null; test_pending_sent: boolean | null; test_pending_sent_to: string | null; test_confirmed_to: string | null;
};

const toFacts = (r: FactsRow): SetupFacts => ({
  recipientsDoneCount: r.recipients_done_count, recipientsExpiredCount: r.recipients_expired_count,
  recipientsStagedExpiresAt: r.recipients_staged_expires_at, recipientsReadyExpiresAt: r.recipients_ready_expires_at,
  groupsDoneCount: r.groups_done_count, groupsPendingCount: r.groups_pending_count,
  templatesDoneCount: r.templates_done_count, templatesPendingCount: r.templates_pending_count, draftsCount: r.drafts_count,
  testDoneCount: r.test_done_count, testPendingCount: r.test_pending_count,
  recipientsSavedTotal: r.recipients_saved_total, recipientsConfirmedTotal: r.recipients_confirmed_total,
  recipientsExpiredAt: r.recipients_expired_at, templatesLatestName: r.templates_latest_name,
  activeSubscribersCount: r.active_subscribers_count, recipientsReadyCount: r.recipients_ready_count,
  recipientsOpenBatchId: r.recipients_open_batch_id, testPendingId: r.test_pending_id, testPendingSent: r.test_pending_sent,
  testPendingSentTo: r.test_pending_sent_to, testConfirmedTo: r.test_confirmed_to,
});

/** The one read model: the owner's manual screens and the assistant's read tool both come here. */
export async function getSetupState(tx: Tx, tenantId: string, at: Date): Promise<SetupState> {
  const facts = await tx.query<FactsRow>(`SELECT * FROM v_setup_state WHERE tenant_id = $1`, [tenantId]);
  const row = facts.rows[0];
  if (!row) throw new Error('setup state: the tenant is not visible to this transaction');
  const skips = await tx.query<{ step: string; skipped_at: Date }>(`SELECT step::text AS step, skipped_at FROM setup_step_skips WHERE tenant_id = $1`, [tenantId]);
  return deriveSetupState(toFacts(row), {
    now: at,
    skips: skips.rows.flatMap((s) => (isSetupStep(s.step) ? [{ step: s.step, at: s.skipped_at }] : [])),
  });
}

/** Store the owner's choice to skip. Idempotent: a second skip keeps the first row and writes no second audit row. */
export async function skipStep(tx: Tx, input: { tenantId: string; userId: string; step: SetupStep; at: Date }): Promise<SetupState> {
  // An EXPIRED step is re-opened over an older skip (doc 20 N6), so a skip is only honoured if it is newer than the
  // expiry. The owner skipping it now therefore replaces the old row (the tenant role has no UPDATE: delete + insert),
  // so `skipped_at` is the moment they chose, on the injected clock. Any other status keeps the first row (idempotent).
  const current = await getSetupState(tx, input.tenantId, input.at);
  if (current.steps.find((x) => x.step === input.step)?.status === 'expired') {
    await tx.query(`DELETE FROM setup_step_skips WHERE tenant_id = $1 AND step = $2`, [input.tenantId, input.step]);
  }
  const ins = await tx.query(
    `INSERT INTO setup_step_skips (tenant_id, step, skipped_at, skipped_by_user_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, step) DO NOTHING`, [input.tenantId, input.step, input.at, input.userId]);
  if ((ins.rowCount ?? 0) > 0) {
    await audit(tx, { tenantId: input.tenantId, action: 'setup.step_skipped', decision: 'accepted', actorType: 'user',
      actorUserId: input.userId, subjectType: 'setup_step', at: input.at, detail: { step: input.step } });
  }
  return getSetupState(tx, input.tenantId, input.at);
}

/** Take the choice back. Idempotent. */
export async function unskipStep(tx: Tx, input: { tenantId: string; userId: string; step: SetupStep; at: Date }): Promise<SetupState> {
  const del = await tx.query(`DELETE FROM setup_step_skips WHERE tenant_id = $1 AND step = $2`, [input.tenantId, input.step]);
  if ((del.rowCount ?? 0) > 0) {
    await audit(tx, { tenantId: input.tenantId, action: 'setup.step_unskipped', decision: 'accepted', actorType: 'user',
      actorUserId: input.userId, subjectType: 'setup_step', at: input.at, detail: { step: input.step } });
  }
  return getSetupState(tx, input.tenantId, input.at);
}

/** The stored choice, or null when the owner never made one. */
async function readLastMode(tx: Tx, tenantId: string): Promise<SetupMode | null> {
  const r = await tx.query<{ last_mode: string }>(`SELECT last_mode::text AS last_mode FROM setup_preferences WHERE tenant_id = $1`, [tenantId]);
  const m = r.rows[0]?.last_mode;
  return isSetupMode(m) ? m : null;
}

/** Adds the mode fields to a derived state. The effective mode is 'manual' whenever the assistant is not effectively enabled (doc 20 section 6.8). */
export async function withSetupMode(tx: Tx, env: ControlsEnv, tenantId: string, state: SetupState): Promise<SetupState> {
  // Sequential: both run on ONE transaction, which serialises its queries anyway; Promise.all there only hides the order.
  const lastMode = await readLastMode(tx, tenantId);
  const enabled = await assistantEffectivelyEnabled(tx, env, tenantId);
  return { ...state, lastMode, mode: effectiveSetupMode(lastMode, enabled) };
}

/** Store the owner's chosen mode. Idempotent: choosing the stored value again writes no second audit row. */
export async function setSetupMode(tx: Tx, input: { tenantId: string; userId: string; mode: SetupMode; at: Date }): Promise<void> {
  const prev = await readLastMode(tx, input.tenantId);
  await tx.query(
    `INSERT INTO setup_preferences (tenant_id, last_mode, updated_at, updated_by_user_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id) DO UPDATE SET last_mode = EXCLUDED.last_mode, updated_at = EXCLUDED.updated_at, updated_by_user_id = EXCLUDED.updated_by_user_id
       WHERE setup_preferences.last_mode <> EXCLUDED.last_mode`,
    [input.tenantId, input.mode, input.at, input.userId]);
  if (prev !== input.mode) {
    await audit(tx, { tenantId: input.tenantId, action: 'setup.mode_set', decision: 'accepted', actorType: 'user',
      actorUserId: input.userId, subjectType: 'setup_mode', at: input.at, detail: { mode: input.mode, from: prev } });
  }
}
