/**
 * QA gate 73 (FT-2 Phase 2): reproductions of defects found at 3c802c1. Each test asserts the
 * CORRECT behaviour, so each FAILS until the defect is fixed. They are not part of a green baseline.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { broadcastRecipients, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, endGroup, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

type R = Record<string, any>;
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';

describe('QA73 reproductions', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session;
  const call = (m: 'GET' | 'POST' | 'PATCH' | 'DELETE', u: string, b?: unknown) => api<R>(t, s, m, u, b);
  const state = async (id: string) => (await t.db.withTenant(shop.id, (tx) => tx.query<{ s: string; r: string | null }>(
    `SELECT status::text s, paused_reason r FROM broadcasts WHERE id=$1`, [id]))).rows[0]!;

  before(async () => {
    assert.ok(clusterIsUp());
    clock = manualClock('2026-09-08T09:00:00.000Z');
    t = await createTestApp({ label: 'qa73r', clock });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    for (let i = 1; i <= 5; i++) await subscribeAndConfirm(t, shop, `r${i}@shop.example`, `r${i}`);
    // The seeding's confirmations count against the limit (send-limits.test.ts); this walk starts from an unused day.
    await t.db.withSystem((tx) => tx.query('DELETE FROM outbound_handoffs'));
    await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET daily_send_budget = 2 WHERE id = $1`, [shop.id]));
    s = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('F-1 (critic 75): a paced broadcast already sending is NOT paused by a group the owner creates mid-send', async () => {
    const d = (await call('POST', '/api/broadcasts', { subject: 'מדורג', bodyText: BODY })).body as R;
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'], immediate: true })).status, 200);
    await t.app.worker.drain();
    assert.deepEqual([(await state(d['id'])).s, (await broadcastRecipients(t.db, shop.id, d['id'])).filter((x) => x.status === 'sent').length], ['sending', 2]);
    assert.equal((await call('POST', '/api/groups', { name: 'חדשה' })).status, 200);
    const g = (await call('GET', '/api/groups')).body['groups'][0];
    // an owner-saved group is what makes `audience_unchosen` apply
    await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE groups SET owner_saved_at = COALESCE(owner_saved_at, $2) WHERE id=$1`, [g.id, clock.now()]));
    for (let day = 0; day < 3; day++) { await clock.advance(24 * 3_600_000); await t.app.worker.drain(); }
    const st = await state(d['id']);
    assert.equal(st.s, 'sent', `expected the broadcast to finish; it is ${st.s} (paused_reason=${st.r})`);
    assert.equal((await broadcastRecipients(t.db, shop.id, d['id'])).filter((x) => x.status === 'sent').length, 5);
  });

  it('S-3 (critic 75): deleting a group a draft points at does not silently turn the draft into "everyone"', async () => {
    const g = (await call('POST', '/api/groups', { name: 'למחיקה' })).body['group'];
    await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE groups SET owner_saved_at = COALESCE(owner_saved_at, $2) WHERE id=$1`, [g.id, clock.now()]));
    const d = (await call('POST', '/api/broadcasts', { subject: 'לקבוצה', bodyText: BODY, audienceKind: 'group', audienceGroupId: g.id })).body as R;
    assert.equal(d['audienceKind'] ?? 'group', 'group');
    const del = await endGroup<R>(t, s, g.id, 'delete');
    assert.equal(del.status, 200, JSON.stringify(del.body));
    // other groups may exist from earlier tests; remove them so NULL reads as "all"
    await t.db.withTenant(shop.id, (tx) => tx.query(`DELETE FROM groups WHERE tenant_id=$1 AND id NOT IN (SELECT audience_group_id FROM broadcasts WHERE audience_group_id IS NOT NULL)`, [shop.id]));
    const rv = (await call('GET', `/api/broadcasts/${d['id']}/review`)).body as R;
    const r = await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: rv['contentDigest'], immediate: true });
    // A schedule refusal is a 200 with `{ok:false, reason}` (the contract every other refusal uses, so the audit row commits).
    assert.deepEqual([r.body['ok'], r.body['reason']], [false, 'audience_unchosen'], 'a draft addressed to one group, whose group was deleted, was scheduled to the WHOLE list');
  });

  it('review 74 #8: DELETE /send-lock is idempotent (200) after the broadcast left draft', async () => {
    const d = (await call('POST', '/api/broadcasts', { subject: 'נעילה', bodyText: BODY, audienceKind: 'all' })).body as R;
    const lk = await call('POST', `/api/broadcasts/${d['id']}/send-lock`, { contentDigest: d['contentDigest'] });
    assert.equal(lk.status, 200, JSON.stringify(lk.body));
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'] })).status, 200);
    const un = await call('DELETE', `/api/broadcasts/${d['id']}/send-lock`);
    assert.equal(un.status, 200, `closing the modal after a successful schedule returned ${un.status} ${JSON.stringify(un.body)}`);
  });

  it('review 74 #5: a PATCH that changes nothing does not reset lint or the acknowledgement', async () => {
    const d = (await call('POST', '/api/broadcasts', { subject: 'ללא שינוי', bodyText: BODY, audienceKind: 'all' })).body as R;
    await call('POST', `/api/broadcasts/${d['id']}/lint`, {});
    const row = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ l: string; v: number }>(
      `SELECT lint_status::text l, content_version v FROM broadcasts WHERE id=$1`, [d['id']]))).rows[0]!;
    const before = await row();
    assert.notEqual(before.l, 'unchecked');
    await call('PATCH', `/api/broadcasts/${d['id']}`, { subject: 'ללא שינוי', bodyText: BODY });
    const after = await row();
    assert.deepEqual([after.l, after.v], [before.l, before.v], `lint_status ${before.l} -> ${after.l}`);
  });
});
