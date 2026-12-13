/**
 * Configuration and composition for PROVIDER_OUTBOUND=ses (R20-1, R20-4, R20-8; FD-3).
 * "Implemented is not wired — and this applies to values": the credentials, the region, the topic
 * and the provider registry are traced from the environment to the object that uses them.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SESv2Client } from '@aws-sdk/client-sesv2';
import { parseConfig, SES_SIMULATOR_SUCCESS } from '../../src/config.ts';
import { buildPorts } from '../../src/composition.ts';
import { systemClock } from '../../src/lib/clock.ts';
import { createSesClient } from '../../src/adapters/ses/outbound.ts';

const SES = {
  PROVIDER_OUTBOUND: 'ses',
  SES_REGION: 'eu-central-1', SES_CONFIGURATION_SET: 'swenlly-outbound',
  SES_SNS_TOPIC_ARN: 'arn:aws:sns:eu-central-1:123456789012:swenlly-ses-events', SES_MAX_SEND_RATE: '14',
  AWS_ACCESS_KEY_ID: 'AKIAFAKEFAKEFAKE0000', AWS_SECRET_ACCESS_KEY: 'fake-secret-access-key-for-tests',
};
const live = (extra: Record<string, string | undefined> = {}) => {
  const env: Record<string, string> = {
    DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly', DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
    NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example', PLATFORM_MAIL_DOMAIN: 'mg.swenlly.example',
    // Pre-billing suite: pinned off like test/helpers/app.ts (a live fake-payment config refuses to boot).
    BILLING_ENABLED: 'false',
    IMPORT_COMMIT_ENABLED: 'false',          // a live config must state the import decision (AppSec M-1)
    SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
    INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment', DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
    OPERATOR_ALERT_EMAIL: 'ops@swenlly.example', ...SES,
  };
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete env[k]; else env[k] = v; }
  return env;
};
const refuses = (env: Record<string, string>, pattern: RegExp) =>
  assert.throws(() => parseConfig(env), (e: Error) => pattern.test(e.message), `expected a refusal matching ${pattern}`);

describe('PROVIDER_OUTBOUND=ses configuration', () => {
  it('a complete SES configuration parses, exposing every value on config.outbound', () => {
    const c = parseConfig(live());
    assert.equal(c.providers.outbound, 'ses');
    assert.deepEqual({ ...c.outbound, fallbackProviders: [...c.outbound.fallbackProviders] }, {
      brevoApiKey: null, brevoWebhookToken: null, sesRegion: 'eu-central-1', sesConfigurationSet: 'swenlly-outbound',
      sesSnsTopicArn: SES.SES_SNS_TOPIC_ARN, sesMaxSendRate: 14, sesDailyQuota: 200,
      awsAccessKeyId: SES.AWS_ACCESS_KEY_ID, awsSecretAccessKey: SES.AWS_SECRET_ACCESS_KEY, fallbackProviders: [],
    });
  });

  it('MADE TO FAIL: NODE_ENV=test refuses ses like every live provider', () => {
    refuses(live({ NODE_ENV: 'test' }), /PROVIDER_OUTBOUND=ses is a LIVE provider and NODE_ENV=test/);
  });

  it('MADE TO FAIL: each required variable, when missing, names itself', () => {
    for (const key of ['SES_REGION', 'SES_CONFIGURATION_SET', 'SES_SNS_TOPIC_ARN', 'SES_MAX_SEND_RATE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) {
      refuses(live({ [key]: undefined }), new RegExp(`${key} must be set and non-empty when the ses provider is live`));
      refuses(live({ [key]: '   ' }), new RegExp(`${key} must be set and non-empty when the ses provider is live`));
    }
  });

  it('MADE TO FAIL: SES_REGION is an allowlist of real SES regions', () => {
    for (const bad of ['eu-central-9', 'EU-CENTRAL-1', 'us-east', 'eu-central-1.amazonaws.com', 'localhost', 'cn-north-1']) {
      refuses(live({ SES_REGION: bad }), /SES_REGION: must be one of/);
    }
    for (const good of ['eu-central-1', 'il-central-1', 'us-east-1']) {
      const arn = `arn:aws:sns:${good}:123456789012:t`;
      assert.equal(parseConfig(live({ SES_REGION: good, SES_SNS_TOPIC_ARN: arn })).outbound.sesRegion, good);
    }
  });

  it('MADE TO FAIL: SES_SNS_TOPIC_ARN must be an SNS ARN IN the SES region', () => {
    refuses(live({ SES_SNS_TOPIC_ARN: 'arn:aws:sns:us-east-1:123456789012:swenlly' }), /is in us-east-1 but SES_REGION is eu-central-1/);
    refuses(live({ SES_SNS_TOPIC_ARN: 'not-an-arn' }), /must be an SNS topic ARN/);
    refuses(live({ SES_SNS_TOPIC_ARN: 'arn:aws:sqs:eu-central-1:123456789012:q' }), /must be an SNS topic ARN/);
  });

  it('SES_MAX_SEND_RATE must be a sane integer', () => {
    for (const bad of ['0', '-1', '1.5', 'fast', '100000']) refuses(live({ SES_MAX_SEND_RATE: bad }), /SES_MAX_SEND_RATE/);
  });

  it('SES_DAILY_QUOTA defaults to the SANDBOX figure and is an integer', () => {
    assert.equal(parseConfig(live()).outbound.sesDailyQuota, 200);
    assert.equal(parseConfig(live({ SES_DAILY_QUOTA: '50000' })).outbound.sesDailyQuota, 50000);
    refuses(live({ SES_DAILY_QUOTA: 'lots' }), /SES_DAILY_QUOTA/);
  });

  it('the fake and brevo modes are unaffected and need none of it', () => {
    assert.equal(parseConfig({ DATABASE_URL: 'postgres://a@h/d', DATABASE_SYSTEM_URL: 'postgres://b@h/d' }).providers.outbound, 'fake');
    assert.doesNotThrow(() => parseConfig(live({ PROVIDER_OUTBOUND: 'brevo', BREVO_API_KEY: 'k', BREVO_WEBHOOK_TOKEN: 't' })));
  });
});

describe('fallback providers are DERIVED from credentials (R20-4)', () => {
  it('SES active + a Brevo webhook token => Brevo keeps receiving; without the token it does not', () => {
    assert.deepEqual([...parseConfig(live({ BREVO_WEBHOOK_TOKEN: 'tok' })).outbound.fallbackProviders], ['brevo']);
    assert.deepEqual([...parseConfig(live()).outbound.fallbackProviders], []);
  });
  it('Brevo active + SES region and topic => SES events are still accepted (the fallback procedure in reverse)', () => {
    const c = parseConfig(live({ PROVIDER_OUTBOUND: 'brevo', BREVO_API_KEY: 'k', BREVO_WEBHOOK_TOKEN: 't',
      AWS_ACCESS_KEY_ID: undefined, AWS_SECRET_ACCESS_KEY: undefined, SES_MAX_SEND_RATE: undefined, SES_CONFIGURATION_SET: undefined }));
    assert.deepEqual([...c.outbound.fallbackProviders], ['ses']);
  });
  it('Brevo active and no SES settings => no SES receiver', () => {
    const c = parseConfig(live({ PROVIDER_OUTBOUND: 'brevo', BREVO_API_KEY: 'k', BREVO_WEBHOOK_TOKEN: 't',
      SES_REGION: undefined, SES_SNS_TOPIC_ARN: undefined, SES_CONFIGURATION_SET: undefined, SES_MAX_SEND_RATE: undefined,
      AWS_ACCESS_KEY_ID: undefined, AWS_SECRET_ACCESS_KEY: undefined }));
    assert.deepEqual([...c.outbound.fallbackProviders], []);
  });
});

describe('canary recipient (item 9)', () => {
  it('SES active and no explicit recipient => the SES mailbox simulator; an explicit one always wins', () => {
    assert.equal(parseConfig(live()).canary.recipientEmail, SES_SIMULATOR_SUCCESS);
    assert.equal(parseConfig(live({ CANARY_RECIPIENT_EMAIL: 'ops@swenlly.example' })).canary.recipientEmail, 'ops@swenlly.example');
    assert.equal(parseConfig(live({ PROVIDER_OUTBOUND: 'brevo', BREVO_API_KEY: 'k', BREVO_WEBHOOK_TOKEN: 't' })).canary.recipientEmail,
      'canary@swenlly.invalid');
  });
});

describe('composition: SES is wired from config to the adapter (no live call)', () => {
  it('buildPorts selects the SES adapter, registers it as `ses`, and reports the configured daily quota', () => {
    const ports = buildPorts({ config: parseConfig(live({ SES_DAILY_QUOTA: '50000' })), clock: systemClock });
    assert.equal(ports.outboundMail.provider, 'ses');
    assert.deepEqual(Object.keys(ports.outboundProviders), ['ses']);
    assert.equal(ports.outboundProviders['ses'], ports.outboundMail);
    assert.equal(ports.outboundMail.senderCapabilities().dailyBudget, 50000);
    assert.equal(typeof ports.outboundMail.preflight, 'function', 'the boot check must be reachable through the port');
  });

  it('with a Brevo token still configured, both adapters are registered and only SES sends', () => {
    const ports = buildPorts({ config: parseConfig(live({ BREVO_WEBHOOK_TOKEN: 'tok', BREVO_API_KEY: 'k' })), clock: systemClock });
    assert.deepEqual(Object.keys(ports.outboundProviders).sort(), ['brevo', 'ses']);
    assert.equal(ports.outboundMail.provider, 'ses');
    assert.equal(ports.outboundProviders['brevo']!.provider, 'brevo');
  });

  it('with Brevo active and only SES receive settings, the SES adapter has no keys and cannot send', async () => {
    const ports = buildPorts({ config: parseConfig(live({ PROVIDER_OUTBOUND: 'brevo', BREVO_API_KEY: 'k', BREVO_WEBHOOK_TOKEN: 't',
      AWS_ACCESS_KEY_ID: undefined, AWS_SECRET_ACCESS_KEY: undefined, SES_MAX_SEND_RATE: undefined, SES_CONFIGURATION_SET: undefined })), clock: systemClock });
    assert.equal(ports.outboundMail.provider, 'brevo');
    const ses = ports.outboundProviders['ses']!;
    await assert.rejects(ses.send({ to: 'a@b.example', fromName: 'x', fromAddress: 'a@mg.swenlly.example', replyTo: 'r@b.example', subject: 's', textBody: 't' }),
      /credentials/);
  });

  it('the SDK client is built from the EXPLICIT keys and region, never from the ambient environment', async () => {
    const previous = { id: process.env['AWS_ACCESS_KEY_ID'], secret: process.env['AWS_SECRET_ACCESS_KEY'], region: process.env['AWS_REGION'] };
    process.env['AWS_ACCESS_KEY_ID'] = 'AMBIENT-KEY'; process.env['AWS_SECRET_ACCESS_KEY'] = 'ambient-secret'; process.env['AWS_REGION'] = 'us-west-2';
    try {
      const client = createSesClient({ region: 'eu-central-1', accessKeyId: 'EXPLICIT-KEY', secretAccessKey: 'explicit-secret' }) as unknown as SESv2Client;
      assert.equal((await client.config.credentials()).accessKeyId, 'EXPLICIT-KEY');
      assert.equal(await client.config.region(), 'eu-central-1');
      assert.equal(client.config.maxAttempts === 1 || (await (client.config.maxAttempts as () => Promise<number>)()) === 1, true,
        'SDK-level retries are off: retry policy belongs to the job queue');
    } finally {
      for (const [k, v] of [['AWS_ACCESS_KEY_ID', previous.id], ['AWS_SECRET_ACCESS_KEY', previous.secret], ['AWS_REGION', previous.region]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });
});
