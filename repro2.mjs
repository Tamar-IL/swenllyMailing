import pg from 'pg';
const PGHOST = '/tmp/pgsock';
const PGPORT = '55432';
const url = (role, database) => `postgres://${role}@/${database}?host=${encodeURIComponent(PGHOST)}&port=${PGPORT}`;

async function iter(i) {
  const dbname = `swenlly_repro2_${process.pid}_${i}`;
  const admin = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbname}" TEMPLATE "swenlly_tmpl_cr"`);
  await admin.end();

  // Mimic rotation-concurrency: pool with max 20, 20 concurrent connections each doing a
  // short transaction (BEGIN; SET LOCAL app.tenant_id; SELECT; COMMIT), like withTenant().
  const pool = new pg.Pool({ connectionString: url('swenlly_app', dbname), max: 20 });
  await Promise.all(Array.from({ length: 20 }, async (_, n) => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true)", ['00000000-0000-0000-0000-000000000000']);
      await c.query('SELECT pg_sleep(0.05)');
      await c.query('COMMIT');
    } finally { c.release(); }
  }));

  const t0 = Date.now();
  await pool.end();
  const t1 = Date.now();

  const owner = new pg.Client({ connectionString: url('swenlly_owner', dbname) });
  await owner.connect();
  await owner.end();

  const a = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
  await a.connect();
  const t2 = Date.now();
  console.log(`[${i}] pool.end() took ${t1 - t0}ms, setup took ${t2-t1}ms, dropping ${dbname}...`);
  const dropStart = Date.now();
  await a.query(`DROP DATABASE IF EXISTS "${dbname}" WITH (FORCE)`);
  console.log(`[${i}] DROP took ${Date.now() - dropStart}ms`);
  await a.end();
}

const N = parseInt(process.argv[2] || '20', 10);
for (let i = 0; i < N; i++) {
  const start = Date.now();
  let timedOut = false;
  await Promise.race([
    iter(i),
    new Promise((_, rej) => setTimeout(() => { timedOut = true; rej(new Error('TIMEOUT after 8000ms on iter ' + i)); }, 8000)),
  ]).catch(e => { console.error(e.message); });
  console.log(`iter ${i} total ${Date.now() - start}ms${timedOut ? ' *** TIMEOUT ***' : ''}`);
  if (timedOut) {
    console.log('pg_stat_activity at time of timeout:');
    break;
  }
}
console.log('DONE');
