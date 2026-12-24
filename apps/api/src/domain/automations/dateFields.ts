/** apps/api/src/domain/automations/dateFields.ts — the owner's date fields, for "every year on a date" (domain/people/fields.ts owns them). */
import type { Tx } from '../../db/pool.ts';

export type DateField = { id: string; name: string };

export const listDateFields = async (tx: Tx, tenantId: string): Promise<DateField[]> =>
  (await tx.query<DateField>(`SELECT id, name::text AS name FROM subscriber_fields WHERE tenant_id = $1 AND kind = 'date' ORDER BY position, name`, [tenantId])).rows;

/** Held to the end of the transaction, so a field being deleted at this moment cannot leave an automation with no start. */
export const holdDateField = async (tx: Tx, tenantId: string, id: string): Promise<boolean> =>
  ((await tx.query(`SELECT 1 FROM subscriber_fields WHERE tenant_id = $1 AND id = $2 AND kind = 'date' FOR SHARE`, [tenantId, id])).rowCount ?? 0) > 0;
