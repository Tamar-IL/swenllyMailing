/**
 * scripts/migrate.ts — the numbered .sql runner (architecture §1: "plain, numbered .sql files
 * applied by a ~60-line runner in a transaction with an advisory lock").
 *
 *   npm run db:migrate                       # migrate the dev database
 *   npm run db:migrate -- --database <name>  # migrate any other database
 *   npm run db:migrate -- --status           # report, change nothing
 *   npm run db:migrate -- --status --pending-stop-first
 *                                            # only the pending ones the old release cannot live with (release.sh asks)
 *
 * Properties that matter:
 *   - forward-only: files are applied once, in filename order, each in its own transaction;
 *   - checksummed: an already-applied file that has since been EDITED aborts the run, because a
 *     silently mutated migration means dev and production have different schemas;
 *   - advisory-locked: two processes migrating at once serialise instead of racing;
 *   - db/policies/rls.sql is re-applied on EVERY run, idempotently, so the policy file cannot
 *     drift from the tables it is supposed to cover.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { parseReleaseNotes, releaseNoteOf } from './lib/releaseNotes.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(repoRoot, 'db', 'migrations');
const notesFile = join(repoRoot, 'db', 'release-notes.txt');
const policiesFile = join(repoRoot, 'db', 'policies', 'rls.sql');

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const host = process.env.PGHOST ?? '/tmp/pgsock';
const port = process.env.PGPORT ?? '55432';
const database = flag('database') ?? process.env.SWENLLY_DB ?? 'swenlly';
// Migrations are the ONLY thing that runs as the schema owner.
const connectionString =
  process.env.DATABASE_OWNER_URL ??
  `postgres://swenlly_owner@/${database}?host=${encodeURIComponent(host)}&port=${port}`;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const LOCK_KEY = 4_113_007_001; // arbitrary, stable: the swenlly migration lock

async function main() {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     text PRIMARY KEY,
        checksum    char(64) NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now(),
        duration_ms integer NOT NULL
      )`);

    const applied = new Map<string, string>(
      (await client.query<{ version: string; checksum: string }>(
        'SELECT version, checksum FROM schema_migrations')).rows.map((r) => [r.version, r.checksum]),
    );

    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    if (files.length === 0) throw new Error(`no migrations found in ${migrationsDir}`);

    if (args.includes('--pending-stop-first')) {
      const notes = parseReleaseNotes(readFileSync(notesFile, 'utf8'), files);
      for (const f of files) {
        const sql = readFileSync(join(migrationsDir, f), 'utf8');
        const seen = applied.get(f);
        // Found out here, while everything is still serving, and not after it was stopped.
        if (seen !== undefined && seen !== sha256(sql)) throw new Error(`migration ${f} was edited after being applied (checksum drift)`);
        if (seen === undefined && releaseNoteOf(f, sql, notes) === 'stop-first') console.log(`STOP-FIRST ${f}`);
      }
      // release.sh trusts the answer only with this line: an empty list and no answer must not look the same.
      console.log('CHECKED');
      return;
    }

    if (args.includes('--status')) {
      for (const f of files) console.log(`${applied.has(f) ? 'applied ' : 'PENDING '} ${f}`);
      return;
    }

    let ran = 0;
    for (const file of files) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      const checksum = sha256(sql);
      const seen = applied.get(file);
      if (seen) {
        if (seen !== checksum) {
          throw new Error(
            `migration ${file} was edited after being applied (checksum drift).\n` +
            `Migrations are forward-only: add a new numbered file instead.`);
        }
        continue;
      }
      const started = Date.now();
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (version, checksum, duration_ms) VALUES ($1, $2, $3)',
          [file, checksum, Date.now() - started]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
      console.log(`  applied ${file} (${Date.now() - started} ms)`);
      ran += 1;
    }

    // Policies are declarative and idempotent: re-applied every run so the RLS file is always the
    // truth about the database, not a historical statement about it.
    const policies = readFileSync(policiesFile, 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(policies);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`db/policies/rls.sql failed: ${(err as Error).message}`, { cause: err });
    }

    console.log(
      `migrate: ${database} — ${ran} new migration(s), ${files.length} total, policies applied ` +
      `(rls.sql ${sha256(policies).slice(0, 12)})`);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    await client.end();
  }
}

main().catch((err) => {
  console.error(`migrate: FAILED — ${err.message}`);
  process.exitCode = 1;
});
