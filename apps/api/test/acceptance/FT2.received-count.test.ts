/**
 * QA 76 / critic 77 P2-m4: "already received" has ONE definition (domain/broadcast/received.ts). A recipient whose
 * mail bounced or drew a complaint DID receive it from us; the screen, the pause email and the cancel result must
 * say the same number, and a paused send whose first recipients bounced must never read "nothing was sent".
 */
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { countHandedOver, HANDED_OVER_STATUSES } from '../../src/domain/broadcast/received.ts';

type R = Record<string, any>;
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';

describe('one definition of "already received"', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session; let id: string;
  const admin = async (sql: string, args: unknown[] = []) => {
    const c = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
    await c.connect();
    try { return await c.query(sql, args); } finally { await c.end(); }
  };

  before(async () => {
    assert.ok(clusterIsUp());
    clock = manualClock('2026-09-08T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2recv', clock });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    for (let i = 1; i <= 6; i++) await subscribeAndConfirm(t, shop, `r${i}@shop.example`, `r${i}`);
    // The seeding's confirmations count against the limit (send-limits.test.ts); this walk starts from an unused day.
    await t.db.withSystem((tx) => tx.query('DELETE FROM outbound_handoffs'));
    // Six a day: one is kept for confirmations and notices, so the mailing gets five.
    await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET daily_send_budget = 6 WHERE id = $1`, [shop.id]));
    s = await signIn(t, shop);
    const d = (await api<R>(t, s, 'POST', '/api/broadcasts', { subject: 'מבצע', bodyText: BODY, audienceKind: 'all' })).body;
    assert.equal((await api<R>(t, s, 'POST', `/api/broadcasts/${d['id']}/schedule`, { contentDigest: d['contentDigest'], immediate: true })).body['ok'], true);
    await t.app.worker.drain();
    id = d['id'];
    // 5 left the building, 1 is still queued. Then the delivery events arrive: delivered, bounced, complained.
    const ids = (await admin(`SELECT id FROM broadcast_recipients WHERE broadcast_id=$1 AND status='sent' ORDER BY id`, [id])).rows.map((r) => r.id);
    assert.equal(ids.length, 5, 'premise: five were sent in the first window');
    await admin(`UPDATE broadcast_recipients SET status='delivered' WHERE id=$1`, [ids[0]]);
    await admin(`UPDATE broadcast_recipients SET status='bounced' WHERE id=$1`, [ids[1]]);
    await admin(`UPDATE broadcast_recipients SET status='complained' WHERE id=$1`, [ids[2]]);
  });
  after(async () => { await t?.drop(); });

  it('the screen (list and detail), the shared count and the cancel result all say 5, not the old sent+delivered 3', async () => {
    const detail = (await api<R>(t, s, 'GET', `/api/broadcasts/${id}`)).body;
    assert.equal(detail['paced'].sent, 5, 'bounced and complained recipients did receive it from us');
    const listed = (await api<R>(t, s, 'GET', '/api/broadcasts')).body['rows'].find((r: R) => r.id === id);
    assert.equal(listed.paced.sent, 5);
    assert.equal(await t.db.withTenant(shop.id, (tx) => countHandedOver(tx, shop.id, id)), 5, 'the count the pause email uses');
    assert.equal(detail['outcomes'].sent, 3, 'the per-outcome `sent` keeps its own meaning (sent + delivered)');
    assert.deepEqual([detail['resumable'], detail['alreadyReceived'], detail['remaining']], [false, 5, 1]);
    const lrow = (await api<R>(t, s, 'GET', '/api/broadcasts')).body['rows'].find((r: R) => r.id === id);
    assert.deepEqual([lrow.resumable, lrow.alreadyReceived, lrow.remaining], [false, 5, 1]);
    const rev = (await api<R>(t, s, 'GET', `/api/broadcasts/${id}/review`)).body;
    assert.deepEqual([rev['resumable'], rev['alreadyReceived'], rev['remaining']], [false, 5, 1]);
    const cancelled = (await api<R>(t, s, 'POST', `/api/broadcasts/${id}/cancel`)).body;
    assert.equal(cancelled['alreadySent'], 5);
  });

  it('every surface reads the definition from received.ts: no second copy of the status list in the source', () => {
    const files = ['jobs/handlers/sendBroadcast.ts', 'domain/broadcast/compose.ts', 'domain/dashboard/broadcasts.ts', 'domain/billing/account.ts'];
    for (const f of files) {
      const src = readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8');
      assert.ok(!/'sent'\s*,\s*'delivered'\s*,\s*'bounced'\s*,\s*'complained'/.test(src), `${f} carries its own copy of the list`);
    }
    const pause = readFileSync(new URL('../../src/jobs/handlers/sendBroadcast.ts', import.meta.url), 'utf8');
    assert.match(pause, /sentCount: handedOver/, 'the pause email counts with countHandedOver');
    assert.deepEqual([...HANDED_OVER_STATUSES], ['sent', 'delivered', 'bounced', 'complained']);
  });
});
