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
    t = await createTestApp({ label: 'uilang', assistant: true });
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

  it('writes the platform’s mail in the saved language of whoever receives it, and in Hebrew with none', async () => {
    const send = async (to: string) => {
      const before = t.outbound.sent.length;
      await t.db.withSystem((tx) => t.app.queue.enqueue(tx, { kind: 'send_dashboard_mail', payload: { templateId: 'import_done_notice', to, count: 2, at: t.clock.now().toISOString() } }));
      await t.app.worker.drain();
      return t.outbound.sent.slice(before).find((m) => m.to === to)!.subject;
    };
    await api(t, editor, 'POST', '/api/account/language', { lang: 'en' });
    await api(t, owner, 'POST', '/api/account/language', { lang: 'he' });
    const emailOf = async (s: Session) => (await api<{ user: { email: string } }>(t, s, 'GET', '/api/auth/me')).body.user.email;
    assert.equal(await send(await emailOf(editor)), 'Your contact import has finished');
    assert.equal(await send((await emailOf(editor)).toUpperCase()), 'Your contact import has finished');
    assert.equal(await send(await emailOf(owner)), 'ייבוא אנשי הקשר הסתיים');
    assert.equal(await send('nobody@example.net'), 'ייבוא אנשי הקשר הסתיים');
  });

  it('tells the assistant the screen language of the person who is writing, and nothing when it is Hebrew', async () => {
    const contextOf = async (s: Session) => {
      assert.equal((await api(t, s, 'POST', '/api/assistant/messages', { text: 'hello' })).status, 200);
      return JSON.stringify((await t.db.withTenant(s.tenantId, (tx) => tx.query(
        `SELECT m.content FROM assistant_messages m JOIN assistant_conversations c ON c.id = m.conversation_id
          WHERE c.user_id = $1 AND m.role = 'context'`, [s.userId]))).rows);
    };
    await api(t, owner, 'POST', '/api/account/language', { lang: 'en' });
    assert.match(await contextOf(owner), /owner_screen_language: English/);
    const other = await signIn(t, await createTenant(t.db, 'langshop2'));
    await api(t, other, 'POST', '/api/account/language', { lang: 'he' });
    assert.doesNotMatch(await contextOf(other), /owner_screen_language/);
  });

  it('writes an invitation to somebody without an account in the inviter’s language', async () => {
    const invited = async (lang: 'he' | 'en', email: string) => {
      const inviter = await signIn(t, await createTenant(t.db, `inviter${lang}`));
      await api(t, inviter, 'POST', '/api/account/language', { lang });
      const res = await api(t, inviter, 'POST', '/api/team/invites', { email, role: 'member' });
      assert.ok(res.status < 300, JSON.stringify(res.body));
      await t.app.worker.drain();
      return t.outbound.to(email).at(-1)!;
    };
    assert.doesNotMatch((await invited('en', 'new-en@example.net')).subject, /[א-ת]/);
    assert.match((await invited('he', 'new-he@example.net')).subject, /[א-ת]/);
  });

  it('names the columns of the downloaded files in the screen language', async () => {
    const who = await signIn(t, await createTenant(t.db, 'csvshop'));
    const head = async (url: string) => (await t.app.http.inject({ method: 'GET', url, headers: { cookie: who.cookie } })).body.replace(/^\uFEFF/, '').split('\r\n')[0]!;
    const both = async () => [await head('/api/subscribers/export.csv'), await head('/api/reports/export.csv?part=growth')];
    await api(t, who, 'POST', '/api/account/language', { lang: 'en' });
    for (const line of await both()) assert.match(line, /Email|Joined/), assert.doesNotMatch(line, /[א-ת]/);
    await api(t, who, 'POST', '/api/account/language', { lang: 'he' });
    for (const line of await both()) assert.match(line, /אימייל|הצטרפו/);
  });
});
