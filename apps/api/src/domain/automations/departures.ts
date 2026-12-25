/**
 * apps/api/src/domain/automations/departures.ts — how long the note "this person left this group" is kept (0441).
 *
 * It is there for one thing: to start an automation. After the longest wait in the automations that start from that group, and
 * the days an automation still calls on time, it can start nothing more. A note about a group nothing starts from goes at once.
 */
import type { Tx } from '../../db/pool.ts';
import { LATE_DAYS } from './flow.ts';

export async function purgeGroupDepartures(tx: Tx, tenantId: string, at: Date): Promise<number> {
  return (await tx.query(
    `DELETE FROM group_departures d WHERE d.tenant_id = $1 AND NOT EXISTS (
       SELECT 1 FROM automations a WHERE a.tenant_id = d.tenant_id AND a.trigger_group_id = d.group_id AND a.trigger_kind::text = 'left_group'
          AND d.left_at > $2::timestamptz - make_interval(days => $3::int, mins => coalesce((SELECT max(x.delay_minutes) FROM automation_steps x WHERE x.automation_id = a.id), 0)))`,
    [tenantId, at, LATE_DAYS])).rowCount ?? 0;
}
