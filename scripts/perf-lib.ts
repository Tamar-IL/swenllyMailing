/**
 * scripts/perf-lib.ts — small shared plumbing for scripts/perf-seed.ts and scripts/perf-run.ts.
 *
 * Deliberately NOT importing apps/api/src/db/pool.ts: the perf harness wants raw pg.Client
 * access (to run EXPLAIN, to open/rollback ad-hoc transactions, to connect as swenlly_owner for
 * one-time setup) rather than the app's withTenant/withSystem wrappers, which are the right
 * shape for product code and the wrong shape for a measurement tool that needs to hold a
 * transaction open across several statements and then roll it back.
 *
 * Connects to the SAME cluster the dev/test scripts use (db/roles/roles.sql's three roles), on a
 * database this tool never creates or migrates itself — see the header of perf-seed.ts for the
 * two commands that must be run first.
 */
import pg from 'pg';

export const PGHOST = process.env.PGHOST ?? '/tmp/pgsock';
export const PGPORT = process.env.PGPORT ?? '55432';
/** Never the dev or test database — a distinct name is the guard against seeding the wrong one. */
export const PERF_DB = process.env.SWENLLY_PERF_DB ?? 'swenlly_perf';

export const pgUrl = (role: string, database: string = PERF_DB): string =>
  `postgres://${role}@/${database}?host=${encodeURIComponent(PGHOST)}&port=${PGPORT}`;

export async function withClient<T>(
  role: string,
  fn: (c: pg.Client) => Promise<T>,
  database: string = PERF_DB,
): Promise<T> {
  const c = new pg.Client({ connectionString: pgUrl(role, database) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** One transaction as swenlly_app, with `app.tenant_id` set exactly the way withTenant() sets it. */
export async function withTenantTx<T>(
  tenantId: string,
  fn: (c: pg.Client) => Promise<T>,
  database: string = PERF_DB,
): Promise<T> {
  return withClient('swenlly_app', async (c) => {
    await c.query('BEGIN');
    try {
      await c.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    }
  }, database);
}

/** One transaction as swenlly_system — no tenant, exactly what the pre-resolution path gets. */
export async function withSystemTx<T>(
  fn: (c: pg.Client) => Promise<T>,
  database: string = PERF_DB,
): Promise<T> {
  return withClient('swenlly_system', async (c) => {
    await c.query('BEGIN');
    try {
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    }
  }, database);
}

export const fmtMs = (n: number): string => `${n.toFixed(1)}ms`;

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

export type PlanSummary = {
  executionTimeMs: number;
  planningTimeMs: number;
  topNode: string;
  hasSeqScan: boolean;
  seqScanTables: string[];
  sharedHit: number;
  sharedRead: number;
  rowsReturned: number;
  /**
   * FK-enforcement (ON DELETE CASCADE / SET NULL) and BEFORE-trigger cost, straight from
   * Postgres's own EXPLAIN ANALYZE output — this is the ONLY way to see that cost at all: it
   * never appears inside the Plan tree, and it is invisible entirely when the statement under
   * measurement is a plpgsql function call (`SELECT purge_x()`) rather than the literal DML,
   * because EXPLAIN does not descend into a function body. Empty for a plain SELECT.
   */
  triggers: { name: string; relation: string | undefined; timeMs: number; calls: number }[];
  raw: unknown;
};

function walkPlan(node: any, acc: { seq: string[] }): void {
  if (!node || typeof node !== 'object') return;
  if (node['Node Type'] === 'Seq Scan' && typeof node['Relation Name'] === 'string') {
    acc.seq.push(node['Relation Name']);
  }
  for (const key of ['Plans', 'Plan']) {
    const v = node[key];
    if (Array.isArray(v)) v.forEach((n) => walkPlan(n, acc));
    else if (v) walkPlan(v, acc);
  }
}

function sumBuffers(node: any, key: 'Shared Hit Blocks' | 'Shared Read Blocks'): number {
  if (!node || typeof node !== 'object') return 0;
  let total = typeof node[key] === 'number' ? node[key] : 0;
  const children = node['Plans'];
  if (Array.isArray(children)) for (const c of children) total += sumBuffers(c, key);
  return total;
}

/**
 * Run EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) for one statement on an already-open client (so the
 * caller controls the transaction/tenant context) and pull out the numbers the report needs.
 *
 * ANALYZE actually executes the statement, so this is only for read paths, or for a statement the
 * caller has already wrapped so its effects are rolled back (see runInRolledBackTx below).
 */
export async function explain(
  c: pg.Client, sql: string, params: readonly unknown[] = [],
): Promise<PlanSummary> {
  const r = await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, params as unknown[]);
  const plan = r.rows[0]!['QUERY PLAN'][0];
  const acc = { seq: [] as string[] };
  walkPlan(plan.Plan, acc);
  const triggers = Array.isArray(plan.Triggers)
    ? (plan.Triggers as any[]).map((t) => ({
      name: t['Trigger Name'], relation: t['Relation'], timeMs: t['Time'], calls: t['Calls'],
    }))
    : [];
  return {
    executionTimeMs: plan['Execution Time'],
    planningTimeMs: plan['Planning Time'],
    topNode: plan.Plan['Node Type'],
    hasSeqScan: acc.seq.length > 0,
    seqScanTables: [...new Set(acc.seq)],
    sharedHit: sumBuffers(plan.Plan, 'Shared Hit Blocks'),
    sharedRead: sumBuffers(plan.Plan, 'Shared Read Blocks'),
    rowsReturned: plan.Plan['Actual Rows'],
    triggers,
    raw: plan,
  };
}

/**
 * Run `explain()` `reps` times and report the execution-time distribution. The first run is kept
 * (cold cache is a real number too, but with a warm OS page cache — this is a local cluster with
 * no cold-start story worth measuring) — reported separately from the p50/p95 of the rest so a
 * one-off compile/plan cost does not get baked into the steady-state numbers.
 */
export async function measure(
  c: pg.Client, label: string, sql: string, params: readonly unknown[] = [], reps = 5,
): Promise<{ label: string; first: PlanSummary; p50: number; p95: number; all: PlanSummary[] }> {
  const runs: PlanSummary[] = [];
  for (let i = 0; i < reps; i++) runs.push(await explain(c, sql, params));
  const times = runs.slice(1).map((r) => r.executionTimeMs).sort((a, b) => a - b);
  const sample = times.length > 0 ? times : runs.map((r) => r.executionTimeMs);
  return { label, first: runs[0]!, p50: percentile(sample, 50), p95: percentile(sample, 95), all: runs };
}

/** Run a write statement inside BEGIN…EXPLAIN(ANALYZE)…ROLLBACK, so measuring it costs nothing. */
export async function explainRolledBack(
  c: pg.Client, sql: string, params: readonly unknown[] = [],
): Promise<PlanSummary> {
  await c.query('BEGIN');
  try {
    return await explain(c, sql, params);
  } finally {
    await c.query('ROLLBACK');
  }
}
