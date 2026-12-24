/** The owner reads a file an editor added before approving it: the bytes, saved and never shown inside the site, and to nobody else. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { signIn, signInEditor, type Session } from '../helpers/dashboard.ts';
import { connectSuperuser } from '../helpers/db.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { attachmentHeader } from '../../src/lib/attachmentName.ts';

const PAGE = '<!doctype html><script>fetch("/api/auth/me")</script>';

describe('reading a file that waits', () => {
  let t: TestApp, shop: TestTenant, other: TestTenant, owner: Session, editor: Session, stranger: Session, id: string;
  const sql = async (q: string, p: unknown[]): Promise<number> => { const c = await connectSuperuser(t.database); try { return (await c.query(q, p)).rowCount ?? 0; } finally { await c.end(); } };
  const read = (s: Session | null, file = id) => t.app.http.inject({ method: 'GET', url: `/api/files/${file}/download`, headers: s ? { cookie: s.cookie } : {} });
  before(async () => {
    t = await createTestApp({ label: 'filedown', clock: manualClock('2026-06-09T09:00:00Z') });
    shop = await createTenant(t.db, 'readshop'); other = await createTenant(t.db, 'othershop');
    owner = await signIn(t, shop); editor = await signInEditor(t, shop); stranger = await signIn(t, other);
    const b = 'boundary1';
    // The worst an editor could add: a page with a script, said to be a page.
    const r = await t.app.http.inject({ method: 'POST', url: '/api/files', headers: { cookie: editor.cookie, 'x-swenlly-csrf': editor.csrfToken, 'content-type': `multipart/form-data; boundary=${b}` },
      payload: Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="page.html"\r\nContent-Type: text/html\r\n\r\n${PAGE}\r\n--${b}--\r\n`) });
    assert.equal(r.statusCode, 200, r.body);
    const { file } = JSON.parse(r.body) as { file: { id: string; waiting: unknown } };
    assert.ok(file.waiting); id = file.id;
  });
  after(async () => { await t?.drop(); });

  it('gives the owner the exact bytes, to save: no type of its own, nothing that runs, nothing kept', async () => {
    const r = await read(owner);
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.body, PAGE);
    assert.match(String(r.headers['content-disposition']), /^attachment; filename="page\.html"/);
    assert.deepEqual([r.headers['content-type'], r.headers['x-content-type-options'], r.headers['cache-control']], ['application/octet-stream', 'nosniff', 'no-store']);
    assert.match(String(r.headers['content-security-policy']), /sandbox/);
  });

  it('gives it to nobody else, and reading it approves nothing', async () => {
    const said = await Promise.all([read(editor), read(stranger), read(null)]);
    assert.deepEqual(said.map((r) => r.statusCode), [403, 404, 401]);
    for (const r of said) assert.doesNotMatch(r.body, /script/);
    assert.equal(await sql(`SELECT 1 FROM files WHERE id = $1 AND waiting_since IS NOT NULL`, [id]), 1);
    assert.equal(await sql(`SELECT 1 FROM file_request_tokens WHERE file_id = $1`, [id]), 0);
  });

  it('a file that was deleted, or whose bytes are gone, is not found', async () => {
    await sql(`UPDATE files SET status = 'deleted', deleted_at = created_at WHERE id = $1`, [id]); assert.equal((await read(owner)).statusCode, 404);
    await sql(`UPDATE files SET status = 'active', deleted_at = NULL, blob_key = blob_key || 'x' WHERE id = $1`, [id]); assert.equal((await read(owner)).statusCode, 404);
  });

  it('a name cannot add a header, close the quotes, point at a folder or hide its ending', () => {
    assert.equal(attachmentHeader('מחירון 2026.pdf'), `attachment; filename="______ 2026.pdf"; filename*=UTF-8''${encodeURIComponent('מחירון 2026.pdf')}`);
    const h = attachmentHeader('a"; x=\r\nSet-Cookie: s=1\u0000../b\u202Efdp.exe');
    assert.doesNotMatch(h, /[\r\n\u0000\u202E]/); assert.equal((h.match(/"/g) ?? []).length, 2); assert.doesNotMatch(h, /\//); assert.match(h, /fdp\.exe$/);
    assert.match(attachmentHeader("it's (1)*.pdf"), /UTF-8''it%27s%20%281%29%2A\.pdf$/);
    assert.match(attachmentHeader('\u202E'), /^attachment; filename="file"/);
    assert.match(attachmentHeader(`${'😀'.repeat(300)}.pdf`), /%80\.pdf$/);
    // Nothing a header cannot carry, whatever the name holds.
    assert.match(attachmentHeader('😀\uD800 é.pdf'), /^[\x20-\x7E]+$/);
  });
});
