/**
 * R18-5 / H5 (`docs/review/38-red-team-drive-pass4.md`): OAuth credentials must never reach a log
 * sink, at the root, one level down, or two levels down -- the three shapes the redact paths cover.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '../../src/lib/logger.ts';

const KEYS = ['accessToken', 'refreshToken', 'access_token', 'refresh_token', 'id_token'] as const;

describe('R18-5: OAuth credential keys are redacted', () => {
  for (const key of KEYS) {
    it(`${key}: root, nested and doubly nested`, () => {
      const lines: Record<string, unknown>[] = [];
      const log = createLogger({ level: 'info', sink: (l) => lines.push(l) });
      const secret = `SECRET-VALUE-FOR-${key}`;
      log.info({ [key]: secret, tokens: { [key]: secret }, a: { b: { [key]: secret } } }, 'drive.test');
      const line = JSON.stringify(lines[0]);
      assert.ok(!line.includes(secret), `${key} reached the log sink: ${line}`);
      assert.match(line, /\[redacted\]/);
    });
  }
});

/** R21-4 / AS-04: AWS credentials, in every spelling the codebase and the SDK use. */
const AWS_KEYS = [
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'accessKeyId', 'secretAccessKey', 'sessionToken', 'awsAccessKeyId', 'awsSecretAccessKey',
] as const;

describe('R21-4: AWS credential keys are redacted and the marker is present', () => {
  for (const key of AWS_KEYS) {
    it(`${key}: root, nested and doubly nested`, () => {
      const lines: Record<string, unknown>[] = [];
      const log = createLogger({ level: 'info', sink: (l) => lines.push(l) });
      const secret = `SECRET-VALUE-FOR-${key}`;
      log.info({ [key]: secret, config: { [key]: secret }, a: { b: { [key]: secret } } }, 'aws.test');
      const line = JSON.stringify(lines[0]);
      assert.ok(!line.includes(secret), `${key} reached the log sink: ${line}`);
      assert.match(line, /\[redacted\]/);
    });
  }
});
