/**
 * TEAM — an editor prepares, and publishes nothing. A file address or link hands the file to whoever holds it, with no send in
 * between, so an editor's upload has neither until an owner approves it or sends a message that carries it. And a message the
 * owner approved, stopped because its audience changed, is not the editor's to point at other people.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, signInEditor, type Session } from '../helpers/dashboard.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { publicLinks, seedStorageAccounts } from '../helpers/files.ts';
import { manualClock } from '../../src/lib/clock.ts';

type File = { id: string; name: string; waiting: { addedBy: string | null } | null; paths: { publicLink: unknown; requestAddress: { address: string } | null }; readiness: string };
type Up = { file: File; steps: { publicLink: string; requestAddress: string } };
type R = Record<string, any>;

describe('TEAM: what an editor adds is not published', () => {
  let t: TestApp; let shop: TestTenant; let su: Awaited<ReturnType<typeof connectSuperuser>>; let owner: Session; let editor: Session; let published = '';
  const clock = manualClock(new Date('2026-06-09T09:00:00Z'));

  const upload = async (s: Session, name: string): Promise<Up> => {
    const b = 'editorfiles';
    const r = await t.app.http.inject({ method: 'POST', url: '/api/files',
      headers: { cookie: s.cookie, 'x-swenlly-csrf': s.csrfToken, 'content-type': `multipart/form-data; boundary=${b}` },
      payload: Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n${name}\r\n--${b}--\r\n`) });
    assert.equal(r.statusCode, 200, r.body);
    return JSON.parse(r.body) as Up;
  };
  const tokens = async (id: string): Promise<number> => (await su.query(`SELECT 1 FROM file_request_tokens WHERE file_id = $1`, [id])).rowCount ?? 0;
  const links = (id: string) => publicLinks(t.db, shop.id, id);
  const unpublished = async (id: string, when: string): Promise<void> => {
    assert.equal(await tokens(id), 0, `${when}: an address exists`); assert.equal((await links(id)).length, 0, `${when}: a link exists`);
  };
  const files = async (s: Session): Promise<File[]> => (await api<{ files: File[] }>(t, s, 'GET', '/api/files')).body.files;
  const cards = async (s: Session): Promise<R[]> => (await api<{ items: R[] }>(t, s, 'GET', '/api/notices')).body.items.filter((c) => c['kind'] === 'files_waiting');
  // The lint asks for a request address beside a file, and a waiting one has none, so the screens cannot make this message.
  // This is somebody writing it by hand, with the address of another file.
  const body = (id: string): string => `שלום לכולם,\n\nהקטלוג החדש:\n{{swenlly:file:${id}:lane:public-link}}\n\nאפשר לבקש במייל:\n${published}`;
  const send = async (id: string): Promise<R> => {
    const rv = (await api<R>(t, owner, 'GET', `/api/broadcasts/${id}/review`)).body;
    let r = await api<R>(t, owner, 'POST', `/api/broadcasts/${id}/schedule`, { contentDigest: rv['contentDigest'], immediate: true });
    if (r.body['reason'] === 'warnings_not_acknowledged') {
      await api(t, owner, 'POST', `/api/broadcasts/${id}/acknowledge-warnings`, { contentDigest: rv['contentDigest'] });
      r = await api<R>(t, owner, 'POST', `/api/broadcasts/${id}/schedule`, { contentDigest: rv['contentDigest'], immediate: true });
    }
    assert.equal(r.body['ok'], true, JSON.stringify(r.body));
    return r.body;
  };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'teamfiles', clock });
    await seedStorageAccounts(t.db); su = await connectSuperuser(t.database);
    shop = await createTenant(t.db, 'filshop'); owner = await signIn(t, shop); editor = await signInEditor(t, shop);
    await configureSender(t.db, shop.id);
    published = (await upload(owner, 'first.pdf')).file.paths.requestAddress!.address;
    await subscribeAndConfirm(t, shop, 'reader@filshop.example');
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('an owner\'s upload is published at once; an editor\'s has no address and no link, in the answer or in the database', async () => {
    const mine = await upload(owner, 'owner.pdf');
    assert.equal(mine.file.waiting, null); assert.equal(mine.steps.publicLink, 'ok'); assert.ok(mine.file.paths.requestAddress);
    const up = await upload(editor, 'editor.pdf');
    assert.deepEqual(up.steps, { stored: 'ok', publicLink: 'waiting', requestAddress: 'waiting' });
    assert.deepEqual([up.file.paths, up.file.readiness], [{ publicLink: null, requestAddress: null }, 'none']);
    assert.deepEqual(up.file.waiting, { addedBy: 'filshop editor' });
    await unpublished(up.file.id, 'after the upload');
    assert.equal((await files(owner))[0]!.id, up.file.id, 'what waits is first in the list');
    assert.equal((await cards(owner))[0]!['count'], 1); assert.equal((await cards(editor)).length, 0, 'the bell tells only who can act');
  });

  it('the database itself refuses an address or a link for a waiting file', async () => {
    const { file } = await upload(editor, 'rule.pdf');
    await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO file_request_tokens (tenant_id, file_id, token) VALUES ($1,$2,$3)`, [shop.id, file.id, 'a'.repeat(26)])), /waits for the owner/);
    await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(
      `INSERT INTO public_links (tenant_id, file_id, storage_account_id, external_id, link_id, url) SELECT $1, $2, id, 'e', 'l', 'https://x.example' FROM storage_accounts WHERE kind = 'public_link' LIMIT 1`, [shop.id, file.id])), /waits for the owner/);
  });

  it('only an owner approves, once, on the record; then it is a file like any other', async () => {
    const { file } = await upload(editor, 'approve.pdf');
    assert.equal((await api<{ error: string }>(t, editor, 'POST', `/api/files/${file.id}/approve`)).body.error, 'owner_only');
    await unpublished(file.id, 'after the editor tried');
    const both = await Promise.all([1, 2].map(() => api<{ file: File }>(t, owner, 'POST', `/api/files/${file.id}/approve`)));
    assert.deepEqual(both.map((r) => r.status), [200, 200]);
    const now = (await api<{ file: File }>(t, owner, 'GET', `/api/files/${file.id}`)).body.file;
    assert.equal(now.waiting, null); assert.equal(now.readiness, 'ready');
    assert.equal(await tokens(file.id), 1, 'one address, whoever clicked twice'); assert.equal((await links(file.id)).length, 1);
    const log = (await su.query<{ u: string }>(`SELECT actor_user_id AS u FROM audit_log WHERE file_id = $1 AND action = 'file.published'`, [file.id])).rows;
    assert.deepEqual(log.map((r) => r.u), [owner.userId]);
    assert.equal((await api(t, owner, 'POST', `/api/files/00000000-0000-4000-8000-000000000000/approve`)).status, 404);
  });

  it('a draft and a test mail publish nothing; the owner\'s send does', async () => {
    const { file } = await upload(editor, 'send.pdf');
    const d = (await api<R>(t, editor, 'POST', '/api/broadcasts', { subject: 'קטלוג', bodyText: body(file.id), audienceKind: 'all' })).body;
    assert.ok(d['id'], JSON.stringify(d));
    const from = t.outbound.sent.length;
    assert.equal((await api(t, owner, 'POST', '/api/test-sends', { source: 'draft', id: d['id'] })).status, 200);
    await t.app.worker.drain();
    const own = t.outbound.sent.slice(from).find((m) => m.to === owner.email)!;
    assert.deepEqual(own.attachments?.map((x) => x.filename), ['send.pdf'], 'the owner can look at the file before approving it');
    await unpublished(file.id, 'after a test mail');
    const before = t.outbound.sent.length;
    await send(d['id']);
    assert.equal(await tokens(file.id), 1);
    clock.advance(5 * 60_000); await t.app.worker.drain();
    const mail = t.outbound.sent.slice(before).find((m) => m.to === 'reader@filshop.example')!;
    assert.ok(mail, 'the message went out'); assert.ok(mail.textBody!.includes((await links(file.id))[0]!.url!), mail.textBody);
    assert.equal((await api<{ file: File }>(t, owner, 'GET', `/api/files/${file.id}`)).body.file.waiting, null);
  });

  it('switching on an automation approves the files in its messages', async () => {
    const { file } = await upload(editor, 'flow.pdf');
    const a = (await api<R>(t, editor, 'POST', '/api/automations', { name: 'ברוכים הבאים', trigger: { kind: 'subscribed' } })).body['automation'];
    const s = await api<R>(t, editor, 'POST', `/api/automations/${a.id}/steps`, { subject: 'שלום', bodyText: body(file.id), delayMinutes: 0 });
    assert.equal(s.status, 200, JSON.stringify(s.body)); await unpublished(file.id, 'while it is off');
    const on = await api<R>(t, owner, 'POST', `/api/automations/${a.id}/activate`, { reviewDigest: s.body['automation'].reviewDigest, acknowledgeWarnings: true });
    assert.equal(on.body['ok'], true, JSON.stringify(on.body));
    assert.equal(await tokens(file.id), 1);
  });

  it('a message the owner approved and the system stopped is not the editor\'s to point at other people', async () => {
    const d = (await api<R>(t, editor, 'POST', '/api/broadcasts', { subject: 'עלון', bodyText: 'שלום לכולם, הגיע עלון חדש.', audienceKind: 'all' })).body;
    await send(d['id']);
    await su.query(`UPDATE broadcasts SET status = 'paused', paused_reason = 'audience_changed' WHERE id = $1`, [d['id']]);
    const g = (await api<R>(t, owner, 'POST', '/api/groups', { name: 'אחרים' })).body['group'];
    const change = { audienceKind: 'group', audienceGroupId: g.id };
    const no = await api<R>(t, editor, 'PATCH', `/api/broadcasts/${d['id']}`, change);
    assert.deepEqual([no.status, no.body['error']], [403, 'owner_only']);
    assert.equal((await su.query<{ k: string }>(`SELECT audience_kind::text AS k FROM broadcasts WHERE id = $1`, [d['id']])).rows[0]!.k, 'all');
    assert.equal((await api(t, owner, 'PATCH', `/api/broadcasts/${d['id']}`, change)).status, 200);
  });
});
