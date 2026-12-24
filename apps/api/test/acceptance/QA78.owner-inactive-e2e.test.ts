/**
 * QA 78: one end-to-end run for the owner_inactive mid-send case through the HTTP API and the job runner:
 * 5 recipients, budget 2, owner disabled after 2 are sent, re-enabled, then review, /lint, schedule, remaining windows.
 * Expect exactly the 3 remaining recipients mailed, nobody twice. /lint on a REAL paused row is part of the run.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

type R = Record<string, any>;
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';
const DAY = 24 * 3_600_000;

describe('QA78: owner_inactive mid-send, review + /lint + schedule, remaining recipients exactly once', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session;
  const call = (m: 'GET' | 'POST' | 'PATCH' | 'DELETE', u: string, b?: unknown) => api<R>(t, s, m, u, b);
  const admin = async (sql: string, args: unknown[] = []) => {
    const c = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
    await c.connect();
    try { return await c.query(sql, args); } finally { await c.end(); }
  };
  const listMail = (to: string) => t.outbound.to(to).filter((m) => String(m.tag ?? '').startsWith('broadcast:'));
  const setOwner = (status: 'active' | 'disabled') => admin(`UPDATE users SET status=$2 WHERE id IN (SELECT user_id FROM tenant_members WHERE tenant_id=$1)`, [shop.id, status]);
  const emails = Array.from({ length: 5 }, (_, i) => `q${i + 1}@shop.example`);

  before(async () => {
    assert.ok(clusterIsUp());
    clock = manualClock('2026-09-08T09:00:00.000Z');
    t = await createTestApp({ label: 'qa78', clock });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    for (const [i, e] of emails.entries()) await subscribeAndConfirm(t, shop, e, `q${i}`);
    s = await signIn(t, shop);
    // The seeding's confirmations count against the limit (send-limits.test.ts); this walk starts from an unused day.
    await t.db.withSystem((tx) => tx.query('DELETE FROM outbound_handoffs'));
    await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET daily_send_budget = 2 WHERE id = $1`, [shop.id]));
  });
  after(async () => { await t?.drop(); });

  it('pause after 2 sent, re-enable, review, /lint, schedule: the 3 remaining are mailed once, nobody twice', async () => {
    const d = (await call('POST', '/api/broadcasts', { subject: 'מבצע', bodyText: BODY, audienceKind: 'all' })).body;
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'], immediate: true })).body['ok'], true);
    await t.app.worker.drain();
    const first = emails.filter((e) => listMail(e).length === 1);
    assert.equal(first.length, 2);

    await setOwner('disabled');
    await clock.advance(DAY); await t.app.worker.drain();
    const row = async () => (await admin(`SELECT status::text s, paused_reason r, has_advertising_label a, has_sender_identification i, has_optout_instructions o, lint_status::text l FROM broadcasts WHERE id=$1`, [d['id']])).rows[0]!;
    assert.deepEqual([(await row()).s, (await row()).r], ['paused', 'owner_inactive']);
    await setOwner('active'); s = await signIn(t, shop);

    const rv = await call('GET', `/api/broadcasts/${d['id']}/review`);
    assert.equal(rv.status, 200, JSON.stringify(rv.body));
    assert.deepEqual([rv.body['resumable'], rv.body['alreadyReceived'], rv.body['remaining']], [true, 2, 3]);

    const lint = await call('POST', `/api/broadcasts/${d['id']}/lint`);
    assert.equal(lint.status, 200, `/lint on a real paused row: ${lint.status} ${JSON.stringify(lint.body)} ; row=${JSON.stringify(await row())}`);

    const rv2 = (await call('GET', `/api/broadcasts/${d['id']}/review`)).body;
    const go = await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: rv2['contentDigest'], immediate: true });
    assert.equal(go.body['ok'], true, JSON.stringify(go.body));
    for (let i = 0; i < 5; i++) { await t.app.worker.drain(); await clock.advance(DAY); }
    await t.app.worker.drain();
    assert.equal((await row()).s, 'sent');
    for (const e of emails) assert.equal(listMail(e).length, 1, `${e} mailed exactly once`);
    assert.equal((await call('GET', `/api/broadcasts/${d['id']}`)).body['paced'].sent, 5);
  });
  it('/lint after the owner CLEARED the sender line in settings, on a real pause, a scheduled and a sending row (does the label CHECK 500?)', async () => {
    const d = (await call('POST', '/api/broadcasts', { subject: 'שניה', bodyText: BODY, audienceKind: 'all' })).body;
    assert.equal((await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'], immediate: true })).body['ok'], true);
    await t.app.worker.drain();
    const st = async () => (await admin(`SELECT status::text s FROM broadcasts WHERE id=$1`, [d['id']])).rows[0]!.s as string;
    const seen: string[] = [];
    const probe = async (label: string) => { const r = await call('POST', `/api/broadcasts/${d['id']}/lint`); seen.push(`${label}/${await st()}:${r.status}${r.status === 200 ? '' : ' ' + JSON.stringify(r.body)}`); return r.status; };
    const clear = await call('PATCH', '/api/settings', { senderIdentityLine: '' });
    seen.push(`settings-clear:${clear.status}`);
    await probe('after-first-window');
    await setOwner('disabled'); await clock.advance(DAY); await t.app.worker.drain(); await setOwner('active'); s = await signIn(t, shop);
    await probe('paused');
    // the resume itself with the sender line still cleared: a refusal, never a 500
    const rv3 = await call('GET', `/api/broadcasts/${d['id']}/review`);
    const go = await call('POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: rv3.body['contentDigest'], immediate: true });
    seen.push(`resume-with-cleared-sender:${go.status} ${JSON.stringify(go.body).slice(0, 120)}`);
    const bad = seen.filter((x) => /:5\d\d/.test(x));
    assert.deepEqual(bad, [], seen.join(' | '));
  });
});
