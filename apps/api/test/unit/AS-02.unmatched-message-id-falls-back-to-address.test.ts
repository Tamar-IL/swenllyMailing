/**
 * AS-02 (Medium) — an event that NAMES a provider message id we do not have is still resolved BY
 * ADDRESS, so a validly signed event with an invented id suppresses any address we ever mailed.
 *
 * `domain/deliveryevents/events.ts` documents the address fallback as bounded to "an event with no
 * message id", but the code falls through whenever the id lookup finds no row. For SES the id is
 * always present, so the fallback is never needed for a legitimate event and is only reachable by
 * a forged/foreign one (anyone allowed to `sns:Publish` on the topic — a policy `docs/30-runbook.md`
 * §2b never specifies). A hard bounce / complaint then suppresses the victim for the one tenant
 * that mailed it.
 *
 * Copy to apps/api/test/unit/ to run. EXPECTED to FAIL today. (A stub Tx stands in for the SQL;
 * the control flow, not the SQL, is under test.)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Tx } from '../../src/db/pool.ts';
import { resolveAttribution } from '../../src/domain/deliveryevents/events.ts';

const row = { tenant_id: 't1', email: 'victim@example.org', broadcast_id: 'b1', broadcast_recipient_id: 'r1', subscriber_id: 's1' };
const tx = {
  async query(sql: string) {
    if (/provider_message_id = \$2/.test(sql)) return { rows: [] };      // the id is unknown to us
    if (/SELECT DISTINCT tenant_id/.test(sql)) return { rows: [{ tenant_id: 't1' }] };
    return { rows: [row] };
  },
} as unknown as Tx;

describe('AS-02: an unknown provider message id is not licence to resolve by address', () => {
  it('ses event with an id we never issued stays unmatched', async () => {
    const out = await resolveAttribution(tx, 'ses', {
      providerEventId: 'm:victim@example.org', type: 'complaint', email: 'victim@example.org',
      occurredAt: new Date(0), providerMessageId: '0100invented', reason: null,
    });
    assert.equal(out.kind, 'unmatched');
  });
});
