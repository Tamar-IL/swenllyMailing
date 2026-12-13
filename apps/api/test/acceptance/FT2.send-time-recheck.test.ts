/**
 * FT-2 Phase 2 gap decisions P2-4 (docs/design/24): the send job re-checks the audience and the
 * owner at SEND time (a), the broadcast digest binds the group's membership version (b), and a
 * test send whose job ran out of retries ends as `failed` (c).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { broadcastRecipients, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { baseScenario } from '../../src/adapters/fakes/scenarios.ts';

type Draft = { id: string; contentDigest: string };
type Group = { id: string };
type Preview = { reviewDigest: string };
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';

describe('FT-2 P2-4: send-time re-check, membership digest, exhausted test sends', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;
  let s: Session;
  let a: string; let b: string;

  const admin = async (sql: string, args: unknown[] = []) => {
    const c = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
    await c.connect();
    try { return await c.query(sql, args); } finally { await c.end(); }
  };
  const mkGroup = async (name: string, members: string[]) => {
    const g = (await api<{ group: Group }>(t, s, 'POST', '/api/groups', { name })).body.group;
    if (members.length) {
      const p = await api<Preview>(t, s, 'POST', `/api/groups/${g.id}/members/preview`, { add: members, remove: [] });
      assert.equal((await api(t, s, 'POST', `/api/groups/${g.id}/members`, { add: members, remove: [], reviewDigest: p.body.reviewDigest })).status, 200);
    }
    return g;
  };
  const mkDraft = async (extra: Record<string, unknown>) => (await api<Draft>(t, s, 'POST', '/api/broadcasts', { subject: 'מבצע', bodyText: BODY, ...extra })).body;
  const schedule = (d: Draft) => api<{ ok: boolean }>(t, s, 'POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest, immediate: true });
  const status = async (id: string) => (await t.db.withTenant(shop.id, (tx) => tx.query<{ s: string }>(`SELECT status::text AS s FROM broadcasts WHERE id=$1`, [id]))).rows[0]!.s;
  const refusal = async (id: string) => (await t.db.withTenant(shop.id, (tx) => tx.query<{ r: string }>(
    `SELECT detail->>'reason' AS r FROM audit_log WHERE action='broadcast.send_refused' AND detail->>'step'='send_time' AND broadcast_id=$1`, [id]))).rows[0]?.r;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    const base = baseScenario('outage');
    t = await createTestApp({ label: 'ft2p24', clock, scenario: { ...base, outbound: { ...base.outbound, outageCalls: 0 } } });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    a = await subscribeAndConfirm(t, shop, 'a@shop.example', 'a');
    b = await subscribeAndConfirm(t, shop, 'b@shop.example', 'b');
    s = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  describe('(b) the membership version is in the digest', () => {
    it('adding a member after the review makes the commit 409 content_changed; the fresh digest commits', async () => {
      const g = await mkGroup('גרסה', [a]);
      const d = await mkDraft({ audienceKind: 'group', audienceGroupId: g.id });
      const p = await api<Preview>(t, s, 'POST', `/api/groups/${g.id}/members/preview`, { add: [b], remove: [] });
      await api(t, s, 'POST', `/api/groups/${g.id}/members`, { add: [b], remove: [], reviewDigest: p.body.reviewDigest });
      const stale = await api<{ error: string }>(t, s, 'POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest, immediate: true });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.error, 'content_changed');
      assert.equal(await status(d.id), 'draft');
      const fresh = (await api<{ contentDigest: string }>(t, s, 'GET', `/api/broadcasts/${d.id}/review`)).body.contentDigest;
      assert.notEqual(fresh, d.contentDigest);
      assert.equal((await schedule({ id: d.id, contentDigest: fresh })).body.ok, true);
      await t.app.worker.drain();
    });
    it('the database bumps the version on insert and on delete, once per statement', async () => {
      const g = await mkGroup('מונה', []);
      const v = async () => Number((await t.db.withTenant(shop.id, (tx) => tx.query<{ v: string }>(`SELECT membership_version::text AS v FROM groups WHERE id=$1`, [g.id]))).rows[0]!.v);
      assert.equal(await v(), 0);
      await t.db.withTenant(shop.id, (tx) => tx.query(
        `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) SELECT $1,$2,id,'manual',$3 FROM subscribers WHERE tenant_id=$1`, [shop.id, g.id, clock.now()]));
      assert.equal(await v(), 1, 'a multi-row insert is one bump');
      await t.db.withTenant(shop.id, (tx) => tx.query(`DELETE FROM group_members WHERE tenant_id=$1 AND group_id=$2`, [shop.id, g.id]));
      assert.equal(await v(), 2);
    });
  });

  describe('(a) the send job re-checks at send time', () => {
    const scheduleThen = async (d: Draft, mutate: () => Promise<unknown>) => {
      assert.equal((await schedule(d)).body.ok, true);
      await mutate();
      await t.app.worker.drain();
    };
    it('a group archived between the click and the send: paused, nobody mailed, audited', async () => {
      const g = await mkGroup('לארכיון', [a]);
      const d = await mkDraft({ audienceKind: 'group', audienceGroupId: g.id });
      const before = t.outbound.sent.length;
      await scheduleThen(d, () => api(t, s, 'POST', `/api/groups/${g.id}/archive`));
      assert.equal(await status(d.id), 'paused');
      assert.equal(await refusal(d.id), 'audience_group_unusable');
      assert.equal(t.outbound.sent.length, before);
      assert.deepEqual(await broadcastRecipients(t.db, shop.id, d.id), []);
    });
    it('a group emptied between the click and the send is a change (audience_changed); audience_empty still holds without a bound version', async () => {
      const g = await mkGroup('לריקון', [a]);
      const d = await mkDraft({ audienceKind: 'group', audienceGroupId: g.id });
      await scheduleThen(d, () => t.db.withTenant(shop.id, (tx) => tx.query(`DELETE FROM group_members WHERE tenant_id=$1 AND group_id=$2`, [shop.id, g.id])));
      assert.equal(await status(d.id), 'paused');
      assert.equal(await refusal(d.id), 'audience_changed');
      // A send scheduled before 0326 has no bound version: the emptiness check is what stops it.
      const g2 = await mkGroup('ריקה ללא גרסה', [a]);
      const d2 = await mkDraft({ audienceKind: 'group', audienceGroupId: g2.id });
      await scheduleThen(d2, async () => {
        await admin(`UPDATE broadcasts SET scheduled_membership_version = NULL WHERE id=$1`, [d2.id]);
        await t.db.withTenant(shop.id, (tx) => tx.query(`DELETE FROM group_members WHERE tenant_id=$1 AND group_id=$2`, [shop.id, g2.id]));
      });
      assert.equal(await refusal(d2.id), 'audience_empty');
    });
    it('M-1: a member added to the group AFTER scheduling pauses the send (audience_changed); group edits stay allowed', async () => {
      const g = await mkGroup('משתנה', [a]);
      const d = await mkDraft({ audienceKind: 'group', audienceGroupId: g.id });
      const before = t.outbound.sent.length;
      await scheduleThen(d, async () => {
        const p = await api<Preview>(t, s, 'POST', `/api/groups/${g.id}/members/preview`, { add: [b], remove: [] });
        const r = await api(t, s, 'POST', `/api/groups/${g.id}/members`, { add: [b], remove: [], reviewDigest: p.body.reviewDigest });
        assert.equal(r.status, 200, 'the owner keeps control of their groups');
      });
      assert.equal(await status(d.id), 'paused');
      assert.equal(await refusal(d.id), 'audience_changed');
      assert.equal(t.outbound.sent.length, before);
      assert.deepEqual(await broadcastRecipients(t.db, shop.id, d.id), []);
    });
    it('a disabled owner: paused with owner_inactive, nobody mailed; an active owner sends', async () => {
      const d = await mkDraft({ audienceKind: 'all' });
      const before = t.outbound.sent.length;
      await scheduleThen(d, () => admin(`UPDATE users SET status='disabled' WHERE id IN (SELECT user_id FROM tenant_members WHERE tenant_id=$1)`, [shop.id]));
      assert.equal(await status(d.id), 'paused');
      assert.equal(await refusal(d.id), 'owner_inactive');
      assert.equal(t.outbound.sent.length, before);
      await admin(`UPDATE users SET status='active' WHERE id IN (SELECT user_id FROM tenant_members WHERE tenant_id=$1)`, [shop.id]);
      const d2 = await mkDraft({ audienceKind: 'all' });
      await scheduleThen(d2, async () => {});
      assert.equal(await status(d2.id), 'sent');
    });
    it('"unchosen" when a group appeared after a no-groups broadcast was scheduled', async () => {
      const other = await createTenant(t.db, 'other');
      await configureSender(t.db, other.id);
      await subscribeAndConfirm(t, other, 'x@other.example', 'x');
      const so = await signIn(t, other);
      const d = (await api<Draft>(t, so, 'POST', '/api/broadcasts', { subject: 'מבצע', bodyText: BODY })).body;
      assert.equal((await api<{ ok: boolean }>(t, so, 'POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest, immediate: true })).body.ok, true);
      assert.equal((await api(t, so, 'POST', '/api/groups', { name: 'חדשה' })).status, 200);
      await t.app.worker.drain();
      const row = (await t.db.withTenant(other.id, (tx) => tx.query<{ s: string; r: string }>(
        `SELECT b.status::text AS s, (SELECT detail->>'reason' FROM audit_log a WHERE a.broadcast_id=b.id AND a.action='broadcast.send_refused' AND a.detail->>'step'='send_time') AS r FROM broadcasts b WHERE b.id=$1`, [d.id]))).rows[0]!;
      assert.deepEqual(row, { s: 'paused', r: 'audience_unchosen' });
    });
  });

  describe('(c) an exhausted test send ends failed', () => {
    it('a provider that keeps failing: the test send is `failed` after the last attempt, never `queued`', async () => {
      const c2 = manualClock('2026-09-07T09:00:00.000Z');
      const base = baseScenario('down');
      const t2 = await createTestApp({ label: 'ft2p24c', clock: c2, scenario: { ...base, outbound: { ...base.outbound, outageCalls: 1000 } } });
      try {
        const sh = await createTenant(t2.db, 'shop2');
        await configureSender(t2.db, sh.id);
        const s2 = await signIn(t2, sh);
        const r = await api<{ testSend: { id: string } }>(t2, s2, 'POST', '/api/test-sends', { source: 'neutral' });
        assert.equal(r.status, 200);
        for (let i = 0; i < 6; i++) { await t2.app.worker.drain(); await c2.advance(10 * 60_000); }
        const row = (await t2.db.withTenant(sh.id, (tx) => tx.query<{ f: Date | null }>(`SELECT failed_at AS f FROM test_sends WHERE id=$1`, [r.body.testSend.id]))).rows[0]!;
        assert.ok(row.f, 'the JOB settled it on its last attempt, before anyone read it');
        const got = await api<{ testSend: { sentAt: string | null; failedAt: string | null; failureCode: string | null } }>(t2, s2, 'GET', `/api/test-sends/${r.body.testSend.id}`);
        assert.equal(got.body.testSend.sentAt, null);
        assert.ok(got.body.testSend.failedAt, 'ended as failed');
        assert.equal(got.body.testSend.failureCode, 'retries_exhausted');
      } finally { await t2.drop(); }
    });
    it('a job the lease reaper retired to dead is settled as failed when the owner reads the test send', async () => {
      const r = await api<{ testSend: { id: string } }>(t, s, 'POST', '/api/test-sends', { source: 'neutral' });
      await admin(`UPDATE jobs SET state='dead' WHERE idempotency_key=$1`, [`send_owner_test:${r.body.testSend.id}`]);
      const got = await api<{ testSend: { failedAt: string | null; failureCode: string | null } }>(t, s, 'GET', `/api/test-sends/${r.body.testSend.id}`);
      assert.ok(got.body.testSend.failedAt);
      assert.equal(got.body.testSend.failureCode, 'retries_exhausted');
    });
  });
});
