/**
 * apps/api/src/domain/automations/dateFields.ts — the one door between automations and custom date fields.
 *
 * "A date every year" needs two facts from the custom-fields module: which date fields an owner has, and each person's
 * value. That module calls `provideDateFields` once, when the application is composed. Until it does, `list` is empty, so
 * the screen does not offer the trigger and `checkTrigger` refuses it.
 */
import type { Tx } from '../../db/pool.ts';

export type DateField = { id: string; name: string };
export type DateFieldSource = {
  /** The tenant's date fields, in the order the owner keeps them. */
  list(tx: Tx, tenantId: string): Promise<DateField[]>;
  /**
   * A SELECT giving `(subscriber_id uuid, value date)`, at most one row per person. It may use `$1` (the tenant) and `$3`
   * (the field id, text) and no other parameter. Fixed text written by the module, never built from anything typed.
   */
  valuesSql: string;
};

const none: DateFieldSource = { list: async () => [], valuesSql: `SELECT NULL::uuid AS subscriber_id, NULL::date AS value WHERE $1::uuid IS NULL AND $3::text IS NULL` };
let source = none;
export const dateFields = (): DateFieldSource => source;
/** Returns a function that puts the previous source back (tests). */
export function provideDateFields(next: DateFieldSource): () => void { const was = source; source = next; return () => { source = was; }; }
