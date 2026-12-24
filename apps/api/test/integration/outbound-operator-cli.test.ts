/**
 * R20-5 / R20-6 — the operator procedures that are the ONLY way out of an outbound stop switch:
 * `scripts/tenant-settings.ts --resume-outbound <slug>` and `--clear-provider-halt <provider>`.
 * The REAL script runs as a subprocess against a real, migrated throwaway database. What is
 * proven: it refuses without an operator and a reason, it audits both, it acts only on what is
 * actually stopped, and the app role cannot do either by itself.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clusterIsUp, PGHOST, PGPORT } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import { pauseTenantOutbound, readProviderHalt, recordProviderHalt } from '../../src/domain/broadcast/outboundGate.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const run = (args: string[], database: string) => spawnSync('npx', ['tsx', 'scripts/tenant-settings.ts', ...args, '--database', database], {
  cwd: repoRoot, env: { ...process.env, PGHOST, PGPORT }, encoding: 'utf8', timeout: 30_000,
});
const OP = ['--operator', 'dina (ticket #77)'];

describe('R20: outbound operator procedures (tenant-settings.ts)', () => {
  let t: TestApp; let shop: TestTenant;
  const at = new Date('2026-11-29T09:00:00.000Z');

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'r20-op-cli' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  const paused = () => t.db.withSystem(async (tx) => (await tx.query<{ p: Date | null; r: Date | null }>(
    `SELECT outbound_paused_at AS p, outbound_resumed_at AS r FROM tenants WHERE id = $1`, [shop.id])).rows[0]!);

  it('--resume-outbound refuses without --reason, without --operator, and for a tenant that is not paused', () => {
    assert.equal(run([...OP, '--resume-outbound', 'shop'], t.database).status, 64);
    assert.equal(run(['--resume-outbound', 'shop', '--reason', 'x'], t.database).status, 64);
    const notPaused = run([...OP, '--resume-outbound', 'shop', '--reason', 'checked the list'], t.database);
    assert.equal(notPaused.status, 65);
    assert.match(notPaused.stderr, /not paused/);
    assert.equal(run([...OP, '--resume-outbound', 'nosuchtenant', '--reason', 'x'], t.database).status, 65);
  });

  it('resumes a paused tenant, stamps the fresh-start instant, and audits operator + reason', async () => {
    await t.db.withSystem((tx) => pauseTenantOutbound(tx, shop.id, 'hard-bounce rate 3.50% (7/200)', at));
    assert.ok((await paused()).p);

    const res = run([...OP, '--resume-outbound', 'shop', '--reason', 'owner cleaned the list, ticket #77'], t.database);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /outbound resumed by dina/);

    const row = await paused();
    assert.equal(row.p, null);
    assert.ok(row.r instanceof Date, 'outbound_resumed_at is where the breaker window restarts');
    const audit = (await auditRows(t.db, shop.id)).find((r) => r.action === 'outbound.tenant_resumed');
    assert.ok(audit);
    assert.equal(audit!.detail['operator'], 'dina (ticket #77)');
    assert.equal(audit!.detail['reason'], 'owner cleaned the list, ticket #77');
  });

  it('--set-daily-limit raises, lowers and returns to the plan, each audited with who and why', async () => {
    const budget = async () => (await t.db.withSystem((tx) => tx.query<{ b: number | null }>(`SELECT daily_send_budget AS b FROM tenants WHERE id = $1`, [shop.id]))).rows[0]!.b;
    assert.equal(run([...OP, '--set-daily-limit', 'shop', '--limit', '900'], t.database).status, 64, 'no reason');
    assert.equal(run([...OP, '--set-daily-limit', 'shop', '--limit', '0', '--reason', 'x'], t.database).status, 64);
    assert.equal(run([...OP, '--set-daily-limit', 'nosuchtenant', '--limit', '5', '--reason', 'x'], t.database).status, 65);
    for (const [limit, want] of [['9000', 9000], ['50', 50], ['plan', null]] as const) {
      const res = run([...OP, '--set-daily-limit', 'shop', '--limit', limit, '--reason', 'ticket #77'], t.database);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(await budget(), want);
    }
    const rows = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'tenant.daily_limit_set');
    assert.equal(rows.length, 3);
    assert.equal(rows[0]!.detail['operator'], 'dina (ticket #77)');
  });

  it('--clear-provider-halt refuses without a reason and for a provider that is not halted', () => {
    assert.equal(run([...OP, '--clear-provider-halt', 'ses'], t.database).status, 64);
    const none = run([...OP, '--clear-provider-halt', 'ses', '--reason', 'AWS lifted it'], t.database);
    assert.equal(none.status, 65);
    assert.match(none.stderr, /no halt to clear/);
  });

  it('clears a halt, audits it, and a second clear is refused', async () => {
    await t.db.withSystem((tx) => recordProviderHalt(tx, { provider: 'ses', reason: 'sending_paused', detail: {}, at }));
    const res = run([...OP, '--clear-provider-halt', 'ses', '--reason', 'AWS support case 123 lifted the pause'], t.database);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(await t.db.withSystem((tx) => readProviderHalt(tx, 'ses')), null);
    const audit = (await auditRows(t.db, null)).find((r) => r.action === 'outbound.provider_halt_cleared');
    assert.equal(audit?.detail['provider'], 'ses');
    assert.equal(audit?.detail['reason'], 'AWS support case 123 lifted the pause');
    assert.equal(run([...OP, '--clear-provider-halt', 'ses', '--reason', 'again'], t.database).status, 65);
  });

  it('the two procedures cannot be combined with each other or with the consent changes', () => {
    assert.equal(run([...OP, '--resume-outbound', 'shop', '--clear-provider-halt', 'ses', '--reason', 'x'], t.database).status, 64);
    assert.equal(run([...OP, '--resume-outbound', 'shop', '--consent-mode', 'single', '--reason', 'x'], t.database).status, 64);
  });

  it('the halt table is invisible to the app role: a tenant request cannot read or clear it', async () => {
    await t.db.withSystem((tx) => recordProviderHalt(tx, { provider: 'ses', reason: 'x', detail: {}, at }));
    await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`SELECT * FROM outbound_provider_halts`)),
      (e: { code?: string }) => e.code === '42501');
    await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`DELETE FROM outbound_provider_halts`)),
      (e: { code?: string }) => e.code === '42501');
    await t.db.withSystem((tx) => tx.query(`DELETE FROM outbound_provider_halts`));
  });
});
