/**
 * R20-3 — "tracking is forbidden in code, not in a doc". The process REFUSES TO START when the SES
 * configuration set would add open/click tracking or has no bounce/complaint path to us. This goes
 * through `app.listen()` — the real boot entrance — with the real SES adapter over the fake client,
 * and asserts the negative: nothing starts (no worker tick, no listener) when the check fails.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import { ConfigError } from '../../src/lib/errors.ts';
import { FAKE_SES_TOPIC_ARN } from '../../src/adapters/fakes/fakeSesOutbound.ts';

describe('R20-3: boot refuses a tracking configuration set', () => {
  const apps: TestApp[] = [];
  after(async () => { for (const a of apps) await a.drop(); });
  const make = async (label: string) => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    const t = await createTestApp({ label, outbound: 'ses', env: { ROLE: 'worker' } });
    apps.push(t);
    return t;
  };

  it('MADE TO FAIL: OPEN enabled on an event destination => listen() rejects with ConfigError and the worker never starts', async () => {
    const t = await make('r20boot-open');
    t.ses!.setConfigurationSet({ EventDestinations: [{
      Name: 'sns', Enabled: true, SnsDestination: { TopicArn: FAKE_SES_TOPIC_ARN },
      MatchingEventTypes: ['BOUNCE', 'COMPLAINT', 'DELIVERY', 'OPEN'] }] });
    await assert.rejects(t.app.listen(), (e: Error) => e instanceof ConfigError && /OPEN tracking/.test(e.message) && /refusing|not fit to send/.test(e.message));
    assert.equal(t.app.worker.lastTickAt(), null, 'the worker must not have been started');
  });

  it('MADE TO FAIL: a tracking domain on the configuration set refuses to start', async () => {
    const t = await make('r20boot-domain');
    t.ses!.setConfigurationSet({ TrackingOptions: { CustomRedirectDomain: 'r.swenlly.com' } });
    await assert.rejects(t.app.listen(), ConfigError);
  });

  it('MADE TO FAIL: no bounce/complaint path to our topic refuses to start (a complaint would never suppress)', async () => {
    const t = await make('r20boot-nodest');
    t.ses!.setConfigurationSet({ EventDestinations: [] });
    await assert.rejects(t.app.listen(), /no enabled SNS destination/);
  });

  it('a correct configuration set starts, and the check ran (GetConfigurationSet + destinations were read)', async () => {
    const t = await make('r20boot-ok');
    await t.app.listen();
    assert.deepEqual(t.ses!.client.commands.slice(0, 2), ['GetConfigurationSet', 'GetConfigurationSetEventDestinations']);
  });

  it('a Brevo-shaped (no preflight) provider starts exactly as before', async () => {
    assert.ok(clusterIsUp());
    const t = await createTestApp({ label: 'r20boot-brevo', env: { ROLE: 'worker' } });
    apps.push(t);
    await t.app.listen();
  });
});
