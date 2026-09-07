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
  withTenant: <T>(tenantId: string, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  withSystem: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDb(config: DbConfig): Db {
  const appPool = new pg.Pool({ connectionString: config.appUrl, max: 20 });
  const systemPool = new pg.Pool({ connectionString: config.systemUrl, max: 10 });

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
    withTenant: (tenantId, fn) => {
      // A malformed tenant id must fail here, loudly, not inside a policy comparison.
      if (!UUID.test(tenantId)) throw new Error('withTenant: tenantId must be a uuid');
      return inTransaction(appPool, async (c) => {
        await c.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
        if (config.statementTimeoutMs) {
          await c.query(`SET LOCAL statement_timeout = ${Number(config.statementTimeoutMs)}`);
        }
      }, fn);
    },
    withSystem: (fn) => inTransaction(systemPool, null, fn),
    close: async () => { await Promise.all([appPool.end(), systemPool.end()]); },
  };
}
