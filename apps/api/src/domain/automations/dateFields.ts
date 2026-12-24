/** apps/api/src/domain/automations/dateFields.ts — the owner's own fields, as far as an automation starts from one or writes one (domain/people/fields.ts owns them). */
import type { Tx } from '../../db/pool.ts';
import type { FieldKind } from '../people/values.ts';

export type DateField = { id: string; name: string };

export const listDateFields = async (tx: Tx, tenantId: string): Promise<DateField[]> =>
  (await tx.query<DateField>(`SELECT id, name::text AS name FROM subscriber_fields WHERE tenant_id = $1 AND kind = 'date' ORDER BY position, name`, [tenantId])).rows;

/** Its kind, or `null`. Held to the end of the transaction, so a field being deleted at this moment cannot leave an automation with no start. */
export const holdField = async (tx: Tx, tenantId: string, id: string): Promise<FieldKind | null> =>
  (await tx.query<{ kind: FieldKind }>(`SELECT kind::text AS kind FROM subscriber_fields WHERE tenant_id = $1 AND id = $2 FOR SHARE`, [tenantId, id])).rows[0]?.kind ?? null;
