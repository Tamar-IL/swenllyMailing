/**
 * Composition-level wiring (lesson: "required at boot but passed as null"). `config.ts` refusing
 * to boot without a credential is a promise that the value REACHES the adapter that needs it; a
 * config-level test cannot see a composition line that drops it. These tests live at composition.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIVE_CREDENTIALS, parseConfig } from '../../src/config.ts';
import { buildPorts } from '../../src/composition.ts';
import { systemClock } from '../../src/lib/clock.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const srcRoot = join(repoRoot, 'apps/api/src');
const scriptsRoot = join(repoRoot, 'scripts');

/** Comments never count as a consumer (a doc comment naming the field once satisfied this sweep). */
const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const productionMailgun = (extra: Record<string, string> = {}) => parseConfig({
  DATABASE_URL: 'postgres://swenlly_app@localhost/swenlly',
  DATABASE_SYSTEM_URL: 'postgres://swenlly_system@localhost/swenlly',
  NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example',
  // Pre-billing suite: pinned off like test/helpers/app.ts (a live fake-payment config refuses to boot).
  BILLING_ENABLED: 'false',
  IMPORT_COMMIT_ENABLED: 'false',          // a live config must state the import decision (AppSec M-1)
  PROVIDER_INBOUND: 'mailgun',
  MAILGUN_WEBHOOK_SIGNING_KEY: 'signing-key', MAILGUN_API_KEY: 'key-abc123',
  MAILGUN_INBOUND_AUTHSERV_ID: 'mx.mailgun.org',
  SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value',
  INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment', DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
  OPERATOR_ALERT_EMAIL: 'ops@swenlly.com',
  ...extra,
});

describe('composition: the live Mailgun adapter receives its credentials', () => {
  it('ensureRoute authenticates with MAILGUN_API_KEY against the configured MAILGUN_BASE_URL', async () => {
    const calls: { url: string; auth: string | null }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify({ route: { id: 'r1', expression: 'p' } }), { status: 200 });
    }) as typeof fetch;
    try {
      const config = productionMailgun({ MAILGUN_BASE_URL: 'https://api.eu.mailgun.net/v3' });
      const ports = buildPorts({ config, clock: systemClock });
      assert.equal(ports.inboundMail.provider, 'mailgun');
      await ports.inboundMail.ensureRoute({ pattern: 'p', forwardUrl: 'https://app.swenlly.example/hooks/inbound/x' });
      assert.equal(calls.length, 1);
      assert.ok(calls[0]!.url.startsWith('https://api.eu.mailgun.net/v3'), calls[0]!.url);
      assert.equal(calls[0]!.auth, `Basic ${Buffer.from('api:key-abc123').toString('base64')}`);
    } finally { globalThis.fetch = realFetch; }
  });
});

/** Which `config.*` field each required-when-live variable is exposed as. */
const FIELD_OF: Record<string, string> = {
  MAILGUN_WEBHOOK_SIGNING_KEY: 'inbound.signingKey', MAILGUN_API_KEY: 'inbound.mailgunApiKey',
  MAILGUN_INBOUND_AUTHSERV_ID: 'inbound.authservId', INBOUND_WEBHOOK_PATH_SECRET: 'inbound.webhookPathSecret',
  BREVO_API_KEY: 'outbound.brevoApiKey', BREVO_WEBHOOK_TOKEN: 'outbound.brevoWebhookToken',
  SES_REGION: 'outbound.sesRegion', SES_CONFIGURATION_SET: 'outbound.sesConfigurationSet',
  SES_SNS_TOPIC_ARN: 'outbound.sesSnsTopicArn', SES_MAX_SEND_RATE: 'outbound.sesMaxSendRate',
  AWS_ACCESS_KEY_ID: 'outbound.awsAccessKeyId', AWS_SECRET_ACCESS_KEY: 'outbound.awsSecretAccessKey',
  GOOGLE_OAUTH_CLIENT_ID: 'google.clientId', GOOGLE_OAUTH_CLIENT_SECRET: 'google.clientSecret',
  GOOGLE_OAUTH_REFRESH_TOKEN: 'google.refreshToken', GOOGLE_DRIVE_ROOT_FOLDER_ID: 'google.rootFolderId',
  ZOHO_CLIENT_ID: 'zoho.clientId', ZOHO_CLIENT_SECRET: 'zoho.clientSecret',
  ZOHO_REFRESH_TOKEN: 'zoho.refreshToken', ZOHO_TEAM_FOLDER_ID: 'zoho.teamFolderId',
  BLOB_S3_ENDPOINT: 'blobS3.endpoint', BLOB_S3_REGION: 'blobS3.region', BLOB_S3_BUCKET: 'blobS3.bucket',
  BLOB_S3_ACCESS_KEY_ID: 'blobS3.accessKeyId', BLOB_S3_SECRET_ACCESS_KEY: 'blobS3.secretAccessKey',
  DATABASE_SECRETS_URL: 'db.secretsUrl', TOKEN_KEK: 'driveConnect.tokenKek',
  OPENAI_API_KEY: 'openai.apiKey', OPENAI_PROJECT_ID: 'openai.projectId',
  ASSISTANT_PROVIDER_ID_KEYS: 'providerIdKeys', ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID: 'providerIdCurrentKeyId',
};

/** Variables required when live that NO code reads from `config.*`, each with its reason. */
const KNOWN_UNCONSUMED: Record<string, string> = {};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sourceFiles(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('every variable a live mode requires is exposed on config and read outside config.ts', () => {
  // The operator CLIs (scripts/) are real consumers: they build the config the provisioning path reads.
  const sources = [...sourceFiles(srcRoot), ...sourceFiles(scriptsRoot)]
    .filter((f) => !f.endsWith('/config.ts')).map((f) => stripComments(readFileSync(f, 'utf8')));
  const required = [...new Set(Object.values(LIVE_CREDENTIALS).flatMap((c) => c.require as string[]))];

  it('the mapping covers every required-when-live variable (a new requirement must be mapped here)', () => {
    assert.deepEqual(required.filter((k) => !(k in FIELD_OF)), []);
  });

  for (const key of required) {
    it(`${key} -> config.${FIELD_OF[key]} is consumed`, () => {
      const field = FIELD_OF[key]!;
      const re = new RegExp(`\\b${field.replace('.', '\\.')}\\b`);
      const consumed = sources.some((s) => re.test(s));
      if (KNOWN_UNCONSUMED[key]) assert.ok(!consumed, `${key} is consumed now: remove it from KNOWN_UNCONSUMED`);
      else assert.ok(consumed, `${key} is required at boot but no code (apps/api/src or scripts/) outside config.ts reads config.${field}`);
    });
  }
});
