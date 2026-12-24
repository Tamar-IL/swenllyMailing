/** The access log of the only ingress: no secret of a webhook address, and no search for a person, may be written to it. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../deploy/hetzner/Caddyfile'), 'utf8');

describe('the access log', () => {
  const m = /request>uri regexp `([^`]+)` `([^`]+)`/.exec(file);
  // Go's ReplaceAllString: every match, and a group that took no part is empty. The expression uses nothing the two read differently.
  const logged = (uri: string): string => uri.replace(new RegExp(m![1]!, 'g'), m![2]!);
  it('hides the secret part of our own hooks and everything after a question mark', () => {
    assert.ok(m, 'the uri filter is there');
    assert.equal(logged('/hooks/inbound/s3cret'), '/hooks/[REDACTED]');
    assert.equal(logged('/hooks/delivery/s3cret?x=ruth@reader.example'), '/hooks/[REDACTED]?[REDACTED]');
    for (const q of ['search=ruth%40reader.example', 'cursor=abc&search=ruth@reader.example', 'q=ruth', 'a=1?b=ruth@reader.example']) assert.equal(logged(`/api/v1/subscribers?${q}`), '/api/v1/subscribers?[REDACTED]');
    assert.equal(logged('/api/v1/subscribers/6f1c'), '/api/v1/subscribers/6f1c');
  });
  it('every site that writes an access log has the filter', () => {
    assert.equal((file.match(/^\s*log\s*\{/gm) ?? []).length, (file.match(/request>uri regexp/g) ?? []).length);
  });
});
