/**
 * LANG — the screen language belongs to the signed-in person (design 27 §1): never chosen means null (the web shows Hebrew),
 * a choice is saved for that account alone, an editor may choose their own, and only `he` and `en` are accepted.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { api, signIn, signInEditor, type Session } from '../helpers/dashboard.ts';

describe('LANG: the screen language of an account', () => {
  let t: TestApp; let owner: Session; let editor: Session;
  const mine = async (s: Session) => (await api<{ user: { uiLang: string | null } }>(t, s, 'GET', '/api/auth/me')).body.user.uiLang;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'uilang' });
    const shop = await createTenant(t.db, 'langshop');
    owner = await signIn(t, shop); editor = await signInEditor(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('is null until chosen, then saved for that person only, editor included', async () => {
    assert.equal(await mine(owner), null);
    assert.equal((await api(t, editor, 'POST', '/api/account/language', { lang: 'en' })).status, 200);
    assert.equal(await mine(editor), 'en');
    assert.equal(await mine(owner), null, 'another account was changed');
    assert.equal((await api(t, owner, 'POST', '/api/account/language', { lang: 'he' })).status, 200);
    assert.equal(await mine(owner), 'he');
  });

  it('refuses anything that is not a language, and changes nothing', async () => {
    for (const lang of ['fr', 'EN', '', null, ['en']]) {
      assert.equal((await api(t, editor, 'POST', '/api/account/language', { lang })).status, 400, JSON.stringify(lang));
    }
    assert.equal(await mine(editor), 'en');
  });

  it('a visitor who is not signed in cannot set it', async () => {
    const res = await t.app.http.inject({ method: 'POST', url: '/api/account/language', payload: { lang: 'en' }, headers: { 'x-swenlly-csrf': 'bootstrap' } });
    assert.equal(res.statusCode, 401);
  });
});
