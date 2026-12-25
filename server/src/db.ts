/** Two ways into the database. `tenant` sees one studio only, enforced by PostgreSQL itself; `system` is for sign-in, address lookup and the mail queue. */
import { readFileSync } from 'node:fs'

export type Row = Record<string, any>
export interface Q { (sql: string, params?: unknown[]): Promise<Row[]> }
export interface Database { tenant<T>(id: string, f: (q: Q) => Promise<T>): Promise<T>; system<T>(f: (q: Q) => Promise<T>): Promise<T>; close(): Promise<void> }

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')
type Tx = <T>(f: (q: Q) => Promise<T>) => Promise<T>
const wrap = (tx: Tx, close: () => Promise<void>): Database => ({
  system: tx, close,
  tenant: (id, f) => tx(async (q) => { await q("select set_config('app.tenant', $1, true)", [id]); await q('set local role laiby_app'); return f(q) }),
})

/** PostgreSQL when `url` is a connection string; otherwise PGlite, the same database engine running inside this process, for development and tests. */
export async function openDatabase(url?: string): Promise<Database> {
  if (url?.startsWith('postgres')) {
    const { default: pg } = await import('pg'), pool = new pg.Pool({ connectionString: url, max: 10 })
    pool.on('error', (e) => console.error('database connection lost:', e.message))
    const db = wrap(async (f) => {
      const c = await pool.connect()
      try { await c.query('begin'); const r = await f(async (sql, p) => (await c.query(sql, p as any[])).rows); await c.query('commit'); c.release(); return r } catch (e) { await c.query('rollback').then(() => c.release(), (x) => c.release(x)); throw e }
    }, () => pool.end())
    await db.system(async (q) => { await q('select pg_advisory_xact_lock(7215)'); await q(SCHEMA) })
    return db
  }
  const { PGlite } = await import('@electric-sql/pglite'), lite = new PGlite(url)
  await lite.exec(SCHEMA)
  return wrap((f) => lite.transaction((t) => f(async (sql, p) => (await t.query(sql, p as any[])).rows as Row[])) as Promise<any>, () => lite.close())
}
