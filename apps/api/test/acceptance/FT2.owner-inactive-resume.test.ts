/**
 * Gates 76/77, M-A and critic P2-m2: a mid-send `owner_inactive` pause is resumable once the owner is active again.
 * It continues ONLY the remaining materialised recipients (consent re-checked at the claim) and never mails anyone
 * already sent; legacy pauses carry a truthful code; the reason lists in code, constraint and trigger are one list.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { BILLING_ON, activate, insertPlan } from '../helpers/billing.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { AUDIENCE_PAUSE_REASONS, PAUSE_REASONS, RESUMABLE_PAUSE_REASONS } from '../../src/domain/broadcast/audience.ts';

type R = Record<string, any>;
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';
const DAY = 24 * 3_600_000;

describe('M-A: owner_inactive is resumable, to the remaining recipients only', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session;
  const call = (m: 'GET' | 'POST' | 'PATCH' | 'DELETE', u: string, b?: unknown) => api<R>(t, s, m, u, b);
  const admin = async (sql: string, args: unknown[] = []) => {
    const c = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
    await c.connect();
    try { return await c.query(sql, args); } finally { await c.end(); }
  };
  const row = async (id: string) => (await admin(`SELECT status::text s, paused_reason r, materialized_at m FROM broadcasts WHERE id=$1`, [id])).rows[0]!;
  const reserved = async (id: string) => Number((await admin(`SELECT reserved FROM billing_send_reservations WHERE broadcast_id=$1`, [id])).rows[0]?.reserved ?? -1);
  const listMail = (to: string) => t.outbound.to(to).filter((m) => String(m.tag ?? '').startsWith('broadcast:'));
  const setOwner = (status: 'active' | 'disabled') => admin(`UPDATE users SET status=$2 WHERE id IN (SELECT user_id FROM tenant_members WHERE tenant_id=$1)`, [shop.id, status]);
  const emails = Array.from({ length: 6 }, (_, i) => `m${i + 1}@shop.example`);

  before(async () => {
    assert.ok(clusterIsUp());
    clock = manualClock('2026-09-08T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2resume', clock, env: { ...BILLING_ON } });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    for (const [i, e] of emails.entries()) await subscribeAndConfirm(t, shop, e, `m${i}`);
    const plan = await insertPlan(t, { periodBroadcastSends: 1000, maxActiveSubscribers: 100 });
    await activate(t, shop.id, plan.id, new Date('2026-09-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
    s = await signIn(t, shop);
    // The seeding's confirmations count against the limit (send-limits.test.ts); this walk starts from an unused day.
    await t.db.withSystem((tx) => tx.query('DELETE FROM outbound_handoffs'));
    await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET daily_send_budget = 2 WHERE id = $1`, [shop.id]));
  });
  after(async () => { await t?.drop(); });

  it('pause mid-send, reactivate, resume: every recipient is mailed exactly once, an unsubscribed one never, a newcomer never', async () => {
    const d = (await call('POST', '/api/broadcasts', { subject: 'מבצע', bodyText: BODY, audienceKind: 'all' })).body;
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'], immediate: true })).body['ok'], true);
    await t.app.worker.drain();
    const sentFirst = emails.filter((e) => listMail(e).length === 1);
    assert.equal(sentFirst.length, 2, 'premise: the first window sent 2 of 6');

    await setOwner('disabled');
    await clock.advance(DAY); await t.app.worker.drain();
    const paused = await row(d['id']);
    assert.deepEqual([paused.s, paused.r], ['paused', 'owner_inactive']);
    assert.ok(paused.m, 'the list is materialised');
    const held = await reserved(d['id']);
    assert.ok(held > 0, 'the reservation is kept: the send still owes those recipients');
    await setOwner('active');
    s = await signIn(t, shop);

    // The remaining people the owner has not yet reached: one of them unsubscribes, a newcomer signs up.
    const remaining = emails.filter((e) => listMail(e).length === 0);
    assert.equal(remaining.length, 4);
    const quitter = remaining[0]!;
    const quitterId = (await admin(`SELECT id FROM subscribers WHERE email=$1`, [quitter])).rows[0]!.id;
    assert.equal((await call('POST', `/api/subscribers/${quitterId}/unsubscribe`)).status, 200);
    await subscribeAndConfirm(t, shop, 'late@shop.example', 'late');

    // Review is open for this pause; the content stays frozen.
    const rv = (await call('GET', `/api/broadcasts/${d['id']}/review`)).body;
    assert.equal(rv['pausedReason'], 'owner_inactive');
    assert.deepEqual([rv['resumable'], rv['alreadyReceived'], rv['remaining']], [true, 2, 4]);
    assert.equal((await call('GET', `/api/broadcasts/${d['id']}`)).body['resumable'], true);
    assert.equal((await call('PATCH', `/api/broadcasts/${d['id']}`, { audienceKind: 'all' })).status, 409, 'nothing about a materialised send can be edited');
    assert.equal((await call('PATCH', `/api/broadcasts/${d['id']}`, { subject: 'אחר' })).status, 409);
    const wrong = await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: 'f'.repeat(64), immediate: true });
    assert.equal(wrong.status, 409, 'a stale digest resumes nothing');
    assert.equal((await row(d['id'])).s, 'paused');

    const go = await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: rv['contentDigest'], immediate: true });
    assert.equal(go.body['ok'], true, JSON.stringify(go.body));
    assert.equal(await reserved(d['id']), held, 'resuming does not reserve again');
    for (let i = 0; i < 6; i++) { await t.app.worker.drain(); await clock.advance(DAY); }
    await t.app.worker.drain();
    assert.equal((await row(d['id'])).s, 'sent');

    for (const e of emails.filter((x) => x !== quitter)) assert.equal(listMail(e).length, 1, `${e} was mailed exactly once`);
    assert.equal(listMail(quitter).length, 0, 'consent is re-checked at the claim: the person who left is not mailed');
    assert.equal(listMail('late@shop.example').length, 0, 'nobody is added to a materialised list');
    assert.equal((await call('GET', `/api/broadcasts/${d['id']}`)).body['paced'].sent, 5);
  });

  it('a materialised GROUP send resumes to its fixed list even after the group was archived (no audience gate applies after materialisation)', async () => {
    await clock.advance(10 * DAY);
    const g = (await call('POST', '/api/groups', { name: 'קבוצה' })).body['group'];
    const act = (await admin(`SELECT id, email::text AS email FROM subscribers WHERE status='ACTIVE' ORDER BY email LIMIT 4`)).rows;
    const members: string[] = act.map((r) => r.email); const ids: string[] = act.map((r) => r.id);
    const p = await call('POST', `/api/groups/${g.id}/members/preview`, { add: ids, remove: [] });
    assert.equal((await call('POST', `/api/groups/${g.id}/members`, { add: ids, remove: [], reviewDigest: p.body['reviewDigest'] })).status, 200);
    const d = (await call('POST', '/api/broadcasts', { subject: 'לקבוצה', bodyText: BODY, audienceKind: 'group', audienceGroupId: g.id })).body;
    const before = members.map((e) => listMail(e).length);
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'], immediate: true })).body['ok'], true);
    await t.app.worker.drain();
    await setOwner('disabled'); await clock.advance(DAY); await t.app.worker.drain(); await setOwner('active'); s = await signIn(t, shop);
    assert.deepEqual([(await row(d['id'])).s, (await row(d['id'])).r], ['paused', 'owner_inactive']);
    assert.equal((await call('POST', `/api/groups/${g.id}/archive`)).status, 200);
    const rv = (await call('GET', `/api/broadcasts/${d['id']}/review`)).body;
    const go = await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: rv['contentDigest'], immediate: true });
    assert.equal(go.body['ok'], true, JSON.stringify(go.body));
    for (let i = 0; i < 4; i++) { await t.app.worker.drain(); await clock.advance(DAY); }
    await t.app.worker.drain();
    assert.equal((await row(d['id'])).s, 'sent');
    assert.deepEqual(members.map((e) => listMail(e).length - before[members.indexOf(e)]!), [1, 1, 1, 1], 'each member exactly once');
  });

  it('a pause that is not resumable stays refused: operator and unrecorded cannot be scheduled again', async () => {
    for (const reason of ['operator', 'unrecorded']) {
      const d = (await call('POST', '/api/broadcasts', { subject: 'מבצע', bodyText: BODY, audienceKind: 'all' })).body;
      await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'], immediate: false });
      await admin(`UPDATE broadcasts SET status='paused', paused_reason=$2 WHERE id=$1`, [d['id'], reason]);
      const rv = (await call('GET', `/api/broadcasts/${d['id']}/review`)).body;
      assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: rv['contentDigest'], immediate: true })).status, 409, reason);
      assert.equal((await row(d['id'])).s, 'paused', reason);
      await call('POST', `/api/broadcasts/${d['id']}/cancel`);
    }
  });

  it('the reason list is ONE list: code, database CHECK and the content-guard trigger agree', async () => {
    const check = (await admin(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname='broadcasts_paused_reason_shape'`)).rows[0]!.d as string;
    assert.deepEqual([...check.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).sort(), [...PAUSE_REASONS].sort());
    const fn = (await admin(`SELECT pg_get_functiondef('broadcasts_content_change'::regproc) d`)).rows[0]!.d as string;
    const list = /paused_reason IN\s*\(([^)]+)\)/.exec(fn);
    assert.ok(list, 'the trigger names the audience reasons');
    assert.deepEqual([...list![1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort(), [...AUDIENCE_PAUSE_REASONS].sort(), 'owner_inactive may be reviewed, never edited');
    assert.deepEqual([...RESUMABLE_PAUSE_REASONS], [...AUDIENCE_PAUSE_REASONS, 'owner_inactive']);
  });

  it('nothing in the product writes `operator` or `unrecorded` (they are labels, not causes the job can produce)', () => {
    const dir = new URL('../../src/', import.meta.url);
    const files: string[] = [];
    const walk = (u: URL) => { for (const e of readdirSync(u, { withFileTypes: true })) { const c = new URL(e.name + (e.isDirectory() ? '/' : ''), u); if (e.isDirectory()) walk(c); else if (c.pathname.endsWith('.ts')) files.push(c.pathname); } };
    walk(dir);
    const offenders = files.filter((f) => !/audience\.ts$|dashboardMail\.ts$/.test(f) && /paused_reason\s*=\s*'(operator|unrecorded)'/.test(readFileSync(f, 'utf8')));
    assert.deepEqual(offenders, []);
  });
});

describe('0334: legacy pauses get a truthful code', () => {
  let t: TestApp; let shop: TestTenant; let s: Session;
  const admin = async (sql: string, args: unknown[] = []) => {
    const c = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
    await c.connect();
    try { return await c.query(sql, args); } finally { await c.end(); }
  };
  before(async () => {
    assert.ok(clusterIsUp());
    t = await createTestApp({ label: 'ft2legacy', clock: manualClock('2026-09-08T09:00:00.000Z') });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('the backfill re-labels from the audited refusal, falls back to `unrecorded`, and never leaves `operator` on a row nobody placed', async () => {
    const mk = async () => {
      const d = (await api<R>(t, s, 'POST', '/api/broadcasts', { subject: 'מבצע', bodyText: BODY, audienceKind: 'all' })).body;
      await api<R>(t, s, 'POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'], immediate: false });
      await admin(`UPDATE broadcasts SET status='paused', paused_reason='operator' WHERE id=$1`, [d['id']]);   // what 0328 left behind
      return d['id'] as string;
    };
    const audit = (id: string, reason: string, step: string, at: string) => admin(
      `INSERT INTO audit_log (tenant_id, occurred_at, action, decision, actor_type, broadcast_id, detail) VALUES ($1,$2,'broadcast.send_refused','denied','system',$3,$4::jsonb)`,
      [shop.id, at, id, JSON.stringify({ reason, step })]);
    const ownerInactive = await mk(); const audience = await mk(); const none = await mk(); const foreign = await mk(); const twice = await mk();
    await audit(ownerInactive, 'owner_inactive', 'send_time', '2026-09-01T10:00:00Z');
    await audit(audience, 'audience_changed', 'send_time', '2026-09-01T10:00:00Z');
    await audit(foreign, 'lint_blocking', 'send_time', '2026-09-01T10:00:00Z');       // not a pause code: ignored
    await audit(twice, 'audience_empty', 'send_time', '2026-09-01T10:00:00Z');
    await audit(twice, 'owner_inactive', 'send_time', '2026-09-02T10:00:00Z');         // the latest refusal wins
    const sql = /-- BACKFILL-BEGIN[^\n]*\n([\s\S]*?)-- BACKFILL-END/.exec(readFileSync(new URL('../../../../db/migrations/0334_paused_reason_truthful.sql', import.meta.url), 'utf8'))![1]!;
    await admin(sql);
    const got = async (id: string) => (await admin(`SELECT paused_reason r FROM broadcasts WHERE id=$1`, [id])).rows[0]!.r;
    assert.equal(await got(ownerInactive), 'owner_inactive');
    assert.equal(await got(audience), 'audience_changed');
    assert.equal(await got(none), 'unrecorded');
    assert.equal(await got(foreign), 'unrecorded');
    assert.equal(await got(twice), 'owner_inactive');
    assert.equal((await admin(`SELECT count(*)::int n FROM broadcasts WHERE paused_reason='operator'`)).rows[0]!.n, 0);
    const list = (await api<R>(t, s, 'GET', '/api/broadcasts')).body['rows'].find((r: R) => r.id === none);
    assert.equal(list.pausedReason, 'unrecorded', 'the API shows the neutral code, never "operator"');
  });
});
