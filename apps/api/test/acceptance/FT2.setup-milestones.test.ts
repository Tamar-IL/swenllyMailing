/**
 * FT-2 Phase 5, doc 21 F7 — setup instrumentation (doc 20 section 14): the mode of the owner's first session and the mode in force
 * when the setup is first seen complete. Real routes, real database, injected clock.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock } from '../../src/lib/clock.ts';

type Row = { first_session_mode: string; first_session_source: string; first_session_at: Date; completed_mode: string | null; completed_at: Date | null; completed_when_first_seen: boolean | null };
const ON = { ASSISTANT_ENABLED: 'true', DATABASE_ASSISTANT_URL: 'postgres://unused@localhost/unused' };
const STEPS = ['recipients', 'groups', 'template', 'test_email'];

describe('FT-2 F7 setup milestones', () => {
  const clock = manualClock('2026-12-19T09:00:00.000Z');
  let t: TestApp; let a: TestTenant; let b: TestTenant; let c: TestTenant; let d: TestTenant;
  let sa: Session; let sb: Session; let sc: Session; let sd: Session;
  const read = async (tenantId: string): Promise<Row | undefined> => {
    const admin = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
    await admin.connect();
    try { return (await admin.query<Row>(`SELECT * FROM setup_milestones WHERE tenant_id = $1`, [tenantId])).rows[0]; } finally { await admin.end(); }
  };
  const get = (s: Session) => api(t, s, 'GET', '/api/setup');
  const mode = (s: Session, m: string) => api(t, s, 'PATCH', '/api/setup/mode', { mode: m });
  const skipAll = async (s: Session) => { for (const st of STEPS) assert.equal((await api(t, s, 'POST', `/api/setup/${st}/skip`)).status, 200); };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'ft2f7', clock, env: ON });
    [a, b, c, d] = [await createTenant(t.db, 'f7-a'), await createTenant(t.db, 'f7-b'), await createTenant(t.db, 'f7-c'), await createTenant(t.db, 'f7-d')];
    [sa, sb, sc, sd] = [await signIn(t, a), await signIn(t, b), await signIn(t, c), await signIn(t, d)];
  });
  after(async () => { await t?.drop(); });

  it('nothing is recorded until the owner opens setup', async () => { assert.equal(await read(a.id), undefined); });

  it('the default first session (no explicit choice) is recorded as assistant, once', async () => {
    assert.equal((await get(sa)).status, 200);
    const r = (await read(a.id))!;
    assert.deepEqual([r.first_session_mode, r.first_session_source, r.completed_mode, r.completed_at], ['assistant', 'setup_read', null, null]);
    const at = r.first_session_at;
    await clock.advance(60_000);
    await get(sa); await get(sa);
    assert.deepEqual((await read(a.id))!.first_session_at, at, 'repeat reads do not rewrite it');
  });

  it('switching later does NOT overwrite the first-session record', async () => {
    assert.equal((await mode(sa, 'manual')).status, 200);
    assert.equal((await mode(sa, 'assistant')).status, 200);
    const r = (await read(a.id))!;
    assert.deepEqual([r.first_session_mode, r.first_session_source], ['assistant', 'setup_read']);
  });

  it('an explicit manual choice before anything else is the first-session mode', async () => {
    assert.equal((await mode(sb, 'manual')).status, 200);
    const r = (await read(b.id))!;
    assert.deepEqual([r.first_session_mode, r.first_session_source], ['manual', 'mode_set']);
    await get(sb);
    await mode(sb, 'assistant');
    assert.equal((await read(b.id))!.first_session_mode, 'manual');
  });

  it('completion is recorded once with the mode at completion, and later switches or reads do not change it', async () => {
    await get(sc); // first session, assistant
    await mode(sc, 'manual');
    await clock.advance(60_000);
    await skipAll(sc); // the fourth skip makes it complete, in manual mode
    const r = (await read(c.id))!;
    assert.deepEqual([r.first_session_mode, r.completed_mode, r.completed_when_first_seen], ['assistant', 'manual', false]);
    assert.ok(r.completed_at);
    const done = r.completed_at;
    await clock.advance(60_000);
    await mode(sc, 'assistant'); await get(sc); await api(t, sc, 'POST', '/api/setup/groups/unskip'); await get(sc);
    await api(t, sc, 'POST', '/api/setup/groups/skip');
    const r2 = (await read(c.id))!;
    assert.deepEqual([r2.completed_mode, r2.completed_at], ['manual', done], 'set once; an un-skip and a re-skip do not move it');
  });

  it('a setup already complete at the first observation is flagged completed_when_first_seen', async () => {
    // Skips are owner routes that also observe, so seed the skips directly, as a tenant that finished before this shipped.
    const admin = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
    await admin.connect();
    try { for (const st of STEPS) await admin.query(`INSERT INTO setup_step_skips (tenant_id, step, skipped_at) VALUES ($1, $2, $3)`, [d.id, st, clock.now()]); } finally { await admin.end(); }
    assert.equal(await read(d.id), undefined);
    await get(sd);
    const r = (await read(d.id))!;
    assert.deepEqual([r.first_session_mode, r.completed_mode, r.completed_when_first_seen], ['assistant', 'assistant', true]);
  });

  it('is per tenant (RLS): the owner role sees and writes only its own row, and the assistant role has no access', async () => {
    const rows = await t.db.withTenant(a.id, async (tx) => (await tx.query<{ tenant_id: string }>(`SELECT tenant_id FROM setup_milestones`)).rows);
    assert.deepEqual(rows.map((r) => r.tenant_id), [a.id]);
    await assert.rejects(t.db.withTenant(a.id, (tx) => tx.query(`INSERT INTO setup_milestones (tenant_id, first_session_mode, first_session_source, first_session_at) VALUES ($1, 'manual', 'mode_set', $2)`, [b.id, clock.now()])));
    const priv = await t.db.withSystem(async (tx) => (await tx.query<{ ok: boolean }>(`SELECT has_table_privilege('swenlly_assistant', 'setup_milestones', 'SELECT') AS ok`)).rows[0]!.ok);
    assert.equal(priv, false);
  });

  it('m3: while the assistant is unavailable (platform), NO first-session row is written, neither by a read nor by an explicit PATCH', async () => {
    const off = await createTestApp({ label: 'ft2f7off', clock, env: {} });
    try {
      const x = await createTenant(off.db, 'f7-x'); const sx = await signIn(off, x);
      const q = async (id: string) => { const admin = new pg.Client({ connectionString: dbUrl('postgres', off.database) }); await admin.connect();
        try { return (await admin.query<Row>(`SELECT * FROM setup_milestones WHERE tenant_id=$1`, [id])).rows[0]; } finally { await admin.end(); } };
      await api(off, sx, 'GET', '/api/setup');
      assert.equal(await q(x.id), undefined, 'a manual session forced by the platform is not a choice and is not recorded');
      await api(off, sx, 'PATCH', '/api/setup/mode', { mode: 'assistant' });
      assert.equal(await q(x.id), undefined, 'a requested assistant mode while unavailable is not recorded as assistant either');
    } finally { await off.drop(); }
  });

  it('m3: the OWNER turning the assistant off is a choice: manual is recorded, and an explicit assistant PATCH records the effective mode (manual)', async () => {
    const e = await createTenant(t.db, 'f7-e'); const se = await signIn(t, e);
    const admin = new pg.Client({ connectionString: dbUrl('postgres', t.database) });
    await admin.connect();
    try { await admin.query(`UPDATE tenants SET assistant_owner_off_at = $2 WHERE id = $1`, [e.id, clock.now()]); } finally { await admin.end(); }
    assert.equal((await mode(se, 'assistant')).status, 200);
    const r = (await read(e.id))!;
    assert.deepEqual([r.first_session_mode, r.first_session_source], ['manual', 'mode_set']);
  });

  it('m4: completed_when_first_seen follows whether THIS call inserted the row, not equal timestamps (a late completion with a repeated clock reading is false)', async () => {
    const f = await createTenant(t.db, 'f7-f'); const sf = await signIn(t, f);
    await get(sf); // first session, not complete
    // The clock does not move between the first read and the completing skips: the old `first_session_at = $3` test would say true.
    await skipAll(sf);
    const r = (await read(f.id))!;
    assert.equal(r.first_session_at.getTime(), r.completed_at!.getTime(), 'same clock reading, as with two requests in one millisecond');
    assert.equal(r.completed_when_first_seen, false);
  });
});
