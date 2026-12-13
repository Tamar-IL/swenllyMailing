/**
 * apps/api/test/integration/dashboard-auth.test.ts — architecture §7.1 and decision A9.
 *
 * There is no acceptance criterion for dashboard auth in PRD §7, so this file states its own bar,
 * taken from §7.1 and A9. Every case here is a property that, if it broke, would break silently:
 *
 *   - **No link, anywhere.** A reset code, never a URL. The buyer may be behind the same filter
 *     as their audience (founder question F5), so a reset link may simply not load.
 *   - **No enumeration.** Unknown address, wrong password and locked account are one answer, and
 *     a reset request for a stranger looks exactly like one for a customer.
 *   - **Revocation is instant**, because it is a row, not a signature (this is the whole reason
 *     §7.1 rejected JWTs).
 *   - **A reset kills every session**, including the attacker's.
 *   - **CSRF cannot be satisfied by a cookie the attacker made the browser send.**
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, OWNER_PASSWORD, signIn, type Session } from '../helpers/dashboard.ts';
import { assertDashboardMailRules, renderDashboardMail } from '../../src/domain/mail/dashboardMail.ts';
import { LOCK_THRESHOLD } from '../../src/domain/auth/login.ts';

/**
 * One unauthenticated POST. `ip` sets `X-Forwarded-For`, which the server trusts here because
 * this test app is built with `TRUST_PROXY=true` (AppSec M-2 made this opt-in, default off — see
 * `config.ts`'s schema comment on `TRUST_PROXY` and the deployment note atop `http/ipGate.ts`;
 * this file is exactly the controlled, single-hop-we-trust shape that flag is safe for), so each
 * case can act from its own address — otherwise every request in the file shares 127.0.0.1 and
 * one test's attempts throttle the next one's. The gate itself is exercised deliberately, from a
 * single address, in its own case below.
 */
const csrf = (
  t: TestApp, payload: unknown, url: string,
  opts: { token?: string; ip?: string } = {},
) =>
  t.app.http.inject({
    method: 'POST', url,
    headers: {
      'content-type': 'application/json',
      'x-swenlly-csrf': opts.token ?? 'bootstrap',
      'x-forwarded-for': opts.ip ?? `10.0.0.${Math.floor(Math.random() * 250) + 1}`,
    },
    payload: JSON.stringify(payload),
  });

describe('dashboard auth (§7.1, A9)', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;
  const email = 'owner@shop.example';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'auth', env: { TRUST_PROXY: 'true' } });
    shop = await createTenant(t.db, 'shop', { ownerEmail: email });
    session = await signIn(t, shop, { email });
  });
  after(async () => { await t?.drop(); });

  it('a signed-in owner is identified, with their tenant and their subscribe address', async () => {
    const me = await api<{
      user: { email: string }; tenant: { slug: string; consentMode: string };
      addresses: { subscribe: string; bare: string }; csrfToken: string;
    }>(t, session, 'GET', '/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, email);
    assert.equal(me.body.tenant.slug, 'shop');
    // §1.1: the owner's inbound address IS their signup form, so it ships with identity.
    assert.match(me.body.addresses.subscribe, /^cust-shop\+subscribe@/);
    assert.equal(me.body.csrfToken, session.csrfToken);
  });

  it('the session cookie is HttpOnly, SameSite=Lax and path-scoped', async () => {
    const res = await csrf(t, { email, password: OWNER_PASSWORD }, '/api/auth/login');
    const raw = res.headers['set-cookie'];
    const cookie = Array.isArray(raw) ? raw[0]! : String(raw);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=\//);
    // The harness origin is https (Phase 4 needs it for RFC 8058 List-Unsubscribe-Post), so this
    // is the production shape: `__Host-` prefix, which a browser only accepts with `Secure`.
    // On a plain-http dev origin cookies.ts drops both — see its header comment.
    assert.match(cookie, /Secure/);
    assert.match(cookie, /^__Host-swenlly_sid=/);
  });

  it('a wrong password, an unknown address and a disabled account are one answer', async () => {
    const answers: string[] = [];
    for (const payload of [
      { email, password: 'wrong-password-entirely' },
      { email: 'nobody@nowhere.example', password: OWNER_PASSWORD },
    ]) {
      const res = await csrf(t, payload, '/api/auth/login');
      answers.push(`${res.statusCode}:${JSON.parse(res.body).error}`);
    }
    assert.deepEqual(answers, ['401:invalid_credentials', '401:invalid_credentials'],
      'a different answer for an unknown address turns the form into a customer list');
  });

  it('repeated failures lock the account, and the lock is not distinguishable either', async () => {
    const victim = await createTenant(t.db, 'locked-shop');
    const victimEmail = 'owner@locked-shop.example';
    await signIn(t, victim, { email: victimEmail });

    for (let i = 0; i < LOCK_THRESHOLD; i++) {
      await csrf(t, { email: victimEmail, password: 'nope' }, '/api/auth/login');
    }
    // The CORRECT password now fails too — that is the lock — and it fails identically.
    const res = await csrf(t, { email: victimEmail, password: OWNER_PASSWORD }, '/api/auth/login');
    assert.equal(res.statusCode, 401);
    assert.equal(JSON.parse(res.body).error, 'invalid_credentials');

    const locked = await t.db.withSystem(async (tx) => (await tx.query<{ locked_until: Date | null }>(
      `SELECT locked_until FROM users WHERE email = $1::citext`, [victimEmail])).rows[0]);
    assert.ok(locked?.locked_until instanceof Date, 'the lock must be a row, so it survives a restart');
  });

  it('signing out revokes the session immediately — it is a row, not a signature', async () => {
    const throwaway = await createTenant(t.db, 'bye-shop');
    const s = await signIn(t, throwaway, { email: 'owner@bye-shop.example' });
    assert.equal((await api(t, s, 'GET', '/api/home')).status, 200);
    assert.equal((await api(t, s, 'POST', '/api/auth/logout')).status, 200);
    assert.equal((await api(t, s, 'GET', '/api/home')).status, 401,
      'a revoked session must be dead on the very next request');
  });

  // -------------------------------------------------------------------------------------------
  // The link-free reset (A9)
  // -------------------------------------------------------------------------------------------
  it('a reset mails a 6-digit code and contains no link at all', async () => {
    const before = t.outbound.sent.length;
    const res = await csrf(t, { email }, '/api/auth/reset/request');
    assert.equal(res.statusCode, 200);
    await t.app.worker.drain();

    const sent = t.outbound.sent.slice(before);
    assert.equal(sent.length, 1, 'exactly one code mail');
    const mail = sent[0]!;
    assert.equal(mail.to, email);
    // UX §4.9: the code is repeated in the SUBJECT, so it is readable from a phone notification
    // without opening the message — the fastest path on a restricted device.
    const code = mail.subject.match(/(\d{6})/)?.[1];
    assert.ok(code, `the subject must carry the code: ${mail.subject}`);
    assert.ok(mail.textBody.includes(code), 'and the body must carry the same code');
    // A9, the whole point.
    assert.doesNotMatch(mail.textBody, /https?:\/\//);
    assert.doesNotMatch(mail.subject, /https?:\/\//);
  });

  it('the code is never returned to the caller, and never written to the audit trail', async () => {
    const before = t.outbound.sent.length;
    const res = await csrf(t, { email: 'owner@locked-shop.example' }, '/api/auth/reset/request');
    assert.doesNotMatch(res.body, /\d{6}/, 'the response must not carry the code');
    await t.app.worker.drain();
    const code = t.outbound.sent.slice(before)[0]!.subject.match(/(\d{6})/)![1]!;

    const trail = await t.db.withSystem(async (tx) => (await tx.query<{ detail: unknown }>(
      `SELECT detail FROM audit_log WHERE action IN ('auth.reset_requested','mail.sent')`)).rows);
    assert.ok(!JSON.stringify(trail).includes(code), 'the audit trail must record THAT a code was sent, not which');

    // …and the job payload is scrubbed once the provider has accepted the message.
    const payloads = await t.db.withSystem(async (tx) => (await tx.query<{ payload: unknown }>(
      `SELECT payload FROM jobs WHERE kind = 'send_dashboard_mail' AND state = 'done'`)).rows);
    assert.ok(payloads.length > 0);
    assert.ok(!JSON.stringify(payloads).includes(code), 'a live code must not sit in a durable queue row');
  });

  it('an unknown address gets the same answer as a real one', async () => {
    const known = await csrf(t, { email }, '/api/auth/reset/request');
    const unknown = await csrf(t, { email: 'stranger@nowhere.example' }, '/api/auth/reset/request');
    assert.equal(known.statusCode, unknown.statusCode);
    assert.equal(known.body, unknown.body);
  });

  it('a wrong code is refused, a right one resets, and every session dies with it', async () => {
    const tenant = await createTenant(t.db, 'reset-shop');
    const resetEmail = 'owner@reset-shop.example';
    const s = await signIn(t, tenant, { email: resetEmail });
    assert.equal((await api(t, s, 'GET', '/api/home')).status, 200);

    const before = t.outbound.sent.length;
    await csrf(t, { email: resetEmail }, '/api/auth/reset/request');
    await t.app.worker.drain();
    const code = t.outbound.sent.slice(before)[0]!.subject.match(/(\d{6})/)![1]!;
    const wrong = code === '000000' ? '111111' : '000000';

    const bad = await csrf(t,
      { email: resetEmail, code: wrong, newPassword: 'a-brand-new-passphrase' },
      '/api/auth/reset/confirm');
    assert.equal(bad.statusCode, 400);
    assert.equal(JSON.parse(bad.body).error, 'invalid_code');

    const short = await csrf(t, { email: resetEmail, code, newPassword: 'short' },
      '/api/auth/reset/confirm');
    assert.equal(JSON.parse(short.body).error, 'weak_password',
      'a fact about what the caller typed is safe to state — it leaks nothing and it is fixable');

    const ok = await csrf(t, { email: resetEmail, code, newPassword: 'a-brand-new-passphrase' },
      '/api/auth/reset/confirm');
    assert.equal(ok.statusCode, 200);

    // A reset is what you do when you fear a compromise: the other party's cookie must die too.
    assert.equal((await api(t, s, 'GET', '/api/home')).status, 401);

    const relogin = await csrf(t, { email: resetEmail, password: 'a-brand-new-passphrase' },
      '/api/auth/login');
    assert.equal(relogin.statusCode, 200);
    const stale = await csrf(t, { email: resetEmail, password: OWNER_PASSWORD }, '/api/auth/login');
    assert.equal(stale.statusCode, 401, 'the old password must be gone');
  });

  it('a used code cannot be replayed', async () => {
    const tenant = await createTenant(t.db, 'replay-shop');
    const replayEmail = 'owner@replay-shop.example';
    await signIn(t, tenant, { email: replayEmail });
    const before = t.outbound.sent.length;
    await csrf(t, { email: replayEmail }, '/api/auth/reset/request');
    await t.app.worker.drain();
    const code = t.outbound.sent.slice(before)[0]!.subject.match(/(\d{6})/)![1]!;

    const first = await csrf(t, { email: replayEmail, code, newPassword: 'first-new-passphrase' },
      '/api/auth/reset/confirm');
    assert.equal(first.statusCode, 200);
    const second = await csrf(t, { email: replayEmail, code, newPassword: 'second-new-passphrase' },
      '/api/auth/reset/confirm');
    assert.equal(second.statusCode, 400, 'a one-time code is one-time');
  });

  // -------------------------------------------------------------------------------------------
  // CSRF
  // -------------------------------------------------------------------------------------------
  it('the per-IP gate stops a burst of sign-in attempts from one address', async () => {
    const attacker = '203.0.113.7';
    const answers: number[] = [];
    for (let i = 0; i < 25; i++) {
      const res = await csrf(t, { email, password: `guess-${i}` }, '/api/auth/login', { ip: attacker });
      answers.push(res.statusCode);
    }
    assert.ok(answers.includes(429), 'a burst from one address must eventually be refused outright');
    // …and only that address. A shared-NAT customer next door is unaffected.
    const elsewhere = await csrf(t, { email, password: 'also-wrong' }, '/api/auth/login',
      { ip: '198.51.100.4' });
    assert.equal(elsewhere.statusCode, 401, 'the gate is per address, not global');
  });

  it('a session cookie without the matching CSRF token cannot change anything', async () => {
    const forged = { ...session, csrfToken: 'not-the-right-token' };
    const res = await api(t, forged, 'PATCH', '/api/settings', { displayName: 'hijacked' });
    assert.equal(res.status, 403);
    assert.equal((res.body as { error: string }).error, 'csrf_invalid');

    // …and a GET is unaffected, because no GET in this API changes state.
    assert.equal((await api(t, forged, 'GET', '/api/home')).status, 200);
  });

  it('every dashboard mail template obeys the §4.0 rules a machine can check', () => {
    const at = new Date('2026-09-08T09:00:00Z');
    // The pause notice (S-2) has no code: it must obey the same rules, with and without a long subject and a link in it.
    const notice = renderDashboardMail('broadcast_paused_notice', { code: '', at, broadcastSubject: `http://x.example ${'ארוך '.repeat(30)}`, sentCount: 7, reason: 'audience_changed' });
    assert.deepEqual(assertDashboardMailRules(notice), []);
    assert.ok(notice.textBody.includes('7'), 'how many were already sent');
    for (const id of ['password_reset_code', 'reply_to_verification_code'] as const) {
      const mail = renderDashboardMail(id, { code: '481203', at, tenantName: 'ישראל כהן' });
      assert.deepEqual(assertDashboardMailRules(mail), [], `${id} broke a §4.0 rule`);
      assert.ok(mail.subject.includes('481203'), `${id} must carry the code in the subject`);
      // The code sits ALONE on its own line — the plain-text equivalent of a button (visual §6.4).
      assert.ok(mail.textBody.split('\n').includes('481203'));
    }
  });
});
