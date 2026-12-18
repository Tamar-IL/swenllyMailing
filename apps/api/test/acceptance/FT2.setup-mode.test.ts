/**
 * FT-2 Phase 4 — `last_mode` (doc 20 section 5, 6.8): the owner's chosen setup mode, stored per tenant, returned by GET /api/setup,
 * and forced to 'manual' whenever the assistant is not effectively enabled, whatever is stored. Real routes, real database.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { clusterIsUp, url as dbUrl } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import { manualClock } from '../../src/lib/clock.ts';

type Setup = { setup: { mode: string; lastMode: string | null; steps: unknown[]; commitAvailable: boolean } };
type Err = { error?: string };
const ON = { ASSISTANT_ENABLED: 'true', DATABASE_ASSISTANT_URL: 'postgres://unused@localhost/unused' };

/** One app per assistant setting: the master switch is deployment config. */
async function world(label: string, env: Record<string, string>) {
  const clock = manualClock('2026-12-18T09:00:00.000Z');
  const t = await createTestApp({ label, clock, env });
  const shop = await createTenant(t.db, 'shop'); const other = await createTenant(t.db, 'other');
  return { t, clock, shop, other, s: await signIn(t, shop), so: await signIn(t, other) };
}

describe('FT-2 setup mode (assistant disabled in this deployment)', () => {
  let w: Awaited<ReturnType<typeof world>>;
  const get = async (s: Session) => { const r = await api<Setup>(w.t, s, 'GET', '/api/setup'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.setup; };
  before(async () => { assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh'); w = await world('ft2modeoff', {}); });
  after(async () => { await w?.t.drop(); });

  it('with the assistant off the effective mode is manual and nothing is stored', async () => {
    const st = await get(w.s);
    assert.deepEqual([st.mode, st.lastMode], ['manual', null]);
  });
  it('a stored choice of assistant is kept but does not take effect while the assistant is off', async () => {
    const r = await api<Setup & Err>(w.t, w.s, 'PATCH', '/api/setup/mode', { mode: 'assistant' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.setup.mode, r.body.setup.lastMode], ['manual', 'assistant']);
    assert.deepEqual([(await get(w.s)).mode, (await get(w.s)).lastMode], ['manual', 'assistant']);
  });
});

describe('FT-2 setup mode (assistant enabled)', () => {
  let w: Awaited<ReturnType<typeof world>>;
  const get = async (s: Session) => { const r = await api<Setup>(w.t, s, 'GET', '/api/setup'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.setup; };
  const put = (s: Session, mode: unknown) => api<Setup & Err>(w.t, s, 'PATCH', '/api/setup/mode', { mode });
  const modeAudits = async (tenantId: string) => (await auditRows(w.t.db, tenantId)).filter((r) => r.action === 'setup.mode_set');
  before(async () => { assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh'); w = await world('ft2modeon', ON); });
  after(async () => { await w?.t.drop(); });

  it('a tenant that never chose is in assistant mode (the default), with lastMode null', async () => {
    const st = await get(w.s);
    assert.deepEqual([st.mode, st.lastMode], ['assistant', null]);
  });
  it('the owner switches to manual and back; GET /api/setup and every setup answer carry it', async () => {
    let r = await put(w.s, 'manual');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.setup.mode, r.body.setup.lastMode], ['manual', 'manual']);
    assert.deepEqual([(await get(w.s)).mode, (await get(w.s)).lastMode], ['manual', 'manual']);
    const skip = await api<Setup>(w.t, w.s, 'POST', '/api/setup/groups/skip');
    assert.equal(skip.body.setup.mode, 'manual', 'a skip answer carries the same mode');
    await api(w.t, w.s, 'POST', '/api/setup/groups/unskip');
    r = await put(w.s, 'assistant');
    assert.deepEqual([r.body.setup.mode, r.body.setup.lastMode], ['assistant', 'assistant']);
  });
  it('the choice is per tenant: another tenant is untouched', async () => {
    await put(w.s, 'manual');
    assert.deepEqual([(await get(w.so)).mode, (await get(w.so)).lastMode], ['assistant', null]);
    await put(w.s, 'assistant');
  });
  it('is idempotent and audited once per change, with the previous value', async () => {
    const before = (await modeAudits(w.shop.id)).length;
    await put(w.s, 'assistant'); await put(w.s, 'assistant');
    assert.equal((await modeAudits(w.shop.id)).length, before, 'choosing the stored value again writes no audit row');
    await put(w.s, 'manual');
    const rows = await modeAudits(w.shop.id);
    assert.equal(rows.length, before + 1);
    assert.deepEqual([rows.at(-1)!.detail?.['mode'], rows.at(-1)!.detail?.['from']], ['manual', 'assistant']);
    await put(w.s, 'assistant');
  });
  it('refuses a missing, unknown or non-string mode with 400 and stores nothing', async () => {
    for (const bad of [undefined, 'chat', '', 7, null, ['assistant']]) {
      assert.equal((await put(w.s, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await get(w.s)).lastMode, 'assistant');
  });
  it('requires a signed-in owner: signed out is refused, a member is 403 owner_only and nothing is written', async () => {
    const bare = await api(w.t, null, 'PATCH', '/api/setup/mode', { mode: 'manual' });
    assert.ok(bare.status === 401 || bare.status === 403, `bare: ${bare.status}`);
    const csrf = await w.t.app.http.inject({ method: 'PATCH', url: '/api/setup/mode', headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'bootstrap' }, payload: '{"mode":"manual"}' });
    assert.equal(csrf.statusCode, 401);
    const m = await signIn(w.t, w.shop, { email: 'member@shop.example' });
    const admin = new pg.Client({ connectionString: dbUrl('postgres', w.t.database) });
    await admin.connect();
    try { await admin.query(`UPDATE tenant_members SET role='member' WHERE tenant_id=$1 AND user_id=$2`, [w.shop.id, m.userId]); } finally { await admin.end(); }
    const r = await put(m, 'manual');
    assert.equal(r.status, 403); assert.equal(r.body.error, 'owner_only');
    assert.equal((await get(w.s)).lastMode, 'assistant');
  });

  describe('the effective mode follows "assistant effectively enabled", whatever is stored', () => {
    it('the owner\'s own off-switch forces manual, keeps the stored choice, and turning it back on restores it', async () => {
      await put(w.s, 'assistant');
      assert.equal((await api(w.t, w.s, 'PATCH', '/api/settings/assistant', { enabled: false })).status, 200);
      assert.deepEqual([(await get(w.s)).mode, (await get(w.s)).lastMode], ['manual', 'assistant']);
      assert.equal((await api(w.t, w.s, 'PATCH', '/api/settings/assistant', { enabled: true })).status, 200);
      assert.equal((await get(w.s)).mode, 'assistant');
    });
    it('the operator\'s per-tenant switch forces manual for that tenant only', async () => {
      await w.t.db.withSystem((tx) => tx.query(`UPDATE tenants SET assistant_disabled_at = $2 WHERE id = $1`, [w.shop.id, w.clock.now()]));
      assert.equal((await get(w.s)).mode, 'manual');
      assert.equal((await get(w.so)).mode, 'assistant');
      await w.t.db.withSystem((tx) => tx.query(`UPDATE tenants SET assistant_disabled_at = NULL WHERE id = $1`, [w.shop.id]));
      assert.equal((await get(w.s)).mode, 'assistant');
    });
    it('the platform kill switch forces manual for everyone', async () => {
      await w.t.db.withSystem((tx) => tx.query(`UPDATE platform_flags SET assistant_enabled = false`));
      assert.deepEqual([(await get(w.s)).mode, (await get(w.so)).mode], ['manual', 'manual']);
      await w.t.db.withSystem((tx) => tx.query(`UPDATE platform_flags SET assistant_enabled = true`));
      assert.equal((await get(w.s)).mode, 'assistant');
    });
  });
});
