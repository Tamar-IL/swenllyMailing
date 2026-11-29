/**
 * R21-6 — a sustained SNS certificate-fetch outage is not silent. Each failed fetch is still a 503
 * (SNS retries), but CERT_UNAVAILABLE_ALERT_COUNT consecutive ones inside the alert window raise
 * `outbound.sns_cert_unavailable` exactly once per window, on the injected clock. A verification that
 * obtains a certificate resets the run, and a run older than the window starts again.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTestApp, TEST_MAIL_DOMAIN, type TestApp } from '../helpers/app.ts';
import { createApp } from '../../src/app.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import { createSesOutbound } from '../../src/adapters/ses/outbound.ts';
import { createFakeSesOutbound, FAKE_SES_TOPIC_ARN } from '../../src/adapters/fakes/fakeSesOutbound.ts';
import { sesEventJson } from '../../src/adapters/fakes/fakeSns.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import { CERT_UNAVAILABLE_ALERT_COUNT } from '../../src/http/routes/webhooks.delivery.ts';

describe('R21-6: sustained certificate-fetch failure raises one alert per window', () => {
  let t: TestApp;
  let clock: ManualClock;
  let failFetch = true;
  let app2: ReturnType<typeof createApp>;
  let body: Buffer;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-29T09:00:00.000Z');
    // A 24 h alert window, longer than the 1 h certificate cache TTL, so rounds that must outlive the cache still sit inside one window.
    t = await createTestApp({ label: 'r21cert', outbound: 'ses', clock, env: { ALERT_WINDOW_SECONDS: '86400' } });
    const good = createFakeSesOutbound({ clock: t.clock, platformMailDomain: TEST_MAIL_DOMAIN });
    body = good.sns.notification(sesEventJson('Delivery', { messageId: 'm1', recipients: ['reader@shop.example'] }));
    const flaky = createSesOutbound({
      region: 'eu-central-1', configurationSet: 'x', snsTopicArn: FAKE_SES_TOPIC_ARN,
      maxSendRate: 1, dailyBudget: 1, maxAttachmentBytes: 1, platformMailDomain: TEST_MAIL_DOMAIN, client: null,
      nowMs: () => t.clock.epochMs(), sleep: async () => {},
      // A fresh failure each call; success returns the real key, but a failure is never cached.
      fetchPem: async () => { if (failFetch) throw new Error('503 from the cert host'); return good.sns.pem; },
    });
    app2 = createApp({
      config: t.config, db: t.db, clock: t.clock, logger: silentLogger(),
      ports: { ...t.app.ports, outboundProviders: { ...t.app.ports.outboundProviders, ses: flaky } },
    });
  });
  after(async () => { await app2?.worker.stop(); await app2?.http.close(); await t?.drop(); });

  const post = () => app2.http.inject({
    method: 'POST', url: `/hooks/delivery/ses/${t.config.delivery.webhookPathSecret}`,
    headers: { 'content-type': 'text/plain' }, payload: body,
  });
  const alerts = async () => (await auditRows(t.db, null)).filter((r) => r.action === 'alert.raised'
    && r.detail.class === 'outbound.sns_cert_unavailable').length;
  const drain = () => app2.worker.drain();

  it('below the count: 503s, no alert', async () => {
    for (let i = 0; i < CERT_UNAVAILABLE_ALERT_COUNT - 1; i++) assert.equal((await post()).statusCode, 503);
    await drain();
    assert.equal(await alerts(), 0);
  });

  it('the Nth consecutive failure raises ONE alert; more failures in the window raise no second', async () => {
    for (let i = 0; i < 4; i++) assert.equal((await post()).statusCode, 503);
    await drain();
    assert.equal(await alerts(), 1);
  });

  it('a window later, a fresh run raises it again', async () => {
    await clock.advance(t.config.alerts.windowSeconds * 1000 + 1000);
    for (let i = 0; i < CERT_UNAVAILABLE_ALERT_COUNT; i++) assert.equal((await post()).statusCode, 503);
    await drain();
    assert.equal(await alerts(), 2);
  });

  it('a success resets the run: failures separated by a good verification do not add up', async () => {
    await clock.advance(t.config.alerts.windowSeconds * 1000 + 1000);
    const before = await alerts();
    for (let round = 0; round < 3; round++) {
      await clock.advance(3_600_001);   // past the certificate cache TTL, or a cached key hides the outage
      failFetch = true;
      for (let i = 0; i < CERT_UNAVAILABLE_ALERT_COUNT - 1; i++) assert.equal((await post()).statusCode, 503);
      failFetch = false;
      assert.equal((await post()).statusCode, 200);
    }
    await drain();
    assert.equal(await alerts(), before);
  });
});
