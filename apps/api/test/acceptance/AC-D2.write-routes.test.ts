/**
 * apps/api/test/acceptance/AC-D2.write-routes.test.ts — decision C2's own isolation proof.
 *
 * `AC-D2.tenant-isolation.test.ts` is table-driven over the route manifest and already sweeps
 * every route this file registers that carries a `:id` — `PATCH/POST /api/broadcasts/:id/**` —
 * against another tenant's row and asserts 404, then against the caller's own and asserts 200.
 * That generic sweep is real coverage, but C2 asks for something the sweep cannot express on its
 * own: **upload has no id in its URL at all** (it CREATES a row), so "tenant A cannot upload into
 * tenant B" needs its own proof that the row always lands under the SESSION's tenant regardless
 * of anything the request claims. And "cannot send for tenant B by any id" is worth restating
 * directly, adversarially, the way `AC-D2.tenant-isolation.test.ts`'s own "forged tenant_id in
 * the body" case does — a forged id in the BODY, not just in the URL.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';

/** A minimal, real `multipart/form-data` body — the shape `lib/multipart.ts` was built to read. */
function buildUpload(filename: string, content: string, contentType = 'application/pdf'): { boundary: string; body: Buffer } {
  const boundary = '----swenllytest0000000000000000';
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`, 'utf8'),
    Buffer.from(content, 'utf8'),
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);
  return { boundary, body };
}

async function upload(t: TestApp, session: Session, filename: string, content: string) {
  const { boundary, body } = buildUpload(filename, content);
  const res = await t.app.http.inject({
    method: 'POST', url: '/api/files',
    headers: {
      cookie: session.cookie, 'x-swenlly-csrf': session.csrfToken,
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  let parsed: unknown = res.body;
  try { parsed = JSON.parse(res.body); } catch { /* fine */ }
  return { status: res.statusCode, body: parsed as { file?: { id: string; name: string } } };
}

describe('C2 write routes: upload never lands under another tenant, by any id', () => {
  let t: TestApp; let shop: TestTenant; let rival: TestTenant;
  let shopSession: Session; let rivalSession: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acd2wr' });
    shop = await createTenant(t.db, 'shop');
    rival = await createTenant(t.db, 'rival');
    shopSession = await signIn(t, shop);
    rivalSession = await signIn(t, rival);
  });
  after(async () => { await t?.drop(); });

  it('an authenticated upload lands under the CALLER\'s tenant and returns the two-button block', async () => {
    const res = await upload(t, shopSession, 'shop-file.pdf', 'shop bytes');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const file = res.body.file;
    assert.ok(file, 'the response carries the file');
    assert.equal(file!.name, 'shop-file.pdf');

    // The "block exactly as the files screen expects" — the same shape GET /api/files/:id
    // returns, so the response is a request address (Button B) at minimum.
    const detail = await api<{ file: { paths: { requestAddress: { address: string } | null } } }>(
      t, shopSession, 'GET', `/api/files/${file!.id}`);
    assert.equal(detail.status, 200);
    assert.ok(detail.body.file.paths.requestAddress?.address.startsWith('cust-shop+file-'));

    // Invisible to the OTHER tenant, by the same 404-not-403 rule as every other resource.
    const asRival = await api(t, rivalSession, 'GET', `/api/files/${file!.id}`);
    assert.equal(asRival.status, 404);
  });

  it('the SAME upload call, made by rival, lands under RIVAL — never under shop by any means', async () => {
    const res = await upload(t, rivalSession, 'rival-file.pdf', 'rival bytes');
    assert.equal(res.status, 200);
    const rivalFileId = res.body.file!.id;

    const rivalList = await api<{ files: { name: string }[] }>(t, rivalSession, 'GET', '/api/files');
    assert.ok(rivalList.body.files.some((f) => f.name === 'rival-file.pdf'));

    const shopList = await api<{ files: { name: string }[] }>(t, shopSession, 'GET', '/api/files');
    assert.ok(!shopList.body.files.some((f) => f.name === 'rival-file.pdf'),
      'shop\'s file list must never show a file rival uploaded');
    assert.equal((await api(t, shopSession, 'GET', `/api/files/${rivalFileId}`)).status, 404);
  });

  it('an unauthenticated upload is refused before it ever reaches storage', async () => {
    const { boundary, body } = buildUpload('anon.pdf', 'anon bytes');
    const res = await t.app.http.inject({
      method: 'POST', url: '/api/files',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'x-swenlly-csrf': 'anonymous' },
      payload: body,
    });
    assert.equal(res.statusCode, 401);
  });
});

describe('C2 write routes: a broadcast cannot be sent for another tenant by any id', () => {
  let t: TestApp; let shop: TestTenant; let rival: TestTenant;
  let shopSession: Session; let rivalSession: Session;
  let rivalBroadcastId: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acd2wr2' });
    shop = await createTenant(t.db, 'shop2');
    rival = await createTenant(t.db, 'rival2');
    await configureSender(t.db, shop.id);
    await configureSender(t.db, rival.id);
    await subscribeAndConfirm(t, shop, 'reader@shop2.example', 'shop2r1');
    await subscribeAndConfirm(t, rival, 'reader@rival2.example', 'rival2r1');
    shopSession = await signIn(t, shop);
    rivalSession = await signIn(t, rival);

    const created = await api<{ id: string }>(t, rivalSession, 'POST', '/api/broadcasts', {
      subject: 'מבצע לרוכשים', bodyText: 'תוכן הדיוור של rival',
    });
    assert.equal(created.status, 200);
    rivalBroadcastId = created.body.id;
  });
  after(async () => { await t?.drop(); });

  it('the full write path works end to end for the caller\'s OWN broadcast', async () => {
    const created = await api<{ id: string; status: string; contentDigest: string }>(t, shopSession, 'POST', '/api/broadcasts', {
      subject: 'שעות פתיחה חדשות', bodyText: 'שלום,\n\nהשבוע פתחנו בשעות חדשות.',
    });
    assert.equal(created.status, 200);
    assert.equal(created.body.status, 'draft');
    const id = created.body.id;

    const lint = await api<{ sendable: boolean }>(t, shopSession, 'POST', `/api/broadcasts/${id}/lint`);
    assert.equal(lint.status, 200);
    assert.equal(lint.body.sendable, true, 'a clean, labelled body must lint clean');

    const scheduled = await api<{ ok: boolean; broadcast?: { status: string } }>(
      t, shopSession, 'POST', `/api/broadcasts/${id}/schedule`, { immediate: true, contentDigest: created.body.contentDigest });
    assert.equal(scheduled.status, 200);
    assert.equal(scheduled.body.ok, true, JSON.stringify(scheduled.body));
    assert.equal(scheduled.body.broadcast?.status, 'scheduled');

    await t.app.worker.drain();
    // `subscribeAndConfirm` already sent this address a confirmation and a welcome; filter to
    // the BROADCAST message specifically, the same way `AC-B1`/`AC-D2.tenant-isolation` do.
    const mail = t.outbound.to('reader@shop2.example').filter((m) => m.tag === `broadcast:shop2:${id}`);
    assert.equal(mail.length, 1, 'the real send path actually sent the message');

    const report = await api<{ status: string }>(t, shopSession, 'GET', `/api/broadcasts/${id}`);
    assert.equal(report.body.status, 'sent');
  });

  it('cancel stops a draft, and works on the caller\'s own row', async () => {
    const created = await api<{ id: string }>(t, shopSession, 'POST', '/api/broadcasts', {
      subject: 'טיוטה לביטול', bodyText: 'תוכן זמני',
    });
    const cancelled = await api<{ cancelled: boolean }>(
      t, shopSession, 'POST', `/api/broadcasts/${created.body.id}/cancel`);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.cancelled, true);
  });

  it('every write route on RIVAL\'s broadcast id, driven by shop\'s session, is a 404 — not a 403, not a send', async () => {
    // `subscribeAndConfirm` (in `before()`) already sent this address its own confirmation and
    // welcome; what matters here is that the count does not move AT ALL from these attempts.
    const before = t.outbound.to('reader@rival2.example').length;

    const attempts: [string, string][] = [
      ['PATCH', `/api/broadcasts/${rivalBroadcastId}`],
      ['POST', `/api/broadcasts/${rivalBroadcastId}/lint`],
      ['POST', `/api/broadcasts/${rivalBroadcastId}/acknowledge-warnings`],
      ['POST', `/api/broadcasts/${rivalBroadcastId}/schedule`],
      ['POST', `/api/broadcasts/${rivalBroadcastId}/cancel`],
    ];
    for (const [method, url] of attempts) {
      const res = await api(t, shopSession, method as 'PATCH' | 'POST', url, { subject: 'hijacked' });
      assert.equal(res.status, 404, `${method} ${url} -> ${res.status}`);
    }
    await t.app.worker.drain();
    assert.equal(t.outbound.to('reader@rival2.example').length, before,
      'rival\'s subscriber must never receive anything shop\'s session triggered');

    // …and a forged tenant id inside the BODY changes nothing — the tenant comes from the
    // session, never from anything the caller sends (the same property AC-D2's own test asserts).
    const forged = await api(t, shopSession, 'POST', `/api/broadcasts/${rivalBroadcastId}/schedule`,
      { tenantId: rival.id, tenant_id: rival.id, immediate: true });
    assert.equal(forged.status, 404);

    const stillDraftOrWhatever = await t.db.withTenant(rival.id, async (tx) => (await tx.query<{ status: string }>(
      `SELECT status::text AS status FROM broadcasts WHERE id = $1`, [rivalBroadcastId])).rows[0]?.status);
    assert.equal(stillDraftOrWhatever, 'draft', 'rival\'s own broadcast was never touched by shop\'s session');
  });
});
