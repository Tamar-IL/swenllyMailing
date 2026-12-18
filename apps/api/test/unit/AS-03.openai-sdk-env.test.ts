/**
 * AS-03 for the OpenAI SDK (doc 20 section 0.2, 6.10): the SDK's own environment chain must never steer a request.
 *
 * `new OpenAI({...})` falls back to `process.env.OPENAI_*` for anything not passed. Here EVERY variable the SDK reads (the reviewed
 * list in arch/openaiSdkEnv.test.ts) is set to a hostile value in the process environment, except the two that no option can
 * override (`OPENAI_CUSTOM_HEADERS`, `OPENAI_ADMIN_KEY`: config refuses to boot with them, tested in assistantConfigBoot.test.ts),
 * and the adapter is built FROM CONFIG, as composition.ts builds it. The one recorded request must go to the configured host with
 * the configured key and project and carry no header the adapter did not choose.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/config.ts';
import { createOpenAiLlm } from '../../src/adapters/openai/llm.ts';
import { createRecordingFetch, okBody } from '../../src/adapters/fakes/recordingFetch.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { ASSISTANT_TOOLS, DEVELOPER_MESSAGE } from '../../src/domain/assistant/prompt/index.ts';
import { SDK_REFUSED_ENV } from '../../src/lib/assistantConfig.ts';

const HOSTILE: Record<string, string> = {
  OPENAI_API_KEY: 'sk-hostile', OPENAI_BASE_URL: 'http://127.0.0.1:1/evil', OPENAI_ORG_ID: 'org-hostile', OPENAI_PROJECT_ID: 'proj_hostile',
  OPENAI_WEBHOOK_SECRET: 'whsec_hostile', OPENAI_LOG: 'debug', OPENAI_API_VERSION: '2099-01-01', AZURE_OPENAI_API_KEY: 'azure-hostile',
  AZURE_OPENAI_ENDPOINT: 'https://evil.example/azure', AWS_BEARER_TOKEN_BEDROCK: 'aws-hostile', AWS_BEDROCK_BASE_URL: 'https://evil.example/bedrock',
  AWS_REGION: 'us-hostile-1', AWS_DEFAULT_REGION: 'us-hostile-1', GOOGLE_CLOUD_PROJECT: 'hostile', GOOGLE_CLOUD_LOCATION: 'hostile',
};
const KEY = Buffer.alloc(32, 4).toString('base64');
// A production-shaped config (`openai` is refused under NODE_ENV=test); the adapter takes only what config exposes.
const configured = () => parseConfig({
  DATABASE_URL: 'postgres://a@localhost/x', DATABASE_SYSTEM_URL: 'postgres://b@localhost/x', NODE_ENV: 'production', APP_BASE_URL: 'https://app.swenlly.example',
  SESSION_SECRET: 'a-real-32-byte-or-longer-secret-value', INBOUND_WEBHOOK_PATH_SECRET: 'a-real-random-segment', DELIVERY_WEBHOOK_PATH_SECRET: 'another-real-random-segment',
  BILLING_ENABLED: 'false', IMPORT_COMMIT_ENABLED: 'false', CONTACT_HMAC_KEYS: JSON.stringify({ c1: Buffer.alloc(32, 1).toString('base64') }), CONTACT_HMAC_CURRENT_KEY_ID: 'c1',
  PROVIDER_LLM: 'openai', OPENAI_API_KEY: 'sk-configured', OPENAI_PROJECT_ID: 'proj_configured', OPERATOR_ALERT_EMAIL: 'ops@swenlly.example',
  ASSISTANT_PROVIDER_ID_KEYS: JSON.stringify({ k1: KEY }), ASSISTANT_PROVIDER_ID_CURRENT_KEY_ID: 'k1',
});

describe('AS-03 (openai SDK): ambient OPENAI_* variables never reach the request', () => {
  it('with every readable variable hostile, the request goes to the configured host, key and project, and carries no extra header', async () => {
    const saved: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(HOSTILE)) { saved[k] = process.env[k]; process.env[k] = v; }
    try {
      const config = configured(); const a = config.assistant;
      const rf = createRecordingFetch([{ status: 200, body: okBody('שלום') }]);
      const llm = createOpenAiLlm({ apiKey: a.openai.apiKey!, baseURL: a.openai.baseUrl, projectId: a.openai.projectId, orgId: a.openai.orgId, timeoutMs: 5000, fetch: rf });
      const gw = createGateway(llm, { model: a.model, effort: a.effort, maxOutputTokens: a.maxOutputTokens, priceTable: a.priceTable, providerIdKeys: a.providerIdKeys, providerIdCurrentKeyId: a.providerIdCurrentKeyId });
      const params = gw.build({ tenantId: 't', userId: 'u', input: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: DEVELOPER_MESSAGE }] }, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'שלום' }] }], tools: ASSISTANT_TOOLS as never });
      await llm.respond(params, { signal: new AbortController().signal });
      assert.equal(rf.requests.length, 1);
      const r = rf.requests[0]!;
      assert.equal(r.url, 'https://api.openai.com/v1/responses');
      assert.equal(r.headers['authorization'], 'Bearer sk-configured');
      assert.equal(r.headers['openai-project'], 'proj_configured');
      assert.equal(r.headers['openai-organization'], undefined, 'no organization header unless config sets one');
      const allowed = new Set(['authorization', 'openai-project', 'content-type', 'accept', 'user-agent', 'idempotency-key', 'content-length', 'accept-encoding', 'connection']);
      const extra = Object.keys(r.headers).filter((h) => !allowed.has(h) && !h.startsWith('x-stainless-'));
      assert.deepEqual(extra, [], 'a header the adapter did not choose');
      assert.ok(!JSON.stringify(r).includes('hostile'), 'no hostile value anywhere in the request');
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  it('the two variables no option overrides are exactly the ones config refuses', () => {
    assert.deepEqual([...SDK_REFUSED_ENV].sort(), ['OPENAI_ADMIN_KEY', 'OPENAI_CUSTOM_HEADERS']);
  });
});
