/**
 * apps/api/test/integration/retention.test.ts — AC-S5 and the A4 retention split.
 *
 * The point of these cases is the ASYMMETRY: raw inbound and unconfirmed sign-ups go on a short
 * clock, consent evidence does not, and a retention job can never strip the proof out from under
 * an active subscriber.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, createTestDatabase, token } from '../helpers/db.ts';
import { seedStorageAccount, seedSystemRows, seedTenant, type SeededTenant } from '../helpers/seed.ts';
import type { Db } from '../../src/db/pool.ts';

describe('retention (AC-S5, A4)', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Db; let A: SeededTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    ctx = await createTestDatabase('ret');
    db = ctx.db;
    A = await seedTenant(db, 'epsilon', await seedStorageAccount(db));
    await seedSystemRows(db, A.id, 'epsilon');
  });
  after(async () => { await ctx?.drop(); });

  it('AC-S5: an expired PENDING row is purged, an ACTIVE one is not', async () => {
    await db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
       VALUES ($1,'stale@x.example','double_opt_in',$2, now() - interval '1 day')`,
      [A.id, token('stale')]));

    const purged = await db.withTenant(A.id, async (tx) => (await tx.query<{ n: number }>(
      `SELECT purge_expired_pending_subscribers() AS n`)).rows[0]!.n);
    assert.equal(purged, 1, 'exactly the expired pending row should go');

    const left = await db.withTenant(A.id, async (tx) => (await tx.query<{ email: string }>(
      `SELECT email FROM subscribers ORDER BY email`)).rows.map((r) => r.email));
    assert.ok(!left.includes('stale@x.example'));
    assert.deepEqual(left.filter((e) => e.startsWith('a')), A.emails.active,
      'active subscribers must be untouched');
    assert.ok(left.includes(A.emails.pending), 'a pending row inside its TTL must survive');
  });

  it('A4: raw inbound bodies are purged but the idempotency skeleton survives', async () => {
    await db.withSystem((tx) => tx.query(
      `UPDATE inbound_messages SET text_body='הצטרפות', purge_after = now() - interval '1 day'`));
    const n = await db.withSystem(async (tx) => (await tx.query<{ n: number }>(
      `SELECT purge_expired_raw_inbound() AS n`)).rows[0]!.n);
    assert.ok(n >= 1);
    const row = await db.withSystem(async (tx) => (await tx.query<{
      text_body: string | null; provider_message_id: string; purged_at: Date | null }>(
      `SELECT text_body, provider_message_id, purged_at FROM inbound_messages LIMIT 1`)).rows[0]!);
    assert.equal(row.text_body, null, 'the raw body must be gone');
    assert.ok(row.provider_message_id, 'the dedupe key must remain, or a late retry could replay');
    assert.ok(row.purged_at, 'the purge must be recorded');
  });

  it('A4/AC-S3: consent evidence is NOT purged while the subscriber is active', async () => {
    await db.withTenant(A.id, (tx) => tx.query(
      `UPDATE consent_records SET retain_until = now() - interval '1 day'`));
    const n = await db.withTenant(A.id, async (tx) => (await tx.query<{ n: number }>(
      `SELECT purge_expired_consent_records() AS n`)).rows[0]!.n);
    assert.equal(n, 0, 'an ACTIVE subscriber keeps their proof of consent whatever the clock says');

    await db.withTenant(A.id, (tx) => tx.query(
      `UPDATE subscribers SET status='UNSUBSCRIBED' WHERE id=$1`, [A.activeSubscriberIds[0]!]));
    const m = await db.withTenant(A.id, async (tx) => (await tx.query<{ n: number }>(
      `SELECT purge_expired_consent_records() AS n`)).rows[0]!.n);
    assert.equal(m, 1, 'once the subscription is over and the retention clock has run, the record goes');
  });
});
