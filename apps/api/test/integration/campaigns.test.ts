/**
 * The campaigns screen's server side: tabs, search, filters, pages, private names, folders, archive, and deleting a draft
 * while something else is happening to it.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectSuperuser, clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { broadcastById, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { listCampaigns, type CampaignPage, type CampaignRow } from '../../src/domain/dashboard/campaigns.ts';
import { checkFixture } from '../../../web/test/helpers/contract.ts';
import type { BulkResult } from '../../src/domain/broadcast/campaigns.ts';

const BODY = 'שלום לכולם,\n\nפרטים על שעות הפתיחה החדשות בחנות.';
type Err = { error: string } & Record<string, unknown>;

describe('campaigns', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let other: TestTenant; let s: Session; let so: Session;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-11-10T09:00:00.000Z');
    t = await createTestApp({ label: 'campaigns', clock, assistant: true });
    shop = await createTenant(t.db, 'shop'); other = await createTenant(t.db, 'other');
    await configureSender(t.db, shop.id); await configureSender(t.db, other.id);
    s = await signIn(t, shop); so = await signIn(t, other);
    await subscribeAndConfirm(t, shop, 'reader@reader.example');
    await subscribeAndConfirm(t, other, 'reader2@reader.example');
  });
  after(async () => { await t?.drop(); });

  const list = async (query = '', as = s): Promise<CampaignPage> => {
    const r = await api<CampaignPage>(t, as, 'GET', `/api/campaigns${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    checkFixture('GET', '/api/campaigns', r.body); // the screen's own fixtures are held to the same shape
    return r.body;
  };
  const draft = async (subject: string, extra: Record<string, unknown> = {}, as = s): Promise<string> => {
    const r = await api<{ id: string }>(t, as, 'POST', '/api/broadcasts', { subject, bodyText: BODY, ...extra });
    assert.ok(r.status < 300, JSON.stringify(r.body)); return r.body.id;
  };
  const bulk = (body: object, as = s) => api<BulkResult & Err>(t, as, 'POST', '/api/campaigns/bulk', body);
  const digestOf = async (id: string) => (await api<{ contentDigest: string }>(t, s, 'GET', `/api/broadcasts/${id}/review`)).body.contentDigest;
  /** 200 only when the send gate really accepted (it answers a refusal as 200 with `ok: false`). */
  const schedule = async (id: string, body: { contentDigest?: string; immediate?: boolean; at?: string } = {}): Promise<{ status: number; body: unknown }> => {
    const r = await api<{ ok?: boolean }>(t, s, 'POST', `/api/broadcasts/${id}/schedule`, { contentDigest: body.contentDigest ?? await digestOf(id), ...body });
    return { status: r.status === 200 && r.body.ok !== true ? 422 : r.status, body: r.body };
  };
  const audits = (id: string) => t.db.withTenant(shop.id, async (tx) => (await tx.query<{ action: string; detail: string }>(
    `SELECT action, detail::text AS detail FROM audit_log WHERE broadcast_id = $1 ORDER BY id`, [id])).rows);

  it('a draft checked before the sender details were filled in needs no fixing once they are', async () => {
    const bare = await createTenant(t.db, 'bare'); const own = await signIn(t, bare);
    const id = await draft('חסר שולח', {}, own);
    await api(t, own, 'POST', `/api/broadcasts/${id}/lint`);
    const content = async () => (await list('?tab=drafts', own)).rows.find((x) => x.id === id)!.steps!.content;
    assert.equal((await content()).missing, 'blocked');
    assert.equal((await api(t, own, 'PATCH', '/api/settings', { senderIdentityLine: 'רחוב האלה 5, 03-0000000' })).status, 200);
    assert.equal((await content()).done, true);
  });

  it('every mailing is in exactly one tab, and the counts say so', async () => {
    const d = await draft('טיוטה');
    const later = await draft('מתוזמן');
    assert.equal((await schedule(later, { at: '2026-11-12T09:00:00.000Z' })).status, 200);
    const gone = await draft('בוטל');
    assert.equal((await schedule(gone, { at: '2026-11-12T10:00:00.000Z' })).status, 200);
    assert.equal((await api(t, s, 'POST', `/api/broadcasts/${gone}/cancel`)).status, 200);
    const sent = await draft('נשלח');
    assert.equal((await schedule(sent, { immediate: true })).status, 200);
    await t.app.worker.drain();
    const p = await list();
    assert.deepEqual(p.counts, { sent: 1, drafts: 1, outbox: 1, archive: 1 }, 'one cancelled before anything left is not counted as sent');
    const row = p.rows[0]!;
    assert.equal(row.id, sent); assert.equal(row.results?.sent, 1); assert.equal(row.steps, null);
    assert.ok(!('opens' in row) && !('opens' in (row.results ?? {})));
    for (const [tab, id] of [['drafts', d], ['outbox', later], ['archive', gone]] as const) {
      assert.deepEqual((await list(`?tab=${tab}`)).rows.map((x) => x.id), [id], tab);
    }
  });

  it('a draft says what is still missing, with the send gate\'s own facts', async () => {
    const steps = async (id: string) => (await list('?tab=drafts&limit=100')).rows.find((x) => x.id === id)!.steps!;
    const ready = await draft('מוכן');
    assert.deepEqual(await steps(ready), { content: { done: true, missing: null }, audience: { done: true, missing: null }, send: { ready: true, warnings: 0 } });
    const under = async (a: string) => (await list(`?tab=drafts&limit=100&audience=${a}`)).rows.map((x) => x.id);
    assert.deepEqual([(await under('all')).includes(ready), (await under('unchosen')).includes(ready)], [true, false], 'no groups: the card says "everyone", and so does the filter');
    const noSubject = await draft('[פרסומת]');
    assert.equal((await steps(noSubject)).content.missing, 'no_subject');
    const g = (await api<{ group: { id: string } }>(t, s, 'POST', '/api/groups', { name: 'חברים' })).body.group.id;
    assert.deepEqual((await steps(ready)).audience, { done: false, missing: 'unchosen' }, 'with groups, "everyone" is a choice to make');
    assert.deepEqual([(await under('all')).includes(ready), (await under('unchosen')).includes(ready)], [false, true]);
    const empty = await draft('לקבוצה', { audienceKind: 'group', audienceGroupId: g });
    assert.equal((await steps(empty)).audience.missing, 'group_empty');
    assert.equal((await schedule(empty)).status >= 400, true, 'and the gate refuses it too');
    const row = (await list(`?tab=drafts&audience=${g}`)).rows;
    assert.deepEqual(row.map((x) => x.id), [empty]); assert.equal(row[0]!.audience.groupName, 'חברים');
    assert.equal((await api(t, s, 'DELETE', `/api/groups/${g}`)).status, 200);
    assert.equal((await steps(empty)).audience.missing, 'group_gone');
    await bulk({ action: 'delete', ids: [ready, noSubject, empty] });
  });

  describe('private name', () => {
    it('is shown and searched, but is not content: the review stays valid even while the send window is open', async () => {
      const id = await draft('מבצע חורף');
      const before = await digestOf(id);
      assert.equal((await api(t, s, 'POST', `/api/broadcasts/${id}/send-lock`, { contentDigest: before })).status, 200);
      const r = await api<{ internalName: string }>(t, s, 'PATCH', `/api/campaigns/${id}`, { name: '  ניסוי \u202e 100%_א  ' });
      assert.equal(r.status, 200); assert.equal(r.body.internalName, 'ניסוי 100%_א');
      assert.equal(await digestOf(id), before);
      assert.equal((await list(`?tab=drafts&q=${encodeURIComponent('100%_')}`)).rows.length, 1);
      assert.equal((await list(`?tab=drafts&q=${encodeURIComponent('100__')}`)).rows.length, 0, 'wildcards are read as plain characters');
      assert.equal((await list(`?tab=drafts&q=${encodeURIComponent('פרסומת')}`)).rows.length, 0, 'the label is on every mailing and is not a match');
      const elsewhere = await list(`?tab=sent&q=${encodeURIComponent('ניסוי')}`);
      assert.equal(elsewhere.rows.length, 0); assert.equal(elsewhere.matching.drafts, 1, 'the search says where it does have a match');

      assert.equal((await schedule(id, { contentDigest: before, immediate: true })).status, 200, 'the reviewed digest still sends');
      await t.app.worker.drain();
      const mail = t.outbound.sent.filter((m) => m.subject.includes('מבצע חורף'));
      assert.equal(mail.length, 1); assert.ok(!JSON.stringify(mail).includes('ניסוי'), 'no reader ever sees the private name');
      assert.equal((await api(t, s, 'PATCH', `/api/campaigns/${id}`, { name: '' })).status, 200, 'a sent one can be renamed too');
      assert.ok((await audits(id)).every((a) => !a.detail.includes('ניסוי')));
    });
    it('a copy of a named mailing gets the next number and the same folder', async () => {
      const folder = (await api<{ folder: { id: string } }>(t, s, 'POST', '/api/campaign-folders', { name: 'שבועי' })).body.folder.id;
      const id = await draft('עלון');
      await api(t, s, 'PATCH', `/api/campaigns/${id}`, { name: 'עלון ניסן', folderId: folder });
      for (let i = 0; i < 2; i++) assert.equal((await api(t, s, 'POST', `/api/broadcasts/${id}/duplicate`)).status, 200);
      const rows = (await list(`?tab=drafts&folder=${folder}&sort=name`)).rows;
      assert.deepEqual(rows.map((x) => x.internalName), ['עלון ניסן', 'עלון ניסן (2)', 'עלון ניסן (3)']);
      const del = await api<{ released: number }>(t, s, 'DELETE', `/api/campaign-folders/${folder}`);
      assert.equal(del.body.released, 3);
      assert.equal((await list('?tab=drafts&q=' + encodeURIComponent('עלון ניסן'))).rows.filter((x) => x.folderId === null).length, 3, 'the mailings stay');
      await bulk({ action: 'delete', ids: rows.map((x) => x.id) });
    });
    it('refuses bad names with a code', async () => {
      const id = await draft('שם');
      assert.equal((await api<Err>(t, s, 'PATCH', `/api/campaigns/${id}`, { name: 'א'.repeat(101) })).body.error, 'name_too_long');
      assert.equal((await api<Err>(t, s, 'POST', '/api/campaign-folders', { name: ' ' })).body.error, 'name_required');
      assert.equal((await api(t, s, 'POST', '/api/campaign-folders', { name: 'News' })).status, 200);
      const twice = await api<Err>(t, s, 'POST', '/api/campaign-folders', { name: 'news' });
      assert.equal(twice.status, 409); assert.equal(twice.body.error, 'folder_name_taken');
      await bulk({ action: 'delete', ids: [id] });
    });
  });

  it('pages neither lose nor repeat a row, in every order, even when all were made in the same instant', async () => {
    const ids = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO broadcasts (tenant_id, subject, body_text) SELECT $1, 'דף ' || (i % 5), 'x' FROM generate_series(1, 23) i RETURNING id`, [shop.id])).rows.map((r) => r.id));
    for (const sort of ['newest', 'oldest', 'name']) {
      const seen: string[] = []; let cursor: string | null = null; let pages = 0;
      do {
        const p: CampaignPage = await list(`?tab=drafts&q=${encodeURIComponent('דף ')}&sort=${sort}&limit=4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        seen.push(...p.rows.map((x) => x.id)); cursor = p.nextCursor; assert.ok(++pages < 20);
      } while (cursor);
      assert.equal(seen.length, 23, sort); assert.deepEqual([...seen].sort(), [...ids].sort(), sort);
    }
    const p = await list('?tab=drafts&limit=4');
    for (const bad of ['cursor=zzz', `tab=drafts&sort=name&cursor=${encodeURIComponent(p.nextCursor!)}`, 'from=2026-02-31', 'audience=x', 'folder=x']) {
      const r = await api<Err>(t, s, 'GET', `/api/campaigns?${bad}`);
      assert.equal(r.status, 400, bad); assert.equal(r.body.error, 'filter_invalid', bad);
    }
    assert.equal((await api(t, s, 'GET', '/api/campaigns?tab=nope')).status, 400);
    const r = await bulk({ action: 'delete', ids });
    assert.equal(r.body.done.length, 23);
  });

  it('the page asks for its own rows\' numbers, not for every recipient the business ever had', async () => {
    const seen: { q: string; p: unknown[] }[] = [];
    await t.db.withTenant(shop.id, async (tx) => {
      const spy = { query: (q: string, p: unknown[]) => { seen.push({ q, p }); return tx.query(q, p); } } as unknown as typeof tx;
      await listCampaigns(spy, shop.id, clock.now(), { tab: 'sent', sort: 'newest', cursor: null, limit: 20, filters: { q: null, audience: null, folder: null, from: null, to: null } });
      const main = seen.find((x) => x.q.startsWith('WITH page'))!;
      const plan = JSON.stringify((await tx.query(`EXPLAIN (FORMAT JSON) ${main.q}`, main.p)).rows);
      // The inner count is asked per outer row (`b`), which is what bounds it; a plain join shows only the business's id here.
      assert.match(plan, /= b\.tenant_id\)/);
    });
  });

  it('dates are days in Israel', async () => {
    // 22:30 UTC on the 14th is already the 15th in Israel.
    const id = await draft('תאריך');
    assert.equal((await schedule(id, { at: '2026-11-14T22:30:00.000Z' })).status, 200);
    const has = async (q: string) => (await list(`?tab=outbox&${q}`)).rows.some((x) => x.id === id);
    assert.equal(await has('from=2026-11-15&to=2026-11-15'), true); assert.equal(await has('to=2026-11-14'), false);
    await api(t, s, 'POST', `/api/broadcasts/${id}/cancel`);
  });

  it('paused mailings come first in the outbox and are counted', async () => {
    const id = await draft('נעצר');
    assert.equal((await schedule(id, { at: '2026-11-20T09:00:00.000Z' })).status, 200);
    await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE broadcasts SET status='paused', paused_reason='plan_limit' WHERE id=$1`, [id]));
    const third = await draft('עוד אחד');
    assert.equal((await schedule(third, { at: '2026-11-13T09:00:00.000Z' })).status, 200);
    const p = await list('?tab=outbox');
    assert.equal(p.rows[0]!.id, id); assert.equal(p.rows[0]!.pausedReason, 'plan_limit'); assert.equal(p.paused, 1);
    assert.equal(p.rows.length, 3);
    const q = await list('?tab=outbox&limit=1');
    assert.equal(q.rows[0]!.id, id, 'first on a short page too, although it is dated last');
    assert.notEqual((await list(`?tab=outbox&limit=1&cursor=${encodeURIComponent(q.nextCursor!)}`)).rows[0]!.id, id);
    await api(t, s, 'POST', `/api/broadcasts/${third}/cancel`);
  });

  describe('delete and archive', () => {
    it('only a draft is deleted; the rest is archived; each refusal has a reason', async () => {
      const d = await draft('למחיקה');
      const all = [...(await list()).rows, ...(await list('?tab=outbox')).rows];
      const sent = all.find((x) => x.status === 'sent')!; const waiting = all.find((x) => x.status === 'scheduled')!;
      const r = await bulk({ action: 'delete', ids: [d, sent.id, waiting.id] });
      assert.deepEqual(r.body.done, [d]);
      assert.deepEqual(r.body.refused.map((x) => x.reason), ['not_a_draft', 'not_a_draft']);
      assert.deepEqual((await audits(d)).map((a) => a.action).slice(-1), ['broadcast.deleted']);
      assert.ok((await audits(d)).every((a) => !a.detail.includes('למחיקה')));
      assert.equal((await api(t, s, 'GET', `/api/broadcasts/${d}/review`)).status, 404);

      const arch = await bulk({ action: 'archive', ids: [sent.id, waiting.id] });
      assert.deepEqual(arch.body.done, [sent.id]); assert.equal(arch.body.refused[0]!.reason, 'not_finished');
      assert.ok(!(await list()).rows.some((x) => x.id === sent.id));
      assert.ok((await list('?tab=archive')).rows.some((x) => x.id === sent.id));
      assert.equal((await api(t, s, 'GET', `/api/broadcasts/${sent.id}`)).status, 200, 'the report stays');
      await bulk({ action: 'unarchive', ids: [sent.id] });
      assert.ok((await list()).rows.some((x) => x.id === sent.id));
    });
    it('the database refuses to delete a sent mailing or archive a running one, whoever asks', async () => {
      const sent = (await list()).rows.find((x) => x.status === 'sent')!.id;
      const waiting = (await list('?tab=outbox')).rows.find((x) => x.status === 'scheduled')!.id;
      await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`DELETE FROM broadcasts WHERE id = $1`, [sent])), /archived, not deleted/);
      await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE broadcasts SET archived_at = $2 WHERE id = $1`, [waiting, clock.now()])), /archived_is_finished/);
    });
    it('a message of an automation is never listed, renamed or deleted here', async () => {
      const a = (await api<{ automation: { id: string } }>(t, s, 'POST', '/api/automations', { name: 'ברוכים', trigger: { kind: 'subscribed' } })).body.automation;
      const made = await api<{ automation: { steps: { broadcastId: string }[] } }>(t, s, 'POST', `/api/automations/${a.id}/steps`, { subject: 'צעד', delayMinutes: 0, bodyText: BODY });
      const id = made.body.automation.steps[0]!.broadcastId;
      assert.ok(!(await list('?tab=drafts&limit=100')).rows.some((x) => x.id === id));
      assert.equal((await api(t, s, 'PATCH', `/api/campaigns/${id}`, { name: 'x' })).status, 404);
      for (const action of ['delete', 'move', 'archive']) assert.deepEqual((await bulk({ action, ids: [id] })).body.refused, [{ id, reason: 'automation_step' }]);
      assert.ok(await broadcastById(t.db, shop.id, id));
    });
    it('another account\'s mailings and folders read as "not found"; an editor may name one and may not delete, archive or manage folders', async () => {
      const theirs = await draft('שלהם', {}, so);
      const mine = await draft('שלי');
      const f = (await api<{ folder: { id: string } }>(t, so, 'POST', '/api/campaign-folders', { name: 'שלהם' })).body.folder.id;
      for (const action of ['delete', 'archive', 'move']) assert.deepEqual((await bulk({ action, ids: [theirs] })).body, { done: [], refused: [{ id: theirs, reason: 'not_found' }] });
      assert.equal((await bulk({ action: 'move', ids: [mine], folderId: f })).status, 404);
      assert.equal((await api(t, s, 'PATCH', `/api/campaigns/${mine}`, { folderId: f })).status, 404);
      assert.ok(!(await list()).folders.some((x) => x.id === f));
      assert.ok(await broadcastById(t.db, other.id, theirs));
      const m = await signIn(t, shop, { email: 'member@shop.example' });
      const admin = await connectSuperuser(t.database);
      try { await admin.query(`UPDATE tenant_members SET role='member' WHERE tenant_id=$1 AND user_id=$2`, [shop.id, m.userId]); } finally { await admin.end(); }
      for (const [method, url, body] of [['POST', '/api/campaigns/bulk', { action: 'delete', ids: [mine] }], ['POST', '/api/campaigns/bulk', { action: 'archive', ids: [mine] }],
        ['POST', '/api/campaign-folders', { name: 'x' }]] as const) assert.equal((await api(t, m, method, url, body)).status, 403, url);
      assert.equal((await api(t, m, 'GET', '/api/campaigns')).status, 200);
      assert.equal((await api(t, m, 'PATCH', `/api/campaigns/${mine}`, { name: 'x' })).status, 200, 'the private name reaches no reader');
    });
  });

  describe('races on a draft', () => {
    const lockedDelete = async (id: string, during: () => Promise<unknown>, commit = true): Promise<unknown> => {
      // Hold the draft's row the way an uncommitted delete does, start the other action, then finish.
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      let ready!: () => void; const held = new Promise<void>((r) => { ready = r; });
      const del = t.db.withTenant(shop.id, async (tx) => {
        await tx.query(`SELECT 1 FROM broadcasts WHERE id = $1 FOR UPDATE`, [id]);
        if (commit) await tx.query(`DELETE FROM broadcasts WHERE id = $1`, [id]);
        ready(); await gate;
      });
      await held;
      const other_ = during();
      await new Promise((r) => setTimeout(r, 150)); release(); await del;
      return other_;
    };
    it('deleted first, scheduled second: nothing is scheduled and no job is left', async () => {
      const id = await draft('מרוץ א'); const digest = await digestOf(id);
      const r = await lockedDelete(id, () => schedule(id, { contentDigest: digest, immediate: true })) as { status: number; body: unknown };
      assert.equal(r.status, 404, JSON.stringify(r.body));
      const jobs = await t.db.withTenant(shop.id, async (tx) => (await tx.query(`SELECT 1 FROM jobs WHERE payload::text LIKE '%' || $1 || '%'`, [id])).rowCount);
      assert.equal(jobs, 0);
    });
    it('scheduled first, deleted second: the delete is refused and the mail goes out', async () => {
      const id = await draft('מרוץ ב'); const digest = await digestOf(id);
      const [a, b] = await Promise.all([
        schedule(id, { contentDigest: digest, immediate: true }),
        (async () => { for (;;) { const row = await broadcastById(t.db, shop.id, id); if (row!.status !== 'draft') return bulk({ action: 'delete', ids: [id] }); await new Promise((r) => setTimeout(r, 5)); } })(),
      ]);
      assert.equal(a.status, 200); assert.deepEqual(b.body.refused.map((x) => x.reason), ['not_a_draft']);
      await t.app.worker.drain();
      assert.equal(t.outbound.sent.filter((m) => m.subject.includes('מרוץ ב')).length, 1);
    });
    it('both at the same instant: one wins, never both', async () => {
      for (let i = 0; i < 8; i++) {
        const id = await draft(`מרוץ ג${i}`); const digest = await digestOf(id);
        const [a, b] = await Promise.all([schedule(id, { contentDigest: digest, at: '2026-11-25T09:00:00.000Z' }), bulk({ action: 'delete', ids: [id] })]);
        assert.ok(a.status < 500 && b.status === 200, JSON.stringify([a.body, b.body]));
        assert.equal((a.status === 200 ? 1 : 0) + b.body.done.length, 1);
        assert.equal((await broadcastById(t.db, shop.id, id)) != null, a.status === 200);
      }
    });
    it('an edit (the owner\'s or the assistant\'s) that waited for the delete finds nothing and creates nothing', async () => {
      const id = await draft('מרוץ ד');
      const viaApi = await lockedDelete(id, () => api(t, s, 'PATCH', `/api/broadcasts/${id}`, { subject: 'חדש' })) as { status: number };
      assert.equal(viaApi.status, 404);
      const id2 = await draft('מרוץ ה');
      // The statement the assistant's edit tool starts with, on its own database role.
      const n = await lockedDelete(id2, () => t.db.withAssistant(shop.id, null, async (tx) =>
        (await tx.query(`SELECT subject FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND status = 'draft' AND automation_id IS NULL AND NOT is_self_test FOR UPDATE`, [shop.id, id2])).rowCount));
      assert.equal(n, 0);
    });
    it('open in the send window: refused with a reason, and deleted only when the owner insists', async () => {
      const id = await draft('בבדיקה');
      assert.equal((await api(t, s, 'POST', `/api/broadcasts/${id}/send-lock`, { contentDigest: await digestOf(id) })).status, 200);
      assert.equal((await list('?tab=drafts&limit=100')).rows.find((x: CampaignRow) => x.id === id)!.underReview, true);
      assert.deepEqual((await bulk({ action: 'delete', ids: [id] })).body.refused, [{ id, reason: 'under_review' }]);
      assert.deepEqual((await bulk({ action: 'delete', ids: [id], evenUnderReview: true })).body.done, [id]);
    });
    it('a test mail asked for before the delete is not sent, and says why', async () => {
      const id = await draft('בדיקה שנמחקה');
      const r = await api<{ testSend: { id: string } }>(t, s, 'POST', '/api/test-sends', { source: 'draft', id });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual((await bulk({ action: 'delete', ids: [id] })).body.done, [id]);
      const n = t.outbound.sent.length; await t.app.worker.drain();
      assert.equal(t.outbound.sent.length, n);
      const got = await api<{ testSend: { status: string; errorCode: string } }>(t, s, 'GET', `/api/test-sends/${r.body.testSend.id}`);
      assert.equal(got.body.testSend.status, 'failed'); assert.ok(JSON.stringify(got.body).includes('source_gone'), JSON.stringify(got.body));
    });
  });
});
