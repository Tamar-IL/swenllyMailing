/** Reports of a period: the days it covers, the numbers, what may be called best, and how much it reads. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { readFileSync } from 'node:fs';
import { connectSuperuser } from '../helpers/db.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { buckets, readPeriod, type Period } from '../../src/domain/reports/period.ts';
import { highlightsOf, numbersOf, type MailingRow, type Report } from '../../src/domain/reports/service.ts';

const NOW = new Date('2026-06-17T09:00:00.000Z');
const period = (range: string, from?: string, to?: string): Period => { const p = readPeriod({ range, from, to }, NOW); assert.ok(typeof p !== 'string', String(p)); return p; };

describe('the days of a report', () => {
  it('counts whole days in Israel, today included, and compares with as many days before', () => {
    const p = period('7');
    assert.deepEqual([p.from, p.to, p.days, p.previous], ['2026-06-11', '2026-06-17', 7, { from: '2026-06-04', to: '2026-06-10' }]);
    // 22:30 UTC is already tomorrow in Israel.
    const late = readPeriod({ range: '7' }, new Date('2026-06-17T22:30:00Z')) as Period;
    assert.equal(late.to, '2026-06-18');
    assert.deepEqual(period('year').previous, { from: '2025-01-01', to: '2025-06-17' });
    assert.deepEqual((readPeriod({ range: 'year' }, new Date('2028-02-29T09:00:00Z')) as Period).previous, { from: '2027-01-01', to: '2027-02-28' });
  });
  it('refuses what is not a period, by name', () => {
    const bad = (from: unknown, to: unknown) => readPeriod({ range: 'custom', from, to }, NOW);
    assert.deepEqual([bad('2026-06-05', '2026-06-01'), bad('2026-06-05', '2026-06-18'), bad('2026-02-30', '2026-03-05'), bad(undefined, '2026-06-01'), bad('2024-01-01', '2026-01-01'), readPeriod({ range: '14' }, NOW)],
      ['range_order', 'range_future', 'range_invalid', 'range_invalid', 'range_too_long', 'range_invalid']);
  });
  it('draws days, then weeks from Sunday, then months, and misses no day', () => {
    for (const p of [period('7'), period('30'), period('90'), period('year'), period('custom', '2025-11-20', '2026-06-01')]) {
      const b = buckets(p);
      assert.deepEqual([b[0]!.from, b.at(-1)!.to], [p.from, p.to]);
      for (let i = 1; i < b.length; i++) assert.equal(Date.parse(b[i]!.from) - Date.parse(b[i - 1]!.to), 86_400_000);
      assert.ok(b.length <= 31, String(b.length));
      if (p.grain === 'week') assert.ok(b.slice(1).every((x) => new Date(x.from).getUTCDay() === 0));
    }
    assert.deepEqual(buckets(period('custom', '2025-11-20', '2026-06-01')).slice(0, 3), [{ from: '2025-11-20', to: '2025-11-30' }, { from: '2025-12-01', to: '2025-12-31' }, { from: '2026-01-01', to: '2026-01-31' }]);
  });
});

describe('best and weakest', () => {
  const row = (id: string, sent: number, over: Partial<MailingRow> = {}): MailingRow => ({ id, subject: id, at: '', groupId: null, sent, delivered: sent, bounced: 0, complained: 0, unsubscribed: 0, fileRequests: 0, ...over });
  it('ranks by share, not by count', () => {
    const h = highlightsOf([row('big', 1000, { unsubscribed: 5, fileRequests: 30 }), row('small', 100, { unsubscribed: 2, fileRequests: 10 })]);
    assert.deepEqual([h.mostRequested, h.mostLeft], ['small', 'small']);
  });
  it('says nothing about a mailing that few got, a tie, a single one, or when nothing happened', () => {
    assert.equal(highlightsOf([row('tiny', 5, { unsubscribed: 3 }), row('a', 100), row('b', 100)]).mostLeft, null);
    assert.equal(highlightsOf([row('a', 100, { bounced: 2 }), row('b', 200, { bounced: 4 })]).mostBounced, null);
    assert.equal(highlightsOf([row('a', 100, { bounced: 2 })]).mostBounced, null);
    // Whoever complained is off the list, so they are already in `unsubscribed`: 3 of 100 left, not 6.
    assert.equal(highlightsOf([row('spam', 100, { unsubscribed: 3, complained: 3 }), row('left', 100, { unsubscribed: 4 })]).mostLeft, 'left');
    assert.deepEqual(highlightsOf([row('a', 100), row('b', 100)]), { mostRequested: null, mostLeft: null, mostBounced: null, ranked: 2, nobodyLeft: 2 });
  });
});

/** The people here are written past the triggers, so their moves come from the statement that filled the table for the people there were. */
const BACKFILL = /-- backfill:start([\s\S]*)-- backfill:end/.exec(readFileSync(new URL('../../../../db/migrations/0408_moves_and_fair_webhooks.sql', import.meta.url), 'utf8'))![1]!;

/** People and mailings straight into the tables: only the reading is under test here. */
async function seed(t: TestApp, tenant: TestTenant, people: number, mailings: { at: string; subject: string; group?: string }[]): Promise<string[]> {
  const c = await connectSuperuser(t.database);
  try {
    await c.query(`SET session_replication_role = replica`);
    await c.query(`INSERT INTO subscribers (tenant_id, email, status, consent_mode, unsubscribe_token, created_at, activated_at)
      SELECT $1::uuid, 'p' || i || '@reader.example', 'ACTIVE', 'double_opt_in', translate(rpad(md5($1::uuid::text || i), 26, 'a'), '0189', 'wxyz'), '2025-01-01', '2025-01-01' FROM generate_series(1, $2::int) i`, [tenant.id, people]);
    const ids: string[] = [];
    for (const m of mailings) {
      const b = await c.query<{ id: string }>(
        `INSERT INTO broadcasts (tenant_id, subject, body_text, status, lint_status, has_advertising_label, has_sender_identification, has_optout_instructions, materialized_at, started_at, completed_at, recipient_count, audience_kind, audience_group_id)
         VALUES ($1, $2, 'x', 'sent', 'pass', true, true, true, $3, $3, $3, $4, $5, $6) RETURNING id`, [tenant.id, m.subject, m.at, people, m.group ? 'group' : 'all', m.group ?? null]);
      ids.push(b.rows[0]!.id);
      await c.query(`INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email, status, queued_at, sent_at) SELECT tenant_id, $2, id, email, 'delivered', $3, $3 FROM subscribers WHERE tenant_id = $1`, [tenant.id, b.rows[0]!.id, m.at]);
    }
    return ids;
  } finally { await c.end(); }
}

describe('the reports', () => {
  let t: TestApp, a: TestTenant, b: TestTenant, sa: Session, sb: Session, ids: string[], group: string;
  before(async () => {
    t = await createTestApp({ label: 'reports', clock: manualClock(NOW) });
    a = await createTenant(t.db, 'alpha'); b = await createTenant(t.db, 'beta');
    sa = await signIn(t, a); sb = await signIn(t, b);
    group = (await api<{ group: { id: string } }>(t, sa, 'POST', '/api/groups', { name: 'צפת' })).body.group.id;
    ids = await seed(t, a, 60, [{ at: '2026-06-15T08:00:00Z', subject: 'השבוע' }, { at: '2026-06-12T08:00:00Z', subject: '=1+1', group }, { at: '2026-06-06T08:00:00Z', subject: 'שבוע קודם' }, { at: '2026-01-05T08:00:00Z', subject: 'ינואר' }]);
    await seed(t, b, 5, [{ at: '2026-06-15T08:00:00Z', subject: 'של בטא' }]);
    const c = await connectSuperuser(t.database);
    try {
      await c.query(`SET session_replication_role = replica`);
      const on = (n: number, set: string) => c.query(`UPDATE subscribers SET ${set} WHERE tenant_id = $1 AND email = $2`, [a.id, `p${n}@reader.example`]);
      const out = (i: number, n: number, status: string) => c.query(`UPDATE broadcast_recipients SET status = $3 WHERE broadcast_id = $1 AND email = $2`, [ids[i], `p${n}@reader.example`, status]);
      await on(1, `status = 'UNSUBSCRIBED', unsubscribed_at = '2026-06-16T08:00:00Z'`);      // within a week of the first two
      await on(2, `status = 'UNSUBSCRIBED', unsubscribed_at = '2026-06-10T20:59:00Z'`);      // 23:59 in Israel on the 10th: the period before
      await on(3, `activated_at = '2026-06-10T21:01:00Z'`);                                  // 00:01 on the 11th: this period
      await on(4, `status = 'BOUNCED', bounced_at = '2026-06-15T09:00:00Z'`);
      await out(0, 4, 'bounced'); await out(0, 5, 'complained'); await out(0, 6, 'sent'); await out(0, 7, 'skipped');
      await c.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) SELECT tenant_id, $2, id, 'manual', $3 FROM subscribers WHERE tenant_id = $1 AND email IN ('p1@reader.example','p3@reader.example','p8@reader.example')`, [a.id, group, NOW]);
      await c.query(`TRUNCATE subscriber_moves`); await c.query(BACKFILL);
    } finally { await c.end(); }
  });
  after(async () => { await t?.drop(); });
  const report = async (q: string, s = sa): Promise<Report> => { const r = await api<Report>(t, s, 'GET', `/api/reports${q}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

  it('adds up the mailings of the period, and only those', async () => {
    const r = await report('?range=7');
    assert.deepEqual(r.mailings.rows.map((x) => x.subject), ['השבוע', '=1+1']);
    assert.deepEqual(r.mailings.rows[0], { id: ids[0], subject: 'השבוע', at: '2026-06-15T08:00:00.000Z', groupId: null, sent: 59, delivered: 57, bounced: 1, complained: 1, unsubscribed: 1, fileRequests: 0 });
    assert.deepEqual(r.mailings.totals, { mailings: 2, sent: 119, delivered: 117, bounced: 1, complained: 1, unsubscribed: 1, fileRequests: 0 });
    assert.deepEqual([r.mailings.previous!.mailings, r.mailings.previous!.sent, r.mailings.previous!.unsubscribed], [1, 60, 1]);
    assert.deepEqual([r.highlights.mostLeft, r.highlights.mostBounced, r.highlights.mostRequested], [ids[0], ids[0], null]);
  });

  it('counts a person once in the totals, whatever number of mailings they left, asked or complained after', async () => {
    const c = await connectSuperuser(t.database), o = await createTenant(t.db, 'once'), so = await signIn(t, o);
    try {
      const sent = await seed(t, o, 4, [{ at: '2026-06-13T08:00:00Z', subject: '1' }, { at: '2026-06-14T08:00:00Z', subject: '2' }, { at: '2026-06-15T08:00:00Z', subject: '3' }]);
      await c.query(`SET session_replication_role = replica`);
      await c.query(`UPDATE subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = '2026-06-16T08:00:00Z' WHERE tenant_id = $1 AND email = 'p1@reader.example'`, [o.id]);
      await c.query(`UPDATE broadcast_recipients SET status = 'complained' WHERE broadcast_id = ANY($1::uuid[]) AND email = 'p2@reader.example'`, [sent.slice(1)]);
      await c.query(`INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result, trust_basis, state, lane_id, resolved_at, created_at) SELECT $1, gen_random_uuid(), gen_random_uuid(), 'p3@reader.example', 'pass', 'subscriber', 'granted', 'attachment', at, at FROM unnest(ARRAY['2026-06-15T09:00:00Z', '2026-06-16T09:00:00Z']::timestamptz[]) at`, [o.id]);
      await c.query(`INSERT INTO subscriber_moves (tenant_id, subscriber_id, kind, at) SELECT tenant_id, id, 'left', unsubscribed_at FROM subscribers WHERE tenant_id = $1 AND status = 'UNSUBSCRIBED'`, [o.id]);
      const r = await report('?range=7', so);
      assert.deepEqual(r.mailings.rows.map((x) => [x.unsubscribed, x.complained, x.fileRequests]), [[1, 1, 1], [1, 1, 1], [1, 0, 1]]);
      const { unsubscribed, complained, fileRequests } = r.mailings.totals;
      assert.deepEqual([unsubscribed, complained, fileRequests, r.growth.totals.left], [1, 1, 1, 1]);
    } finally { await c.end(); }
  });

  it('counts the list by the day in Israel, to the minute at both ends', async () => {
    const r = await report('?range=7');
    assert.deepEqual([r.growth.totals, r.growth.previous], [{ joined: 1, left: 1, bounced: 1 }, { joined: 0, left: 1, bounced: 0 }]);
    assert.deepEqual(r.growth.buckets.find((x) => x.joined), { from: '2026-06-11', to: '2026-06-11', joined: 1, left: 0, bounced: 0 });
    assert.equal(r.active, 57);
  });

  it('joined - left - bounced is the change in the number of active people, whatever each of them went through', async () => {
    // Status changes as the product writes them, with the trigger; one line a step: [person, day, new status].
    const c = await connectSuperuser(t.database), m = await createTenant(t.db, 'mixed'), sm = await signIn(t, m);
    const active = async () => Number((await c.query<{ n: string }>(`SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND status = 'ACTIVE' AND NOT is_test`, [m.id])).rows[0]!.n);
    const COL: Record<string, string> = { ACTIVE: 'activated_at', UNSUBSCRIBED: 'unsubscribed_at', BOUNCED: 'bounced_at' };
    const steps: [string, string, string][] = [
      ['stays', '05', 'ACTIVE'], ['returns', '05', 'ACTIVE'], ['bounces', '06', 'ACTIVE'], ['leaves', '06', 'ACTIVE'],        // before the period: 4 active
      ['returns', '12', 'UNSUBSCRIBED'], ['returns', '13', 'PENDING'], ['returns', '14', 'ACTIVE'],                           // left and came back
      ['never', '12', 'UNSUBSCRIBED'],                                                                                       // said no to the invitation
      ['bounces', '12', 'BOUNCED'], ['bounces', '13', 'UNSUBSCRIBED'],                                                       // stopped once, though two dates say so
      ['leaves', '14', 'UNSUBSCRIBED'], ['leaves', '15', 'BOUNCED'],
      ['quick', '15', 'ACTIVE'], ['quick', '15', 'UNSUBSCRIBED'], ['quick', '15', 'ACTIVE'], ['quick', '16', 'UNSUBSCRIBED'],  // twice within the period
      ['new', '16', 'ACTIVE'], ['waits', '16', 'PENDING'],
    ];
    try {
      await c.query('ALTER TABLE subscribers DISABLE TRIGGER USER'); await c.query('ALTER TABLE subscribers ENABLE TRIGGER record_subscriber_move');
      for (const [i, p] of [...new Set(steps.map((s) => s[0]))].entries()) await c.query(`INSERT INTO subscribers (tenant_id, email, status, consent_mode, unsubscribe_token, created_at, pending_expires_at) VALUES ($1, $2::text::citext, 'PENDING', 'double_opt_in', translate(rpad(md5($2::text), 26, 'a'), '0189', 'wxyz'), $3, '2027-01-01')`, [m.id, `${p}@mixed.example`, `2026-06-01T0${i}:00:00Z`]);
      let start = -1;
      for (const [p, day, status] of steps) {
        if (start < 0 && Number(day) > 10) start = await active();
        await c.query(`UPDATE subscribers SET status = $3::subscriber_status ${COL[status] ? `, ${COL[status]} = $4::timestamptz` : `, status_changed_at = $4::timestamptz`} WHERE tenant_id = $1 AND email = $2`, [m.id, `${p}@mixed.example`, status, `2026-06-${day}T08:00:00Z`]);
      }
      await c.query('ALTER TABLE subscribers ENABLE TRIGGER USER');
      const check = async () => { const g = (await report('?range=7', sm)).growth.totals; assert.equal(g.joined - g.left - g.bounced, (await active()) - start, JSON.stringify(g)); return g; };
      assert.equal(start, 4);
      assert.deepEqual(await check(), { joined: 4, left: 4, bounced: 1 });
      assert.deepEqual((await report('?range=7', sm)).growth.previous, { joined: 4, left: 0, bounced: 0 });
      // What the filled-in history says of the same people: each one's last stay, ended once.
      await c.query(`DELETE FROM subscriber_moves WHERE tenant_id = $1`, [m.id]);
      await c.query(BACKFILL.replace(/;\s*$/, ` AND s.tenant_id = '${m.id}';`));
      const kinds = await c.query<{ who: string; kinds: string }>(`SELECT split_part(s.email::text, '@', 1) AS who, string_agg(v.kind, ' ' ORDER BY v.at, v.id) AS kinds FROM subscriber_moves v JOIN subscribers s ON s.id = v.subscriber_id WHERE v.tenant_id = $1 GROUP BY 1 ORDER BY 1`, [m.id]);
      assert.deepEqual(kinds.rows.map((r) => [r.who, r.kinds]), [['bounces', 'joined bounced'], ['leaves', 'joined left'], ['new', 'joined'], ['quick', 'joined left'], ['returns', 'joined'], ['stays', 'joined']]);
    } finally { await c.end(); }
  });

  it('shows each group with what happened among its people', async () => {
    const r = await report('?range=7');
    assert.deepEqual(r.groups, { total: 1, rows: [{ id: group, name: 'צפת', archived: false, active: 2, joined: 1, left: 1, bounced: 0, mailings: 1 }] });
  });

  it('keeps to its own account, and refuses a period that is not one', async () => {
    const r = await report('?range=30', sb);
    assert.deepEqual([r.mailings.rows.map((x) => x.subject), r.active, r.groups.total], [['של בטא'], 5, 0]);
    assert.equal((await api<{ error: string }>(t, sa, 'GET', '/api/reports?range=custom&from=2026-06-05&to=2026-06-01')).body.error, 'range_order');
    assert.equal((await api<{ error: string }>(t, sa, 'GET', '/api/reports/export.csv?part=people')).body.error, 'part_invalid');
  });

  it('downloads the same numbers, with no cell a spreadsheet would run, and no reader\'s address', async () => {
    const get = async (part: string) => { const r = await t.app.http.inject({ method: 'GET', url: `/api/reports/export.csv?part=${part}&range=7`, headers: { cookie: sa.cookie } }); assert.equal(r.statusCode, 200); return r; };
    const m = await get('mailings');
    assert.match(String(m.headers['content-disposition']), /report-mailings-2026-06-11-2026-06-17\.csv/);
    const lines = m.body.split('\r\n');
    assert.equal(lines[1], 'השבוע,2026-06-15,59,57,1,1,1,0');
    assert.ok(lines[2]!.startsWith("'=1+1,"));
    assert.equal((await get('growth')).body.trim().split('\r\n').length, 8);
    assert.ok((await get('groups')).body.includes('צפת,2,1,1,0,1'));
    for (const p of ['mailings', 'growth', 'groups']) assert.doesNotMatch((await get(p)).body, /@/);
  });

  it('counts outcomes from the index alone, and does not start from everybody who was written to', async () => {
    const c = await connectSuperuser(t.database);
    try {
      // Years of older requests: with a handful of rows any index will do, and the choice says nothing.
      await c.query('SET session_replication_role = replica');
      await c.query(`INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result, trust_basis, state, lane_id, resolved_at, created_at)
        SELECT $1, gen_random_uuid(), gen_random_uuid(), 'old'||i||'@reader.example', 'pass', 'subscriber', 'granted', 'public_link', d, d FROM generate_series(1, 5000) i, LATERAL (SELECT timestamptz '2023-01-01' + i * interval '3 hours' AS d) x`, [a.id]);
      await c.query('VACUUM ANALYZE broadcast_recipients'); await c.query('ANALYZE subscribers'); await c.query('ANALYZE file_requests');
    } finally { await c.end(); }
    const plans = await t.db.withTenant(a.id, async (tx) => {
      await tx.query('SET LOCAL enable_seqscan = off');
      const seen: string[] = [];
      const spy = { query: async (sql: string, args: unknown[]) => { seen.push(((await tx.query<Record<string, string>>(`EXPLAIN ${sql}`, args)).rows).map((r) => r['QUERY PLAN']).join('\n')); return tx.query(sql, args); } } as unknown as typeof tx;
      await numbersOf(spy, a.id, ids);
      return seen;
    });
    assert.match(plans[0]!, /Index Only Scan using broadcast_recipients_by_broadcast/);
    assert.match(plans[2]!, /subscribers_left_at/);
    assert.match(plans[3]!, /file_requests_granted_at/);
  });
});
