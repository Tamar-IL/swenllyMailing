/**
 * apps/api/src/db/pool.ts — the ONLY way to get a database connection (architecture §5).
 *
 * The pools themselves are not exported. `withTenant` and `withSystem` are, because the tenant
 * boundary is only as good as the impossibility of getting a raw connection and forgetting it.
 *
 *   withTenant(id, fn)  -> swenlly_app,    BEGIN; SET LOCAL app.tenant_id = $1; fn; COMMIT
 *   withSystem(fn)      -> swenlly_system, no tenant, and no GRANT on any tenant-scoped table
 *   withAssistant(t, c, fn) -> swenlly_assistant (FT-2 Phase 4, doc 20 §6.4): the assistant principal. Its own login, its own
 *                          small pool, a 5 s statement timeout, and an allow-list of COLUMNS (db/policies/rls.sql). The ONLY
 *                          way `domain/assistant/**` reaches the database; it holds no address column and no owner-commit grant.
 *   withSecrets(fn)     -> swenlly_secrets, the token vault ONLY (architecture §2.3) — a plain
 *                          read/write on a GLOBAL table, not a tenant-transaction-scoped context.
 *                          `storage_account_secrets` carries `tenant_id`, but the AAD binding
 *                          (`lib/envelope.ts`) is what enforces the tenant boundary here, not RLS
 *                          session state this pool never sets — callers pass the tenant id as an
 *                          ordinary query parameter and as the envelope's authenticated context.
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
import { ConfigError } from '../lib/errors.ts';

export type Tx = {
  query: <R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ) => Promise<pg.QueryResult<R>>;
  /**
   * R16-11 / QA4-07 (One clock): the process's INJECTED clock, when `createDb` was given one.
   * `domain/audit/log.ts#audit` -- the single chokepoint every audit row goes through -- stamps
   * `occurred_at` from it, so a timestamp a row carries and the cutoff that later reads it come
   * from the same source. Absent (the operator CLIs, which have no clock to inject), the column's
   * `DEFAULT now()` applies exactly as before.
   */
  now?: () => Date;
};

export type DbConfig = {
  appUrl: string;
  systemUrl: string;
  /** Architecture §2.3. Optional: a deployment that never enables the Drive connection tier
   *  (`GOOGLE_CONNECT_ENABLED=false`, the default) need not configure it at all — `withSecrets`
   *  throws a clear, immediate error rather than lazily failing on first use if it is called
   *  without one, which cannot happen while the feature flag is off (config.ts's cross-field
   *  check requires this URL whenever the flag is on). */
  secretsUrl?: string;
  /** FT-2 Phase 4: the `swenlly_assistant` login. Optional: `withAssistant` throws when it is absent, which cannot happen
   *  while the assistant is enabled (config.ts requires it whenever `ASSISTANT_ENABLED`). */
  assistantUrl?: string;
  /** Pool size for the assistant login (`DATABASE_ASSISTANT_POOL_MAX`, doc 20 §6.11 rule 1); small by design. */
  assistantPoolMax?: number;
  /** Statement timeout for a tenant transaction, ms. */
  statementTimeoutMs?: number;
  /** R16-11: the injected clock `Tx.now` exposes; see `Tx`. */
  clock?: { now: () => Date };
};

export type Db = {
  withTenant: <T>(
    tenantId: string, fn: (tx: Tx) => Promise<T>, actingUserId?: string | null,
  ) => Promise<T>;
  withSystem: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  /**
   * The assistant principal (doc 20 §6.4). `conversationId` is recorded as `app.conversation_id` for the transaction (no
   * policy reads it; it makes the connection's own state say which conversation it serves). One short transaction per call:
   * the loop never holds one across an LLM call (§6.11 rule 1).
   */
  withAssistant: <T>(tenantId: string, conversationId: string | null, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  /** The token vault only — see the file header. */
  withSecrets: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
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
  // Small and lazily-idle on purpose: the vault is touched by a connect/refresh/disconnect/revoke
  // call and by the daily per-customer credential check (§5.3) — nowhere near app-pool volume.
  const secretsPool = config.secretsUrl
    ? new pg.Pool({ connectionString: config.secretsUrl, max: 5 })
    : null;

  const assistantPool = config.assistantUrl
    ? new pg.Pool({ connectionString: config.assistantUrl, max: config.assistantPoolMax ?? 5 })
    : null;
  assistantPool?.on('error', () => { /* see the note below: the pool has already reclaimed this client */ });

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
  secretsPool?.on('error', () => { /* see the note above: the pool has already reclaimed this client */ });

  async function inTransaction<T>(pool: pg.Pool, setup: ((c: pg.PoolClient) => Promise<void>) | null,
                                  fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (setup) await setup(client);
      const tx: Tx = {
        query: ((text: string, values?: readonly unknown[]) =>
          client.query(text, values as unknown[] | undefined)) as Tx['query'],
        ...(config.clock ? { now: () => config.clock!.now() } : {}),
      };
      const result = await fn(tx);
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
        // `app.now` carries the injected clock to the one trigger that has to write a time of its own (0441).
        await c.query('SELECT set_config($1, $2, true), set_config($3, $4, true)', ['app.tenant_id', tenantId, 'app.now', config.clock?.now().toISOString() ?? '']);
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
    withAssistant: (tenantId, conversationId, fn) => {
      if (!assistantPool) {
        throw new ConfigError('withAssistant: DATABASE_ASSISTANT_URL is not configured — config.ts requires it whenever ASSISTANT_ENABLED=true');
      }
      if (!UUID.test(tenantId)) throw new Error('withAssistant: tenantId must be a uuid');
      if (conversationId !== null && !UUID.test(conversationId)) throw new Error('withAssistant: conversationId must be a uuid');
      return inTransaction(assistantPool, async (c) => {
        await c.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
        if (conversationId !== null) await c.query('SELECT set_config($1, $2, true)', ['app.conversation_id', conversationId]);
      }, fn);
    },
    withSecrets: (fn) => {
      if (!secretsPool) {
        throw new Error(
          'withSecrets: DATABASE_SECRETS_URL is not configured — this deployment cannot touch '
          + 'the token vault (config.ts requires it whenever GOOGLE_CONNECT_ENABLED=true)');
      }
      return inTransaction(secretsPool, null, fn);
    },
    ping: async () => {
      const client = await appPool.connect();
      try { await client.query('SELECT 1'); }
      finally { client.release(); }
    },
    close: async () => { await Promise.all([appPool.end(), systemPool.end(), secretsPool?.end() ?? Promise.resolve(), assistantPool?.end() ?? Promise.resolve()]); },
  };
}

/**
 * True when `err` says the database could not be REACHED (missing database, refused/absent socket,
 * server starting up, bad credentials, dropped connection) as opposed to a query that ran and failed
 * (a missing table, a permission error, a constraint). Boot uses this to tell "the preflight could not
 * run yet" (listen, answer /healthz 503, retry) from "the preflight ran and failed" (refuse to start).
 */
const UNREACHABLE_PG = new Set(['3D000', '57P03', '57P01', '53300', '28000', '28P01']);
const UNREACHABLE_NET = new Set(['ECONNREFUSED', 'ENOENT', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH']);
export function isDatabaseUnreachable(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: unknown; message?: unknown; errors?: unknown };
  if (typeof e.code === 'string' && (UNREACHABLE_PG.has(e.code) || UNREACHABLE_NET.has(e.code) || e.code.startsWith('08'))) return true;
  if (Array.isArray(e.errors) && e.errors.length > 0) return e.errors.every(isDatabaseUnreachable);   // AggregateError (dual-stack connect)
  return typeof e.message === 'string' && /Connection terminated|timeout exceeded when trying to connect/i.test(e.message);
}
