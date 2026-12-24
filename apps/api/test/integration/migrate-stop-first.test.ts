/** `migrate.ts --status --pending-stop-first`, the question scripts/deploy/release.sh asks, against a real database. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestApp } from '../helpers/app.ts';
import { connectSuperuser } from '../helpers/db.ts';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

it('names the pending ones that need a stop, changes nothing, and fails on a drifted file while everything still serves', async () => {
  const t = await createTestApp({ label: 'stopfirst' }); const su = await connectSuperuser(t.database);
  const env: NodeJS.ProcessEnv = { ...process.env }; delete env['DATABASE_OWNER_URL'];
  const ask = () => { const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/migrate.ts', '--database', t.database, '--status', '--pending-stop-first'], { cwd: repo, encoding: 'utf8', env }); return { code: r.status, lines: r.stdout.trim().split('\n'), err: r.stderr }; };
  try {
    assert.deepEqual(ask().lines, ['CHECKED']);
    await su.query(`DELETE FROM schema_migrations WHERE version IN ('0385_automation_flow_values.sql', '0386_automation_flows.sql', '0362_people_indexes.sql')`);
    const applied = async () => (await su.query(`SELECT version FROM schema_migrations ORDER BY version`)).rows; const before = await applied();
    const r = ask(); assert.equal(r.code, 0, r.err); assert.deepEqual(r.lines, ['STOP-FIRST 0386_automation_flows.sql', 'CHECKED']);
    assert.deepEqual(await applied(), before, 'asking applies nothing');
    await su.query(`UPDATE schema_migrations SET checksum = repeat('0', 64) WHERE version = '0351_email_design.sql'`);
    const bad = ask(); assert.equal(bad.code, 1); assert.ok(!bad.lines.includes('CHECKED')); assert.match(bad.err, /drift/);
  } finally { await su.end(); await t.drop(); }
});
