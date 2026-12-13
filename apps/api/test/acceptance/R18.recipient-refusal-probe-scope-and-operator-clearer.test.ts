/**
 * R18-1 / R18-2 / R18-3 (fix round 6): the controls the RT8 regressions do not drive directly.
 *   - a per-recipient 403 is recorded on the request, counted in the owner's digest as a count, and
 *     never degrades the account; an ACCOUNT-level reason (`insufficientFilePermissions`) still does;
 *   - a per-recipient 403 against the CENTRAL account raises no operator alert at all;
 *   - a quota probe refused for SCOPE leaves the row degraded, raises `integration.quota_probe_unavailable`
 *     once per window, and the audited operator clearer is the way out (refuses without --reason).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clusterIsUp, PGHOST, PGPORT } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { markAccountDegraded } from '../../src/db/repositories/storageAccounts.ts';
import { readDigestInput } from '../../src/domain/digest/read.ts';
import { composeDigest } from '../../src/domain/digest/compose.ts';
import { ACCOUNT_LEVEL_SHARING_REASONS } from '../../src/domain/sharing/engine.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const OWNER = 'r18-owner';
const REFUSED = 'refused@strict-org.example';
const READER = 'reader@example.com';
const GB = 1024 * 1024 * 1024;

describe('R18: per-recipient refusal, probe scope refusal, operator clearer', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let plain: Awaited<ReturnType<typeof createTenant>>;
  let owner: Session; let runs = 0;

  async function connect(): Promise<void> {
    await clock.advance(1_000);
    t.server.nextAccount(OWNER, { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const res = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    await api(t, owner, 'GET', `/api/integrations/drive/callback${new URL(res.headers.get('location')!).search}`);
  }
  const live = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string; status: string; last_error_code: string | null }>(
    `SELECT id, status::text AS status, last_error_code FROM storage_accounts
      WHERE tenant_id=$1 AND kind='customer_drive' AND status <> 'retired' ORDER BY connected_at DESC LIMIT 1`, [shop.id]))).rows[0]!;
  const alerts = async (klass: string) => (await t.db.withSystem((tx) => tx.query<{ detail: Record<string, unknown> }>(
    `SELECT payload->'detail' AS detail FROM jobs WHERE kind='send_operator_alert' AND payload->>'class'=$1`, [klass]))).rows;
  const check = async () => {
    runs += 1;
    await t.app.queue.enqueueStandalone({ kind: 'customer_credential_check', tenantId: null, payload: {}, idempotencyKey: `r18-check-${runs}` });
    await t.app.worker.drain();
  };
  const cli = (args: string[]) => spawnSync('npx', ['tsx', 'scripts/tenant-settings.ts', ...args, '--database', t.database], {
    cwd: repoRoot, env: { ...process.env, PGHOST, PGPORT }, encoding: 'utf8', timeout: 60_000,
  });

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'r18', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'r18shop');
    plain = await createTenant(t.db, 'r18plain');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, REFUSED); await makeSubscriber(t.db, shop.id, READER);
    await makeSubscriber(t.db, plain.id, REFUSED);
    await connect();
  });
  after(async () => { await t?.drop(); });

  it('the account-level allowlist is exactly the one recipient-independent Drive reason, and has no generic `forbidden`', () => {
    // AMENDED 2026-11-28 (R19-2): `domainPolicy` and `cannotShareTeamDriveWithNonGoogleAccounts` depend on
    // the recipient and moved to the per-recipient class; the R18 list of four is logically impossible now.
    // AMENDED again 2026-11-28 (R19-2a): `teamDrivesSharingRestrictionNotAllowed` moved too (a domain-restricted
    // shared drive refuses only outside recipients), leaving one reason.
    assert.deepEqual([...ACCOUNT_LEVEL_SHARING_REASONS].sort(), ['insufficientFilePermissions']);
  });

  it('a per-recipient 403 is recorded on the request and counted in the digest; the account stays active', async () => {
    t.server.setScenario({ forbiddenRecipients: [REFUSED] });
    const f = await uploadTestFile(t, shop, { name: 'a.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, { to: shop.address(`+file-${f.requestToken}`), from: REFUSED, body: '', messageId: '<r18-a>' });
    await t.app.worker.drain();
    const g = await uploadTestFile(t, shop, { name: 'b.pdf', sizeBytes: 20_000_001, fill: 3 });
    await deliverInbound(t, { to: shop.address(`+file-${g.requestToken}`), from: READER, body: '', messageId: '<r18-b>' });
    await t.app.worker.drain();
    t.server.resetScenario();

    assert.deepEqual({ s: (await live()).status, c: (await live()).last_error_code }, { s: 'active', c: null });
    const flagged = (await t.db.withTenant(shop.id, (tx) => tx.query<{ requester_email: string; recipient_refused: boolean }>(
      `SELECT requester_email::text AS requester_email, recipient_refused_at IS NOT NULL AS recipient_refused FROM file_requests WHERE tenant_id=$1 ORDER BY requester_email`, [shop.id]))).rows;
    assert.deepEqual(flagged.map((r) => [r.requester_email, r.recipient_refused]), [[READER, false], [REFUSED, true]]);

    const input = await t.db.withTenant(shop.id, (tx) => readDigestInput(
      tx, { start: new Date(clock.now().getTime() - 86_400_000), end: new Date(clock.now().getTime() + 3_600_000) }, 'app.example/home'));
    assert.equal(input.driveRecipientsRefused, 1);
    const text = composeDigest(input).lines.join('\n');
    assert.match(text, /נמען אחד לא יכול היה לקבל שיתוף מהדרייב שלכם/);
    assert.ok(!text.includes(REFUSED), 'the digest carries a count, never the address');
  });

  it('an ACCOUNT-level reason (insufficientFilePermissions) still degrades with sharing_forbidden', async () => {
    // AMENDED 2026-11-28 (R19-2): this used `domainPolicy`, now per-recipient; the account-level reason that
    // remains is `insufficientFilePermissions` (R19-2a).
    t.server.setScenario({ shareForbiddenReason: 'insufficientFilePermissions' });
    const f = await uploadTestFile(t, shop, { name: 'c.pdf', sizeBytes: 20_000_002, fill: 5 });
    await deliverInbound(t, { to: shop.address(`+file-${f.requestToken}`), from: READER, body: '', messageId: '<r18-c>' });
    await t.app.worker.drain();
    t.server.resetScenario();
    const a = await live();
    assert.deepEqual({ s: a.status, c: a.last_error_code }, { s: 'degraded', c: 'sharing_forbidden' });
  });

  it('a per-recipient 403 on the CENTRAL account (tenant without a Drive) raises no central alert', async () => {
    const before = (await alerts('integration.central_drive_unavailable')).length;
    t.server.setScenario({ forbiddenRecipients: [REFUSED] });
    const f = await uploadTestFile(t, plain, { name: 'd.pdf', sizeBytes: 20_000_003, fill: 9 });
    await deliverInbound(t, { to: plain.address(`+file-${f.requestToken}`), from: REFUSED, body: '', messageId: '<r18-d>' });
    await t.app.worker.drain();
    t.server.resetScenario();
    assert.equal((await alerts('integration.central_drive_unavailable')).length, before, 'no NEW central alert');
    const r = (await t.db.withTenant(plain.id, (tx) => tx.query<{ recipient_refused: boolean }>(
      `SELECT recipient_refused_at IS NOT NULL AS recipient_refused FROM file_requests WHERE tenant_id=$1`, [plain.id]))).rows;
    assert.deepEqual(r.map((x) => x.recipient_refused), [true]);
  });

  describe('the quota probe refused for scope', () => {
    it('the reconnect leaves the row degraded and pages once per window', async () => {
      // A fresh full-Drive row: reset the account first (the previous test degraded it as sharing_forbidden).
      const cur = await live();
      await t.db.withTenant(shop.id, (tx) => tx.query(`SELECT set_config('swenlly.quota_clear','operator',true)`));
      await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE storage_accounts SET status='active', last_error_code=NULL WHERE id=$1`, [cur.id]));
      assert.ok(await t.db.withTenant(shop.id, (tx) => markAccountDegraded(tx, shop.id, cur.id, 'storage_quota_exceeded', clock.now())));
      t.server.setStorageQuota(OWNER, { usageBytes: 15 * GB, limitBytes: 15 * GB });
      t.server.setScenario({ aboutScopeRefused: true });
      await connect(); await connect(); // two reconnects in one window
      const a = await live();
      assert.deepEqual({ s: a.status, c: a.last_error_code }, { s: 'degraded', c: 'storage_quota_exceeded' });
      assert.equal((await alerts('integration.quota_probe_unavailable')).length, 1, 'once per window, not per reconnect');
    });

    it('the daily check also leaves it degraded and pages once per account per window', async () => {
      const before = (await alerts('integration.quota_probe_unavailable')).length;
      await clock.advance((t.config.alerts.windowSeconds + 60) * 1000); // a NEW window: only the check can raise now
      await check();
      const a = await live();
      assert.deepEqual({ s: a.status, c: a.last_error_code }, { s: 'degraded', c: 'storage_quota_exceeded' });
      const first = await alerts('integration.quota_probe_unavailable');
      assert.equal(first.length, before + 1, 'the daily check raised the scope-refusal alert');
      await check();
      const second = await alerts('integration.quota_probe_unavailable');
      assert.equal(second.length, before + 1, 'a second check in the same window does not page again');
      assert.ok(second.every((x) => !JSON.stringify(x.detail).includes('@')), 'no address in the alert');
    });

    it('the operator clearer refuses without --reason, then clears with an audit row', async () => {
      const bad = cli(['--operator', 'dina (ticket #1)', '--clear-drive-degradation', 'r18shop']);
      assert.notEqual(bad.status, 0);
      assert.match(bad.stderr, /requires --reason/);
      assert.equal((await live()).status, 'degraded', 'a refused call changed nothing');

      const ok = cli(['--operator', 'dina (ticket #1)', '--clear-drive-degradation', 'r18shop', '--reason', 'owner freed space; about.get refused for scope']);
      assert.equal(ok.status, 0, `stderr:\n${ok.stderr}\nstdout:\n${ok.stdout}`);
      const a = await live();
      assert.deepEqual({ s: a.status, c: a.last_error_code }, { s: 'active', c: null });
      const rows = (await t.db.withTenant(shop.id, (tx) => tx.query<{ detail: Record<string, string> }>(
        `SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='integration.degradation_cleared_by_operator'`, [shop.id]))).rows;
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.detail['operator'], 'dina (ticket #1)');
      assert.equal(rows[0]!.detail['reason'], 'owner freed space; about.get refused for scope');
      assert.equal(rows[0]!.detail['previousCode'], 'storage_quota_exceeded');

      const again = cli(['--operator', 'dina (ticket #1)', '--clear-drive-degradation', 'r18shop', '--reason', 'x']);
      assert.notEqual(again.status, 0, 'nothing degraded left to clear');
    });
  });

  it('R18-3 / H13: `alerted` follows the raise RESULT -- when the central alert cannot be enqueued, the worker\'s generic alert still fires', async () => {
    const queue = t.app.queue as unknown as { enqueue: (tx: unknown, spec: { kind: string }) => Promise<unknown> };
    const realEnqueue = queue.enqueue.bind(queue);
    queue.enqueue = async (tx, spec) => {
      if (spec.kind === 'send_operator_alert') throw new Error('queue unavailable (injected)');
      return realEnqueue(tx, spec);
    };
    const genericBefore = (await alerts('provider.permanent_error')).length;
    t.server.setScenario({ storageQuotaExceeded: ['central-platform-account'] });
    try {
      const f = await uploadTestFile(t, plain, { name: 'e.pdf', sizeBytes: 20_000_004, fill: 11 });
      await deliverInbound(t, { to: plain.address(`+file-${f.requestToken}`), from: REFUSED, body: '', messageId: '<r18-e>' });
      await t.app.worker.drain();
    } finally { queue.enqueue = realEnqueue; t.server.resetScenario(); }
    assert.equal((await alerts('provider.permanent_error')).length, genericBefore + 1,
      '`alerted: true` was claimed although the central alert was never raised, so the worker\'s generic alert was suppressed and nobody was told');
  });

  it('R18-3: two DIFFERENT central failures in one window both page (the dedupe key carries the error code)', async () => {
    await clock.advance((t.config.alerts.windowSeconds + 60) * 1000); // a fresh window
    const realFetch = globalThis.fetch;
    const codes = async () => (await alerts('integration.central_drive_unavailable')).map((a) => a.detail['errorCode']);
    const before = (await codes()).length;
    // (1) the central credential is rejected (401): errorCode 'auth'
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(typeof input === 'string' ? input : (input as Request).url ?? input);
      if (/\/files\/[^/]+\/permissions/.test(url) && (init?.method ?? 'GET') === 'POST') {
        return new Response(JSON.stringify({ error: { code: 401, message: 'Invalid Credentials' } }), { status: 401, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input as Parameters<typeof fetch>[0], init);
    }) as typeof fetch;
    try {
      const f = await uploadTestFile(t, plain, { name: 'f.pdf', sizeBytes: 20_000_005, fill: 13 });
      await deliverInbound(t, { to: plain.address(`+file-${f.requestToken}`), from: REFUSED, body: '', messageId: '<r18-f>' });
      await t.app.worker.drain();
    } finally { globalThis.fetch = realFetch; }
    // (2) the central Drive fills up, same window: errorCode 'storage_quota_exceeded'
    t.server.setScenario({ storageQuotaExceeded: ['central-platform-account'] });
    try {
      const g = await uploadTestFile(t, plain, { name: 'g.pdf', sizeBytes: 20_000_006, fill: 15 });
      await deliverInbound(t, { to: plain.address(`+file-${g.requestToken}`), from: REFUSED, body: '', messageId: '<r18-g>' });
      await t.app.worker.drain();
    } finally { t.server.resetScenario(); }
    const got = (await codes()).slice(before);
    assert.ok(got.includes('auth') && got.includes('storage_quota_exceeded'),
      `central alerts this window carry ${JSON.stringify(got)}: the second failure kind was deduped away`);
  });
});
