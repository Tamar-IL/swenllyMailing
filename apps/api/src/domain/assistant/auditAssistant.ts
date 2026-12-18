/** apps/api/src/domain/assistant/auditAssistant.ts — audit rows written under the assistant role (named columns only, no SELECT). */
import type { Tx } from '../../db/pool.ts';

export async function auditAssistant(
  tx: Tx, at: Date, row: { tenantId: string; action: string; decision: string; subjectType?: string; subjectId?: string | null; detail?: Record<string, string | number | boolean | null> },
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, action, decision, actor_type, subject_type, subject_id, detail, occurred_at) VALUES ($1,$2,$3,'assistant',$4,$5,$6::jsonb,$7)`,
    [row.tenantId, row.action, row.decision, row.subjectType ?? null, row.subjectId ?? null, JSON.stringify(row.detail ?? {}), at]);
}
