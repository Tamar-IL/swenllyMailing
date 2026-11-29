/**
 * AS-04 (Low, latent) — the log redaction list has no AWS credential field names. The SES change
 * introduced `awsAccessKeyId` / `awsSecretAccessKey` into `config.outbound` (and the SDK's own
 * names are `accessKeyId` / `secretAccessKey` / `sessionToken`); nothing logs them today, but
 * `config.outbound` is one `log.info({ outbound })` from the sink. Lesson R18-5 says to add the
 * field names in the same change that adds the credential type.
 *
 * Copy to apps/api/test/unit/ to run. EXPECTED to FAIL today.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '../../src/lib/logger.ts';

const KEYS = ['awsSecretAccessKey', 'awsAccessKeyId', 'secretAccessKey', 'accessKeyId', 'sessionToken'] as const;

describe('AS-04: AWS credential keys are redacted', () => {
  for (const key of KEYS) {
    it(`${key}: root, nested and doubly nested`, () => {
      const lines: Record<string, unknown>[] = [];
      const log = createLogger({ level: 'info', sink: (l) => lines.push(l) });
      const secret = `SECRET-VALUE-FOR-${key}`;
      log.info({ [key]: secret, outbound: { [key]: secret }, a: { b: { [key]: secret } } }, 'aws.test');
      assert.ok(!JSON.stringify(lines[0]).includes(secret), `${key} reached the log sink`);
    });
  }
});
