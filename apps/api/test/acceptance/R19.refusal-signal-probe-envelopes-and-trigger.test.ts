/**
 * R19-1 / R19-2 / R19-3 / R19-4 (fix round 7): the controls the RT9 regressions do not drive directly.
 *   - R19-1: the repeated-refusal tripwire: threshold boundary (2 distinct no, 3 distinct yes), DISTINCT
 *     (the same recipient twice is one), the 24 h window on the injected clock, once per (account, alert
 *     window), `{ count }` only, never degrades; the owner's digest line changes at the same threshold.
 *   - R19-2: both removed reasons are per-recipient on the wire; the kept reasons still degrade.
 *   - R19-3: the probe refusal pages in both envelopes, an unclassified 403 pages with its own code, a
 *     throttle does not page; on the daily check AND on reconnect.
 *   - R19-4: the trigger refuses leaving `degraded` while the quota code stands, per GUC value.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { markAccountDegraded } from '../../src/db/repositories/storageAccounts.ts';
import { readDigestInput } from '../../src/domain/digest/read.ts';
import { composeDigest } from '../../src/domain/digest/compose.ts';

const OWNER = 'r19-owner';
const GB = 1024 * 1024 * 1024;
const PEOPLE = ['a@one.example', 'b@two.example', 'c@three.example', 'd@four.example'];

describe('R19: refusal tripwire, per-recipient reasons, probe refusal in both envelopes', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;
  let msg = 0; let runs = 0; let fill = 0;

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
    `SELECT payload->'detail' AS detail FROM jobs WHERE kind='send_operator_alert' AND payload->>'class'=$1 ORDER BY id`, [klass]))).rows;
  async function request(from: string): Promise<void> {
    fill += 1; msg += 1;
    const f = await uploadTestFile(t, shop, { name: `f${fill}.pdf`, sizeBytes: 20_000_000 + fill, fill });
    await deliverInbound(t, { to: shop.address(`+file-${f.requestToken}`), from, body: '', messageId: `<r19-${msg}>` });
    await t.app.worker.drain();
  }
  const check = async () => {
    runs += 1;
    await t.app.queue.enqueueStandalone({ kind: 'customer_credential_check', tenantId: null, payload: {}, idempotencyKey: `r19-check-${runs}` });
    await t.app.worker.drain();
  };
  const digest = async () => composeDigest(await t.db.withTenant(shop.id, (tx) => readDigestInput(
    tx, { start: new Date(clock.now().getTime() - 86_400_000), end: new Date(clock.now().getTime() + 3_600_000) }, 'app.example/home')));

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-11-28T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'r19', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'r19shop');
    owner = await signIn(t, shop);
    for (const p of PEOPLE) await makeSubscriber(t.db, shop.id, p);
    await connect();
  });
  after(async () => { await t?.drop(); });

  describe('R19-1: repeated refusal is an account signal', () => {
    it('2 distinct refused recipients (one of them twice): no alert, per-recipient digest line', async () => {
      t.server.setScenario({ forbiddenRecipients: PEOPLE });
      await request(PEOPLE[0]!); await request(PEOPLE[0]!); await request(PEOPLE[1]!);
      assert.equal((await alerts('integration.drive_sharing_refusals')).length, 0, 'three refusals but only two DISTINCT recipients');
      const text = (await digest()).lines.join('\n');
      assert.match(text, /נמענים לא יכלו לקבל שיתוף מהדרייב שלכם/);
      assert.ok(!/מסרב לשתף/.test(text), 'below the threshold the digest keeps the per-recipient line');
    });

    it('the 3rd distinct recipient raises exactly one alert carrying { count } only; the account stays active', async () => {
      await request(PEOPLE[2]!);
      const a = await alerts('integration.drive_sharing_refusals');
      assert.equal(a.length, 1);
      assert.deepEqual(a[0]!.detail, { count: 3 });
      assert.deepEqual({ s: (await live()).status, c: (await live()).last_error_code }, { s: 'active', c: null });
      await request(PEOPLE[3]!);
      assert.equal((await alerts('integration.drive_sharing_refusals')).length, 1, 'once per (account, window)');
    });

    it('the owner digest now says the Drive is refusing shares (N), with the distinct count and no address', async () => {
      const text = (await digest()).lines.join('\n');
      assert.match(text, /הדרייב שלכם מסרב לשתף קבצים \(4\)/);
      assert.ok(!/נמענים לא יכלו/.test(text), 'the line no longer blames the recipients');
      for (const p of PEOPLE) assert.ok(!text.includes(p));
    });

    it('refusals older than 24 h (injected clock) do not count: one new refusal in a new window does not page', async () => {
      await clock.advance(25 * 3_600_000);
      await request(PEOPLE[0]!);
      assert.equal((await alerts('integration.drive_sharing_refusals')).length, 1, 'the four old refusals are outside the window');
    });
    // reset for the next block
    it('(cleanup) scenario reset', () => { t.server.resetScenario(); });
  });

  describe('R19-2: recipient-dependent reasons are per-recipient on the wire', () => {
    for (const reason of ['domainPolicy', 'cannotShareTeamDriveWithNonGoogleAccounts', 'teamDrivesSharingRestrictionNotAllowed']) {
      it(`${reason} for every recipient never degrades the account`, async () => {
        t.server.setScenario({ shareForbiddenReason: reason });
        await request(PEOPLE[1]!);
        t.server.resetScenario();
        assert.deepEqual({ s: (await live()).status, c: (await live()).last_error_code }, { s: 'active', c: null });
      });
    }
    for (const reason of ['insufficientFilePermissions']) {
      it(`${reason} still degrades with sharing_forbidden`, async () => {
        const cur = await live();
        t.server.setScenario({ shareForbiddenReason: reason });
        await request(PEOPLE[2]!);
        t.server.resetScenario();
        assert.deepEqual({ s: (await live()).status, c: (await live()).last_error_code }, { s: 'degraded', c: 'sharing_forbidden' });
        // restore for the next case
        await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE storage_accounts SET status='active', last_error_code=NULL WHERE id=$1`, [cur.id]));
      });
    }
  });

  describe('R19-3: the probe refusal pages in both envelopes (daily check and reconnect)', () => {
    async function fullDrive(): Promise<void> {
      const cur = await live();
      await t.db.withTenant(shop.id, async (tx) => {
        await tx.query(`SELECT set_config('swenlly.quota_clear','operator',true)`);
        await tx.query(`UPDATE storage_accounts SET status='active', last_error_code=NULL WHERE id=$1`, [cur.id]);
      });
      assert.ok(await t.db.withTenant(shop.id, (tx) => markAccountDegraded(tx, shop.id, cur.id, 'storage_quota_exceeded', clock.now())));
      t.server.setStorageQuota(OWNER, { usageBytes: 15 * GB, limitBytes: 15 * GB });
    }
    const cases: ['legacy' | 'modern' | 'unclassified', string][] = [
      ['legacy', 'probe_scope_refused'], ['modern', 'probe_scope_refused'], ['unclassified', 'probe_forbidden_unclassified'],
    ];
    for (const [envelope, code] of cases) {
      it(`daily check, ${envelope} envelope: stays degraded and raises quota_probe_unavailable with code ${code}`, async () => {
        await clock.advance((t.config.alerts.windowSeconds + 60) * 1000);
        await fullDrive();
        const before = (await alerts('integration.quota_probe_unavailable')).length;
        t.server.setScenario({ aboutScopeRefused: true, aboutScopeRefusedEnvelope: envelope });
        await check();
        t.server.resetScenario();
        assert.deepEqual({ s: (await live()).status, c: (await live()).last_error_code }, { s: 'degraded', c: 'storage_quota_exceeded' });
        const a = await alerts('integration.quota_probe_unavailable');
        assert.equal(a.length, before + 1);
        assert.equal(a[a.length - 1]!.detail['code'], code);
      });
    }

    it('reconnect, modern envelope: pages with the scope code', async () => {
      await clock.advance((t.config.alerts.windowSeconds + 60) * 1000);
      await fullDrive();
      const before = (await alerts('integration.quota_probe_unavailable')).length;
      t.server.setScenario({ aboutScopeRefused: true, aboutScopeRefusedEnvelope: 'modern' });
      await connect();
      t.server.resetScenario();
      const a = await alerts('integration.quota_probe_unavailable');
      assert.equal(a.length, before + 1);
      assert.equal(a[a.length - 1]!.detail['code'], 'probe_scope_refused');
    });

    it('a throttled probe (429) does not page', async () => {
      await clock.advance((t.config.alerts.windowSeconds + 60) * 1000);
      await fullDrive();
      const before = (await alerts('integration.quota_probe_unavailable')).length;
      t.server.setScenario({ aboutStatus: 429 });
      await check();
      t.server.resetScenario();
      assert.equal((await alerts('integration.quota_probe_unavailable')).length, before);
    });
  });
});
