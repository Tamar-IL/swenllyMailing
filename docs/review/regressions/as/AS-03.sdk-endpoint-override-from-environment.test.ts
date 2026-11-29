/**
 * AS-03 (Low) — "the SDK's own environment chain is never consulted" is false for ENDPOINTS.
 * `createSesClient` passes region + credentials explicitly, but SDK v3 still reads
 * `AWS_ENDPOINT_URL` / `AWS_ENDPOINT_URL_SESV2` (and the shared config file's `endpoint_url`), so a
 * container env (or a stray file) redirects every SES call — raw MIME, recipients, attachments and
 * the SigV4 Authorization header carrying the access key id — to a non-AWS host, over plain http.
 *
 * Copy to apps/api/test/unit/ to run. EXPECTED to FAIL today.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { GetConfigurationSetCommand } from '@aws-sdk/client-sesv2';
import { createSesClient } from '../../src/adapters/ses/outbound.ts';

describe('AS-03: ambient AWS endpoint variables must not redirect the SES client', () => {
  for (const name of ['AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_SESV2']) {
    it(`${name} does not reach the client`, async () => {
      const hits: string[] = [];
      const srv = http.createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.statusCode = 500; res.end('{}'); });
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
      const prior = process.env[name];
      process.env[name] = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
      try {
        const c = createSesClient({ region: 'eu-central-1', accessKeyId: 'AKIAEXAMPLEEXAMPLE00', secretAccessKey: 'x' });
        await c.send(new GetConfigurationSetCommand({ ConfigurationSetName: 'x' })).catch(() => {});
      } finally {
        if (prior === undefined) delete process.env[name]; else process.env[name] = prior;
        srv.close();
      }
      assert.deepEqual(hits, [], 'the SES request went to the environment-chosen endpoint');
    });
  }
});
