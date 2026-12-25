/**
 * TEAM — every route of the API, called as the people who should not get through it.
 *
 *   an editor            reaches what `editorAccess.ts` names and gets 403 `owner_only` for the rest, reads included
 *   a removed person     gets 401 for everything, on the cookie that worked a moment ago
 *   a disabled account   the same
 *   a person of another  sees nothing of this business; a person who belongs to both acts only in the one the SESSION says,
 *   business             with that business's role, and cannot name the other in a header, a body or an id
 *
 * The routes come from the manifest, so a new route is walked without anybody remembering to add it. A refused call must also
 * have changed nothing: the whole business is compared, row by row, before and after.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, signInEditor, type Session } from '../helpers/dashboard.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { API_ROUTES } from '../../src/http/routes.manifest.ts';
import { editorMay } from '../../src/http/editorAccess.ts';
import type { DashboardRoute } from '../../src/http/kernel.ts';

const ROUTES = API_ROUTES.filter((r): r is DashboardRoute => r.auth === 'session');
const NOBODY = '00000000-0000-4000-8000-000000000000';
const at = (r: DashboardRoute, id = NOBODY): string => r.url.replace(/:[a-zA-Z0-9_]+/g, id);
const key = (r: { method: string; url: string }): string => `${r.method} ${r.url}`;
/** A body that would do something if it got through. */
const BODY = { confirm: true, displayName: 'הועבר', email: 'x@attacker.example', role: 'owner', reason: 'not_relevant', mode: 'manual', code: '123456', text: 'שלום', name: 'שם', shown: {} };

describe('TEAM: every route, as somebody who should not get through', () => {
  let t: TestApp; let shop: TestTenant; let other: TestTenant; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let owner: Session; let editor: Session; let otherOwner: Session;

  /** Every row of every table that belongs to a business, for the "nothing changed" half. */
  const picture = async (tenantId: string): Promise<Record<string, string>> => {
    const tables = (await su.query<{ t: string }>(
      `SELECT c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND x.table_type = 'BASE TABLE' ORDER BY 1`)).rows.map((r) => r.t);
    const out: Record<string, string> = {};
    for (const tbl of tables) {
      out[tbl] = (await su.query<{ h: string }>(`SELECT count(*)::text || ':' || coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS h FROM ${tbl} x WHERE tenant_id = $1`, [tenantId])).rows[0]!.h;
    }
    out['tenants'] = (await su.query<{ h: string }>(`SELECT md5(x::text) AS h FROM tenants x WHERE id = $1`, [tenantId])).rows[0]!.h;
    return out;
  };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'teamwalk', assistant: true });
    su = await connectSuperuser(t.database);
    shop = await createTenant(t.db, 'walkshop'); other = await createTenant(t.db, 'walkother');
    owner = await signIn(t, shop); otherOwner = await signIn(t, other);
    editor = await signInEditor(t, shop);
    await configureSender(t.db, shop.id);
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('EDITOR: 403 on every route that is not on the list, whatever the method, and nothing changed', async () => {
    const before = await picture(shop.id);
    const denied = ROUTES.filter((r) => !editorMay(r.method, r.url));
    assert.ok(denied.length > 60, `only ${denied.length} routes were walked`);
    const wrong: string[] = [];
    for (const r of denied) {
      const res = await api<{ error?: string }>(t, editor, r.method, at(r), BODY);
      if (res.status !== 403 || res.body.error !== 'owner_only') wrong.push(`${key(r)} -> ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(await picture(shop.id), before, 'a refused call changed something');
  });

  it('EDITOR: every route on the list is really reached (a list that is refused anyway would hide a broken screen)', async () => {
    const wrong: string[] = [];
    for (const r of ROUTES.filter((x) => editorMay(x.method, x.url))) {
      if (/\/api\/businesses\/(switch|join)/.test(r.url)) continue;                      // walked in TEAM.switch
      const res = await api<{ error?: string }>(t, editor, r.method, at(r));
      // The preview is asked for by a name in the query, which this walk does not give.
      const expected = r.resourceParam || r.url === '/api/design/preview' && r.method === 'GET' || r.url === '/api/design-gallery/preview' || r.url === '/api/design-gallery/item' ? [404] : [200, 400];
      if (!expected.includes(res.status)) wrong.push(`${key(r)} -> ${res.status} ${JSON.stringify(res.body).slice(0, 160)}`);
    }
    assert.deepEqual(wrong, []);
  });

  it('EDITOR: prepares a message from start to finish, and cannot take the last step or any that leads to it', async () => {
    const d = await api<{ broadcast: { id: string } } & { id: string }>(t, editor, 'POST', '/api/broadcasts', { subject: 'שיעור חדש', bodyText: 'שלום לכולם' });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    const id = d.body.broadcast?.id ?? d.body.id;
    assert.equal((await api(t, editor, 'PATCH', `/api/broadcasts/${id}`, { bodyText: 'שלום לכולם, השיעור ביום ראשון' })).status, 200);
    assert.equal((await api(t, editor, 'POST', `/api/broadcasts/${id}/lint`)).status, 200);
    const review = await api<{ contentDigest: string }>(t, editor, 'GET', `/api/broadcasts/${id}/review`);
    assert.equal(review.status, 200);
    for (const [step, body] of [['send-lock', { contentDigest: review.body.contentDigest }], ['acknowledge-warnings', { contentDigest: review.body.contentDigest }], ['schedule', { contentDigest: review.body.contentDigest }], ['cancel', {}]] as const) {
      assert.equal((await api(t, editor, 'POST', `/api/broadcasts/${id}/${step}`, body)).status, 403, step);
    }
    // The same draft, the same digest, by the owner: the refusal above was about the person.
    assert.equal((await api(t, owner, 'POST', `/api/broadcasts/${id}/send-lock`, { contentDigest: review.body.contentDigest })).status, 200);
    // While the owner is reviewing, the editor cannot move the text under them.
    assert.equal((await api(t, editor, 'PATCH', `/api/broadcasts/${id}`, { bodyText: 'משהו אחר' })).status, 409);
    assert.equal((await api(t, editor, 'DELETE', `/api/broadcasts/${id}/send-lock`)).status, 403);
    assert.equal((await api(t, owner, 'DELETE', `/api/broadcasts/${id}/send-lock`)).status, 200);
  });

  it('EDITOR: is not shown alerts that lead to screens they cannot open', async () => {
    await su.query(`INSERT INTO anomalies (tenant_id, kind, severity, scope_key, detail, first_seen_at, last_seen_at) VALUES ($1, 'rate.sender', 'warn', 'walk', '{}', now(), now())`, [shop.id]);
    const kinds = async (s: Session, url: string, field: string) => ((await api<Record<string, { kind: string }[]>>(t, s, 'GET', url)).body[field] ?? []).map((c) => c.kind);
    assert.deepEqual(await kinds(owner, '/api/home', 'actionStrip'), ['rate_limited']);
    assert.deepEqual(await kinds(owner, '/api/notices', 'items'), ['rate_limited']);
    assert.deepEqual(await kinds(editor, '/api/home', 'actionStrip'), []);
    assert.deepEqual(await kinds(editor, '/api/notices', 'items'), []);
  });

  it('PERSON OF BOTH: acts in the business of the session with the role held THERE, and an id of the other is a 404', async () => {
    // Owner of `other`, editor of `shop`, signed in to `shop`.
    const both = await signInEditor(t, shop, 'both@walk.example');
    await su.query(`INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`, [other.id, both.userId]);
    const theirs = await api<{ id: string; broadcast?: { id: string } }>(t, otherOwner, 'POST', '/api/broadcasts', { subject: 'שלהם', bodyText: 'שלום' });
    const theirId = theirs.body.broadcast?.id ?? theirs.body.id;
    const before = await picture(other.id);

    const wrong: string[] = [];
    for (const r of ROUTES.filter((x) => !editorMay(x.method, x.url))) {
      const res = await api(t, both, r.method, at(r, theirId), { ...BODY, tenantId: other.id, businessId: other.id });
      if (res.status !== 403) wrong.push(`${key(r)} -> ${res.status}`);
    }
    assert.deepEqual(wrong, [], 'being the owner of another business opened something here');
    for (const [m, u] of [['GET', `/api/broadcasts/${theirId}`], ['PATCH', `/api/broadcasts/${theirId}`], ['GET', `/api/broadcasts/${theirId}/review`]] as const) {
      assert.equal((await api(t, both, m, u, { subject: 'שלי' })).status, 404, `${m} ${u}`);
    }
    // Naming the other business in the header chooses nothing: it can only be refused.
    const claimed = await t.app.http.inject({ method: 'GET', url: '/api/home', headers: { cookie: both.cookie, 'x-swenlly-business': other.id } });
    assert.equal(claimed.statusCode, 409); assert.equal(JSON.parse(claimed.body).error, 'business_changed');
    assert.deepEqual(await picture(other.id), before);
  });

  it('STRANGER: the owner of another business gets nothing of this one from any address that carries its id', async () => {
    const mine = await api<{ id: string; broadcast?: { id: string } }>(t, owner, 'POST', '/api/broadcasts', { subject: 'שלנו', bodyText: 'שלום' });
    const id = mine.body.broadcast?.id ?? mine.body.id;
    const before = await picture(shop.id);
    const wrong: string[] = [];
    for (const r of ROUTES.filter((x) => x.resourceParam)) {
      for (const theirs of [id, editor.userId]) {
        const res = await api(t, otherOwner, r.method, at(r, theirs), BODY);
        if (res.status !== 404) wrong.push(`${key(r)} -> ${res.status}`);
      }
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(await picture(shop.id), before);
  });

  it('REMOVED: 401 on every route, from the next request, on the cookie that just worked; the account itself is untouched', async () => {
    const gone = await signInEditor(t, shop, 'gone@walk.example');
    assert.equal((await api(t, gone, 'GET', '/api/home')).status, 200);
    const out = await api<{ sessionsEnded: number }>(t, owner, 'DELETE', `/api/team/members/${gone.userId}`);
    assert.equal(out.status, 200, JSON.stringify(out.body)); assert.equal(out.body.sessionsEnded, 1);
    const wrong: string[] = [];
    for (const r of ROUTES) { const res = await api(t, gone, r.method, at(r), BODY); if (res.status !== 401) wrong.push(`${key(r)} -> ${res.status}`); }
    assert.deepEqual(wrong, []);
    const login = await t.app.http.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'b' }, payload: JSON.stringify({ email: gone.email, password: gone.password }) });
    assert.equal(login.statusCode, 401, 'a person with no business has nothing to sign in to');
  });

  it('REMOVED BEHIND THE SERVER\'S BACK: a membership that disappears by any other path ends the session too', async () => {
    const gone = await signInEditor(t, shop, 'gone2@walk.example');
    await su.query(`DELETE FROM tenant_members WHERE user_id = $1`, [gone.userId]);     // no session was revoked
    for (const r of ROUTES.filter((x) => x.method === 'GET')) assert.equal((await api(t, gone, 'GET', at(r))).status, 401, key(r));
  });

  it('DEMOTED: an owner who becomes an editor loses the owner\'s routes on the very next request, on the same session', async () => {
    const second = await signIn(t, shop, { email: 'second@walk.example' });
    assert.equal((await api(t, second, 'GET', '/api/team')).status, 200);
    assert.equal((await api(t, owner, 'PATCH', `/api/team/members/${second.userId}`, { role: 'member' })).status, 200);
    assert.equal((await api(t, second, 'GET', '/api/team')).status, 403);
    assert.equal((await api(t, second, 'GET', '/api/home')).status, 200);
  });

  it('DISABLED: 401 everywhere', async () => {
    const off = await signInEditor(t, shop, 'off@walk.example');
    await su.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [off.userId]);
    for (const r of ROUTES.filter((x) => x.method === 'GET')) assert.equal((await api(t, off, 'GET', at(r))).status, 401, key(r));
  });
});
