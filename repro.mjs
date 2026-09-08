import pg from 'pg';
const PGHOST = '/tmp/pgsock';
const PGPORT = '55432';
const url = (role, database) => `postgres://${role}@/${database}?host=${encodeURIComponent(PGHOST)}&port=${PGPORT}`;

async function iter(i) {
  const dbname = `swenlly_repro_${process.pid}_${i}`;
  const admin = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbname}" TEMPLATE "swenlly_tmpl_cr"`);
  await admin.end();

  // open an app-role connection to the new db, like appPool would
  const app = new pg.Client({ connectionString: url('swenlly_app', dbname) });
  await app.connect();
  await app.query('SELECT 1');

  const t0 = Date.now();
  // end it (like endOrDestroy without the deadline wrapper -- plain end())
  await app.end();
  const t1 = Date.now();

  const a = new pg.Client({ connectionString: url('swenlly_owner', 'postgres') });
  await a.connect();
  const t2 = Date.now();
  console.log(`[${i}] app.end() took ${t1 - t0}ms, connect took ${t2-t1}ms, dropping ${dbname}...`);
  const dropStart = Date.now();
  await a.query(`DROP DATABASE IF EXISTS "${dbname}" WITH (FORCE)`);
  console.log(`[${i}] DROP took ${Date.now() - dropStart}ms`);
  await a.end();
}

for (let i = 0; i < 40; i++) {
  const start = Date.now();
  await Promise.race([
    iter(i),
    new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT after 8000ms on iter ' + i)), 8000)),
  ]);
  console.log(`iter ${i} total ${Date.now() - start}ms`);
}
console.log('DONE all iters');
