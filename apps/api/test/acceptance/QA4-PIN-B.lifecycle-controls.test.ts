/**
 * QA4-PIN-B — pins four Drive-lifecycle controls that no committed test observes failing. GREEN on
 * the current tree; each turns RED under the named mutation (docs/review/36-qa-drive-2.md §3):
 *   M11  /connect per-tenant rate gate removed            -> "the 11th connect in an hour is 429"
 *   M15  revoke token moved back into the URL query       -> "the revoke call carries no token in its URL"
 *   M10  revoke-job tenant interlock removed              -> "a revoke job for another tenant's account does nothing"
 *   M20  vault-missing no longer marks the row revoked    -> "a vanished vault entry marks the account revoked + audits"
 *   M7b  catching a bare 23505 instead of the constraint  -> "an unrelated unique violation is not 'already connected'"
 * Run from apps/api/test/acceptance/ (relative imports).
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import { deleteSecret } from '../../src/db/repositories/secrets.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

describe('QA4-PIN-B: lifecycle controls that must be able to fail', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let a: Awaited<ReturnType<typeof createTenant>>; let b: Awaited<ReturnType<typeof createTenant>>;
  let ao: Session; let bo: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-09-16T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'qa4pinb', clock });
    await seedStorageAccounts(t.db);
    a = await createTenant(t.db, 'qa4pinba'); b = await createTenant(t.db, 'qa4pinbb');
    ao = await signIn(t, a); bo = await signIn(t, b);
    await makeSubscriber(t.db, a.id, 'reader@example.com');
  });
  after(async () => { await t?.drop(); });

  async function connect(s: Session, key: string): Promise<{ status: number; location: string | null }> {
    const start = await api<{ authorizeUrl: string }>(t, s, 'POST', '/api/integrations/drive/connect');
    t.server.nextAccount(key, { email: `${key}@gmail.example`, hd: null });
    const r = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    const q = new URL(r.headers.get('location')!).search;
    const cb = await t.app.http.inject({
      method: 'GET', url: `/api/integrations/drive/callback${q}`,
      headers: { cookie: s.cookie, 'x-swenlly-csrf': s.csrfToken },
    });
    return { status: cb.statusCode, location: (cb.headers['location'] as string | undefined) ?? null };
  }
  const accountOf = async (tid: string) => (await t.db.withTenant(tid, (tx) => tx.query<{ id: string; status: string }>(
    `SELECT id, status::text AS status FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'
      ORDER BY connected_at DESC, id`, [tid]))).rows;
  const hasVault = async (id: string) => (await t.db.withSecrets((tx) => tx.query(
    `SELECT 1 FROM storage_account_secrets WHERE storage_account_id=$1`, [id]))).rows.length === 1;

  it('an unrelated unique violation at the connect INSERT is not reported as "already connected"', async () => {
    assert.equal((await connect(ao, 'pin-b-1')).location, '/settings?drive=connected');
    assert.equal((await connect(ao, 'pin-b-2')).location, '/settings?drive=connected'); // swap: row 1 retired, row 2 active
    const rows = await accountOf(a.id);
    const retired = rows.find((r) => r.status === 'retired')!;
    // Make the RETIRED row look newest, so `previous` is a retired row, the live row is not retired,
    // and the next INSERT collides with storage_accounts_one_live_customer_drive (NOT the Google-account index).
    // R18-4: fixture back-dating as a superuser -- `swenlly_app` no longer holds UPDATE(connected_at).
    const su = await connectSuperuser(t.database);
    try { await su.query(`UPDATE storage_accounts SET connected_at = connected_at + interval '1 day' WHERE tenant_id=$1 AND id = $2`, [a.id, retired.id]); } finally { await su.end(); }
    const third = await connect(ao, 'pin-b-3');
    assert.notEqual(third.location, '/settings?drive=already_connected',
      'a collision with the one-live-connection-per-tenant index was reported as another tenant owning the Google account');
    await t.db.withTenant(a.id, (tx) => tx.query(`UPDATE storage_accounts SET status='retired' WHERE tenant_id=$1 AND status<>'retired'`, [a.id]));
  });

  it('a revoke job whose tenant does not match the account does nothing and does not complete', async () => {
    const acct = (await connect(bo, 'pin-b-4'), (await accountOf(b.id)).find((r) => r.status === 'active')!);
    await t.app.worker.drain(); // let the earlier swap's own revoke jobs finish first
    assert.equal(await hasVault(acct.id), true, 'setup check: tenant B\'s secret exists');
    await t.db.withTenant(a.id, (tx) => t.app.queue.enqueue(tx, {
      kind: 'revoke_storage_credential', tenantId: a.id, payload: { storageAccountId: acct.id },
      idempotencyKey: 'qa4-pin-b-mismatch',
    }));
    await t.app.worker.drain();
    assert.equal(await hasVault(acct.id), true, 'tenant A\'s job destroyed tenant B\'s vault secret — the L4 interlock did not hold');
    const job = (await t.db.withSystem((tx) => tx.query<{ state: string }>(
      `SELECT state::text AS state FROM jobs WHERE idempotency_key='qa4-pin-b-mismatch'`))).rows[0]!;
    assert.notEqual(job.state, 'done', 'a mismatched job must not complete');
  });

  it('the revoke call carries the token in the body, never in the URL', async () => {
    const before = t.server.requests.length;
    const r = await api(t, bo, 'POST', '/api/integrations/drive/disconnect');
    assert.equal(r.status, 200);
    await t.app.worker.drain();
    const revokes = t.server.requests.slice(before).filter((q) => q.url.startsWith('/revoke'));
    assert.ok(revokes.length > 0, 'setup check: the revoke job reached the fake');
    for (const q of revokes) assert.doesNotMatch(q.url, /token=/, 'the refresh token travelled in the URL (L3)');
  });

  it('a vanished vault entry marks the account revoked and writes the audit row', async () => {
    const start = await connect(ao, 'pin-b-5');
    assert.equal(start.location, '/settings?drive=connected');
    const acct = (await accountOf(a.id)).find((r) => r.status === 'active')!;
    await t.db.withSecrets((tx) => deleteSecret(tx, acct.id));
    const file = await uploadTestFile(t, a, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, {
      to: a.address(`+file-${file.requestToken}`), from: 'reader@example.com', body: '', messageId: '<qa4-pin-b>',
    });
    for (let i = 0; i < 4; i++) { await t.app.worker.drain(); await clock.advance(70_000); }
    const row = (await accountOf(a.id)).find((r) => r.id === acct.id)!;
    assert.equal(row.status, 'revoked', 'RT5-02: the account stays `active` with no credential behind it');
    const audit = await t.db.withTenant(a.id, (tx) => tx.query(
      `SELECT 1 FROM audit_log WHERE tenant_id=$1 AND action='integration.revoked_by_provider'
         AND detail->>'reason'='vault_entry_missing'`, [a.id]));
    assert.equal(audit.rows.length, 1, 'no audit row for the vanished vault entry');
  });

  it('the 11th connect attempt inside an hour is refused with 429', async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await api(t, bo, 'POST', '/api/integrations/drive/connect')).status;
    assert.equal(last, 429, 'no per-tenant connect gate (L5)');
  });
});
