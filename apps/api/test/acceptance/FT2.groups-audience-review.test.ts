/**
 * FT-2 Phase 2 — groups API, group audiences, and review-bound commits, driven through the REAL
 * HTTP routes. Includes AC-S4 for groups (the send log is joined against the consent log when the
 * audience is a group) and the digest/lock rules of doc 20 4.1.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender, subscribeAndConfirm, broadcastRecipients, outboundSends } from '../helpers/broadcast.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import type { DashboardRoute } from '../../src/http/kernel.ts';
import { API_ROUTES } from '../../src/http/routes.manifest.ts';

type Err = { error?: string; [k: string]: unknown };
type Group = { id: string; name: string; ownerSaved: boolean; contentDigest?: string };
type Draft = { id: string; contentDigest: string; contentVersion: number; status: string };
type Preview = { reviewDigest: string; effect: Record<string, number> };

const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';

describe('FT-2 groups, group audiences and review-bound commits', () => {
  let t: TestApp;
  let shop: TestTenant;
  let other: TestTenant;
  let s: Session;
  let so: Session;
  const subs: Record<string, string> = {};

  const mkGroup = async (name: string, sess = s) => (await api<{ group: Group }>(t, sess, 'POST', '/api/groups', { name })).body.group;
  const addMembers = async (groupId: string, ids: string[], sess = s) => {
    const p = await api<Preview>(t, sess, 'POST', `/api/groups/${groupId}/members/preview`, { add: ids, remove: [] });
    assert.equal(p.status, 200);
    return api<Err>(t, sess, 'POST', `/api/groups/${groupId}/members`, { add: ids, remove: [], reviewDigest: p.body.reviewDigest });
  };
  const mkDraft = (extra: Record<string, unknown> = {}) =>
    api<Draft>(t, s, 'POST', '/api/broadcasts', { subject: 'מבצע', bodyText: BODY, ...extra }).then((r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; });
  const schedule = (id: string, contentDigest: unknown, extra: Record<string, unknown> = {}) =>
    api<Record<string, unknown>>(t, s, 'POST', `/api/broadcasts/${id}/schedule`, { ...(contentDigest === undefined ? {} : { contentDigest }), immediate: true, ...extra });
  const jobsFor = async (id: string) => (await t.db.withSystem((tx) => tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM jobs WHERE payload->>'broadcastId' = $1`, [id]))).rows[0]!.n;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'ft2grp' });
    shop = await createTenant(t.db, 'shop');
    other = await createTenant(t.db, 'other');
    await configureSender(t.db, shop.id);
    await configureSender(t.db, other.id);
    for (const n of ['a', 'b', 'c']) subs[n] = await subscribeAndConfirm(t, shop, `${n}@shop.example`, n);
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'pend@shop.example', body: 'הצטרפות', messageId: '<pend>' });
    subs['pend'] = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(`SELECT id FROM subscribers WHERE email='pend@shop.example'::citext`))).rows[0]!.id;
    subs['x'] = await subscribeAndConfirm(t, other, 'x@other.example', 'x');
    s = await signIn(t, shop);
    so = await signIn(t, other);
  });
  after(async () => { await t?.drop(); });

  describe('groups API', () => {
    it('creates, lists, renames; reserved and malformed names are refused; a duplicate is 409', async () => {
      const g = await mkGroup('לקוחות VIP');
      assert.equal(g.ownerSaved, true, 'an owner-created group is owner-saved');
      assert.equal((await mkGroup('כללי')).name, 'כללי');
      for (const bad of ['כל הנרשמים', 'All customers', '', 'x'.repeat(41)]) {
        const r = await api<Err>(t, s, 'POST', '/api/groups', { name: bad });
        assert.equal(r.status, 400, bad);
      }
      assert.equal((await api<Err>(t, s, 'POST', '/api/groups', { name: 'לקוחות VIP' })).status, 409);
      const ren = await api<{ group: Group }>(t, s, 'PATCH', `/api/groups/${g.id}`, { name: 'חברים' });
      assert.equal(ren.body.group.name, 'חברים');
      const list = await api<{ groups: Group[] }>(t, s, 'GET', '/api/groups');
      assert.ok(list.body.groups.some((x) => x.name === 'חברים'));
    });

    it('membership: unknown, cross-tenant and overlapping ids are refused; effect counts are honest', async () => {
      const g = await mkGroup('חברי מועדון');
      for (const ids of [[subs['x']!], ['00000000-0000-4000-8000-000000000000'], ['not-a-uuid']]) {
        const r = await api<Err>(t, s, 'POST', `/api/groups/${g.id}/members/preview`, { add: ids, remove: [] });
        assert.equal(r.status, 400, JSON.stringify(ids));
      }
      assert.equal((await api<Err>(t, s, 'POST', `/api/groups/${g.id}/members/preview`, { add: [subs['a']], remove: [subs['a']] })).status, 400);
      const p = await api<Preview>(t, s, 'POST', `/api/groups/${g.id}/members/preview`, { add: [subs['a'], subs['pend']], remove: [] });
      assert.equal(p.body.effect['added'], 2);
      assert.equal(p.body.effect['addPending'], 1);
      assert.equal((await addMembers(g.id, [subs['a']!, subs['pend']!])).status, 200);
      const again = await api<Preview>(t, s, 'POST', `/api/groups/${g.id}/members/preview`, { add: [subs['a']], remove: [] });
      assert.equal(again.body.effect['alreadyIn'], 1);
      const members = await api<{ members?: unknown[]; total?: number }>(t, s, 'GET', `/api/groups/${g.id}/members`);
      assert.equal(members.status, 200);
    });

    it('a membership commit with a missing digest is 400 and with a stale one is 409 (nothing changes)', async () => {
      const g = await mkGroup('דיגסט');
      assert.equal((await api<Err>(t, s, 'POST', `/api/groups/${g.id}/members`, { add: [subs['a']], remove: [] })).status, 400);
      const p = await api<Preview>(t, s, 'POST', `/api/groups/${g.id}/members/preview`, { add: [subs['a'], subs['b']], remove: [] });
      // The owner's screen showed {a,b}; they commit {a} only: not what was reviewed.
      const r = await api<Err>(t, s, 'POST', `/api/groups/${g.id}/members`, { add: [subs['a']], remove: [], reviewDigest: p.body.reviewDigest });
      assert.equal(r.status, 409);
      assert.equal(r.body.error, 'review_changed');
      const n = await t.db.withTenant(shop.id, (tx) => tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM group_members WHERE group_id=$1`, [g.id]));
      assert.equal(n.rows[0]!.n, '0');
    });

    it('an assistant-proposed (unsaved) group cannot be a membership target or an audience until the owner saves it', async () => {
      const gid = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
        `INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at, created_at)
         VALUES ($1,'הצעה','assistant',NULL,$2) RETURNING id`, [shop.id, t.clock.now()]))).rows[0]!.id;
      assert.equal((await api<Err>(t, s, 'POST', `/api/groups/${gid}/members/preview`, { add: [subs['a']], remove: [] })).status, 409);
      const d = await mkDraft();
      assert.equal((await api<Err>(t, s, 'PATCH', `/api/broadcasts/${d.id}`, { audienceKind: 'group', audienceGroupId: gid })).status, 409);
      const got = await api<{ group: Group }>(t, s, 'GET', `/api/groups/${gid}`);
      assert.equal(got.body.group.ownerSaved, false);
      assert.equal((await api<Err>(t, s, 'POST', `/api/groups/${gid}/save`, { contentDigest: 'f'.repeat(64) })).status, 409);
      assert.equal((await api<Err>(t, s, 'POST', `/api/groups/${gid}/save`, {})).status, 400);
      const saved = await api<{ group: Group }>(t, s, 'POST', `/api/groups/${gid}/save`, { contentDigest: got.body.group.contentDigest });
      assert.equal(saved.status, 200);
      assert.equal(saved.body.group.ownerSaved, true);
      assert.equal((await addMembers(gid, [subs['a']!])).status, 200);
    });

    it('AC-S4 for groups, tenant side: another tenant cannot read, write, or reference this tenant\'s group', async () => {
      const g = await mkGroup('פרטי');
      for (const [m, u, b] of [
        ['GET', `/api/groups/${g.id}`], ['PATCH', `/api/groups/${g.id}`, { name: 'x' }],
        ['GET', `/api/groups/${g.id}/members`], ['POST', `/api/groups/${g.id}/members/preview`, { add: [subs['x']], remove: [] }],
        ['POST', `/api/groups/${g.id}/members`, { add: [], remove: [], reviewDigest: 'f'.repeat(64) }],
        ['POST', `/api/groups/${g.id}/archive`], ['DELETE', `/api/groups/${g.id}`],
      ] as const) {
        const r = await api<Err>(t, so, m, u, b);
        assert.equal(r.status, 404, `${m} ${u}`);
      }
      // The other tenant's DRAFT cannot name it; and the composite FK refuses it below the API too.
      const od = await api<Draft>(t, so, 'POST', '/api/broadcasts', { subject: 'x', bodyText: BODY });
      const viaApi = await api<Err>(t, so, 'PATCH', `/api/broadcasts/${od.body.id}`, { audienceKind: 'group', audienceGroupId: g.id });
      assert.ok(viaApi.status === 404 || viaApi.status === 409 || viaApi.status === 400, `status ${viaApi.status}`);
      await assert.rejects(t.db.withSystem((tx) => tx.query(
        `UPDATE broadcasts SET audience_kind='group', audience_group_id=$2 WHERE tenant_id=$1 AND id=$3`, [other.id, g.id, od.body.id])));
      const still = await api<{ group: Group }>(t, s, 'GET', `/api/groups/${g.id}`);
      assert.equal(still.status, 200);
    });
  });

  describe('owner-only commits', () => {
    it('a member (not owner) session is refused 403 on every new commit route', async () => {
      const m = await signIn(t, shop, { email: 'member@shop.example' });
      const admin = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
      await admin.connect();
      try { await admin.query(`UPDATE tenant_members SET role='member' WHERE tenant_id=$1 AND user_id=$2`, [shop.id, m.userId]); } finally { await admin.end(); }
      const g = await mkGroup('חברים בלבד');
      const d = await mkDraft({ audienceKind: 'all' });
      const cases = [
        ['POST', '/api/groups', { name: 'אסור' }], ['PATCH', `/api/groups/${g.id}`, { name: 'אסור' }],
        ['POST', `/api/groups/${g.id}/members/preview`, { add: [subs['a']], remove: [] }],
        ['POST', `/api/groups/${g.id}/members`, { add: [subs['a']], remove: [], reviewDigest: 'f'.repeat(64) }],
        ['POST', `/api/groups/${g.id}/save`, { contentDigest: 'f'.repeat(64) }], ['DELETE', `/api/groups/${g.id}`],
        ['POST', '/api/templates', { name: 'x', subject: 's', bodyText: BODY }],
        ['POST', '/api/test-sends', { source: 'neutral' }],
        ['POST', '/api/broadcasts', { subject: 's', bodyText: BODY }], ['PATCH', `/api/broadcasts/${d.id}`, { subject: 'x' }],
        ['POST', `/api/broadcasts/${d.id}/acknowledge-warnings`, { contentDigest: d.contentDigest }],
        ['POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest }],
        ['POST', `/api/broadcasts/${d.id}/send-lock`, { contentDigest: d.contentDigest }],
      ] as const;
      assert.equal((await api<Err>(t, m, 'GET', '/api/test-sends/addresses')).status, 403, 'GET /test-sends/addresses');
      for (const [method, url, body] of cases) {
        const r = await api<Err>(t, m, method, url, body);
        assert.equal(r.status, 403, `${method} ${url}`);
      }
      const ts = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
        `INSERT INTO test_sends (tenant_id, source_kind, requested_by, requested_by_user_id, requested_at, sent_at)
         VALUES ($1,'neutral','user',$2,$3,$3) RETURNING id`, [shop.id, s.userId, t.clock.now()]))).rows[0]!.id;
      assert.equal((await api<Err>(t, m, 'POST', `/api/test-sends/${ts}/confirm`, {})).status, 403);
    });
  });

  describe('audience and the send gate', () => {
    let vip: Group;
    before(async () => {
      vip = await mkGroup('שולחים כאן');
      await addMembers(vip.id, [subs['a']!, subs['pend']!]);
    });

    it('with an owner-saved group present the audience must be chosen: audience_unchosen, nothing sent, still a draft', async () => {
      const d = await mkDraft();
      const r = await schedule(d.id, d.contentDigest);
      assert.equal(r.body['ok'], false);
      assert.equal(r.body['reason'], 'audience_unchosen');
      assert.equal(await jobsFor(d.id), '0');
      assert.equal((await api<{ status: string }>(t, s, 'GET', `/api/broadcasts/${d.id}`)).body.status, 'draft');
    });

    it('a group audience mails ONLY its confirmed members, a subset of "all"; the send log joins to consent (AC-S4)', async () => {
      const d = await mkDraft({ audienceKind: 'group', audienceGroupId: vip.id });
      const r = await schedule(d.id, d.contentDigest);
      assert.equal(r.body['ok'], true, JSON.stringify(r.body));
      await t.app.worker.drain();
      const rec = (await broadcastRecipients(t.db, shop.id, d.id)).map((x) => x.email);
      assert.deepEqual(rec, ['a@shop.example'], 'the PENDING member and every non-member are excluded');
      const orphans = await t.db.withTenant(shop.id, (tx) => tx.query<{ email: string }>(
        `SELECT o.email::text AS email FROM outbound_sends o WHERE o.message_class='broadcast'
            AND NOT EXISTS (SELECT 1 FROM consent_records c WHERE c.tenant_id=o.tenant_id AND c.email=o.email AND c.state='confirmed')`));
      assert.deepEqual(orphans.rows, []);

      const all = await mkDraft({ audienceKind: 'all' });
      assert.equal((await schedule(all.id, all.contentDigest)).body['ok'], true);
      await t.app.worker.drain();
      const allRec = new Set((await broadcastRecipients(t.db, shop.id, all.id)).map((x) => x.email));
      assert.ok(rec.every((e) => allRec.has(e)), 'recipients(group) is a subset of recipients(all)');
      assert.ok(allRec.size > rec.length);
      const sends = (await outboundSends(t.db, shop.id)).filter((x) => x.messageClass === 'broadcast');
      assert.ok(!sends.some((x) => x.email === 'pend@shop.example'));
    });

    it('an empty or archived group refuses the send; a group removed from under a draft clears its choice', async () => {
      const empty = await mkGroup('ריקה');
      const d = await mkDraft({ audienceKind: 'group', audienceGroupId: empty.id });
      assert.equal((await schedule(d.id, d.contentDigest)).body['reason'], 'audience_empty');
      const g2 = await mkGroup('לארכיון');
      await addMembers(g2.id, [subs['b']!]);
      const d2 = await mkDraft({ audienceKind: 'group', audienceGroupId: g2.id });
      assert.equal((await api<Err>(t, s, 'POST', `/api/groups/${g2.id}/archive`)).status, 200);
      const r2 = await schedule(d2.id, d2.contentDigest);
      assert.equal(r2.body['ok'], false);
      assert.equal(r2.body['reason'], 'audience_group_unusable');
      const del = await api<Err>(t, s, 'DELETE', `/api/groups/${empty.id}`);
      assert.equal(del.status, 200);
      const after = (await t.db.withTenant(shop.id, (tx) => tx.query<{ k: string | null; g: string | null }>(
        `SELECT audience_kind::text AS k, audience_group_id AS g FROM broadcasts WHERE id=$1`, [d.id]))).rows[0]!;
      assert.deepEqual(after, { k: null, g: null });
    });

    it('a group that a SENT broadcast used cannot be deleted (group_in_use); archive is the remedy', async () => {
      const r = await api<Err>(t, s, 'DELETE', `/api/groups/${vip.id}`);
      assert.equal(r.status, 409);
      assert.equal(r.body.error, 'group_in_use');
    });
  });

  describe('review-bound commits (doc 20 4.1)', () => {
    it('a missing digest is 400 and nothing is queued', async () => {
      const d = await mkDraft({ audienceKind: 'all' });
      const r = await schedule(d.id, undefined);
      assert.equal(r.status, 400);
      assert.equal(await jobsFor(d.id), '0');
    });

    it('a change between review and commit is 409, no job, still a draft; the edit bumped content_version', async () => {
      const d = await mkDraft({ audienceKind: 'all' });
      const edit = await api<Draft>(t, s, 'PATCH', `/api/broadcasts/${d.id}`, { bodyText: BODY + ' תוספת' });
      assert.equal(edit.body.contentVersion, d.contentVersion + 1);
      assert.notEqual(edit.body.contentDigest, d.contentDigest);
      const stale = await schedule(d.id, d.contentDigest);
      assert.equal(stale.status, 409);
      assert.equal(stale.body['error'], 'content_changed');
      assert.equal(await jobsFor(d.id), '0');
      assert.equal((await api<{ status: string }>(t, s, 'GET', `/api/broadcasts/${d.id}`)).body.status, 'draft');
      assert.equal((await schedule(d.id, edit.body.contentDigest)).body['ok'], true);
    });

    it('the send modal LOCK: set on review, cleared by any content change at the database; a stale lock digest is 409', async () => {
      const d = await mkDraft({ audienceKind: 'all' });
      const rev = await api<{ contentDigest: string }>(t, s, 'GET', `/api/broadcasts/${d.id}/review`);
      assert.equal(rev.body.contentDigest, d.contentDigest);
      assert.equal((await api<Err>(t, s, 'POST', `/api/broadcasts/${d.id}/send-lock`, {})).status, 400);
      assert.equal((await api<Err>(t, s, 'POST', `/api/broadcasts/${d.id}/send-lock`, { contentDigest: 'a'.repeat(64) })).status, 409);
      assert.equal((await api<Err>(t, s, 'POST', `/api/broadcasts/${d.id}/send-lock`, { contentDigest: d.contentDigest })).status, 200);
      const locked = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ l: Date | null }>(`SELECT send_locked_at AS l FROM broadcasts WHERE id=$1`, [d.id]))).rows[0]!.l;
      assert.ok(await locked());
      const refused = await api<Err>(t, s, 'PATCH', `/api/broadcasts/${d.id}`, { subject: 'נושא אחר' });
      assert.deepEqual([refused.status, refused.body['error']], [409, 'broadcast_locked'], 'the lock makes the draft read-only server side');
      assert.ok(await locked(), 'a refused edit leaves the lock alone');
      assert.equal((await api<{ subject: string }>(t, s, 'GET', `/api/broadcasts/${d.id}`)).body.subject, (d as unknown as { subject: string }).subject, 'and the text unchanged');
      assert.equal((await api(t, s, 'DELETE', `/api/broadcasts/${d.id}/send-lock`)).status, 200);
      assert.equal((await api(t, s, 'PATCH', `/api/broadcasts/${d.id}`, { subject: 'נושא אחר' })).status, 200, 'released: editing works again');
      // A change that reaches the database by another path still drops a lock (trigger), and with it the digest.
      const rev2 = await api<{ contentDigest: string }>(t, s, 'GET', `/api/broadcasts/${d.id}/review`);
      await api(t, s, 'POST', `/api/broadcasts/${d.id}/send-lock`, { contentDigest: rev2.body.contentDigest });
      assert.ok(await locked());
      await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE broadcasts SET subject = subject || '!' WHERE id=$1`, [d.id]));
      assert.equal(await locked(), null, 'a content change that bypasses the route drops the lock at the database');
      const d2 = await mkDraft({ audienceKind: 'all' });
      await api(t, s, 'POST', `/api/broadcasts/${d2.id}/send-lock`, { contentDigest: d2.contentDigest });
      assert.equal((await api<Err>(t, s, 'DELETE', `/api/broadcasts/${d2.id}/send-lock`)).status, 200);
    });

    it('the database bumps the version and drops acknowledgement on a content change, and freezes content after draft', async () => {
      const d = await mkDraft({ audienceKind: 'all' });
      await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE broadcasts SET lint_warnings_acknowledged=true WHERE id=$1`, [d.id]));
      await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE broadcasts SET body_text=body_text||'!' WHERE id=$1`, [d.id]));
      const row = (await t.db.withTenant(shop.id, (tx) => tx.query<{ v: number; a: boolean }>(`SELECT content_version AS v, lint_warnings_acknowledged AS a FROM broadcasts WHERE id=$1`, [d.id]))).rows[0]!;
      assert.equal(row.v, d.contentVersion + 1);
      assert.equal(row.a, false);
      await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE broadcasts SET content_version=99 WHERE id=$1 AND content_version<99`, [d.id])).then(async () => {
        const v = (await t.db.withTenant(shop.id, (tx) => tx.query<{ v: number }>(`SELECT content_version AS v FROM broadcasts WHERE id=$1`, [d.id]))).rows[0]!.v;
        assert.equal(v, row.v, 'the version cannot be set by hand');
        throw new Error('forced');
      }), /forced/);
      const sent = await mkDraft({ audienceKind: 'all' });
      assert.equal((await schedule(sent.id, sent.contentDigest)).body['ok'], true);
      await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE broadcasts SET subject='שונה' WHERE id=$1`, [sent.id])));
    });

    it('there is no draft revert: no revisions table and no revert route (R4)', async () => {
      assert.ok(!API_ROUTES.some((r) => /revert|revision/i.test(r.url)));
      const r = await t.db.withSystem((tx) => tx.query(`SELECT 1 FROM information_schema.tables WHERE table_name ILIKE '%revision%'`));
      assert.equal(r.rowCount, 0);
    });

    it('every manifest route marked review: digest refuses a missing digest (400) and a wrong one (409/4xx) for the caller\'s own row', async () => {
      const digestRoutes = API_ROUTES.filter((r): r is DashboardRoute => r.auth === 'session' && r.review === 'digest');
      assert.ok(digestRoutes.length >= 5);
      for (const r of digestRoutes) {
        const own = r.url.includes(':id');
        if (!own) continue;
        const id = await ownIdFor(r.resource);
        const url = r.url.replace(':id', id);
        const missing = await api<Err>(t, s, r.method, url, {});
        assert.equal(missing.status, 400, `${r.method} ${r.url} without a digest`);
        assert.equal(missing.body.error, 'digest_required', `${r.method} ${r.url}`);
        const wrong = await api<Err>(t, s, r.method, url, { ...(r.url.endsWith('/members') ? { add: [], remove: [], reviewDigest: '0'.repeat(64) } : r.resource === 'automation' || r.resource === 'import' ? { reviewDigest: '0'.repeat(64) } : { contentDigest: '0'.repeat(64) }) });
        assert.ok(wrong.status === 409 || wrong.status === 400, `${r.method} ${r.url} wrong digest -> ${wrong.status}`);
        assert.notEqual(wrong.status, 200, `${r.method} ${r.url} accepted a wrong digest`);
        // The batch is in the right state, so only the digest can be the reason.
        if (r.resource === 'import') assert.equal(wrong.body.error, 'review_changed', r.url);
      }
    });

    async function ownIdFor(kind: string | undefined): Promise<string> {
      if (kind === 'broadcast') return (await mkDraft({ audienceKind: 'all' })).id;
      if (kind === 'group') return (await mkGroup(`g-${Math.random().toString(36).slice(2, 8)}`)).id;
      if (kind === 'template') {
        const r = await api<{ template: { id: string } }>(t, s, 'POST', '/api/templates', { name: `t-${Math.random().toString(36).slice(2, 8)}`, subject: 'נושא', bodyText: BODY });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        return r.body.template.id;
      }
      if (kind === 'automation') {
        const r = await api<{ automation: { id: string } }>(t, s, 'POST', '/api/automations', { name: `a-${Math.random().toString(36).slice(2, 8)}`, trigger: { kind: 'subscribed' } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        return r.body.automation.id;
      }
      if (kind === 'import') {
        return (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
          `INSERT INTO import_batches (tenant_id, source, status, mapping, staged_expires_at) VALUES ($1,'file_csv','mapped','{"email":0}', $2) RETURNING id`,
          [shop.id, new Date(t.clock.now().getTime() + 86_400_000)]))).rows[0]!.id;
      }
      throw new Error(`no fixture for ${kind}`);
    }
  });
});
