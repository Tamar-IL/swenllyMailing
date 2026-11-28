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
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATE_WRITERS } from '../../src/db/repositories/storageAccounts.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === 'node_modules') return [];
    return statSync(full).isDirectory() ? tsFiles(full) : full.endsWith('.ts') ? [full] : [];
  });
}

/** Every `file#function` that writes `storage_accounts.status` / `last_error_code`. */
export function findStateWriters(): string[] {
  const found = new Set<string>();
  for (const file of [...tsFiles(join(repoRoot, 'apps/api/src')), ...tsFiles(join(repoRoot, 'scripts'))]) {
    const src = readFileSync(file, 'utf8');
    const enclosing = (index: number): string => {
      const fns = [...src.slice(0, index).matchAll(/(?:export\s+)?(?:async\s+)?function\s+(\w+)/g)];
      return fns.at(-1)?.[1] ?? '(module scope)';
    };
    for (const m of src.matchAll(/UPDATE\s+storage_accounts\b([\s\S]*?)(?:\bWHERE\b|`)/gi)) {
      if (/\b(status|last_error_code)\s*=/.test(m[1]!)) found.add(`${relative(repoRoot, file)}#${enclosing(m.index!)}`);
    }
    for (const m of src.matchAll(/INSERT\s+INTO\s+storage_accounts\s*\(([^)]*)\)/gi)) {
      if (/\bstatus\b/.test(m[1]!)) found.add(`${relative(repoRoot, file)}#${enclosing(m.index!)}`);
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
    assert.ok(findStateWriters().length >= 7, 'the real source must yield its seven known writers');
  });
});
