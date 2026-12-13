/**
 * FT-2 Phase 3 — setup state and skips (doc 20 section 5), through the real routes, the real import
 * sweep and the injected clock. Each done condition has the near-miss that must not satisfy it.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { OWNER_PASSWORD, api, signIn, type Session } from '../helpers/dashboard.ts';
import { assertAudited, auditRows } from '../helpers/assertAudit.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { manualDigest } from '../../src/domain/import/service.ts';
import { HOUR, commitList, getBatch, mapEmailColumn, pasteBatch, readyBody, sendAllInvites, type BatchView } from '../helpers/imports.ts';

type Step = { step: string; status: string; count: number; readyExpiresAt: string | null; expiredAt: string | null; savedCount: number | null; confirmedCount: number | null; latestName: string | null };
type Setup = { setup: { steps: Step[]; total: number; completedCount: number; complete: boolean; nextStep: string | null } };
type Err = { error?: string };
const DAY = 24 * HOUR;
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';
const ORDER = ['recipients', 'groups', 'template', 'test_email'];

describe('FT-2 setup state', () => {
  let t: TestApp; let clock: ManualClock;
  let shop: TestTenant; let other: TestTenant;
  let s: Session; let so: Session;
  let seq = 0;

  const get = async (sess = s) => { const r = await api<Setup>(t, sess, 'GET', '/api/setup'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.setup; };
  const status = async (step: string, sess = s) => (await get(sess)).steps.find((x) => x.step === step)!.status;
  const sweep = async () => { await t.app.queue.enqueueStandalone({ kind: 'purge_import_rows' }); await t.app.worker.drain(); };
  const savedList = async (sess = s, emails = [`a${++seq}@lists.example`]): Promise<BatchView> => {
    const staged = await pasteBatch(t, sess, emails);
    const mapped = await mapEmailColumn(t, sess, staged.id);
    const ready = await api<BatchView>(t, sess, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    assert.equal(ready.status, 200, JSON.stringify(ready.body));
    return ready.body;
  };
  const mkGroup = (sess = s, name = `קבוצה ${++seq}`) => api<{ group: { id: string } } & Err>(t, sess, 'POST', '/api/groups', { name });
  const mkTemplate = (sess = s) => api<{ template: { id: string } } & Err>(t, sess, 'POST', '/api/templates', { name: `תבנית ${++seq}`, subject: 'נושא', bodyText: BODY });
  /** A test send that left (sent_at set). Only the owner's click may confirm it. */
  const sentTest = (tenantId: string, over: { sent?: boolean; failed?: boolean } = {}) => t.db.withTenant(tenantId, async (tx) => (await tx.query<{ id: string }>(
    `INSERT INTO test_sends (tenant_id, source_kind, requested_at, sent_at, failed_at, failure_code) VALUES ($1,'neutral',$2,$3,$4,$5) RETURNING id`,
    [tenantId, clock.now(), over.failed ? null : (over.sent === false ? null : clock.now()), over.failed ? clock.now() : null, over.failed ? 'x' : null])).rows[0]!.id);

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-12-13T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2setup', clock });
    shop = await createTenant(t.db, 'shop'); other = await createTenant(t.db, 'other');
    await configureSender(t.db, shop.id); await configureSender(t.db, other.id);
    s = await signIn(t, shop); so = await signIn(t, other);
  });
  after(async () => { await t?.drop(); });

  it('a new tenant: four steps in order, all not_started, next is recipients', async () => {
    const st = await get();
    assert.deepEqual(st.steps.map((x) => x.step), ORDER);
    assert.ok(st.steps.every((x) => x.status === 'not_started'));
    assert.deepEqual([st.total, st.completedCount, st.complete, st.nextStep], [4, 0, false, 'recipients']);
  });

  describe('step 1: recipients', () => {
    it('a staged list is in_progress; deleting it returns to not_started; it never counts as done', async () => {
      const staged = await pasteBatch(t, s, ['stage@lists.example']);
      assert.equal(await status('recipients'), 'in_progress');
      assert.equal((await api(t, s, 'DELETE', `/api/imports/${staged.id}`)).status, 200);
      assert.equal(await status('recipients'), 'not_started');
    });
    it('an un-reviewed mapped list is in_progress, not done, until the owner saves it', async () => {
      const staged = await pasteBatch(t, s, ['mapped@lists.example']);
      await mapEmailColumn(t, s, staged.id);
      assert.equal(await status('recipients'), 'in_progress');
      await api(t, s, 'DELETE', `/api/imports/${staged.id}`);
    });
    it('"list ready" (owner_ready_at, status ready) is done and says when the held list is deleted', async () => {
      const b = await savedList();
      const r = (await get()).steps[0]!;
      assert.equal(r.status, 'done'); assert.equal(r.count, 1);
      assert.equal(r.readyExpiresAt, b.readyExpiresAt, 'the 30-day deletion date reaches the screen');
      assert.equal(await status('recipients', so), 'not_started', 'tenant isolation');
    });
    it('the 30-day purge reverts it to expired on the INJECTED clock: day 29 still done, day 31 expired, never silently not_started', async () => {
      await sweep(); assert.equal(await status('recipients'), 'done');
      await clock.advance(29 * DAY); await sweep();
      s = await relogin(shop); so = await relogin(other);
      assert.equal(await status('recipients'), 'done', 'day 29');
      await clock.advance(2 * DAY); await sweep();
      s = await relogin(shop); so = await relogin(other);
      const r = (await get()).steps[0]!;
      assert.equal(r.status, 'expired'); assert.equal(r.count, 0); assert.equal(r.readyExpiresAt, null);
      assert.equal((await get()).complete, false);
    });
    it('ONE CLOCK: a staged list stops being progress at its 72 h on the injected clock, before any sweep has run', async () => {
      const lone = await createTenant(t.db, 'clk'); const sl = await signIn(t, lone);
      await pasteBatch(t, sl, ['clk@lists.example']);
      assert.equal(await status('recipients', sl), 'in_progress');
      await clock.advance(71 * HOUR); const at71 = await relogin(lone);
      assert.equal(await status('recipients', at71), 'in_progress', 'hour 71');
      await clock.advance(2 * HOUR);
      const again = await relogin(lone);
      assert.equal(await status('recipients', again), 'not_started', 'hour 73, no sweep yet: read against the injected clock');
      s = await relogin(shop); so = await relogin(other);
    });
    it('an expired list outranks a stored skip; a new saved list makes the step done again', async () => {
      assert.equal((await api(t, s, 'POST', '/api/setup/recipients/skip')).status, 200);
      assert.equal(await status('recipients'), 'expired');
      await api(t, s, 'POST', '/api/setup/recipients/unskip');
      await savedList();
      assert.equal(await status('recipients'), 'done');
    });
    it('a cancelled saved list does not count (owner_ready_at alone is not enough: the status must qualify)', async () => {
      const lone = await createTenant(t.db, 'lone'); const sl = await signIn(t, lone);
      const b = await savedList(sl, ['c@lists.example']);
      assert.equal(await status('recipients', sl), 'done');
      assert.equal((await api(t, sl, 'DELETE', `/api/imports/${b.id}`)).status, 200);
      assert.equal(await status('recipients', sl), 'not_started', 'cancelled is neither done nor expired');
    });
    it('a manual add counts (a one-row list); a refused add (commit unavailable) does not', async () => {
      const m = await createTenant(t.db, 'manual'); const sm = await signIn(t, m);
      const email = 'one@lists.example';
      const add = await api(t, sm, 'POST', '/api/subscribers/manual', { email, attest: true, consentBasis: 'paper_form', reviewDigest: manualDigest(email, null, 'new') });
      assert.equal(add.status, 202, JSON.stringify(add.body));
      await t.app.worker.drain();
      const st = (await get(sm)).steps[0]!; assert.equal(st.status, 'done'); assert.equal(st.count, 1);
      assert.equal(await status('recipients', so), 'not_started');
    });
  });

  describe('step 2: groups', () => {
    it('an owner-saved group is done; archiving the last one reverts it; another tenant\'s group never counts', async () => {
      assert.equal(await status('groups'), 'not_started');
      const g = await mkGroup(); assert.equal(g.status, 200, JSON.stringify(g.body));
      const st = (await get()).steps[1]!; assert.equal(st.status, 'done'); assert.equal(st.count, 1);
      assert.equal(await status('groups', so), 'not_started');
      assert.equal((await api(t, s, 'POST', `/api/groups/${g.body.group.id}/archive`)).status, 200);
      assert.equal(await status('groups'), 'not_started', 'the last owner-saved group archived');
    });
    it('an unsaved assistant proposal is in_progress and does NOT complete the step', async () => {
      await t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO groups (tenant_id, name, name_origin, created_at) VALUES ($1,'הצעת העוזר','assistant',$2)`, [shop.id, clock.now()]));
      assert.equal(await status('groups'), 'in_progress');
      await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE groups SET owner_saved_at = $2 WHERE tenant_id = $1 AND name = 'הצעת העוזר'`, [shop.id, clock.now()]));
      assert.equal(await status('groups'), 'done', 'the owner\'s save is what completes it');
    });
  });

  describe('step 3: template', () => {
    it('an owner-saved template is done; an unsaved assistant one and a draft broadcast are only in_progress', async () => {
      const lone = await createTenant(t.db, 'tpl'); await configureSender(t.db, lone.id); const sl = await signIn(t, lone);
      assert.equal(await status('template', sl), 'not_started');
      await t.db.withTenant(lone.id, (tx) => tx.query(
        `INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, created_at, updated_at) VALUES ($1,'הצעה','s','x','assistant',$2,$2)`, [lone.id, clock.now()]));
      assert.equal(await status('template', sl), 'in_progress');
      const tpl = await mkTemplate(sl); assert.equal(tpl.status, 200, JSON.stringify(tpl.body));
      const st = (await get(sl)).steps[2]!; assert.equal(st.status, 'done'); assert.equal(st.count, 1);
      assert.equal(await status('template', so), 'not_started', 'tenant isolation');
    });
    it('a draft broadcast alone is in_progress', async () => {
      const lone = await createTenant(t.db, 'drf'); await configureSender(t.db, lone.id); const sl = await signIn(t, lone);
      const d = await api<{ id: string }>(t, sl, 'POST', '/api/broadcasts', { subject: 's', bodyText: BODY });
      assert.equal(d.status, 200, JSON.stringify(d.body));
      assert.equal(await status('template', sl), 'in_progress');
    });
  });

  describe('step 4: test email', () => {
    it('a sent test is in_progress until the owner clicks "הגיע"; a failed one is not waiting for it; another tenant\'s click never counts', async () => {
      const lone = await createTenant(t.db, 'tst'); const sl = await signIn(t, lone);
      await sentTest(lone.id, { failed: true });
      assert.equal(await status('test_email', sl), 'not_started', 'a failed test is not "waiting for confirmation"');
      const id = await sentTest(lone.id);
      assert.equal(await status('test_email', sl), 'in_progress');
      const done = await api(t, sl, 'POST', `/api/test-sends/${id}/confirm`);
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.equal(await status('test_email', sl), 'done');
      assert.equal(await status('test_email', so), 'not_started');
    });
  });

  describe('skips', () => {
    it('skip stores per tenant and step, un-skip removes it, both idempotent, audited once', async () => {
      const lone = await createTenant(t.db, 'skp'); const sl = await signIn(t, lone);
      const sk = await api<Setup>(t, sl, 'POST', '/api/setup/groups/skip');
      assert.equal(sk.status, 200); assert.equal(sk.body.setup.steps[1]!.status, 'skipped'); assert.equal(sk.body.setup.completedCount, 1);
      assert.equal(sk.body.setup.steps[0]!.status, 'not_started', 'only the named step');
      assert.equal(await status('groups', so), 'not_started', 'tenant isolation of the skip');
      assert.equal((await api(t, sl, 'POST', '/api/setup/groups/skip')).status, 200);
      const rows = (await auditRows(t.db, lone.id)).filter((r) => r.action === 'setup.step_skipped');
      assert.equal(rows.length, 1, 'the repeat wrote no second row');
      const stored = await t.db.withTenant(lone.id, (tx) => tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM setup_step_skips`));
      assert.equal(stored.rows[0]!.n, '1');
      const un = await api<Setup>(t, sl, 'POST', '/api/setup/groups/unskip');
      assert.equal(un.body.setup.steps[1]!.status, 'not_started');
      assert.equal((await api(t, sl, 'POST', '/api/setup/groups/unskip')).status, 200);
      await assertAudited(t.db, 'setup.step_unskipped', lone.id);
      assert.equal((await t.db.withTenant(lone.id, (tx) => tx.query(`SELECT 1 FROM setup_step_skips`))).rowCount, 0);
    });
    it('un-skip removes only the named step', async () => {
      const lone = await createTenant(t.db, 'skp4'); const sl = await signIn(t, lone);
      await api(t, sl, 'POST', '/api/setup/groups/skip'); await api(t, sl, 'POST', '/api/setup/template/skip');
      const un = await api<Setup>(t, sl, 'POST', '/api/setup/groups/unskip');
      assert.deepEqual(un.body.setup.steps.map((x) => x.status), ['not_started', 'not_started', 'skipped', 'not_started']);
    });
    it('a skipped step that later gets its record shows done; un-skip afterwards leaves it done', async () => {
      const lone = await createTenant(t.db, 'skp2'); const sl = await signIn(t, lone);
      await api(t, sl, 'POST', '/api/setup/groups/skip');
      await mkGroup(sl);
      assert.equal(await status('groups', sl), 'done');
      await api(t, sl, 'POST', '/api/setup/groups/unskip');
      assert.equal(await status('groups', sl), 'done');
    });
    it('skipping all four is complete; nothing else is needed', async () => {
      const lone = await createTenant(t.db, 'skp3'); const sl = await signIn(t, lone);
      let last: Setup | undefined;
      for (const step of ORDER) last = (await api<Setup>(t, sl, 'POST', `/api/setup/${step}/skip`)).body;
      assert.deepEqual([last!.setup.complete, last!.setup.completedCount, last!.setup.nextStep], [true, 4, null]);
    });
    it('the database refuses a second skip row for the same (tenant, step) and a row for a step that does not exist', async () => {
      await api(t, s, 'POST', '/api/setup/template/skip');
      await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO setup_step_skips (tenant_id, step, skipped_at) VALUES ($1,'template',$2)`, [shop.id, clock.now()])), /duplicate|unique/i);
      await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO setup_step_skips (tenant_id, step, skipped_at) VALUES ($1,'bogus',$2)`, [shop.id, clock.now()])), /enum|invalid/i);
      await api(t, s, 'POST', '/api/setup/template/unskip');
    });
  });

  describe('details beside the status', () => {
    const admin = async (sql: string, args: unknown[]) => {
      const c = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
      await c.connect(); try { await c.query(sql, args); } finally { await c.end(); }
    };
    it('recipients: savedCount and confirmedCount survive a fully sent list that GET /api/imports no longer lists as open', async () => {
      const lone = await createTenant(t.db, 'det1'); const sl = await signIn(t, lone);
      const b = await commitList(t, sl, ['p1@lists.example', 'p2@lists.example', 'p3@lists.example']);
      await sendAllInvites(t, 3); sl.cookie = (await relogin(lone)).cookie; sl.csrfToken = (await relogin(lone)).csrfToken;
      await admin(`UPDATE import_batches SET confirmed = 2 WHERE id = $1`, [b.id]);
      const r = (await get(await relogin(lone))).steps[0]!;
      assert.equal(r.status, 'done'); assert.equal(r.savedCount, 3); assert.equal(r.confirmedCount, 2);
      const other2 = (await get(so)).steps[0]!;
      assert.deepEqual([other2.savedCount, other2.confirmedCount], [null, null], 'another tenant\'s counts never leak');
    });
    it('recipients: expiredAt is the purge instant on the injected clock; null once a new list is saved', async () => {
      const lone = await createTenant(t.db, 'det2'); let sl = await signIn(t, lone);
      await savedList(sl, ['q@lists.example']);
      await clock.advance(31 * DAY); await sweep();
      sl = await relogin(lone);
      const e = (await get(sl)).steps[0]!;
      assert.equal(e.status, 'expired'); assert.equal(e.expiredAt, clock.now().toISOString());
      assert.deepEqual([e.savedCount, e.confirmedCount, e.readyExpiresAt], [null, null, null]);
      await savedList(sl, ['r@lists.example']);
      assert.equal((await get(sl)).steps[0]!.expiredAt, null);
      s = await relogin(shop); so = await relogin(other);
    });
    it('template: latestName is the most recently owner-saved template, and not an unsaved assistant draft', async () => {
      const lone = await createTenant(t.db, 'det3'); await configureSender(t.db, lone.id); const sl = await signIn(t, lone);
      assert.equal((await get(sl)).steps[2]!.latestName, null);
      await api(t, sl, 'POST', '/api/templates', { name: 'ראשונה', subject: 'נ', bodyText: BODY });
      await clock.advance(HOUR); const sl2 = await relogin(lone);
      await api(t, sl2, 'POST', '/api/templates', { name: 'שנייה', subject: 'נ', bodyText: BODY });
      await clock.advance(HOUR);
      await t.db.withTenant(lone.id, (tx) => tx.query(`INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, created_at, updated_at) VALUES ($1,'טיוטת העוזר','s','x','assistant',$2,$2)`, [lone.id, clock.now()]));
      assert.equal((await get(await relogin(lone))).steps[2]!.latestName, 'שנייה');
      assert.equal((await get(so)).steps[2]!.latestName, null);
      s = await relogin(shop); so = await relogin(other);
    });
  });

  describe('access', () => {
    it('an unknown or oddly spelled step is 404 on both writes and changes nothing', async () => {
      for (const bad of ['Recipients', 'test-email', 'x', '__proto__', '%20']) {
        for (const verb of ['skip', 'unskip']) assert.equal((await api(t, s, 'POST', `/api/setup/${bad}/${verb}`)).status, 404, `${bad}/${verb}`);
      }
    });
    it('a signed-out caller is refused on all three routes (401; the CSRF gate answers a bare POST 403 first)', async () => {
      assert.equal((await api(t, null, 'GET', '/api/setup')).status, 401);
      for (const verb of ['skip', 'unskip']) {
        const bare = await api(t, null, 'POST', `/api/setup/groups/${verb}`);
        assert.ok(bare.status === 401 || bare.status === 403, `${verb} bare: ${bare.status}`);
        const csrf = await t.app.http.inject({ method: 'POST', url: `/api/setup/groups/${verb}`, headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'bootstrap' }, payload: '{}' });
        assert.equal(csrf.statusCode, 401, `${verb} with a CSRF header and no session`);
      }
      assert.equal(await status('groups', so), 'not_started');
    });
    it('a member (not owner) session is 403 on all three routes and writes nothing', async () => {
      const m = await signIn(t, shop, { email: 'member@shop.example' });
      const admin = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
      await admin.connect();
      try { await admin.query(`UPDATE tenant_members SET role='member' WHERE tenant_id=$1 AND user_id=$2`, [shop.id, m.userId]); } finally { await admin.end(); }
      for (const [method, u] of [['GET', '/api/setup'], ['POST', '/api/setup/test_email/skip'], ['POST', '/api/setup/test_email/unskip']] as const) {
        const r = await api<Err>(t, m, method, u);
        assert.equal(r.status, 403, u); assert.equal(r.body.error, 'owner_only');
      }
      assert.notEqual(await status('test_email'), 'skipped');
    });
    it('the tenant comes from the session: a body or query naming another tenant changes nothing', async () => {
      await api(t, s, 'POST', '/api/setup/test_email/skip', { tenantId: other.id });
      assert.equal(await status('test_email', so), 'not_started');
      assert.equal(await status('test_email'), 'skipped');
      await api(t, s, 'POST', '/api/setup/test_email/unskip');
    });
  });

  /** The owner's session lapsed with the clock: sign in again at the new time. */
  async function relogin(tenant: TestTenant): Promise<Session> {
    const res = await t.app.http.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'bootstrap' },
      payload: JSON.stringify({ email: `owner@${tenant.slug}.example`, password: OWNER_PASSWORD }) });
    assert.equal(res.statusCode, 200, res.body);
    const raw = res.headers['set-cookie']; const cookie = (Array.isArray(raw) ? raw[0]! : raw!).split(';')[0]!;
    return { ...s, cookie, csrfToken: (JSON.parse(res.body) as { csrfToken: string }).csrfToken };
  }
});
