/**
 * QA4-05 (QA follow-up gate, **Medium**) — *O-1's closure missed the fourth place a database is
 * built: `.github/workflows/ci.yml`'s "Create CI databases" step still grants schema USAGE to
 * `swenlly_app, swenlly_system` only.*
 *
 * R15-6a lists `db-up.sh`, `ci-local.sh`, `restore-drill.sh`; the runbook says "all three". The CI
 * workflow runs the same REVOKE/GRANT dance for `swenlly_tmpl_ci` and `swenlly_ci_boot`, so in CI
 * `swenlly_secrets` cannot read `storage_account_secrets` — `test/arch/secretsSchemaGrant.test.ts`
 * and every Drive acceptance test fail there with `permission denied for schema public` (reproduced
 * locally by building a template with exactly ci.yml's statements: arch test 0/2, drive-connect 3
 * failures). CLAUDE.md §3: a trust rule applies at every entrance.
 *
 * Static check, because the live-template arch test can only see the template it is pointed at.
 * Run from the repository root (`process.cwd()`).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const BUILDERS = ['scripts/db-up.sh', 'scripts/ci-local.sh', 'scripts/restore-drill.sh', '.github/workflows/ci.yml'];

describe('QA4-05: every script that builds a database grants swenlly_secrets schema USAGE', () => {
  for (const rel of BUILDERS) {
    it(`${rel}`, () => {
      const text = readFileSync(join(process.cwd(), rel), 'utf8');
      const grant = text.split('\n').filter((l) => /GRANT USAGE ON SCHEMA public TO/.test(l));
      assert.ok(grant.length > 0, `${rel} no longer contains a GRANT USAGE ON SCHEMA line — update this gate`);
      for (const line of grant) {
        assert.match(line, /swenlly_secrets/,
          `${rel}: \`${line.trim()}\` omits swenlly_secrets — a database built this way cannot read the token vault (O-1)`);
      }
    });
  }
});
