/**
 * Test helpers for the data layer. No Docker: these connect to the cluster scripts/db-up.sh
 * starts, and each test file gets its own database created from the migrated template, so the
 * files are independent and a failure is reproducible on its own.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { createDb, type Db } from '../../src/db/pool.ts';

export const PGHOST = process.env.PGHOST ?? '/tmp/pgsock';
export const PGPORT = process.env.PGPORT ?? '55432';
export const TEMPLATE = process.env.SWENLLY_TEST_TEMPLATE ?? 'swenlly_test_template';

export const url = (role: string, database: string) =>
  `postgres://${role}@/${database}?host=${encodeURIComponent(PGHOST)}&port=${PGPORT}`;

/** Create a throwaway database from the migrated template. Returns its name + a teardown. */
export async function createTestDatabase(label: string): Promise<{
  database: string; db: Db; owner: pg.Client; drop: () => Promise<void>;
}> {
  const database = `swenlly_t_${label}_${process.pid}_${Date.now().toString(36)}`.toLowerCase();
  const admin = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${database}" TEMPLATE "${TEMPLATE}"`);
  await admin.end();

  const db = createDb({ appUrl: url('swenlly_app', database), systemUrl: url('swenlly_system', database) });
  const owner = new pg.Client({ connectionString: url('swenlly_owner', database) });
  await owner.connect();

  return {
    database, db, owner,
    drop: async () => {
      await owner.end().catch(() => {});
      await db.close().catch(() => {});
      const a = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await a.end();
    },
  };
}

/** True when the local cluster is reachable — the tests skip loudly rather than lie if not. */
export function clusterIsUp(): boolean {
  try {
    execFileSync('/usr/lib/postgresql/16/bin/pg_isready', ['-h', PGHOST, '-p', PGPORT, '-q']);
    return true;
  } catch { return false; }
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** Deterministic 26-char base32 token for seeding: same seed -> same token, distinct seeds -> distinct. */
export const token = (seed: string): string => {
  const h = createHash('sha256').update(seed).digest();
  let out = '';
  for (let i = 0; i < 26; i++) out += B32[h[i]! % 32];
  return out;
};
