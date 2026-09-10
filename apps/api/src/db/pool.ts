/**
 * apps/api/src/db/pool.ts — the ONLY way to get a database connection (architecture §5).
 *
 * The pools themselves are not exported. `withTenant` and `withSystem` are, because the tenant
 * boundary is only as good as the impossibility of getting a raw connection and forgetting it.
 *
 *   withTenant(id, fn)  -> swenlly_app,    BEGIN; SET LOCAL app.tenant_id = $1; fn; COMMIT
 *   withSystem(fn)      -> swenlly_system, no tenant, and no GRANT on any tenant-scoped table
 *
 * SET LOCAL is transaction-scoped, so the setting cannot leak across a pooled connection.
 * tenantId is bound as a PARAMETER via set_config, never interpolated into SQL.
 *
 * RT4-05 (fix round 7B, migration 0200): `withTenant` takes an OPTIONAL third `actingUserId`,
 * set the identical way as `tenantId` (`SET LOCAL app.user_id`, read back by the new
 * `app_current_user()`). Additive on purpose — every existing two-argument call site (provisioning,
 * scheduled sweeps, every test with no session in play) is unchanged and simply leaves
 * `app_current_user()` NULL for that transaction, exactly like `app_current_tenant()` already
 * behaves for a transaction that never set it. `http/kernel.ts`'s one request-dispatch call site
 * is the only caller that passes it, from the resolved session's `principal.user.id`.
 */
import pg from 'pg';

export type Tx = {
  query: <R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ) => Promise<pg.QueryResult<R>>;
};

export type DbConfig = {
  appUrl: string;
  systemUrl: string;
  /** Statement timeout for a tenant transaction, ms. */
  statementTimeoutMs?: number;
};

export type Db = {
  withTenant: <T>(
    tenantId: string, fn: (tx: Tx) => Promise<T>, actingUserId?: string | null,
  ) => Promise<T>;
  withSystem: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  /**
   * S-7 (critic, `docs/review/25-critic.md`): a trivial query against the APP pool, with no
   * tenant context and no transaction — `/healthz` calls this, and only this, to decide 200 vs
   * 503. Deliberately NOT `withTenant`/`withSystem`: a liveness probe must not need a valid tenant
   * id or open a transaction to ask "can I reach the database at all".
   */
  ping: () => Promise<void>;
  close: () => Promise<void>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDb(config: DbConfig): Db {
  const appPool = new pg.Pool({ connectionString: config.appUrl, max: 20 });
  const systemPool = new pg.Pool({ connectionString: config.systemUrl, max: 10 });

  // node-postgres's own contract: a `Pool` re-emits a network-level error from an IDLE client as
  // an 'error' event on the pool itself (never on the client, which the pool has already reclaimed
  // — there is nobody else to hand it to). An EventEmitter's 'error' event with no listener THROWS,
  // which would otherwise crash this process on nothing worse than "a connection the pool already
  // considers closed got one more byte from the wire" — the pool has already dropped that client
  // and will open a fresh one on the next checkout, so there is nothing actionable to do with the
  // error here. Surfaced concretely by code review M1's fix: granting `swenlly_owner`
  // `pg_signal_backend` means the test harness's `DROP DATABASE ... WITH (FORCE)` now genuinely
  // terminates a straggler pool connection instead of failing closed on a permission check, and
  // that termination can race `pool.end()`'s own teardown by a few milliseconds — this is that
  // race's landing pad, not a defect it papers over.
  appPool.on('error', () => { /* see the note above: the pool has already reclaimed this client */ });
  systemPool.on('error', () => { /* see the note above: the pool has already reclaimed this client */ });

  async function inTransaction<T>(pool: pg.Pool, setup: ((c: pg.PoolClient) => Promise<void>) | null,
                                  fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (setup) await setup(client);
      const result = await fn(client as unknown as Tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    withTenant: (tenantId, fn, actingUserId) => {
      // A malformed tenant id must fail here, loudly, not inside a policy comparison.
      if (!UUID.test(tenantId)) throw new Error('withTenant: tenantId must be a uuid');
      if (actingUserId != null && !UUID.test(actingUserId)) {
        throw new Error('withTenant: actingUserId must be a uuid');
      }
      return inTransaction(appPool, async (c) => {
        await c.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
        // RT4-05 (0200): set only when the caller has one — omitted, app_current_user() reads
        // back NULL for this transaction, same as app_current_tenant() would for a caller that
        // never set the tenant GUC either.
        if (actingUserId != null) {
          await c.query('SELECT set_config($1, $2, true)', ['app.user_id', actingUserId]);
        }
        if (config.statementTimeoutMs) {
          await c.query(`SET LOCAL statement_timeout = ${Number(config.statementTimeoutMs)}`);
        }
      }, fn);
    },
    withSystem: (fn) => inTransaction(systemPool, null, fn),
    ping: async () => {
      const client = await appPool.connect();
      try { await client.query('SELECT 1'); }
      finally { client.release(); }
    },
    close: async () => { await Promise.all([appPool.end(), systemPool.end()]); },
  };
}
