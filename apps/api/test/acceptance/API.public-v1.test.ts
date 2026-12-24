/** The public API: who gets in, what a key may do, and the consent rules it cannot go round. */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { connectSuperuser } from '../helpers/db.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { V1_ROUTES } from '../../src/http/v1/routes.manifest.ts';
import { ADDS_PER_HOUR, REQUESTS_PER_MINUTE } from '../../src/domain/publicapi/limits.ts';
import { CONSENT, makeKey, v1 } from '../helpers/v1.ts';

const START = new Date('2026-06-02T09:00:00.000Z');
const statusOf = async (t: TestApp, tenant: TestTenant, email: string): Promise<string | undefined> => t.db.withTenant(tenant.id, async (tx) =>
  (await tx.query<{ status: string }>(`SELECT status::text AS status FROM subscribers WHERE email = $1::citext`, [email])).rows[0]?.status);

describe('public API v1', () => {
  let t: TestApp, a: TestTenant, b: TestTenant, sa: Session, sb: Session, clock: ManualClock;
  before(async () => {
    clock = manualClock(START);
    t = await createTestApp({ label: 'apiv1', clock, captureLogs: true, env: { IMPORT_COMMIT_ENABLED: 'true' } });
    a = await createTenant(t.db, 'alpha'); b = await createTenant(t.db, 'beta');
    sa = await signIn(t, a); sb = await signIn(t, b);
    await configureSender(t.db, a.id); await configureSender(t.db, b.id);
  });
  after(async () => { await t?.drop(); });
  beforeEach(async () => { for (const x of [a, b]) await t.db.withTenant(x.id, (tx) => tx.query(`UPDATE api_keys SET revoked_at = $1 WHERE revoked_at IS NULL`, [clock.now()])); });
  const all = ['read', 'subscribers', 'drafts'];
  const nextMinute = (): void => { void clock.advance(61_000); };

  it('a key is shown once, stored as a hash, and never comes back', async () => {
    const k = await makeKey(t, sa, ['read']);
    assert.match(k.secret, /^swk_[a-z2-7]{16}_[A-Za-z0-9_-]{43}$/);
    const list = await api<{ keys: Record<string, unknown>[] }>(t, sa, 'GET', '/api/api-keys');
    assert.ok(!JSON.stringify(list.body).includes(k.secret.slice(12)));
    const row = await t.db.withTenant(a.id, async (tx) => JSON.stringify((await tx.query(`SELECT * FROM api_keys WHERE id = $1`, [k.id])).rows));
    assert.ok(!row.includes(k.secret.slice(21)), 'the secret part is in the table');
    const audit = await t.db.withTenant(a.id, async (tx) => JSON.stringify((await tx.query(`SELECT detail FROM audit_log WHERE action LIKE 'api_key.%'`)).rows));
    assert.ok(!audit.includes(k.secret.slice(4, 20)));
  });

  it('refuses no key, a wrong secret, an unknown key, a revoked one and an expired one, each by its code', async () => {
    const k = await makeKey(t, sa, ['read'], { expiresInDays: 30 });
    assert.equal((await v1(t, null, 'GET', '/account')).body['error'], 'key_missing');
    const wrong = k.secret.slice(0, -4) + (k.secret.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    assert.deepEqual([(await v1(t, wrong, 'GET', '/account')).status, (await v1(t, wrong, 'GET', '/account')).body['error']], [401, 'key_invalid']);
    assert.equal((await v1(t, 'swk_nope', 'GET', '/account')).body['error'], 'key_invalid');
    assert.equal((await v1(t, k.secret, 'GET', '/account')).status, 200);
    await clock.advance(31 * 86_400_000);
    assert.equal((await v1(t, k.secret, 'GET', '/account')).body['error'], 'key_expired');
    sa = { ...sa, ...(await relogin(t, sa)) }; sb = { ...sb, ...(await relogin(t, sb)) };
    const k2 = await makeKey(t, sa, ['read']);
    assert.equal((await v1(t, k2.secret, 'GET', '/account')).status, 200);
    assert.equal((await api(t, sa, 'POST', `/api/api-keys/${k2.id}/revoke`)).status, 200);
    assert.equal((await v1(t, k2.secret, 'GET', '/account')).body['error'], 'key_revoked');
  });

  it('two doors: a cookie opens no key route, and a key opens no dashboard route', async () => {
    const k = await makeKey(t, sa, all);
    const withCookie = await t.app.http.inject({ method: 'GET', url: '/api/v1/account', headers: { cookie: sa.cookie, 'x-swenlly-csrf': sa.csrfToken } });
    assert.equal(withCookie.statusCode, 401);
    for (const url of ['/api/subscribers', '/api/api-keys', '/api/webhooks', '/api/auth/me']) {
      const r = await t.app.http.inject({ method: 'GET', url, headers: { authorization: `Bearer ${k.secret}` } });
      assert.equal(r.statusCode, 401, url);
    }
    // Another account's cookie beside the key changes nothing: the key names the account.
    const both = await t.app.http.inject({ method: 'GET', url: '/api/v1/account', headers: { cookie: sb.cookie, authorization: `Bearer ${k.secret}` } });
    assert.equal(JSON.parse(both.body).name, a.displayName);
    assert.equal(both.headers['access-control-allow-origin'], undefined);
  });

  it('a key does only what it was given, on every route', async () => {
    const read = await makeKey(t, sa, ['read']);
    for (const r of V1_ROUTES.filter((x) => x.scope !== 'read')) {
      const res = await v1(t, read.secret, r.method, r.url.replace('/api/v1', '').replace(':id', '00000000-0000-4000-8000-000000000000'), {});
      assert.deepEqual([res.status, res.body['error']], [403, 'scope_missing'], r.url);
    }
    const drafts = await makeKey(t, sa, ['drafts']);
    assert.equal((await v1(t, drafts.secret, 'POST', '/groups', { name: 'חדשה' })).body['error'], 'scope_missing');
  });

  it('no value in an address reaches the database unread: a NUL in any of them, on every route, and any cursor that is not ours', async () => {
    nextMinute();
    const k = await makeKey(t, sa, all), some = '00000000-0000-4000-8000-000000000000';
    for (const r of V1_ROUTES) {
      const path = r.url.replace('/api/v1', '');
      if (path.includes(':id')) {
        const res = await v1(t, k.secret, r.method, path.replace(':id', `${some}%00`), {});
        assert.deepEqual([res.status, res.body['error'], res.body['property']], [400, 'invalid_parameter', 'id'], r.url);
      }
      for (const q of ['search', 'cursor', 'limit', 'status', 'group_id', 'anything']) {
        const res = await v1(t, k.secret, r.method, `${path.replace(':id', some)}?${q}=a%00b`, {});
        assert.deepEqual([res.status, res.body['error'], res.body['property']], [400, 'invalid_parameter', q], `${r.url} ${q}`);
      }
      nextMinute();
    }
    const c = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    for (const path of ['/subscribers', '/mailings', '/groups']) for (const cur of ['zz', c(['x', 'y']), c({ v: 'x', id: 'y' }), c({ v: '2026-01-01T00:00:00Z\0', id: some }), c({ v: '2026-01-01T00:00:00Z', id: `${some}\0` }), c({ v: null, id: some }), c(null)]) {
      const res = await v1(t, k.secret, 'GET', `${path}?cursor=${cur}`);
      assert.deepEqual([res.status, res.body['error']], [400, 'invalid_cursor'], `${path} ${cur}`);
    }
  });

  it('dies with its owner: a key stops when that person is no longer an active owner', async () => {
    const c = await createTenant(t.db, 'gamma'), sc = await signIn(t, c), k = await makeKey(t, sc, ['read']);
    assert.equal((await v1(t, k.secret, 'GET', '/account')).status, 200);
    await t.db.withSystem((tx) => tx.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [sc.userId]));
    assert.equal((await v1(t, k.secret, 'GET', '/account')).body['error'], 'account_inactive');
    await t.db.withSystem((tx) => tx.query(`UPDATE users SET status = 'active' WHERE id = $1`, [sc.userId]));
    await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [c.id]));
    assert.equal((await v1(t, k.secret, 'GET', '/account')).body['error'], 'account_inactive');
  });

  it('a suspended business can still take a person off its list, and nothing else', async () => {
    const c = await createTenant(t.db, 'delta'), sc = await signIn(t, c), k = await makeKey(t, sc, all);
    const added = await v1(t, k.secret, 'POST', '/subscribers', { email: 'leaver@reader.example', consent: CONSENT });
    assert.equal(added.status, 202, JSON.stringify(added.body));
    const id = (await v1<{ data: { id: string }[] }>(t, k.secret, 'GET', '/subscribers')).body.data[0]!.id;
    await t.db.withSystem((tx) => tx.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [c.id]));
    for (const [method, path, body] of [['GET', '/subscribers'], ['POST', '/subscribers', { email: 'x@reader.example', consent: CONSENT }], ['PATCH', `/subscribers/${id}`, { name: 'x' }]] as const) {
      assert.equal((await v1(t, k.secret, method, path, body)).body['error'], 'account_inactive', `${method} ${path}`);
    }
    const out = await v1(t, k.secret, 'POST', `/subscribers/${id}/unsubscribe`);
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body['status'], 'unsubscribed');
    await t.db.withSystem((tx) => tx.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [sc.userId]));
    assert.equal((await v1(t, k.secret, 'POST', `/subscribers/${id}/unsubscribe`)).body['error'], 'account_inactive');
  });

  it('adding a person sends the confirmation mail and waits for their answer', async () => {
    nextMinute();
    const k = await makeKey(t, sa, all);
    const fld = await api<{ id: string }>(t, sa, 'POST', '/api/subscriber-fields', { name: 'עיר', kind: 'text' });
    const g = await v1<{ id: string }>(t, k.secret, 'POST', '/groups', { name: 'מהאתר' });
    assert.equal(g.status, 201);
    const fields = await v1<{ data: { id: string; name: string }[] }>(t, k.secret, 'GET', '/fields');
    assert.equal(fields.body.data[0]!.name, 'עיר', JSON.stringify([fld.status, fld.body]));
    const r = await v1(t, k.secret, 'POST', '/subscribers', { email: 'New@Reader.example', name: 'רות', consent: CONSENT, fields: { [fields.body.data[0]!.id]: 'צפת' }, group_id: g.body.id });
    assert.deepEqual([r.status, r.body['result'], r.body['status']], [202, 'invited', 'pending']);
    await t.app.worker.drain();
    assert.equal(await statusOf(t, a, 'new@reader.example'), 'PENDING');
    const found = await v1<{ data: Record<string, unknown>[] }>(t, k.secret, 'GET', '/subscribers?search=new@reader');
    assert.deepEqual(found.body.data[0]!['fields'], { [fields.body.data[0]!.id]: 'צפת' });
    assert.deepEqual((found.body.data[0]!['groups'] as { name: string }[]).map((x) => x.name), ['מהאתר']);
    await clock.advance(30 * 60_000); await t.app.worker.drain();
    assert.equal(t.outbound.sent.filter((m) => m.to === 'new@reader.example').length, 1, 'exactly one confirmation mail');
    // The same person again: nothing new happens and nobody is written to twice.
    const again = await v1(t, k.secret, 'POST', '/subscribers', { email: 'new@reader.example', consent: CONSENT });
    assert.deepEqual([again.status, again.body['result'], again.body['status']], [200, 'already_on_list', 'pending']);
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.filter((m) => m.to === 'new@reader.example').length, 1);
  });

  it('there is no way to say "already agreed", and no add without saying where the address came from', async () => {
    const k = await makeKey(t, sa, all), email = 'nobody@reader.example';
    for (const [body, code] of [
      [{ email }, 'consent_required'], [{ email, consent: { attest: false, basis: 'event_signup' } }, 'consent_required'],
      [{ email, consent: { attest: true, basis: 'verbal' } }, 'consent_required'], [{ email, consent: { attest: true, basis: 'other' } }, 'consent_note_required'],
      [{ email, consent: CONSENT, status: 'active' }, 'unknown_property'], [{ email, consent: { ...CONSENT, confirmed: true } }, 'unknown_property'],
      [{ email: 'not an address', consent: CONSENT }, 'invalid_email'],
    ] as const) assert.equal((await v1(t, k.secret, 'POST', '/subscribers', body)).body['error'], code, JSON.stringify(body));
    await t.app.worker.drain();
    assert.equal(await statusOf(t, a, email), undefined);
  });

  it('someone who left, or whose address is blocked, is never written to and never brought back', async () => {
    nextMinute();
    const k = await makeKey(t, sa, all), id = await subscribeAndConfirm(t, a, 'leaver@reader.example');
    const off = await v1(t, k.secret, 'POST', `/subscribers/${id}/unsubscribe`);
    assert.deepEqual([off.status, off.body['status']], [200, 'unsubscribed']);
    await t.app.worker.drain();
    const mails = t.outbound.sent.length;
    const back = await v1(t, k.secret, 'POST', '/subscribers', { email: 'leaver@reader.example', consent: CONSENT });
    assert.deepEqual([back.status, back.body['error']], [409, 'left_the_list']);
    assert.equal((await v1(t, k.secret, 'PATCH', `/subscribers/${id}`, { status: 'active' })).body['error'], 'unknown_property');
    // Suppressed with no row on the list: one neutral answer, so the block list cannot be read through this route.
    await t.db.withTenant(a.id, (tx) => tx.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) VALUES ($1,'blocked@reader.example','complaint',true,'test')`, [a.id]));
    const blocked = await v1(t, k.secret, 'POST', '/subscribers', { email: 'blocked@reader.example', consent: CONSENT });
    assert.deepEqual([blocked.status, blocked.body['error']], [409, 'not_invitable']);
    await t.app.worker.drain(); await clock.advance(3_600_000); await t.app.worker.drain();
    assert.equal(t.outbound.sent.length, mails, 'nobody was written to');
    assert.equal(await statusOf(t, a, 'leaver@reader.example'), 'UNSUBSCRIBED');
    assert.equal(await statusOf(t, a, 'blocked@reader.example'), undefined);
  });

  it('looks at the block list are metered like the dashboard\'s own', async () => {
    const c = await createTenant(t.db, 'probe'), sc = await signIn(t, c), k = await makeKey(t, sc, all);
    const max = t.config.imports.manualPreviewPerHour;
    await t.db.withTenant(c.id, async (tx) => { for (let i = 0; i <= max; i++) await tx.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) VALUES ($1,$2,'complaint',true,'test')`, [c.id, `x${i}@reader.example`]); });
    const codes: unknown[] = [];
    for (let i = 0; i <= max; i++) codes.push((await v1(t, k.secret, 'POST', '/subscribers', { email: `x${i}@reader.example`, consent: CONSENT })).body['error']);
    assert.deepEqual([codes.filter((x) => x === 'not_invitable').length, codes[max]], [max, 'rate_limited']);
  });

  it('a repeated write with the same Idempotency-Key happens once; a different body with it is refused', async () => {
    nextMinute();
    const k = await makeKey(t, sa, all), idem = { 'idempotency-key': 'order-17' };
    const [x, y] = await Promise.all([v1(t, k.secret, 'POST', '/mailings', { subject: 'פעם אחת', text: 'שלום' }, idem), v1(t, k.secret, 'POST', '/mailings', { subject: 'פעם אחת', text: 'שלום' }, idem)]);
    assert.deepEqual([x!.status, y!.status, x!.body['id']], [201, 201, y!.body['id']]);
    assert.equal([x, y].filter((r) => r!.headers['idempotency-replayed'] === 'true').length, 1);
    assert.equal((await v1(t, k.secret, 'POST', '/mailings', { subject: 'אחר', text: 'שלום' }, idem)).body['error'], 'idempotency_mismatch');
    // A refusal is not remembered: the same key works once the cause is gone.
    const bad = { 'idempotency-key': 'g-1' };
    assert.equal((await v1(t, k.secret, 'POST', '/groups', { name: 'פעם אחת' })).status, 201);
    assert.equal((await v1(t, k.secret, 'POST', '/groups', { name: 'פעם אחת' }, bad)).body['error'], 'name_taken');
    assert.equal((await v1(t, k.secret, 'POST', '/groups', { name: 'פעם שנייה' }, bad)).status, 201);
    await clock.advance(25 * 3_600_000);
    assert.equal((await v1(t, k.secret, 'POST', '/mailings', { subject: 'אחר', text: 'שלום' }, idem)).status, 201, 'a day later the key is free again');
  });

  it('a mailing made through the API is a draft with the advertising mark, and nothing goes out', async () => {
    const k = await makeKey(t, sa, all), before = t.outbound.sent.length;
    assert.equal((await v1(t, k.secret, 'POST', '/mailings', { subject: 'א', text: 'ב', status: 'scheduled' })).body['error'], 'unknown_property');
    assert.equal((await v1(t, k.secret, 'POST', '/mailings', { subject: 'א', text: 'ב', scheduled_at: '2026-06-03T09:00:00Z' })).body['error'], 'unknown_property');
    const m = await v1<{ id: string; subject: string; status: string }>(t, k.secret, 'POST', '/mailings', { subject: 'שיעור חדש', text: 'שלום לכולם', audience: { kind: 'all' } });
    assert.deepEqual([m.status, m.body.status], [201, 'draft']);
    assert.match(m.body.subject, /^\[פרסומת\]/);
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.length, before);
    for (const path of ['send', 'schedule', 'resume', 'approve']) assert.equal((await v1(t, k.secret, 'POST', `/mailings/${m.body.id}/${path}`, {})).status, 404);
    const drafts = await v1<{ data: { id: string }[] }>(t, k.secret, 'GET', '/mailings?state=draft');
    assert.ok(drafts.body.data.some((x) => x.id === m.body.id));
    assert.equal((await v1(t, k.secret, 'GET', '/mailings?state=opened')).body['error'], 'invalid_parameter');
  });

  it('another account\'s ids do not exist, on every route that takes one', async () => {
    const ka = await makeKey(t, sa, all), kb = await makeKey(t, sb, all);
    const ids: Record<string, string> = {
      subscriber: await subscribeAndConfirm(t, b, 'reader@beta.example'),
      group: (await v1<{ id: string }>(t, kb.secret, 'POST', '/groups', { name: 'של בטא' })).body.id,
      broadcast: (await v1<{ id: string }>(t, kb.secret, 'POST', '/mailings', { subject: 'של בטא', text: 'שלום' })).body.id,
    };
    const body: Record<string, unknown> = { group: { add: [ids['subscriber']] } };
    for (const r of V1_ROUTES.filter((x) => x.resource)) {
      const path = r.url.replace('/api/v1', '').replace(`:${r.resourceParam}`, ids[r.resource!]!);
      const foreign = await v1(t, ka.secret, r.method, path, body[r.resource!] ?? {});
      assert.deepEqual([foreign.status, foreign.body['error']], [404, 'not_found'], `${r.method} ${r.url}`);
      const own = await v1(t, kb.secret, r.method, path, body[r.resource!] ?? {});
      assert.ok(own.status < 300, `${r.method} ${r.url} answered ${own.status} ${JSON.stringify(own.body)} for its own id`);
    }
    // A foreign id inside a body is refused too, and says no more than for one that never existed.
    const mine = (await v1<{ id: string }>(t, ka.secret, 'POST', '/groups', { name: 'של אלפא' })).body.id;
    assert.equal((await v1(t, ka.secret, 'POST', `/groups/${mine}/people`, { add: [ids['subscriber']] })).body['error'], 'unknown_subscribers');
    assert.equal((await v1(t, ka.secret, 'GET', `/subscribers?group_id=${ids['group']}`)).status, 404);
    assert.equal((await v1(t, ka.secret, 'POST', '/mailings', { subject: 'א', text: 'ב', audience: { kind: 'group', group_id: ids['group'] } })).status, 404);
  });

  it('pages through everybody once', async () => {
    nextMinute();
    const c = await createTenant(t.db, 'pages'), sc = await signIn(t, c), k = await makeKey(t, sc, ['read']);
    await t.db.withTenant(c.id, (tx) => tx.query(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at, created_at)
       SELECT $1, 'p' || i || '@reader.example', 'double_opt_in', translate(rpad(md5(i::text), 26, 'a'), '0189', 'wxyz'), $2::timestamptz + interval '7 days', $2 FROM generate_series(1, 23) i`, [c.id, clock.now()]));
    const seen: string[] = []; let cursor: string | null = null;
    do {
      const p: { body: { data: { email: string }[]; next_cursor: string | null } } = await v1(t, k.secret, 'GET', `/subscribers?limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      seen.push(...p.body.data.map((x) => x.email)); cursor = p.body.next_cursor;
    } while (cursor !== null);
    assert.deepEqual([seen.length, new Set(seen).size], [23, 23]);
    assert.equal((await v1(t, k.secret, 'GET', '/subscribers?cursor=zzz')).body['error'], 'invalid_cursor');
    assert.equal((await v1(t, k.secret, 'GET', '/groups?cursor=zzz')).body['error'], 'invalid_cursor');
    assert.equal((await v1(t, k.secret, 'GET', '/subscribers?limit=1000')).body['error'], 'invalid_parameter');
  });

  it('counts requests per key in the database, says when to come back, and starts again', async () => {
    const k = await makeKey(t, sa, ['read']), other = await makeKey(t, sa, ['read']);
    for (let i = 0; i < REQUESTS_PER_MINUTE; i++) await v1(t, k.secret, 'GET', '/account');
    const r = await v1(t, k.secret, 'GET', '/account');
    assert.deepEqual([r.status, r.body['error'], r.headers['x-ratelimit-remaining']], [429, 'rate_limited', '0']);
    assert.ok(Number(r.headers['retry-after']) > 0 && Number(r.headers['retry-after']) <= 60);
    assert.equal((await v1(t, other.secret, 'GET', '/account')).status, 200, 'another key is not held back');
    nextMinute();
    assert.equal((await v1(t, k.secret, 'GET', '/account')).status, 200);
  });

  it('caps how many people one account adds in an hour', async () => {
    const c = await createTenant(t.db, 'adds'), sc = await signIn(t, c), k = await makeKey(t, sc, all);
    await t.db.withSystem((tx) => tx.query(`INSERT INTO rate_counters (scope_key, window_start, count) VALUES ($1, date_trunc('hour', $2::timestamptz), $3)`, [`apiadd:${c.id}`, clock.now(), ADDS_PER_HOUR]));
    assert.equal((await v1(t, k.secret, 'POST', '/subscribers', { email: 'one@reader.example', consent: CONSENT })).body['error'], 'rate_limited');
    await t.app.worker.drain();
    assert.equal(await statusOf(t, c, 'one@reader.example'), undefined);
  });

  it('bad bodies are refused by name, and none is a server error', async () => {
    const k = await makeKey(t, sa, all);
    const raw = (payload: string) => t.app.http.inject({ method: 'POST', url: '/api/v1/groups', headers: { authorization: `Bearer ${k.secret}`, 'content-type': 'application/json' }, payload });
    for (const p of ['{', '[]', 'null', '"x"', '{"name":"a\\u0000b"}']) assert.equal(JSON.parse((await raw(p)).body).error, 'invalid_json', p);
    assert.equal((await raw(JSON.stringify({ name: 'x'.repeat(300_000) }))).statusCode, 413);
    for (const body of [{ name: 5 }, { name: '' }, { name: 'א'.repeat(500) }]) assert.equal((await v1(t, k.secret, 'POST', '/groups', body)).body['error'], 'name_invalid', JSON.stringify(body));
    for (const body of [{}, { add: 'x' }, { add: ['x'] }, { add: Array.from({ length: 2000 }, () => '00000000-0000-4000-8000-000000000000') }]) {
      const g = (await v1<{ data: { id: string }[] }>(t, k.secret, 'GET', '/groups')).body.data[0]!;
      assert.ok([400].includes((await v1(t, k.secret, 'POST', `/groups/${g.id}/people`, body)).status), JSON.stringify(body).slice(0, 60));
    }
    assert.equal((await v1(t, k.secret, 'GET', '/subscribers/not-an-id')).status, 404);
  });

  it('only the owner manages keys, and ten is the most', async () => {
    const c = await createTenant(t.db, 'limits'), sc = await signIn(t, c);
    for (let i = 0; i < 10; i++) await makeKey(t, sc, ['read']);
    assert.deepEqual((await api<{ error: string }>(t, sc, 'POST', '/api/api-keys', { name: 'x', scopes: ['read'] })).body.error, 'key_limit');
    for (const [body, code] of [[{ name: '', scopes: ['read'] }, 'name_required'], [{ name: 'x', scopes: [] }, 'scopes_invalid'], [{ name: 'x', scopes: ['send'] }, 'scopes_invalid'], [{ name: 'x', scopes: ['read'], expiresInDays: 9999 }, 'expiry_invalid']] as const) {
      assert.equal((await api<{ error: string }>(t, sc, 'POST', '/api/api-keys', body)).body.error, code);
    }
    const admin = await connectSuperuser(t.database);
    try { await admin.query(`UPDATE tenant_members SET role = 'member' WHERE user_id = $1`, [sc.userId]); } finally { await admin.end(); }
    for (const [m, u] of [['GET', '/api/api-keys'], ['POST', '/api/api-keys'], ['GET', '/api/webhooks'], ['POST', '/api/webhooks']] as const) assert.equal((await api(t, sc, m, u, { name: 'x', scopes: ['read'] })).status, 403, u);
  });

  it('no key, header or address reaches the log', () => {
    const text = JSON.stringify(t.logs);
    assert.ok(t.logs.length > 0);
    assert.doesNotMatch(text, /swk_[a-z2-7]{16}_/);
    assert.doesNotMatch(text, /Bearer/);
  });
});

async function relogin(t: TestApp, s: Session): Promise<{ cookie: string; csrfToken: string }> {
  const res = await t.app.http.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'x' }, payload: JSON.stringify({ email: s.email, password: s.password }) });
  const raw = res.headers['set-cookie'];
  return { cookie: (Array.isArray(raw) ? raw[0]! : raw!).split(';')[0]!, csrfToken: (JSON.parse(res.body) as { csrfToken: string }).csrfToken };
}
