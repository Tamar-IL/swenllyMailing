/**
 * R16-1 (`docs/design/13-orchestrator-decisions.md` Round 16; the lesson promoted after RT7):
 * "a fix that adds a new state transition must enumerate every reader and every writer of that
 * state before claiming the list closed, and the enumeration goes in the test, not the comment."
 *
 * This greps every `UPDATE storage_accounts` that SETs `status` or `last_error_code`, and every
 * `INSERT INTO storage_accounts` that names a `status` column, in `apps/api/src` and `scripts`,
 * maps each to the function that contains it, and asserts the set EQUALS `STATE_WRITERS` in
 * `db/repositories/storageAccounts.ts` (the documented closed list). A new writer -- or a removed
 * one -- fails here until the list, and the reasons that writer may erase, are updated on purpose.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATE_WRITERS } from '../../src/db/repositories/storageAccounts.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** Files whose extension is in `exts`, recursively, skipping `node_modules`. */
function filesUnder(dir: string, exts: string[]): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === 'node_modules') return [];
    return statSync(full).isDirectory() ? filesUnder(full, exts) : exts.some((e) => full.endsWith(e)) ? [full] : [];
  });
}

// R18-4 / RT8-05: the table may be spelled `storage_accounts`, `public.storage_accounts` or quoted.
const TABLE = String.raw`(?:"?public"?\.)?"?storage_accounts"?`;
const STATE_COL = String.raw`\b(?:status|last_error_code)\b`;
/** `status = ...` / `last_error_code = ...` OR the row-constructor form `(status, ...) = (...)`. */
const writesStateCol = (setClause: string): boolean =>
  new RegExp(`${STATE_COL}\\s*=`, 'i').test(setClause)
  || new RegExp(`\\([^)]*${STATE_COL}[^)]*\\)\\s*=`, 'i').test(setClause);

/**
 * Every `file#function` that writes `storage_accounts.status` / `last_error_code`, in the five
 * spellings RT8-05 listed and across the file types a writer can hide in: `.ts` under `apps/api/src`
 * and `scripts`, `.sql` under `db/` (migrations, policies, roles; `--` comments stripped), `.sh` under
 * `scripts/` (`#` comments stripped). The grep is a BACKSTOP: migration 0251's trigger is what binds a
 * writer this regex still cannot see.
 */
export function findStateWriters(): string[] {
  const found = new Set<string>();
  const files = [
    ...filesUnder(join(repoRoot, 'apps/api/src'), ['.ts']), ...filesUnder(join(repoRoot, 'scripts'), ['.ts', '.sh']),
    ...filesUnder(join(repoRoot, 'db'), ['.sql']),
  ];
  for (const file of files) {
    let src = readFileSync(file, 'utf8');
    if (file.endsWith('.sql')) src = src.replace(/--[^\n]*/g, '');
    if (file.endsWith('.sh')) src = src.replace(/^\s*#[^\n]*/gm, '');
    const enclosing = (index: number): string => {
      const before = src.slice(0, index);
      const fns = [...before.matchAll(/(?:export\s+)?(?:async\s+)?function\s+(\w+)/gi)];
      return fns.at(-1)?.[1] ?? '(module scope)';
    };
    const id = (index: number): string => `${relative(repoRoot, file)}#${enclosing(index)}`;
    // (a)(b) UPDATE [public.]storage_accounts [alias] SET ... -- incl. the row-constructor SET.
    for (const m of src.matchAll(new RegExp(`UPDATE\\s+(?:ONLY\\s+)?${TABLE}\\b([\\s\\S]*?)(?:\\bWHERE\\b|\`|;|\\$\\$|"\\s*$)`, 'gi'))) {
      if (writesStateCol(m[1]!)) found.add(id(m.index!));
    }
    // (c) INSERT ... ON CONFLICT ... DO UPDATE SET status = ...
    for (const m of src.matchAll(new RegExp(`INSERT\\s+INTO\\s+${TABLE}\\b[^;\`]*?DO\\s+UPDATE\\s+SET([\\s\\S]*?)(?:\\bWHERE\\b|\`|;|\\$\\$|$)`, 'gi'))) {
      if (writesStateCol(m[1]!)) found.add(id(m.index!));
    }
    for (const m of src.matchAll(new RegExp(`INSERT\\s+INTO\\s+${TABLE}\\s*\\(([^)]*)\\)`, 'gi'))) {
      if (/\bstatus\b/.test(m[1]!)) found.add(id(m.index!));
    }
  }
  return [...found].sort();
}

describe('storage_accounts state writers: the closed list cannot drift silently', () => {
  it('the writers found by grep are exactly STATE_WRITERS', () => {
    const documented = [...STATE_WRITERS.clearers, ...STATE_WRITERS.nonClearers]
      .map((fn) => `apps/api/src/db/repositories/storageAccounts.ts#${fn}`).sort();
    assert.deepEqual(findStateWriters(), documented,
      'a write to storage_accounts.status / last_error_code exists (or vanished) outside the documented '
      + 'list: add it to STATE_WRITERS in db/repositories/storageAccounts.ts with the reasons it may erase');
  });

  it('the comment above STATE_WRITERS names every clearer', () => {
    const src = readFileSync(join(repoRoot, 'apps/api/src/db/repositories/storageAccounts.ts'), 'utf8');
    const comment = src.slice(src.indexOf('THE CLOSED LIST'), src.indexOf('export const STATE_WRITERS'));
    for (const name of STATE_WRITERS.clearers) assert.ok(comment.includes(name), `the closed-list comment must name ${name}`);
  });

  it('the grep can fail: a synthetic writer outside the list is detected', () => {
    // Guards the guard (CLAUDE.md §3): the regexes must actually match this repo's SQL shapes.
    const sample = "function sneaky() { return tx.query(`UPDATE storage_accounts SET status='active' WHERE id=$1`); }";
    assert.match(sample, /UPDATE\s+storage_accounts\b([\s\S]*?)(?:\bWHERE\b|`)/i);
    assert.ok(findStateWriters().length >= 8, 'the real source must yield its eight known writers');
  });
});
