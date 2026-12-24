/**
 * TEAM — invitations: who may send them, what a code is worth, and what nobody can learn from the answers.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, OWNER_PASSWORD, sessionFrom, signIn, signInEditor, type Session } from '../helpers/dashboard.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { sha256Hex, normalizeInviteCode } from '../../src/lib/secrets.ts';
import { cancelInvite, joinBusiness, resendInvite } from '../../src/domain/team/service.ts';

type Team = { members: { userId: string; email: string; role: string; you: boolean }[]; invites: { id: string; email: string; role: string; expired: boolean }[] };
type Err = { error: string };
const CODE = /\b[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}\b/;

describe('TEAM: invitations', () => {
  let t: TestApp; let shop: TestTenant; let other: TestTenant; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let owner: Session; let otherOwner: Session;
  const clock = manualClock(new Date('2026-06-09T09:00:00Z'));
  let ip = 1;

  const publicCall = (url: string, body: unknown, from = `10.0.0.${ip}`) => t.app.http.inject({
    method: 'POST', url, remoteAddress: from, headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'b' }, payload: JSON.stringify(body) });
  const mails = async (to: string) => { await t.app.worker.drain(); return t.outbound.sent.filter((m) => m.to === to); };
  const codeFor = async (to: string): Promise<string> => { const m = (await mails(to)).at(-1); const c = m && CODE.exec(m.textBody ?? ''); assert.ok(c, `no code was mailed to ${to}`); return c[0]; };
  const inviteId = (team: Team, email: string): string => team.invites.find((i) => i.email === email)!.id;
  /** Invite an address and return the code from its mail. */
  const invited = async (email: string, role = 'member', by = owner): Promise<{ id: string; code: string }> => {
    const r = await api<Team>(t, by, 'POST', '/api/team/invites', { email, role });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { id: inviteId(r.body, email), code: await codeFor(email) };
  };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'teaminv', clock });
    su = await connectSuperuser(t.database);
    shop = await createTenant(t.db, 'invshop'); other = await createTenant(t.db, 'invother');
    owner = await signIn(t, shop); otherOwner = await signIn(t, other);
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('a new person joins with the code from the mail, as the role they were offered, and the code is spent', async () => {
    const { code } = await invited('new@inv.example');
    assert.ok((await mails('new@inv.example')).at(-1)!.textBody!.includes(`\n${new URL(t.config.appBaseUrl).host}\n`), 'and the mail says which site to open');
    ip++;
    const seen = await publicCall('/api/auth/invite/check', { email: 'new@inv.example', code });
    assert.deepEqual(JSON.parse(seen.body), { businessName: shop.displayName, role: 'member', hasAccount: false });
    const weak = await publicCall('/api/auth/invite/accept', { email: 'new@inv.example', code, password: 'short', displayName: 'דנה' });
    assert.equal(JSON.parse(weak.body).error, 'weak_password');
    const nameless = await publicCall('/api/auth/invite/accept', { email: 'new@inv.example', code, password: OWNER_PASSWORD, displayName: ' ' });
    assert.equal(JSON.parse(nameless.body).error, 'name_required');
    // Typed by a person: lower case, spaces for dashes.
    const ok = await publicCall('/api/auth/invite/accept', { email: 'New@inv.example', code: ` ${code.toLowerCase().replaceAll('-', ' ')} `, password: OWNER_PASSWORD, displayName: 'דנה' });
    assert.equal(ok.statusCode, 200, ok.body);
    const s = { ...owner, ...sessionFrom(ok) };
    const me = await api<{ user: { role: string; displayName: string } }>(t, s, 'GET', '/api/auth/me');
    assert.equal(me.status, 200); assert.equal(me.body.user.role, 'member'); assert.equal(me.body.user.displayName, 'דנה');
    assert.equal((await api(t, s, 'GET', '/api/team')).status, 403);

    const again = await publicCall('/api/auth/invite/accept', { email: 'new@inv.example', code, password: OWNER_PASSWORD, displayName: 'דנה' });
    assert.equal(again.statusCode, 400); assert.equal(JSON.parse(again.body).error, 'invalid_code');
  });

  it('two people using one code at the same moment: one gets in', async () => {
    const { code } = await invited('race@inv.example'); ip++;
    const both = await Promise.all([1, 2].map((n) => publicCall('/api/auth/invite/accept', { email: 'race@inv.example', code, password: `${OWNER_PASSWORD}${n}`, displayName: `ר${n}` })));
    assert.deepEqual(both.map((r) => r.statusCode === 200).sort(), [false, true]);
    assert.equal((await su.query(`SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE u.email = 'race@inv.example'`)).rowCount, 1);
  });

  it('an account that exists joins with ITS OWN password; the invitation can neither set it nor get around it', async () => {
    const before = (await su.query<{ h: string }>(`SELECT password_hash AS h FROM users WHERE id = $1`, [otherOwner.userId])).rows[0]!.h;
    const { code } = await invited(otherOwner.email, 'owner'); ip++;
    assert.equal(JSON.parse((await publicCall('/api/auth/invite/check', { email: otherOwner.email, code })).body).hasAccount, true);
    const wrong = await publicCall('/api/auth/invite/accept', { email: otherOwner.email, code, password: 'a-password-of-the-attacker', displayName: 'תוקף' });
    assert.equal(wrong.statusCode, 401); assert.equal(JSON.parse(wrong.body).error, 'invalid_credentials');
    assert.equal((await su.query<{ h: string }>(`SELECT password_hash AS h FROM users WHERE id = $1`, [otherOwner.userId])).rows[0]!.h, before);
    assert.equal((await su.query(`SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`, [shop.id, otherOwner.userId])).rowCount, 0);
    const right = await publicCall('/api/auth/invite/accept', { email: otherOwner.email, code, password: OWNER_PASSWORD });
    assert.equal(right.statusCode, 200, right.body);
    const me = await api<{ tenant: { slug: string } }>(t, { ...otherOwner, ...sessionFrom(right) }, 'GET', '/api/auth/me');
    assert.equal(me.body.tenant.slug, shop.slug, 'they land in the business they just joined');
  });

  it('wrong passwords through an invitation count against the same limit as the sign-in screen', async () => {
    await signIn(t, other, { email: 'limit@inv.example' });
    const { code } = await invited('limit@inv.example'); ip++;
    for (let i = 0; i < 12; i++) await publicCall('/api/auth/invite/accept', { email: 'limit@inv.example', code, password: `wrong-password-${i}` });
    const right = await publicCall('/api/auth/invite/accept', { email: 'limit@inv.example', code, password: OWNER_PASSWORD });
    assert.equal(right.statusCode, 401, 'the account was not locked');
    clock.advance(2 * 3_600_000);
  });

  it('one refusal for every way a code can be wrong, so the answer says nothing about who has an account or an invitation', async () => {
    const { code } = await invited('real@inv.example');
    const old = await invited('expired@inv.example'); const dead = await invited('cancelled@inv.example');
    await api(t, owner, 'DELETE', `/api/team/invites/${dead.id}`);
    await su.query(`UPDATE team_invites SET expires_at = $2 WHERE id = $1`, [old.id, clock.now()]);
    ip++;
    const answers: string[] = [];
    for (const [email, c] of [['real@inv.example', 'AAAA-BBBB-CCCC'], ['nobody@inv.example', code], [owner.email, code], ['expired@inv.example', old.code], ['cancelled@inv.example', dead.code]] as const) {
      for (const url of ['/api/auth/invite/check', '/api/auth/invite/accept']) {
        const r = await publicCall(url, { email, code: c, password: OWNER_PASSWORD, displayName: 'א' });
        answers.push(`${r.statusCode} ${r.body}`);
      }
    }
    assert.equal(new Set(answers).size, 1, answers.join('\n'));
    assert.match(answers[0]!, /^400 .*invalid_code/);
  });

  it('guessing is stopped by address, and a right code does not spend the allowance', async () => {
    const { code } = await invited('gate@inv.example'); ip++;
    for (let i = 0; i < 30; i++) assert.equal((await publicCall('/api/auth/invite/check', { email: 'gate@inv.example', code })).statusCode, 200, `right code number ${i}`);
    const seen: number[] = [];
    for (let i = 0; i < 25; i++) seen.push((await publicCall('/api/auth/invite/check', { email: 'gate@inv.example', code: 'AAAA-BBBB-CCCC' })).statusCode);
    assert.equal(seen[0], 400); assert.equal(seen.at(-1), 429);
    assert.equal((await publicCall('/api/auth/invite/check', { email: 'gate@inv.example', code }, '10.9.9.9')).statusCode, 200, 'another address is not affected');
  });

  it('sending again makes a new code and kills the old one, waits a minute between mails, and stops after five', async () => {
    const first = await invited('again@inv.example'); ip++;
    const soon = await api<Err>(t, owner, 'POST', `/api/team/invites/${first.id}/resend`);
    assert.equal(soon.status, 429); assert.equal(soon.body.error, 'too_soon');
    clock.advance(61_000);
    assert.equal((await api(t, owner, 'POST', `/api/team/invites/${first.id}/resend`)).status, 200);
    const second = await codeFor('again@inv.example');
    assert.notEqual(second, first.code);
    assert.equal((await publicCall('/api/auth/invite/check', { email: 'again@inv.example', code: first.code })).statusCode, 400);
    assert.equal((await publicCall('/api/auth/invite/check', { email: 'again@inv.example', code: second })).statusCode, 200);
    for (let i = 0; i < 3; i++) { clock.advance(61_000); assert.equal((await api(t, owner, 'POST', `/api/team/invites/${first.id}/resend`)).status, 200); }
    clock.advance(61_000);
    const sixth = await api<Err>(t, owner, 'POST', `/api/team/invites/${first.id}/resend`);
    assert.equal(sixth.status, 429); assert.equal(sixth.body.error, 'too_many_sends');
  });

  it('refuses a person who is already here, a second open invitation, a bad address and an unknown role', async () => {
    const code = async (email: string, role = 'member') => { const r = await api<Err>(t, owner, 'POST', '/api/team/invites', { email, role }); return `${r.status} ${r.body.error}`; };
    assert.equal(await code(owner.email), '409 already_member');
    assert.equal(await code('AGAIN@inv.example'), '409 already_invited');
    assert.equal(await code('not-an-address'), '400 invalid_address');
    assert.equal(await code('x@inv.example', 'admin'), '400 bad_request');
  });

  it('a business can cause only so many invitation mails a day', async () => {
    const s = await signIn(t, other, { email: 'flood@inv.example' });
    const seen: string[] = [];
    for (let i = 0; i < 22; i++) {
      const r = await api<Team & Err>(t, s, 'POST', '/api/team/invites', { email: `f${i}@inv.example`, role: 'member' });
      seen.push(r.status === 200 ? 'ok' : r.body.error);
      if (r.status === 200) await api(t, s, 'DELETE', `/api/team/invites/${inviteId(r.body, `f${i}@inv.example`)}`);   // cancelling gives nothing back
    }
    assert.equal(seen.filter((x) => x === 'ok').length, 20); assert.equal(seen.at(-1), 'too_many_invites');
  });

  it('the code is only in the mail: stored as a hash, scrubbed from the job, absent from the audit, the answers and the log', async () => {
    const { id, code } = await invited('secret@inv.example');
    const row = (await su.query<{ h: string }>(`SELECT code_hash AS h FROM team_invites WHERE id = $1`, [id])).rows[0]!;
    assert.equal(row.h, sha256Hex(normalizeInviteCode(code)));
    const dump = (await su.query<{ d: string }>(`SELECT (SELECT coalesce(string_agg(j::text, ' '), '') FROM jobs j) || (SELECT coalesce(string_agg(a::text, ' '), '') FROM audit_log a) AS d`)).rows[0]!.d;
    assert.ok(!dump.includes(code) && !dump.includes(normalizeInviteCode(code)));
    assert.ok(!JSON.stringify((await api(t, owner, 'GET', '/api/team')).body).includes(row.h));
    await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`SELECT code_hash FROM team_invites`)), /permission denied/);
  });

  it('every step is on the record: who invited, resent, cancelled, joined, changed a role and removed', async () => {
    const m = await signInEditor(t, shop, 'record@inv.example');
    await api(t, owner, 'PATCH', `/api/team/members/${m.userId}`, { role: 'owner' });
    await api(t, owner, 'DELETE', `/api/team/members/${m.userId}`);
    const seen = new Set((await su.query<{ a: string }>(`SELECT DISTINCT action AS a FROM audit_log WHERE tenant_id = $1 AND action LIKE 'team.%'`, [shop.id])).rows.map((r) => r.a));
    for (const a of ['team.invited', 'team.invite_resent', 'team.invite_cancelled', 'team.joined', 'team.role_changed', 'team.removed']) assert.ok(seen.has(a), a);
  });

  it('EVERY change of access is told to the person, the other owners and the address the business was opened with, once each', async () => {
    clock.advance(25 * 3_600_000);   // a new day's worth of invitation mails
    await api(t, owner, 'DELETE', `/api/team/members/${otherOwner.userId}`);   // an owner here since an earlier test
    const second = await signIn(t, shop, { email: 'told2@inv.example' });
    const victim = await signIn(t, shop, { email: 'victim@inv.example' });
    const heard = async (fn: () => Promise<{ status: number }>): Promise<Record<string, string>> => {
      await t.app.worker.drain(); const from = t.outbound.sent.length;
      assert.equal((await fn()).status, 200); await t.app.worker.drain();
      const sent = t.outbound.sent.slice(from);
      assert.equal(new Set(sent.map((m) => m.to)).size, sent.length, 'one mail for each address');
      return Object.fromEntries(sent.map((m) => [m.to, m.textBody!]));
    };
    const others = [shop.ownerEmail, owner.email].filter((x, i, a) => a.indexOf(x) === i);
    const down = await heard(() => api(t, second, 'PATCH', `/api/team/members/${victim.userId}`, { role: 'member' }));
    assert.deepEqual(Object.keys(down).sort(), [victim.email, ...others].sort(), 'an owner made an editor hears of it');
    assert.match(down[victim.email]!, /שונה לעורך/); assert.match(down[owner.email]!, /הוגדר כעורך/);
    const up = await heard(() => api(t, second, 'PATCH', `/api/team/members/${victim.userId}`, { role: 'owner' }));
    assert.match(up[victim.email]!, /הרשאת בעלים/);
    const out = await heard(() => api(t, second, 'DELETE', `/api/team/members/${victim.userId}`));
    assert.deepEqual(Object.keys(out).sort(), [victim.email, ...others].sort(), 'an owner who was removed hears of it');
    assert.match(out[victim.email]!, /הוסרתם מהצוות/);
    // The address the business was opened with hears of it even when nobody in the team has it any more.
    await su.query(`UPDATE tenants SET owner_email = 'founder@inv.example' WHERE id = $1`, [shop.id]);
    const { code } = await invited('role@inv.example', 'owner', second); const p = await signIn(t, other, { email: 'role@inv.example' });
    const joined = await heard(() => api(t, p, 'POST', '/api/businesses/join', { code }));
    assert.deepEqual(Object.keys(joined).sort(), ['founder@inv.example', owner.email, second.email].sort());
    assert.match(joined['founder@inv.example']!, /התפקיד: בעלים/, 'as what they joined');
    await su.query(`UPDATE tenants SET owner_email = $2 WHERE id = $1`, [shop.id, shop.ownerEmail]);
    for (const id of [p.userId, second.userId]) await api(t, owner, 'DELETE', `/api/team/members/${id}`);
  });

  it('cancelling and inviting again gives back neither the wait nor the cap, and an address that complained gets no invitation', async () => {
    const ask = async () => { const r = await api<Team & Err>(t, owner, 'POST', '/api/team/invites', { email: 'bomb@inv.example', role: 'member' });
      if (r.status === 200) await api(t, owner, 'DELETE', `/api/team/invites/${inviteId(r.body, 'bomb@inv.example')}`);
      return r.status === 200 ? 'ok' : `${r.status} ${r.body.error}`; };
    assert.equal(await ask(), 'ok'); assert.equal(await ask(), '429 too_soon');
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) { clock.advance(61_000); seen.push(await ask()); }
    assert.deepEqual(seen, ['ok', 'ok', 'ok', 'ok', '429 too_many_sends', '429 too_many_sends']);
    await su.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) VALUES ($1, 'spam@inv.example', 'complaint', true, 'delivery_webhook')`, [shop.id]);
    for (const email of ['Spam@inv.example', 'spam+again@inv.example']) {
      const no = await api<Err>(t, owner, 'POST', '/api/team/invites', { email, role: 'member' });
      assert.deepEqual([no.status, no.body.error], [409, 'address_complained'], email);
    }
    // The same mailbox under another spelling shares the same allowance.
    const other = await api<Err>(t, owner, 'POST', '/api/team/invites', { email: 'bomb+1@inv.example', role: 'member' });
    assert.equal(other.body.error, 'too_many_sends');
    const soon = await invited('later@inv.example'); clock.advance(61_000);
    await su.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) VALUES ($1, 'later@inv.example', 'complaint', true, 'delivery_webhook')`, [shop.id]);
    assert.equal((await api<Err>(t, owner, 'POST', `/api/team/invites/${soon.id}/resend`)).body.error, 'address_complained');
  });

  it('LOCK: a resend or a cancel that lands while the code is being used waits for it, and changes nothing afterwards', async () => {
    clock.advance(25 * 3_600_000);
    for (const act of ['resend', 'cancel'] as const) {
      const p = await signIn(t, other, { email: `lock-${act}@inv.example` });
      const { id, code } = await invited(p.email); clock.advance(61_000);
      const actor = { tenantId: shop.id, userId: owner.userId };
      let state = 'waits'; let during = ''; let settled: Promise<unknown> = Promise.resolve();
      // The real service on a database that stops for a moment right after the invitation was read and locked.
      const db = { ...t.db, withSystem: ((fn: (tx: unknown) => Promise<unknown>) => t.db.withSystem((tx) => fn({ ...tx, query: async (q: string, v?: unknown[]) => {
        const r = await tx.query(q, v);
        if (/FROM team_invites i JOIN tenants/.test(q)) {
          settled = (act === 'resend' ? resendInvite(t.db, t.app.queue, clock, actor, id) : cancelInvite(t.db, clock, actor, id)).then(() => { state = 'went through'; }, (e: Error) => { state = e.message; });
          await new Promise((done) => { setTimeout(done, 500); }); during = state;
        }
        return r;
      } }))) as typeof t.db.withSystem };
      const joined = await joinBusiness(db, t.app.queue, clock, { id: p.userId, email: p.email, displayName: 'מ' }, code);
      await settled;
      assert.equal(during, 'waits', `${act} did not wait for the person who is joining`);
      assert.equal(joined?.tenantId, shop.id); assert.equal(state, 'not_found', `${act} touched an invitation that was used`);
    }
  });

  it('the other owners are told by mail when somebody becomes an owner', async () => {
    const second = await signIn(t, shop, { email: 'second@inv.example' });
    const third = await signInEditor(t, shop, 'third@inv.example');
    t.outbound.sent.length = 0;
    await api(t, owner, 'PATCH', `/api/team/members/${third.userId}`, { role: 'owner' });
    assert.equal((await mails(second.email)).length, 1);
    await api(t, owner, 'DELETE', `/api/team/members/${third.userId}`); await api(t, owner, 'DELETE', `/api/team/members/${second.userId}`);
    await api(t, owner, 'DELETE', `/api/team/members/${otherOwner.userId}`);
  });

  it('LAST OWNER: cannot be removed or made an editor, by themselves or by anybody, and a disabled owner does not count', async () => {
    const alone = await createTenant(t.db, 'invalone'); const a = await signIn(t, alone);
    for (const [m, b] of [['DELETE', undefined], ['PATCH', { role: 'member' }]] as const) {
      const r = await api<Err>(t, a, m, `/api/team/members/${a.userId}`, b);
      assert.equal(r.status, 409); assert.equal(r.body.error, 'last_owner');
    }
    const b = await signIn(t, alone, { email: 'b@invalone.example' });
    await su.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [b.userId]);
    assert.equal((await api<Err>(t, a, 'DELETE', `/api/team/members/${a.userId}`)).body.error, 'last_owner');
    await su.query(`UPDATE users SET status = 'active' WHERE id = $1`, [b.userId]);
    // Two owners who remove each other at the same moment: one stays.
    const both = await Promise.all([api(t, a, 'DELETE', `/api/team/members/${b.userId}`), api(t, b, 'DELETE', `/api/team/members/${a.userId}`)]);
    assert.equal(both.filter((r) => r.status === 200).length, 1, JSON.stringify(both));
    assert.equal((await su.query(`SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND role = 'owner'`, [alone.id])).rowCount, 1);
  });

  it('an invitation dies with the authority that sent it', async () => {
    const second = await signIn(t, shop, { email: 'leaver@inv.example' });
    const { code } = await invited('door@inv.example', 'owner', second); ip++;
    await api(t, owner, 'DELETE', `/api/team/members/${second.userId}`);
    assert.equal((await publicCall('/api/auth/invite/accept', { email: 'door@inv.example', code, password: OWNER_PASSWORD, displayName: 'ד' })).statusCode, 400);
  });

  it('a signed-in person adds a business with a code sent to THEIR address, and nobody else\'s code works for them', async () => {
    const p = await signIn(t, other, { email: 'joiner@inv.example' });
    const theirs = await invited('joiner@inv.example'); const notTheirs = await invited('someone@inv.example');
    assert.equal((await api<Err>(t, p, 'POST', '/api/businesses/join', { code: notTheirs.code })).body.error, 'invalid_code');
    const ok = await api<{ businessId: string }>(t, p, 'POST', '/api/businesses/join', { code: theirs.code });
    assert.equal(ok.status, 200); assert.equal(ok.body.businessId, shop.id);
    const list = await api<{ businesses: { id: string; active: boolean; role: string }[] }>(t, p, 'GET', '/api/businesses');
    assert.deepEqual(list.body.businesses.map((b) => [b.id, b.role, b.active]).sort(), [[other.id, 'owner', true], [shop.id, 'member', false]].sort());
  });
});
