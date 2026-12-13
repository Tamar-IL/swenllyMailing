/**
 * AC-S5 — "Unconfirmed PENDING rows are purged after the configured TTL (forged/never-confirmed
 * sign-ups do not accumulate)."
 *
 * This is the criterion that makes a forged sign-up HARMLESS rather than merely blocked: an
 * attacker who spoofs a hundred addresses into PENDING leaves nothing behind after the TTL, and
 * none of those addresses ever received a message beyond the single confirmation request.
 *
 * The purge is exercised through the real job handler, which sweeps every tenant inside
 * `withTenant()` — so RLS bounds each call to one tenant and the test can prove that tenant B's
 * rows are untouched by tenant A's sweep.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';

describe('AC-S5: unconfirmed sign-ups expire', () => {
  let t: TestApp; let shop: TestTenant; let yeshiva: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acs5', env: { PENDING_SUBSCRIBER_TTL_DAYS: '7' } });
    shop = await createTenant(t.db, 'shop');
    yeshiva = await createTenant(t.db, 'yeshiva');
  });
  after(async () => { await t?.drop(); });

  it('a subscribe request writes the purge deadline the config asks for', async () => {
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'forged@example.com', body: 'הצטרפות', messageId: '<f1>' });
    const days = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ days: number }>(
      // Rounded, not truncated: `created_at` is the database's now() and the deadline is
      // computed from the injected clock a few milliseconds earlier, so the raw interval is
      // 6 days 23:59:59.x and EXTRACT(DAY) would read 6.
      `SELECT ROUND(EXTRACT(EPOCH FROM (pending_expires_at - created_at)) / 86400)::int AS days
         FROM subscribers WHERE email = 'forged@example.com'::citext`)).rows[0]?.days);
    assert.equal(days, 7);
  });

  it('the schema makes a PENDING row without a deadline unrepresentable', async () => {
    await assert.rejects(
      t.db.withTenant(shop.id, (tx) => tx.query(
        `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token)
         VALUES ($1,'nodeadline@example.com','double_opt_in', repeat('a', 26))`, [shop.id])),
      'a row cannot escape the TTL by omission');
  });

  it('the purge job removes the expired PENDING row and leaves the ACTIVE one', async () => {
    // One never-confirmed sign-up, aged past its TTL…
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'stale@example.com', body: 'הצטרפות', messageId: '<f2>' });
    // …and one that confirmed.
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'live@example.com', body: 'הצטרפות', messageId: '<f3>' });
    const token = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ confirm_token: string }>(
      `SELECT confirm_token FROM subscribers WHERE email='live@example.com'::citext`)).rows[0]!.confirm_token);
    await deliverInbound(t, { to: shop.address(`+confirm-${token}`), from: 'live@example.com', body: 'כן', messageId: '<f4>' });

    await t.db.withTenant(shop.id, (tx) => tx.query(
      `UPDATE subscribers SET pending_expires_at = now() - interval '1 day' WHERE status = 'PENDING'`));

    await t.app.queue.enqueueStandalone({ kind: 'purge_pending_subscribers' });
    await t.app.worker.drain();

    const rows = await subscribers(t.db, shop.id);
    assert.deepEqual(rows.map((r) => [r.email, r.status]), [['live@example.com', 'ACTIVE']],
      'every expired PENDING row goes; the confirmed one stays');
  });

  it('an expired PENDING row takes its pending consent record with it', async () => {
    const orphans = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM consent_records c
        WHERE NOT EXISTS (SELECT 1 FROM subscribers s
                           WHERE s.tenant_id = c.tenant_id AND s.id = c.subscriber_id)`)).rows[0]!.n);
    assert.equal(Number(orphans), 0, 'the FK cascade must not leave orphan proof rows');
  });

  it('F4: the sweep never strips consent evidence out from under an ACTIVE subscriber', async () => {
    // Even with the long clock forced to have expired, an active subscriber's proof survives —
    // otherwise a retention job would silently disarm the AC-S4 guard.
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `UPDATE consent_records SET retain_until = now() - interval '1 day'`));

    await t.app.queue.enqueueStandalone({ kind: 'purge_pending_subscribers' });
    await t.app.worker.drain();

    const remaining = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM consent_records WHERE state = 'confirmed'`)).rows[0]!.n);
    assert.equal(Number(remaining), 1, 'the live subscriber keeps their proof');
  });

  it('the sweep is per-tenant: B is untouched by A expiring', async () => {
    await deliverInbound(t, { to: yeshiva.address('+subscribe'), from: 'other@example.com', body: 'הצטרפות', messageId: '<f5>' });
    // A's rows are already expired above; B's are fresh.
    await t.app.queue.enqueueStandalone({ kind: 'purge_pending_subscribers' });
    await t.app.worker.drain();

    assert.deepEqual((await subscribers(t.db, yeshiva.id)).map((r) => [r.email, r.status]),
      [['other@example.com', 'PENDING']]);
  });
});
