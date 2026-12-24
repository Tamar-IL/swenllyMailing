/** Security pass of 2026-12-24: what got through, as tests. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpuTimer } from '../helpers/cpu.ts';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { OWNER_PASSWORD, signIn } from '../helpers/dashboard.ts';
import { LOCK_THRESHOLD } from '../../src/domain/auth/login.ts';
import { safeCell } from '../../src/lib/csvExport.ts';
import { readCookie } from '../../src/http/cookies.ts';

describe('RT: login under attack', { skip: !clusterIsUp() }, () => {
  let t: TestApp;
  before(async () => { t = await createTestApp({ label: 'rtlogin', env: { TRUST_PROXY: 'true' } }); });
  after(async () => { await t?.drop(); });
  let n = 0;
  const attempt = (email: string, password: string, ip = `10.1.${Math.floor(n / 200)}.${(n++ % 200) + 1}`) => t.app.http.inject({
    method: 'POST', url: '/api/auth/login', payload: JSON.stringify({ email, password }),
    headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'bootstrap', 'x-forwarded-for': ip },
  });
  const owner = async (slug: string): Promise<string> => {
    const email = `owner@${slug}.example`;
    await signIn(t, await createTenant(t.db, slug), { email });
    return email;
  };
  const reasons = async (email: string): Promise<string[]> => t.db.withSystem(async (tx) => (await tx.query<{ r: string }>(
    `SELECT detail->>'reason' AS r FROM audit_log WHERE action = 'auth.login_failed' AND actor_email = $1`, [email])).rows.map((x) => x.r));

  it('60 guesses at the same moment: only as many as the threshold are ever compared', async () => {
    const email = await owner('parallel');
    await Promise.all(Array.from({ length: 60 }, () => attempt(email, 'wrong-password')));
    const r = await reasons(email);
    assert.equal(r.filter((x) => x === 'bad_password').length, LOCK_THRESHOLD);
    assert.equal(r.filter((x) => x === 'locked').length, 60 - LOCK_THRESHOLD);
    assert.equal((await attempt(email, OWNER_PASSWORD)).statusCode, 401, 'and the account is locked');
  });

  it('the right password on the last allowed try still opens the account, and clears the count', async () => {
    const email = await owner('lasttry');
    for (let i = 1; i < LOCK_THRESHOLD; i++) await attempt(email, 'wrong');
    assert.equal((await attempt(email, OWNER_PASSWORD)).statusCode, 200);
    for (let i = 1; i < LOCK_THRESHOLD; i++) await attempt(email, 'wrong');
    assert.equal((await attempt(email, OWNER_PASSWORD)).statusCode, 200);
  });

  it('signing in to one\'s own account does not buy more guesses from the same address', async () => {
    const mine = await owner('attacker');
    let refused = false;
    for (let i = 0; i < 60 && !refused; i++) {
      refused = (await attempt(i % 10 === 9 ? mine : `victim${i}@nowhere.example`, i % 10 === 9 ? OWNER_PASSWORD : 'guess', '10.9.9.9')).statusCode === 429;
    }
    assert.equal(refused, true);
  });

  it('and an office behind one address may sign in all day', async () => {
    const email = await owner('office');
    for (let i = 0; i < 25; i++) assert.equal((await attempt(email, OWNER_PASSWORD, '10.8.8.8')).statusCode, 200, `sign-in ${i}`);
  });

  it('a locked account still costs a password check, so its answer is not faster than a stranger\'s', async () => {
    const email = await owner('timing');
    for (let i = 0; i < LOCK_THRESHOLD; i++) await attempt(email, 'wrong');
    // The password check is nearly all of it, and it is CPU work: measured as such, a busy machine cannot turn the answer round.
    const time = async (who: string): Promise<number> => { const all: number[] = []; for (let i = 0; i < 7; i++) { const cost = cpuTimer(); await attempt(who, 'wrong'); all.push(cost()); } return all.sort((a, b) => a - b)[3]!; };
    const locked = await time(email), stranger = await time('stranger@nowhere.example');
    assert.ok(locked > stranger * 0.5, `locked ${locked.toFixed(1)} ms, unknown ${stranger.toFixed(1)} ms`);
  });

  it('no database words reach a stranger', async () => {
    const token = 'a'.repeat(26);
    for (const url of [`/u/%00/${token}`, `/u/shop%00/${token}`]) {
      const r = await t.app.http.inject({ method: 'POST', url });
      assert.equal(r.statusCode, 404, url); assert.doesNotMatch(r.body, /byte|22021|encoding/);
    }
  });
});

describe('RT: small ones', () => {
  it('a semicolon does not open a cell of its own', () => { assert.equal(safeCell('a;=1+1'), '"a;=1+1"'); assert.equal(safeCell('a'), 'a'); });
  it('a broken cookie is no cookie', () => assert.equal(readCookie('swenlly_sid=%E0%A4%A', 'swenlly_sid'), null));
});
