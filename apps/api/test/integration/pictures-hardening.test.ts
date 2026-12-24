/**
 * The security review of the picture library, one test for each thing that went wrong: an id in capital letters, a picture
 * that is gone when a message leaves, storage that never came back, uploads without end, a file renamed after approval.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { addPicture, JPEG, png, type Picture } from '../helpers/pictures.ts';
import { HIDDEN_PICTURE_DAYS, UPLOADS_PER_HOUR } from '../../src/domain/pictures/service.ts';
import { PICTURE_LIMITS } from '../../src/domain/pictures/inspect.ts';

const DAY = 24 * 60 * 60_000;
const WORDS = { type: 'text', text: 'ביום חמישי בשעה שמונה בערב, באולם המרכזי. הכרטיסים נמכרים בקופה ובטלפון, והכניסה למבוגרים בלבד.' };

describe('pictures, after the security review', () => {
  let t: TestApp, shop: TestTenant, other: TestTenant, s: Session, os: Session, seed = 100;
  const clock = manualClock('2026-11-10T09:00:00.000Z');
  type R = Record<string, any>;
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown, who = s) => api<R>(t, who, method, url, body);
  const add = async (who = s): Promise<Picture> => { const r = await addPicture(t, who, png(60, 60, { seed: seed++ })); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.picture; };
  const pic = (id: string, alt = 'שלט החנות') => ({ type: 'picture', picture: { pictureId: id, alt } });
  const rows = async <X extends R>(sql: string, args: unknown[] = [], who = shop) => (await t.db.withTenant(who.id, (tx) => tx.query<X>(sql, args))).rows;
  const made = async (subject: string, body: R): Promise<string> => { const r = await call('POST', '/api/broadcasts', { subject, bodyText: '', audienceKind: 'all', ...body }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body['id']; };
  const digest = async (id: string) => (await call('GET', `/api/broadcasts/${id}/review`)).body['contentDigest'];
  const schedule = async (id: string, immediate = true) => {
    await call('POST', `/api/broadcasts/${id}/lint`); await call('POST', `/api/broadcasts/${id}/acknowledge-warnings`, { contentDigest: await digest(id) });
    const r = await call('POST', `/api/broadcasts/${id}/schedule`, { contentDigest: await digest(id), immediate }); assert.equal(r.body['ok'], true, JSON.stringify(r.body));
  };
  const got = (needle: string) => t.outbound.to('a@reader.example').filter((m) => m.subject.includes(needle));
  const state = async (id: string) => (await rows<{ s: string; r: string | null }>(`SELECT status::text AS s, paused_reason AS r FROM broadcasts WHERE id = $1`, [id]))[0]!;

  before(async () => {
    assert.ok(clusterIsUp());
    t = await createTestApp({ label: 'pichard', clock, env: { LANE_PUBLIC_LINK_ENABLED: 'false' } });
    shop = await createTenant(t.db, 'shop'); other = await createTenant(t.db, 'other');
    await configureSender(t.db, shop.id); await seedStorageAccounts(t.db);
    await subscribeAndConfirm(t, shop, 'a@reader.example');
    s = await signIn(t, shop); os = await signIn(t, other);
  });
  after(async () => { await t?.drop(); });

  it('an id in capital letters is the same id: the picture of a scheduled message stays', async () => {
    const p = await add(), id = await made('אותיות גדולות', { design: { blocks: [WORDS, pic(p.id)] } });
    await schedule(id);
    const up = p.id.toUpperCase(); assert.notEqual(up, p.id);
    assert.equal((await call('GET', `/api/pictures/${up}`)).body['usesTotal'], 1);
    assert.equal((await call('DELETE', `/api/pictures/${up}`)).body['kept'], true);
    await t.app.worker.drain();
    assert.equal(got('אותיות גדולות').length, 1); assert.equal((await state(id)).s, 'sent');
  });

  it('a picture that is gone when the message leaves pauses it, tells the owner why, and mails nobody', async () => {
    const p = await add(), id = await made('נעלמה', { design: { blocks: [WORDS, pic(p.id)] } });
    await schedule(id);
    const [row] = await rows<{ blob_key: string }>(`SELECT blob_key FROM pictures WHERE id = $1`, [p.id]);
    await t.app.ports.blobStore.delete({ key: row!.blob_key });
    await t.app.worker.drain();
    assert.deepEqual(await state(id), { s: 'paused', r: 'picture_missing' }); assert.equal(got('נעלמה').filter((m) => m.tag?.startsWith('broadcast')).length, 0);
    const mail = t.outbound.to(shop.ownerEmail).filter((m) => m.subject.includes('הושהתה')); assert.equal(mail.length, 1); assert.match(mail[0]!.textBody, /תמונ/);
    const view = (await call('GET', `/api/broadcasts/${id}`)).body; assert.equal(view.pausedReason, 'picture_missing'); assert.equal(view.resumable, false);
    assert.equal((await call('POST', `/api/broadcasts/${id}/cancel`)).status, 200);
  });

  it('a store that is only down for a moment does not pause anything', async () => {
    const p = await add(), id = await made('תקלה קצרה', { design: { blocks: [WORDS, pic(p.id)] } });
    await schedule(id);
    const store = t.app.ports.blobStore, get = store.get.bind(store); store.get = async () => { throw new Error('connection reset'); };
    try { await t.app.worker.drain().catch(() => {}); } finally { store.get = get; }
    assert.equal((await state(id)).s, 'sending');
    await clock.advance(30 * 60_000); await t.app.worker.drain(); assert.equal((await state(id)).s, 'sent'); assert.equal(got('תקלה קצרה').length, 1);
  });

  it('a test to the owner ends with an answer when its picture is gone', async () => {
    const p = await add(), id = await made('בדיקה', { design: { blocks: [WORDS, pic(p.id)] } });
    const [row] = await rows<{ blob_key: string }>(`SELECT blob_key FROM pictures WHERE id = $1`, [p.id]); await t.app.ports.blobStore.delete({ key: row!.blob_key });
    const r = await call('POST', '/api/test-sends', { source: 'draft', id }); assert.ok(r.status < 300, JSON.stringify(r.body));
    await t.app.worker.drain();
    const [x] = await rows<{ failed: boolean; code: string }>(`SELECT failed_at IS NOT NULL AS failed, failure_code AS code FROM test_sends WHERE source_id = $1`, [id]);
    assert.deepEqual(x, { failed: true, code: 'picture_missing' });
  });

  it('a removed picture gives its place back once nothing uses it, and not before', async () => {
    const used = await add(), free = await add(), fresh = await add(), theirs = await add(os);
    const id = await made('שומר', { design: { blocks: [WORDS, pic(used.id)] } }), draft = await made('זמני', { design: { blocks: [WORDS, pic(free.id)] } });
    for (const p of [used, free]) assert.equal((await call('DELETE', `/api/pictures/${p.id}`)).body['kept'], true);
    assert.equal((await call('POST', `/api/broadcasts/${draft}/discard`)).status < 300 || (await rows(`DELETE FROM broadcasts WHERE id = $1 RETURNING id`, [draft])).length === 1, true);
    const [key] = await rows<{ blob_key: string }>(`SELECT blob_key FROM pictures WHERE id = $1`, [free.id]);
    const sweep = async () => { await t.app.queue.enqueueStandalone({ kind: 'purge_outbound_sends' }); await t.app.worker.drain(); };
    const left = async () => new Set((await rows<{ id: string }>(`SELECT id FROM pictures`)).map((r) => r.id));
    await clock.advance((HIDDEN_PICTURE_DAYS - 1) * DAY); await sweep(); assert.ok((await left()).has(free.id), 'still within the time to change one\'s mind');
    s = await signIn(t, shop);
    const late = await add(), lateDraft = await made('מאוחר', { design: { blocks: [WORDS, pic(late.id)] } }); await call('DELETE', `/api/pictures/${late.id}`); await rows(`DELETE FROM broadcasts WHERE id = $1 RETURNING id`, [lateDraft]);
    await clock.advance(2 * DAY); await sweep();
    const now = await left();
    assert.deepEqual([now.has(free.id), now.has(used.id), now.has(fresh.id), now.has(late.id)], [false, true, true, true]);
    await assert.rejects(t.app.ports.blobStore.get({ key: key!.blob_key })); assert.equal((await rows(`SELECT 1 FROM pictures WHERE id = $1`, [theirs.id], other)).length, 1);
    assert.equal((await state(id)).s, 'draft'); s = await signIn(t, shop); os = await signIn(t, other);
  });

  it('an account has a total size, and hidden pictures count in it', async () => {
    const n = Math.floor(PICTURE_LIMITS.accountBytes / PICTURE_LIMITS.bytes);
    await rows(`INSERT INTO pictures (id, tenant_id, name, content_type, width, height, size_bytes, sha256, blob_key, created_at, updated_at, deleted_at)
      SELECT gen_random_uuid(), $1, 'x', 'image/png', 20, 20, $2, repeat('a', 64), 'none', $4, $4, $4 FROM generate_series(1, $3)`, [other.id, PICTURE_LIMITS.bytes, n, clock.now()], other);
    const r = await addPicture(t, os, JPEG); assert.deepEqual([r.status, r.body.error], [409, 'picture_storage_full']);
    await rows(`DELETE FROM pictures WHERE tenant_id = $1 AND name = 'x'`, [other.id], other); assert.equal((await addPicture(t, os, JPEG)).status, 200);
  });

  it('uploads have a pace, for each account by itself', async () => {
    let last = 200, tries = 0;
    while (last !== 429 && tries < UPLOADS_PER_HOUR + 5) { last = (await addPicture(t, os, Buffer.from('not a picture'))).status; tries++; }
    assert.equal(last, 429); assert.ok(tries > UPLOADS_PER_HOUR / 2); assert.equal((await addPicture(t, s, JPEG)).status, 200);
    await clock.advance(61 * 60_000); assert.equal((await addPicture(t, os, JPEG)).status, 200);
  });

  it('a file keeps the name it was approved with', async () => {
    const f = (await uploadTestFile(t, shop, { name: 'מחירון.pdf', sizeBytes: 900 })).file.id;
    const block = { type: 'file', fileId: f, name: 'x', size: 'x', requestAddress: 'x@x.example' };
    const designed = await made('מעוצב עם קובץ', { design: { blocks: [WORDS, block] } }); await schedule(designed);
    assert.equal((await call('PATCH', `/api/files/${f}`, { name: 'שם אחר' })).status, 200, 'the design carries the name it was approved with');
    await t.app.worker.drain(); assert.equal(got('מעוצב עם קובץ')[0]!.attachments![0]!.filename, 'מחירון.pdf');
    const plain = await made('טקסט עם קובץ', { bodyText: `שלום\n{{swenlly:file:${f}:lane:public-link}}\nקובץ במייל: cust-${shop.slug}+file-${'c'.repeat(26)}@${t.config.platformMailDomain}` }); await schedule(plain);
    const no = await call('PATCH', `/api/files/${f}`, { name: 'עוד שם' }); assert.deepEqual([no.status, no.body['error']], [409, 'file_name_in_use']);
    assert.equal((await call('PATCH', `/api/files/${f}`, { hidden: true })).status, 200, 'only the name is held');
    await t.app.worker.drain(); assert.equal(got('טקסט עם קובץ')[0]!.attachments![0]!.filename, 'שם אחר.pdf');
    assert.equal((await call('PATCH', `/api/files/${f}`, { name: 'עוד שם' })).status, 200);
  });

  it('a description nobody can see is not a description', async () => {
    const p = await add();
    for (const alt of ['\u200b', '\u2060\u00ad', '\u3164']) {
      const r = await call('POST', '/api/broadcasts', { subject: 'x', bodyText: '', audienceKind: 'all', design: { blocks: [pic(p.id, alt)] } }); assert.deepEqual([r.status, r.body['error']], [400, 'design_invalid'], JSON.stringify(alt));
      assert.equal((await call('PATCH', `/api/pictures/${p.id}`, { altText: alt })).body['picture'].altText, '');
    }
  });

  it('a shared computer asks again every time, and gets nothing after signing out', async () => {
    const p = await add(), who = await signIn(t, shop);
    const get = (headers: Record<string, string>) => t.app.http.inject({ method: 'GET', url: `/api/pictures/${p.id}/image`, headers });
    const first = await get({ cookie: who.cookie }), tag = String(first.headers['etag']);
    assert.match(String(first.headers['cache-control']), /private/); assert.match(String(first.headers['cache-control']), /no-cache/); assert.doesNotMatch(String(first.headers['cache-control']), /max-age=[1-9]|immutable/);
    const again = await get({ cookie: who.cookie, 'if-none-match': tag }); assert.deepEqual([again.statusCode, again.rawPayload.length], [304, 0]);
    assert.equal((await get({ 'if-none-match': tag })).statusCode, 401);
    assert.equal((await get({ cookie: os.cookie, 'if-none-match': tag })).statusCode, 404, 'another account learns nothing from a tag');
  });

  it('pictures count when a file is attached: it gives up its place, the message still goes', async () => {
    const max = t.app.ports.outboundMail.senderCapabilities().maxAttachmentBytes, p = await add();
    const size = Math.min(max, t.config.limits.attachmentMaxBytes) - 10;
    const f = (await uploadTestFile(t, shop, { name: 'גדול.pdf', sizeBytes: size })).file.id;
    const block = { type: 'file', fileId: f, name: 'x', size: 'x', requestAddress: 'x@x.example' };
    const alone = await made('קובץ לבד', { design: { blocks: [WORDS, block] } }); await schedule(alone);
    const both = await made('קובץ ותמונה', { design: { blocks: [WORDS, pic(p.id), block] } }); await schedule(both);
    await t.app.worker.drain();
    assert.equal(got('קובץ לבד')[0]!.attachments!.length, 1);
    const m = got('קובץ ותמונה'); assert.equal(m.length, 1); assert.equal(m[0]!.attachments?.length ?? 0, 0); assert.equal(m[0]!.inlinePictures!.length, 1); assert.match(m[0]!.textBody, /אפשר לקבל אותו במייל/);
  });

  it('the assistant holds the picture it is placing, and can change nothing about it', async () => {
    const p = await add();
    const { runTool } = await import('../../src/domain/assistant/tools/registry.ts');
    let removed = false;
    await t.db.withAssistant(shop.id, null, async (tx) => {
      const r = await runTool({ tx, tenantId: shop.id, env: { clock, platformMailDomain: t.config.platformMailDomain, linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: [] } }, 'design_draft', JSON.stringify({
        id: null, based_on_version: null, subject: 'תמונה מהעוזר', design: { palette: 'teal', preheader: '', blocks: [{ type: 'hero', kicker: '', title: 'שלום', subtitle: '', look: 'accent', picture_id: p.id, picture_alt: '' }, { type: 'text', text: 'גוף', align: 'start', size: 'normal' }] } }));
      assert.equal(r.ok && (r.outcome.llm as R)['ok'], true, JSON.stringify(r));
      const other = call('DELETE', `/api/pictures/${p.id}`).then((x) => { removed = true; return x; });
      await new Promise((done) => setTimeout(done, 400)); assert.equal(removed, false, 'removing waits for the draft'); pending = other;
    });
    assert.equal((await pending!).body['kept'], true, 'and then sees that it is used');
    for (const set of ['updated_at = now()', "alt_text = 'x'", 'deleted_at = NULL'])
      assert.equal(await t.db.withAssistant(shop.id, null, (tx) => tx.query(`UPDATE pictures SET ${set}`)).then((x) => (x.rowCount ?? 0) > 0, () => false), false, set);
  });
  let pending: Promise<{ body: R }> | null = null;
});
