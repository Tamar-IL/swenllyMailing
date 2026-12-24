/**
 * The one place that counts what the provider was given. It wraps the outbound port, so no sender can forget:
 * mailings, tests, confirmations, welcomes, automation messages, owner notices, alerts and the canary all pass here.
 */
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Logger } from '../../lib/logger.ts';
import type { OutboundMailPort } from '../../ports/types.ts';

export function meteredOutbound(port: OutboundMailPort, deps: { db: Db; clock: Clock; logger: Logger }): OutboundMailPort {
  return {
    ...port,
    async send(msg) {
      const result = await port.send(msg);
      // The message has left. A failure to count it must not look like a failure to send it: that would send it twice.
      try {
        // One statement: the unit leaves the hold exactly as it enters the count.
        const at = deps.clock.now();
        await deps.db.withSystem((tx) => tx.query(
          `WITH held AS (UPDATE capacity_holds SET n = GREATEST(n - 1, 0), expires_at = GREATEST(expires_at, $6) WHERE id = $5::uuid)
           INSERT INTO outbound_handoffs (tenant_id, provider, mailing, at) VALUES ($1,$2,$3,$4)`,
          [msg.meter?.tenantId ?? null, port.provider, msg.meter?.mailing ?? false, at,
            msg.meter?.holdId ?? null, new Date(at.getTime() + (msg.meter?.holdMs ?? 0))]));
      } catch (err) {
        deps.logger.error({ err: err instanceof Error ? err.message : String(err) }, 'meter.record_failed');
      }
      return result;
    },
  };
}
