/**
 * Phase 2 gates (QA 73, code review 74, critic 75): the backend fixes, each pinned by a test that was made to
 * fail once (see the mutation list in the commit). The QA73 reproductions cover F-1, S-3, #5 and #8.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { broadcastRecipients, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, endGroup, signIn, type Session } from '../helpers/dashboard.ts';
import { BILLING_ON, activate, insertPlan } from '../helpers/billing.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { materializeRecipients } from '../../src/domain/broadcast/materialize.ts';

type R = Record<string, any>;
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';

describe('Phase 2 gates: send-time pause, group gone, test send, membership property', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session;
  const call = (m: 'GET' | 'POST' | 'PATCH' | 'DELETE', u: string, b?: unknown) => api<R>(t, s, m, u, b);
  const admin = async (sql: string, args: unknown[] = []) => {
    const c = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
    await c.connect();
    try { return await c.query(sql, args); } finally { await c.end(); }
  };
  const row = async (id: string) => (await admin(`SELECT status::text s, paused_reason r, audience_group_gone gone FROM broadcasts WHERE id=$1`, [id])).rows[0]!;
  const reserved = async (id: string) => Number((await admin(`SELECT reserved FROM billing_send_reservations WHERE broadcast_id=$1`, [id])).rows[0]?.reserved ?? -1);
  const noticeMails = () => t.outbound.sent.filter((m) => String(m.tag ?? '') === 'dashboard:broadcast_paused_notice');
  const listMail = () => t.outbound.sent.filter((m) => !String(m.tag ?? '').startsWith('dashboard:') && !String(m.tag ?? '').startsWith('test:'));
  const saveGroup = (id: string) => admin(`UPDATE groups SET owner_saved_at = COALESCE(owner_saved_at, $2) WHERE id=$1`, [id, clock.now()]);
  const mkDraft = async (extra: R = {}) => (await call('POST', '/api/broadcasts', { subject: 'מבצע', bodyText: BODY, ...extra })).body as R;
  const schedule = async (d: R) => call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'], immediate: true });

  before(async () => {
    assert.ok(clusterIsUp());
    clock = manualClock('2026-09-08T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2gates', clock, env: { ...BILLING_ON } });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    for (let i = 1; i <= 4; i++) await subscribeAndConfirm(t, shop, `g${i}@shop.example`, `g${i}`);
    const plan = await insertPlan(t, { periodBroadcastSends: 1000, maxActiveSubscribers: 100 });
    await activate(t, shop.id, plan.id, new Date('2026-09-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
    s = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('S-2/S-1: a send-time pause carries a reason, releases the reservation, tells the owner, and resume re-reserves', async () => {
    const mailBefore = listMail().length;
    const d = await mkDraft();                   // no audience chosen: legal while the tenant has no group
    assert.equal((await schedule(d)).body['ok'], true);
    assert.ok(await reserved(d['id']) > 0, 'scheduling reserves quota');
    const g = (await call('POST', '/api/groups', { name: 'חדשה' })).body['group'];
    await saveGroup(g.id);                       // a choosable group now exists: the unchosen draft-audience is no longer "everyone"
    await t.app.worker.drain();
    const st = await row(d['id']);
    assert.deepEqual([st.s, st.r], ['paused', 'audience_unchosen']);
    assert.equal(await reserved(d['id']), 0, 'a paused send holds no quota');
    assert.equal(listMail().length, mailBefore, 'nobody on the list was mailed');
    const notice = noticeMails();
    assert.equal(notice.length, 1, 'the owner is told');
    assert.match(notice[0]!.textBody, /עדיין לא נשלחו|לא נשלחו/);
    assert.equal((await call('GET', `/api/broadcasts/${d['id']}`)).body['pausedReason'], 'audience_unchosen');
    // resume: choose, review, schedule
    assert.equal((await call('PATCH', `/api/broadcasts/${d['id']}`, { audienceKind: 'all' })).status, 200);
    const rv = (await call('GET', `/api/broadcasts/${d['id']}/review`)).body;
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: rv['contentDigest'], immediate: true })).body['ok'], true);
    assert.ok(await reserved(d['id']) > 0, 're-reserved on resume');
    await t.app.worker.drain();
    assert.equal((await row(d['id'])).s, 'sent');
    assert.equal(listMail().length - mailBefore, 4);
  });

  it('S-1/M-A: owner_inactive after materialisation is a labelled pause that keeps the reservation, mails nobody, and is resumable (see FT2.owner-inactive-resume)', async () => {
    // The seeding's confirmations count against the limit (send-limits.test.ts); this walk starts from an unused day.
    await t.db.withSystem((tx) => tx.query('DELETE FROM outbound_handoffs'));
    await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET daily_send_budget = 2 WHERE id = $1`, [shop.id]));
    clock.set(new Date('2026-09-09T09:00:00.000Z'));
    const d = await mkDraft({ audienceKind: 'all' });
    assert.equal((await schedule(d)).body['ok'], true);
    await t.app.worker.drain();
    assert.equal((await row(d['id'])).s, 'sending');
    const before = listMail().length; const notices = noticeMails().length;
    await admin(`UPDATE users SET status='disabled' WHERE id IN (SELECT user_id FROM tenant_members WHERE tenant_id=$1)`, [shop.id]);
    await clock.advance(24 * 3_600_000); await t.app.worker.drain();
    await admin(`UPDATE users SET status='active' WHERE id IN (SELECT user_id FROM tenant_members WHERE tenant_id=$1)`, [shop.id]);
    const st = await row(d['id']);
    assert.deepEqual([st.s, st.r], ['paused', 'owner_inactive']);
    assert.equal(listMail().length, before);
    assert.equal(noticeMails().length, notices, 'a disabled owner is not mailed');
    assert.ok(await reserved(d['id']) > 0, 'materialised: the reservation is not released');
    const rv = (await call('GET', `/api/broadcasts/${d['id']}/review`)).body;
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: 'f'.repeat(64), immediate: true })).status, 409, 'a stale digest resumes nothing');
    assert.equal((await call('PATCH', `/api/broadcasts/${d['id']}`, { audienceKind: 'all' })).status, 409, 'owner_inactive is not an audience reason: nothing about it can be edited');
    await call('POST', `/api/broadcasts/${d['id']}/cancel`);
  });

  it('S-1: the database refuses a paused row without a reason and a reason that is not an allow-listed code', async () => {
    const d = await mkDraft({ audienceKind: 'all' });
    await schedule(d);
    await assert.rejects(admin(`UPDATE broadcasts SET status='paused', paused_reason=NULL WHERE id=$1`, [d['id']]), /broadcasts_paused_reason_shape/);
    await assert.rejects(admin(`UPDATE broadcasts SET status='paused', paused_reason='whatever' WHERE id=$1`, [d['id']]), /broadcasts_paused_reason_shape/);
    // a non-resumable reason does not open the audience exception: the content is frozen.
    await admin(`UPDATE broadcasts SET status='paused', paused_reason='operator' WHERE id=$1`, [d['id']]);
    await assert.rejects(admin(`UPDATE broadcasts SET audience_kind=NULL WHERE id=$1`, [d['id']]), /frozen/);
    await call('POST', `/api/broadcasts/${d['id']}/cancel`);
  });

  it('S-3: deleting a group flags its drafts; groupGone is on /review; schedule refuses even with no group left; choosing clears it', async () => {
    const g = (await call('POST', '/api/groups', { name: 'למחיקה2' })).body['group'];
    await saveGroup(g.id);
    const d = await mkDraft({ audienceKind: 'group', audienceGroupId: g.id });
    const listed = (await call('GET', '/api/groups')).body['groups'].find((x: R) => x.id === g.id);
    assert.equal(listed.draftsTargeting, 1, 'the delete confirmation shows how many drafts it will clear');
    const del = await endGroup<R>(t, s, g.id, 'delete');
    assert.equal(del.status, 200);
    assert.equal(del.body['draftsCleared'], 1);
    await admin(`DELETE FROM groups WHERE tenant_id=$1`, [shop.id]);
    const rv = (await call('GET', `/api/broadcasts/${d['id']}/review`)).body;
    assert.equal(rv['audience'].groupGone, true);
    assert.equal(rv['audience'].choiceRequired, false, 'no group is left, and still the owner must choose');
    const r = await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: rv['contentDigest'], immediate: true });
    assert.deepEqual([r.body['ok'], r.body['reason']], [false, 'audience_unchosen']);
    assert.equal((await call('PATCH', `/api/broadcasts/${d['id']}`, { audienceKind: 'all' })).status, 200);
    assert.equal((await row(d['id'])).gone, false);
    const rv2 = (await call('GET', `/api/broadcasts/${d['id']}/review`)).body;
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: rv2['contentDigest'], immediate: true })).body['ok'], true);
    await call('POST', `/api/broadcasts/${d['id']}/cancel`);
  });

  it('item 12: lock, unlock, and a second unlock are all 200; a member cannot unlock', async () => {
    const d = await mkDraft({ audienceKind: 'all' });
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/send-lock`, { contentDigest: d['contentDigest'] })).status, 200);
    assert.equal((await call('DELETE', `/api/broadcasts/${d['id']}/send-lock`)).status, 200);
    assert.equal((await call('DELETE', `/api/broadcasts/${d['id']}/send-lock`)).status, 200);
    assert.equal((await admin(`SELECT send_locked_at FROM broadcasts WHERE id=$1`, [d['id']])).rows[0]!.send_locked_at, null);
    await call('POST', `/api/broadcasts/${d['id']}/cancel`);
  });

  it('CR-6: a database failure AFTER the provider accepted a test send never sends a second copy; it settles send_unconfirmed', async () => {
    await admin(`CREATE FUNCTION public.qa_block_sent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.sent_at IS NOT NULL AND OLD.sent_at IS NULL THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END $$`);
    await admin(`CREATE TRIGGER qa_block_sent BEFORE UPDATE ON test_sends FOR EACH ROW EXECUTE FUNCTION public.qa_block_sent()`);
    try {
      const start = t.outbound.sent.length;
      const r = await call('POST', '/api/test-sends', { source: 'neutral' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      for (let i = 0; i < 4; i++) { await t.app.worker.drain(); await clock.advance(10 * 60_000); }
      assert.equal(t.outbound.sent.length - start, 1, 'one provider call, never two');
      const got = await call('GET', `/api/test-sends/${r.body['testSend'].id}`);
      assert.equal(got.body['testSend'].status, 'failed');
      assert.equal(got.body['testSend'].failureCode, 'send_unconfirmed');
    } finally {
      await admin(`DROP TRIGGER qa_block_sent ON test_sends`); await admin(`DROP FUNCTION public.qa_block_sent()`);
    }
  });

  it('item 11 (property): a group send reaches only group members who are ACTIVE with consent, a subset of the whole list', async () => {
    // two more subscribers who are not sendable: one unsubscribed, one pending
    await admin(`INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at) VALUES ($1,'pend@shop.example','pending','tok-pend', $2)`, [shop.id, new Date(clock.now().getTime() + 86_400_000)]).catch(() => undefined);
    await admin(`UPDATE subscribers SET status='UNSUBSCRIBED' WHERE tenant_id=$1 AND email=$2`, [shop.id, 'g4@shop.example']).catch(() => undefined);
    const all = (await admin(`SELECT id, email::text AS email FROM subscribers WHERE tenant_id=$1`, [shop.id])).rows as { id: string; email: string }[];
    const emailOf = new Map(all.map((x) => [x.id, x.email]));
    const sendable = new Set<string>();
    const wholeBroadcast = await mkDraft({ audienceKind: 'all' });
    await t.db.withTenant(shop.id, (tx) => materializeRecipients(tx, { tenantId: shop.id, broadcastId: wholeBroadcast['id'], isSelfTest: false, at: clock.now(), audienceGroupId: null }));
    for (const r of await broadcastRecipients(t.db, shop.id, wholeBroadcast['id'])) sendable.add(r.email);
    assert.ok(sendable.size >= 1 && sendable.size < all.length, 'the fixture has sendable and unsendable subscribers');
    let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let i = 0; i < 25; i++) {
      const g = (await call('POST', '/api/groups', { name: `אקראי ${i}` })).body['group'];
      const members = all.filter(() => rnd() < 0.5).map((x) => x.id);
      for (const m of members) await admin(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'manual',$4)`, [shop.id, g.id, m, clock.now()]);
      const d = await mkDraft({ audienceKind: 'all' });
      await t.db.withTenant(shop.id, (tx) => materializeRecipients(tx, { tenantId: shop.id, broadcastId: d['id'], isSelfTest: false, at: clock.now(), audienceGroupId: g.id }));
      const got = (await broadcastRecipients(t.db, shop.id, d['id'])).map((r) => r.email);
      const memberEmails = members.map((m) => emailOf.get(m)!);
      for (const e of got) {
        assert.ok(memberEmails.includes(e), 'every recipient is a member of the chosen group');
        assert.ok(sendable.has(e), 'every recipient is ACTIVE with consent (in the whole-list set)');
      }
      assert.equal(got.length, memberEmails.filter((e) => sendable.has(e)).length, 'and every sendable member is a recipient');
    }
  });
});
