/**
 * RT8-05 (AI Red Team pass 8, Low) -- R16-1a put the storage_accounts writer enumeration in a test
 * (`apps/api/test/arch/storageAccountStateWriters.test.ts#findStateWriters`) so that "the closed
 * list cannot drift silently". The grep it runs only sees:
 *   - `.ts` files under `apps/api/src` and `scripts`;
 *   - the literal spelling `UPDATE storage_accounts ... <col> =` up to the first WHERE/backtick;
 *   - `INSERT INTO storage_accounts (...)` whose COLUMN LIST names `status`.
 * A writer of `status`/`last_error_code` that a reviewer would read as obviously a writer, and that
 * PostgreSQL executes identically, passes it in each of these shapes:
 *   (a) the row-constructor SET: `SET (status, last_error_code) = ('active', NULL)`;
 *   (b) a schema-qualified table: `UPDATE public.storage_accounts SET status = ...`;
 *   (c) an upsert whose status write is in `ON CONFLICT ... DO UPDATE SET status = ...`;
 *   (d) a migration-defined SECURITY DEFINER function (`db/migrations/*.sql`);
 *   (e) an operator script outside `.ts` (`scripts/deploy/*.sh` already shells into psql).
 * Each would be a new, unlisted clearer -- the class of defect this test exists to stop for the
 * fifth time -- and the suite stays green. (There is no such writer in the tree today; this finding
 * is about the guard, not a live writer.) Also noted, not tested: nothing in the DATABASE enforces
 * the legal source states -- `swenlly_app` holds `UPDATE (status, last_error_code, ...)` on its own
 * rows with no trigger, so "`retired`/`revoked` are terminal" is an application convention.
 *
 * Each probe is planted for the duration of one assertion and removed in `finally`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findStateWriters } from '../../../../../apps/api/test/arch/storageAccountStateWriters.test.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');

function withProbe(relPath: string, content: string, check: () => void): void {
  const full = join(repoRoot, relPath);
  const madeDir = !relPath.startsWith('db/migrations') && !relPath.startsWith('scripts/deploy');
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  try { check(); } finally {
    rmSync(full, { force: true });
    if (madeDir) rmSync(dirname(full), { recursive: true, force: true });
  }
}
const detects = (needle: string) => findStateWriters().some((w) => w.includes(needle));

describe('RT8-05: the storage_accounts writer grep cannot be evaded by spelling', () => {
  it('(a) row-constructor SET', () => withProbe('apps/api/src/__rt8_probe_a__/w.ts',
    'export async function rt8RowCtor(tx: any) { await tx.query(`UPDATE storage_accounts SET (status, last_error_code) = (\'active\', NULL) WHERE id=$1`, []); }\n',
    () => assert.ok(detects('rt8RowCtor'), 'SET (status, last_error_code) = (...) is a status writer the grep does not see')));

  it('(b) schema-qualified table name', () => withProbe('apps/api/src/__rt8_probe_b__/w.ts',
    'export async function rt8Qualified(tx: any) { await tx.query(`UPDATE public.storage_accounts SET status=\'active\', last_error_code=NULL WHERE id=$1`, []); }\n',
    () => assert.ok(detects('rt8Qualified'), 'UPDATE public.storage_accounts is a status writer the grep does not see')));

  it('(c) upsert writing status in DO UPDATE', () => withProbe('apps/api/src/__rt8_probe_c__/w.ts',
    'export async function rt8Upsert(tx: any) { await tx.query(`INSERT INTO storage_accounts (id, provider, kind) VALUES ($1,\'gdrive\',\'customer_drive\') ON CONFLICT (id) DO UPDATE SET status=\'active\', last_error_code=NULL`, []); }\n',
    () => assert.ok(detects('rt8Upsert'), 'ON CONFLICT DO UPDATE SET status = ... is a status writer the grep does not see')));

  it('(d) a SECURITY DEFINER function in a migration', () => withProbe('db/migrations/9999_rt8_probe.sql',
    "CREATE FUNCTION rt8_reactivate(a uuid) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$\n  UPDATE storage_accounts SET status='active', last_error_code=NULL WHERE id=a;\n$$;\n",
    () => assert.ok(detects('9999_rt8_probe'), 'a migration-defined writer is outside the grep\'s file set')));

  it('(e) an operator shell script', () => withProbe('scripts/deploy/rt8-probe.sh',
    "#!/usr/bin/env bash\npsql \"$DATABASE_URL\" -c \"UPDATE storage_accounts SET status='active', last_error_code=NULL WHERE id='$1'\"\n",
    () => assert.ok(detects('rt8-probe'), 'a .sh writer under scripts/ is outside the grep\'s file set')));
});
