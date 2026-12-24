/** TEAM — one person, several businesses: where they land, how they move, and what a page left open in the old one can do. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, logIn, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock } from '../../src/lib/clock.ts';

type Me = { tenant: { id: string; slug: string }; csrfToken: string };

describe('TEAM: moving between businesses', () => {
  let t: TestApp; let a: TestTenant; let b: TestTenant; let c: TestTenant; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let p: Session;
  const clock = manualClock(new Date('2026-06-09T09:00:00Z'));
  const me = async (s: Session) => (await api<Me>(t, s, 'GET', '/api/auth/me')).body;
  const raw = (s: Session, method: 'GET' | 'PATCH' | 'POST', url: string, headers: Record<string, string>, body?: unknown) => t.app.http.inject({
    method, url, headers: { cookie: s.cookie, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'teamswitch', clock });
    su = await connectSuperuser(t.database);
    a = await createTenant(t.db, 'swa'); b = await createTenant(t.db, 'swb'); c = await createTenant(t.db, 'swc');
    p = await signIn(t, a, { email: 'p@sw.example' });
    await su.query(`INSERT INTO tenant_members (tenant_id, user_id, role, created_at) VALUES ($1, $2, 'owner', now() + interval '1 hour')`, [b.id, p.userId]);
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('a business they do not belong to, or that does not exist, is a 404 and moves nothing', async () => {
    for (const id of [c.id, '00000000-0000-4000-8000-000000000000', 'not-an-id', null]) assert.equal((await api(t, p, 'POST', '/api/businesses/switch', { businessId: id })).status, 404, String(id));
    assert.equal((await me(p)).tenant.slug, 'swa');
  });

  it('after a switch every request acts in the new business, and the old page is refused rather than writing to the wrong one', async () => {
    assert.equal((await api(t, p, 'POST', '/api/businesses/switch', { businessId: b.id })).status, 200);
    const now = await me(p);
    assert.equal(now.tenant.slug, 'swb');

    // A tab that was opened in the first business. Its token belongs to the first business.
    const stale = await raw(p, 'PATCH', '/api/settings', { 'x-swenlly-csrf': p.csrfToken, 'x-swenlly-business': a.id }, { displayName: 'טעות' });
    assert.equal(stale.statusCode, 409); assert.equal(JSON.parse(stale.body).error, 'business_changed');
    // The same tab without the header is stopped by the token alone.
    assert.equal((await raw(p, 'PATCH', '/api/settings', { 'x-swenlly-csrf': p.csrfToken }, { displayName: 'טעות' })).statusCode, 403);
    // The first business's token under the second one's name is not a pair.
    assert.equal((await raw(p, 'PATCH', '/api/settings', { 'x-swenlly-csrf': p.csrfToken, 'x-swenlly-business': b.id }, { displayName: 'טעות' })).statusCode, 403);
    // A read from the old tab says so too, instead of showing one business's list under the other's name.
    assert.equal((await raw(p, 'GET', '/api/subscribers', { 'x-swenlly-business': a.id })).statusCode, 409);

    const fresh = await raw(p, 'PATCH', '/api/settings', { 'x-swenlly-csrf': now.csrfToken, 'x-swenlly-business': b.id }, { displayName: 'העסק השני' });
    assert.equal(fresh.statusCode, 200, fresh.body);
    const names = (await su.query<{ id: string; n: string }>(`SELECT id, display_name AS n FROM tenants WHERE id = ANY($1)`, [[a.id, b.id]])).rows;
    assert.equal(names.find((x) => x.id === b.id)!.n, 'העסק השני'); assert.equal(names.find((x) => x.id === a.id)!.n, a.displayName);
  });

  it('one session\'s switch does not move another session of the same person, and the next sign-in opens the last one used', async () => {
    clock.advance(60_000);
    const second = await logIn(t, p.email, p.password, p);
    assert.equal((await me(second)).tenant.slug, 'swb', 'the last business used');
    const tok = (await me(second)).csrfToken;
    clock.advance(60_000);
    assert.equal((await raw(second, 'POST', '/api/businesses/switch', { 'x-swenlly-csrf': tok }, { businessId: a.id })).statusCode, 200);
    assert.equal((await me(second)).tenant.slug, 'swa'); assert.equal((await me(p)).tenant.slug, 'swb');
    clock.advance(60_000); await me(second);
    assert.equal((await me(await logIn(t, p.email, p.password, p))).tenant.slug, 'swa');
  });

  it('removed from the open business: signed out, not moved; the next sign-in opens the one that is left', async () => {
    const s = await logIn(t, p.email, p.password, p);
    const at = (await me(s)).tenant;
    await su.query(`DELETE FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`, [at.id, p.userId]);
    assert.equal((await api(t, s, 'GET', '/api/auth/me')).status, 401);
    assert.notEqual((await me(await logIn(t, p.email, p.password, p))).tenant.id, at.id);
  });

  it('a session from before this feature is given one business, once', async () => {
    const s = await logIn(t, p.email, p.password, p);
    await su.query(`UPDATE sessions SET active_tenant_id = NULL WHERE user_id = $1`, [p.userId]);
    assert.equal((await api(t, s, 'GET', '/api/auth/me')).status, 200);
    assert.ok((await su.query(`SELECT 1 FROM sessions WHERE user_id = $1 AND active_tenant_id IS NOT NULL`, [p.userId])).rowCount);
  });
});
