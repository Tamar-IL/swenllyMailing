/**
 * Deploy pass (deploy/README.md): MAILGUN_API_KEY was REQUIRED at boot for
 * PROVIDER_INBOUND=mailgun (config.ts LIVE_CREDENTIALS) but never reached the adapter —
 * composition.ts built the live Mailgun inbound port with `apiKey: null`, so `ensureRoute` (the
 * Mailgun Routes call scripts/create-tenant.ts makes to give a new customer an inbound address)
 * threw "MAILGUN_API_KEY is not configured" on every live run. Found by running create-tenant.ts
 * against the production compose stack. CLAUDE.md §3: implemented is not wired — this test traces
 * the VALUE from the environment to the outgoing request.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/config.ts';
import { buildPorts } from '../../src/composition.ts';
import { systemClock } from '../../src/lib/clock.ts';

const liveInbound = {
  DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly',
  DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
  BILLING_ENABLED: 'false',
  IMPORT_COMMIT_ENABLED: 'false',          // a live config must state the import decision (AppSec M-1)
  NODE_ENV: 'development',
  PROVIDER_INBOUND: 'mailgun',
  MAILGUN_WEBHOOK_SIGNING_KEY: 'signing-key-for-test',
  MAILGUN_API_KEY: 'key-wired-through-for-test',
  MAILGUN_INBOUND_AUTHSERV_ID: 'mxa.mailgun.org',
  INBOUND_WEBHOOK_PATH_SECRET: 'p'.repeat(64),
  SESSION_SECRET: 's'.repeat(64),
  DELIVERY_WEBHOOK_PATH_SECRET: 'd'.repeat(64),
  OPERATOR_ALERT_EMAIL: 'ops@swenlly.invalid',
};

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe('live Mailgun inbound: MAILGUN_API_KEY reaches the Routes API call', () => {
  it('config carries the key', () => {
    assert.equal(parseConfig(liveInbound).inbound.mailgunApiKey, 'key-wired-through-for-test');
  });

  it('ensureRoute authenticates with the configured key', async () => {
    const seen: { url: string; authorization: string | null }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify({ route: { id: 'r-1', expression: 'match_recipient(".*")' } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const { inboundMail } = buildPorts({ config: parseConfig(liveInbound), clock: systemClock });
    const route = await inboundMail.ensureRoute({ pattern: 'match_recipient(".*")', forwardUrl: 'https://x.invalid/h' });

    assert.equal(route.id, 'r-1');
    assert.equal(seen.length, 1);
    assert.match(seen[0]!.url, /\/routes$/);
    assert.equal(seen[0]!.authorization,
      `Basic ${Buffer.from('api:key-wired-through-for-test').toString('base64')}`);
  });
});
