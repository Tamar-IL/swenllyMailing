/**
 * apps/api/src/domain/assistant/controls.ts — the four switches (doc 20 section 6.6 step 1). Any one off wins; none can turn
 * another back on. Reads through the assistant role (its own column grants), so it needs no app-role session.
 */
import type { Tx } from '../../db/pool.ts';
import { AssistantError } from './errors.ts';

export type ControlsEnv = { enabled: boolean };

export async function checkControls(tx: Tx, env: ControlsEnv, tenantId: string): Promise<void> {
  if (!env.enabled) throw new AssistantError('disabled');
  const flag = await tx.query<{ assistant_enabled: boolean }>(`SELECT assistant_enabled FROM platform_flags LIMIT 1`);
  if (flag.rows[0]?.assistant_enabled === false) throw new AssistantError('disabled');
  const t = await tx.query<{ assistant_disabled_at: Date | null; assistant_owner_off_at: Date | null }>(
    `SELECT assistant_disabled_at, assistant_owner_off_at FROM tenants WHERE id = $1`, [tenantId]);
  if (!t.rows[0] || t.rows[0].assistant_disabled_at) throw new AssistantError('disabled');
  if (t.rows[0].assistant_owner_off_at) throw new AssistantError('owner_off');
}

/**
 * "Assistant effectively enabled" (doc 20 sections 5 and 6.8): the same four switches as `checkControls`, as a yes/no. Used where
 * the answer picks a screen (the setup mode) instead of refusing a turn, so it never throws for a switch that is off.
 */
export async function assistantEffectivelyEnabled(tx: Tx, env: ControlsEnv, tenantId: string): Promise<boolean> {
  try { await checkControls(tx, env, tenantId); return true; }
  catch (e) { if (e instanceof AssistantError) return false; throw e; }
}
