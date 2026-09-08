/**
 * apps/api/test/unit/env-example.test.ts — `.env.example` must never drift from `config.ts`'s
 * schema again (technical-writer pass: it had drifted 15 variables behind, all silently, none of
 * them a test failure — see `docs/30-runbook.md` §1).
 *
 * `scripts/env-example.ts` is the generator; this test re-runs it in memory and compares against
 * the checked-in file, and separately checks coverage in both directions against `envSchema`
 * itself — so either "someone edited `.env.example` by hand and it no longer matches the
 * generator" or "someone added a `config.ts` variable and forgot to add it to the generator's own
 * comment table" fails the build, not just a docs review.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envSchema } from '../../src/config.ts';
import { ENTRIES, render } from '../../../../scripts/env-example.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const envExamplePath = join(repoRoot, '.env.example');

describe('.env.example matches config.ts\'s schema', () => {
  it('is byte-for-byte what the generator produces right now', () => {
    const onDisk = readFileSync(envExamplePath, 'utf8');
    assert.equal(onDisk, render(),
      '.env.example is out of date — run `npx tsx scripts/env-example.ts` and commit the result');
  });

  it('documents every schema key, and names no key the schema no longer has', () => {
    const schemaKeys = Object.keys(envSchema.shape);
    const entryKeys = ENTRIES.map((e) => e.key);
    assert.deepEqual(entryKeys, schemaKeys,
      'scripts/env-example.ts\'s ENTRIES must list exactly config.ts\'s envSchema keys, in the same order');
  });

  it('every generated line is a real KEY=value pair for a schema key', () => {
    const rendered = render();
    const assigned = new Set(
      rendered.split('\n')
        .filter((l) => /^[A-Z][A-Z0-9_]*=/.test(l))
        .map((l) => l.split('=')[0]!),
    );
    for (const key of Object.keys(envSchema.shape)) {
      assert.ok(assigned.has(key), `${key} is missing an assignment line in the generated file`);
    }
    assert.equal(assigned.size, Object.keys(envSchema.shape).length,
      'the generated file assigns a key not present in envSchema');
  });
});
