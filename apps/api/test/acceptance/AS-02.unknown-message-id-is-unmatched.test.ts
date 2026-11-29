/**
 * AS-02 / R21-2 (`docs/review/40-appsec-ses.md`) — through the real webhook route and job: a
 * delivery event naming a provider message id we never issued suppresses NOBODY (no address
 * fallback), is counted, and pages the operator once per window when it piles up. An event with no
 * id at all still resolves by address (the bounded fallback the Brevo `spam` event needs).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { anomalies, auditRows } from '../helpers/assertAudit.ts';
import { configureSender, postDeliveryEvents, subscribeAndConfirm, suppressions } from '../helpers/broadcast.ts';
import { UNKNOWN_ID_ALERT_THRESHOLD } from '../../src/jobs/handlers/applyDeliveryEvent.ts';

describe('AS-02: an unknown provider message id never resolves by address', () => {
  let t: TestApp; let shop: TestTenant;
  const reader = 'victim@shop.example';
  const event = (n: number, over: Record<string, unknown> = {}) => ({
    providerEventId: `evt-as02-${n}`, type: 'complaint' as const, email: reader,
    occurredAt: t.clock.now(), providerMessageId: `0100invented-${n}`, reason: null, ...over,
  });

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'as02' });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, reader, 'v1');
  });
  after(async () => { await t?.drop(); });

  it('a complaint naming an invented id suppresses nobody, is audited as unknown_message_id, and raises the anomaly', async () => {
    await postDeliveryEvents(t, [event(0)]);
    await t.app.worker.drain();
    assert.deepEqual((await suppressions(t.db, shop.id)).filter((s) => s.email === reader), []);
    const row = (await auditRows(t.db, null)).find((r) => r.action === 'delivery.unmatched');
    assert.equal(row?.detail.reason, 'unknown_message_id');
    assert.ok((await anomalies(t.db)).some((a) => a.kind === 'delivery.unattributable'
      && a.scopeKey === 'reason:unknown_message_id:complaint'));
  });

  it('5 in a window page the operator exactly once (delivery.unmatched_event)', async () => {
    assert.equal(UNKNOWN_ID_ALERT_THRESHOLD, 5, 'the documented threshold; change it here and in the runbook together');
    const alerts = async () => (await auditRows(t.db, null)).filter((r) => r.action === 'alert.raised'
      && r.detail.class === 'delivery.unmatched_event');
    assert.equal((await alerts()).length, 0, 'one event is below the threshold');
    for (let i = 1; i < 8; i++) {
      await postDeliveryEvents(t, [event(i)]);
      await t.app.worker.drain();
    }
    assert.equal((await alerts()).length, 1, 'once per window, however many follow');
    assert.deepEqual((await suppressions(t.db, shop.id)).filter((s) => s.email === reader), []);
  });

  it('control: an event with NO id at all still resolves by address', async () => {
    await postDeliveryEvents(t, [event(99, { providerMessageId: null })]);
    await t.app.worker.drain();
    const row = (await suppressions(t.db, shop.id)).find((s) => s.email === reader);
    assert.equal(row?.reason, 'complaint');
  });
});
