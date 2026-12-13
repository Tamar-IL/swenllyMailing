/**
 * apps/api/test/integration/isolation.test.ts — AC-B1 and AC-D2 at the data layer.
 *
 * These run against a REAL PostgreSQL (no Docker; see scripts/db-up.sh) with the real three roles,
 * because the property under test is a property of the database, not of the code above it.
 * The HTTP half of AC-D2 (a 404, not a 403, on another tenant's id) belongs to the backend's
 * route tests; what is proved here is that there is no row for that route to leak in the first
 * place, whatever it forgets.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, createTestDatabase, url } from '../helpers/db.ts';
import { seedStorageAccount, seedSystemRows, seedTenant, type SeededTenant } from '../helpers/seed.ts';
import type { Db } from '../../src/db/pool.ts';

const TENANT_TABLES = [
  'subscribers', 'consent_records', 'suppressions', 'files', 'file_request_tokens',
  'requester_allowlist', 'file_requests', 'public_links', 'file_copies', 'file_shares',
  'copy_intents', 'broadcasts', 'broadcast_recipients', 'delivery_events',
] as const;

describe('AC-B1 / AC-D2: tenant isolation is enforced by the database', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Db;
  let A: SeededTenant; let B: SeededTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    ctx = await createTestDatabase('iso');
    db = ctx.db;
    const account = await seedStorageAccount(db);
    A = await seedTenant(db, 'alpha', account);
    B = await seedTenant(db, 'beta', account);
    await seedSystemRows(db, A.id, 'alpha');
    await seedSystemRows(db, B.id, 'beta');
  });
  after(async () => { await ctx?.drop(); });

  it('under withTenant(A), every tenant-scoped table shows only A rows', async () => {
    await db.withTenant(A.id, async (tx) => {
      for (const table of TENANT_TABLES) {
        const all = await tx.query<{ n: string }>(`SELECT count(*) n FROM ${table}`);
        const mine = await tx.query<{ n: string }>(
          `SELECT count(*) n FROM ${table} WHERE tenant_id = $1`, [A.id]);
        assert.equal(all.rows[0]!.n, mine.rows[0]!.n,
          `${table}: rows visible under tenant A that do not belong to A`);
        assert.ok(Number(all.rows[0]!.n) > 0, `${table}: nothing seeded — the test would pass vacuously`);
      }
    });
  });

  it('B rows are invisible to SELECT, UPDATE and DELETE under tenant A', async () => {
    await db.withTenant(A.id, async (tx) => {
      const sel = await tx.query(`SELECT id FROM subscribers WHERE id = ANY($1::uuid[])`,
        [B.activeSubscriberIds]);
      assert.equal(sel.rowCount, 0, 'A could SELECT B subscribers by primary key');

      const upd = await tx.query(`UPDATE subscribers SET status='UNSUBSCRIBED' WHERE id = ANY($1::uuid[])`,
        [B.activeSubscriberIds]);
      assert.equal(upd.rowCount, 0, 'A could UPDATE B subscribers');

      const del = await tx.query(`DELETE FROM broadcasts WHERE id = $1`, [B.broadcastId]);
      assert.equal(del.rowCount, 0, 'A could DELETE a B broadcast');

      const files = await tx.query(`SELECT id FROM files WHERE id = $1`, [B.fileId]);
      assert.equal(files.rowCount, 0, "A could read B's file row by id");
    });
    // and B is still intact
    await db.withTenant(B.id, async (tx) => {
      const r = await tx.query<{ n: string }>(
        `SELECT count(*) n FROM subscribers WHERE status='ACTIVE'`);
      assert.equal(r.rows[0]!.n, '2', 'B subscribers were modified from tenant A');
    });
  });

  it('an INSERT that names another tenant is rejected by WITH CHECK, not silently rewritten', async () => {
    await assert.rejects(
      db.withTenant(A.id, (tx) => tx.query(
        `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
         VALUES ($1,'smuggled@x.example','double_opt_in','aaaaaaaaaaaaaaaaaaaaaaaaaa', now())`,
        [B.id])),
      (err: Error & { code?: string }) => {
        assert.equal(err.code, '42501', `expected an RLS violation, got ${err.code}: ${err.message}`);
        return true;
      });
  });

  it('with NO tenant set, the app role sees nothing at all (forgetting fails closed)', async () => {
    const raw = new pg.Client({ connectionString: url('swenlly_app', ctx.database) });
    await raw.connect();
    try {
      for (const table of TENANT_TABLES) {
        const r = await raw.query<{ n: string }>(`SELECT count(*) n FROM ${table}`);
        assert.equal(r.rows[0]!.n, '0', `${table} leaked rows to a connection with no app.tenant_id`);
      }
      const t = await raw.query<{ n: string }>(`SELECT count(*) n FROM tenants`);
      assert.equal(t.rows[0]!.n, '0', 'tenants leaked to a connection with no app.tenant_id');
      await assert.rejects(raw.query(
        `INSERT INTO suppressions (tenant_id, email, reason) VALUES ($1,'x@y.example','manual')`, [A.id]),
        'an INSERT with no tenant context must be refused');
    } finally { await raw.end(); }
  });

  it('AC-D2: the pre-resolution system role cannot read tenant data AT ALL — by GRANT, not policy', async () => {
    for (const table of TENANT_TABLES) {
      await assert.rejects(
        db.withSystem((tx) => tx.query(`SELECT count(*) FROM ${table}`)),
        (err: Error & { code?: string }) => {
          assert.equal(err.code, '42501',
            `swenlly_system reached ${table} (expected permission denied, got ${err.code})`);
          assert.match(err.message, /permission denied/);
          return true;
        });
    }
  });

  it('AC-B1: a broadcast recipient can never be another tenant\'s subscriber', async () => {
    // The composite FK carries tenant_id precisely because PostgreSQL RI checks bypass RLS.
    await assert.rejects(
      db.withTenant(A.id, (tx) => tx.query(
        `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email)
         VALUES ($1,$2,$3,'x@y.example')`, [A.id, A.broadcastId, B.activeSubscriberIds[0]!])),
      (err: Error & { code?: string }) => {
        assert.ok(['23503', '42501'].includes(err.code ?? ''),
          `expected an FK/RLS rejection, got ${err.code}: ${err.message}`);
        return true;
      });

    // Forging the tenant_id in the payload does not help either: the guard trigger runs first and
    // resolves the subscriber under A's RLS (so: 23503), and had it not, WITH CHECK would refuse
    // the row anyway (42501). Either way no row exists.
    await assert.rejects(
      db.withTenant(A.id, (tx) => tx.query(
        `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email)
         VALUES ($1,$2,$3,'x@y.example')`, [B.id, B.broadcastId, B.activeSubscriberIds[0]!])),
      (err: Error & { code?: string }) => {
        assert.ok(['23503', '42501'].includes(err.code ?? ''), `unexpected ${err.code}: ${err.message}`);
        return true;
      });

    const leaked = await db.withTenant(B.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*) n FROM broadcast_recipients WHERE subscriber_id = ANY($1::uuid[])
        AND broadcast_id = $2`, [B.activeSubscriberIds, A.broadcastId])).rows[0]!.n);
    assert.equal(leaked, '0', "a recipient row for B's subscriber was created on A's broadcast");
  });

  it('AC-B1: A\'s materialised recipient list contains exactly A\'s addresses', async () => {
    const rows = await db.withTenant(A.id, async (tx) =>
      (await tx.query<{ email: string }>(
        `SELECT email FROM broadcast_recipients WHERE broadcast_id=$1 ORDER BY email`,
        [A.broadcastId])).rows.map((r) => r.email));
    assert.deepEqual(rows, [...A.emails.active].sort());
    for (const e of B.emails.active) assert.ok(!rows.includes(e), `B address ${e} appeared in A's send list`);
  });

  it('the dashboard views are tenant-scoped too (security_invoker, not owner rights)', async () => {
    await db.withTenant(A.id, async (tx) => {
      const counts = await tx.query<{ tenant_id: string }>(`SELECT tenant_id FROM v_subscriber_counts`);
      assert.ok(counts.rowCount! > 0);
      assert.ok(counts.rows.every((r) => r.tenant_id === A.id), 'v_subscriber_counts leaked another tenant');
      const recips = await tx.query<{ tenant_id: string }>(`SELECT tenant_id FROM v_file_recipients`);
      assert.ok(recips.rows.every((r) => r.tenant_id === A.id), 'v_file_recipients leaked another tenant');
      const stats = await tx.query<{ tenant_id: string }>(`SELECT tenant_id FROM v_broadcast_stats`);
      assert.ok(stats.rows.every((r) => r.tenant_id === A.id), 'v_broadcast_stats leaked another tenant');
      const proof = await tx.query<{ tenant_id: string }>(`SELECT tenant_id FROM v_consent_proof`);
      assert.ok(proof.rows.every((r) => r.tenant_id === A.id), 'v_consent_proof leaked another tenant');
    });
  });

  it('the dual-scope tables are tenant-scoped for the app role and open only to the system role', async () => {
    await db.withTenant(A.id, async (tx) => {
      for (const table of ['inbound_messages', 'inbound_quarantine', 'anomalies', 'jobs', 'audit_log']) {
        const r = await tx.query<{ n: string }>(
          `SELECT count(*) n FROM ${table} WHERE tenant_id IS DISTINCT FROM $1`, [A.id]);
        assert.equal(r.rows[0]!.n, '0', `${table} showed non-A rows under tenant A`);
        const mine = await tx.query<{ n: string }>(`SELECT count(*) n FROM ${table}`);
        assert.ok(Number(mine.rows[0]!.n) > 0, `${table}: nothing seeded for A`);
      }
    });
    await db.withSystem(async (tx) => {
      const r = await tx.query<{ n: string }>(`SELECT count(DISTINCT tenant_id) n FROM inbound_messages`);
      assert.equal(r.rows[0]!.n, '2', 'the system role must see the whole ingest table');
    });
  });
});
