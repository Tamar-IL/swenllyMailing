/**
 * Pictures end to end: the library and its owner, the approved message that never changes afterwards, and what actually
 * leaves for each reader. The bytes on the wire are compared with the bytes the owner approved.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { addPicture, GPS_WORDS, JPEG, JPEG_WITH_PLACE, png, type Picture } from '../helpers/pictures.ts';
import { runTool } from '../../src/domain/assistant/tools/registry.ts';
import type { ModelDesign } from '../../src/domain/assistant/tools/designBlocks.ts';

const WORDS = { type: 'text', text: 'ביום חמישי בשעה שמונה בערב, באולם המרכזי. הכרטיסים נמכרים בקופה ובטלפון, והכניסה למבוגרים בלבד.' };
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

describe('pictures, end to end', () => {
  let t: TestApp, shop: TestTenant, other: TestTenant, s: Session, os: Session, vip: string;
  const clock = manualClock('2026-11-10T09:00:00.000Z');
  const call = <X,>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown, who = s) => api<X>(t, who, method, url, body);
  const add = async (bytes: Buffer, o = {}): Promise<Picture> => { const r = await addPicture(t, s, bytes, o); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.picture; };
  /** What the editor sends: an id and words. The rest is the server's, so lies in it must not matter. */
  const pic = (p: { id: string }, alt = 'תיאור') => ({ pictureId: p.id, sha256: '0'.repeat(64), width: 16, height: 16, bytes: 1, kind: 'png', alt });
  type Draft = { id: string; design: { logo?: { sha256: string }; blocks: { type: string; picture?: { sha256: string; bytes: number; alt: string } }[] }; contentDigest: string; contentVersion: number; error?: string };
  const draft = (subject: string, blocks: unknown[], extra = {}) => call<Draft>('POST', '/api/broadcasts', { subject, bodyText: '', audienceKind: 'all', design: { blocks, ...extra } });
  const send = async (id: string) => {
    const lint = (await call<{ sendable: boolean; findings: { rule: string; severity: string }[] }>('POST', `/api/broadcasts/${id}/lint`)).body;
    const digest = async () => (await call<{ contentDigest: string }>('GET', `/api/broadcasts/${id}/review`)).body.contentDigest;
    if (lint.findings.some((f) => f.severity === 'warn')) await call('POST', `/api/broadcasts/${id}/acknowledge-warnings`, { contentDigest: await digest() });
    return (await call<{ ok: boolean; reason?: string }>('POST', `/api/broadcasts/${id}/schedule`, { contentDigest: await digest(), immediate: true })).body;
  };
  const got = (address: string, needle: string) => t.outbound.to(address).filter((m) => m.subject.includes(needle));
  const stored = async (id: string): Promise<string | null> => (await t.db.withTenant(shop.id, (tx) => tx.query<{ blob_key: string }>(`SELECT blob_key FROM pictures WHERE id = $1`, [id]))).rows[0]?.blob_key ?? null;

  before(async () => {
    assert.ok(clusterIsUp());
    t = await createTestApp({ label: 'pictures', clock, assistant: true });
    shop = await createTenant(t.db, 'shop'); other = await createTenant(t.db, 'other');
    await configureSender(t.db, shop.id);
    for (const n of ['a', 'b']) await subscribeAndConfirm(t, shop, `${n}@reader.example`);
    s = await signIn(t, shop); os = await signIn(t, other);
    vip = (await call<{ group: { id: string } }>('POST', '/api/groups', { name: 'ותיקים' })).body.group.id;
    await t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) SELECT tenant_id, $1, id, 'manual', activated_at FROM subscribers WHERE email = 'a@reader.example'`, [vip]));
  });
  after(async () => { await t?.drop(); });

  it('keeps what a picture needs and nothing else, and serves it only to its owner', async () => {
    const p = await add(JPEG_WITH_PLACE, { name: 'IMG_1234.jpg' });
    assert.deepEqual([p.name, p.altText, p.width, p.height, p.usedIn], ['IMG_1234', 'שלט החנות', 40, 30, 0]);
    const image = (who: Session | null) => t.app.http.inject({ method: 'GET', url: `/api/pictures/${p.id}/image`, headers: who ? { cookie: who.cookie } : {} });
    const mine = await image(s);
    assert.equal(mine.statusCode, 200); assert.equal(sha(mine.rawPayload), p.sha256);
    assert.ok(!mine.rawPayload.includes(GPS_WORDS), 'the place it was taken never reaches the store');
    assert.equal(mine.headers['content-type'], 'image/jpeg', 'the upload said image/svg+xml');
    assert.equal(mine.headers['x-content-type-options'], 'nosniff'); assert.match(String(mine.headers['content-security-policy']), /sandbox/); assert.match(String(mine.headers['cache-control']), /private/);
    assert.equal((await image(os)).statusCode, 404); assert.equal((await image(null)).statusCode, 401);
    for (const [m, body] of [['GET', undefined], ['PATCH', { name: 'x' }], ['DELETE', undefined]] as const) assert.equal((await call(m, `/api/pictures/${p.id}`, body, os)).status, 404, m);
    assert.equal((await call<{ total: number }>('GET', '/api/pictures', undefined, os)).body.total, 0);
  });

  it('says why a picture is refused', async () => {
    const code = async (b: Buffer) => { const r = await addPicture(t, s, b); return [r.status, r.body.error]; };
    assert.deepEqual(await code(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), [400, 'picture_type']);
    assert.deepEqual(await code(png(400, 300, { noise: true })), [413, 'picture_too_large']);
    assert.deepEqual(await code(png(2500, 20)), [400, 'picture_dimensions']);
    assert.equal((await code(Buffer.alloc(1_200_000, 1)))[0], 413);
  });

  it('search, rename and default words; words with a wildcard are only words', async () => {
    const p = await add(png(50, 40), { name: 'לוגו 100%', altText: '' });
    const find = async (q: string) => (await call<{ pictures: Picture[]; hasMore: boolean }>('GET', `/api/pictures?q=${encodeURIComponent(q)}`)).body.pictures.map((x) => x.id);
    assert.deepEqual(await find('100%'), [p.id]); assert.deepEqual(await find('%'), [p.id]); assert.deepEqual(await find('אין כזה'), []);
    const r = await call<{ picture: Picture }>('PATCH', `/api/pictures/${p.id}`, { name: ' סמל  החנות ', altText: 'סמל\nהחנות' });
    assert.deepEqual([r.body.picture.name, r.body.picture.altText], ['סמל החנות', 'סמל החנות']);
    assert.equal((await call<{ error: string }>('PATCH', `/api/pictures/${p.id}`, { name: ' ' })).body.error, 'picture_name');
  });

  it('the message carries exactly the approved bytes, each picture once, and only what this reader sees', async () => {
    const hero = await add(png(300, 200, { seed: 5 })), extra = await add(png(200, 200, { seed: 6 })), logo = await add(png(120, 40, { seed: 7 }), { name: 'לוגו' });
    const d = (await draft('הופעה', [{ type: 'hero', title: 'ערב מיוחד', look: 'dark', picture: pic(hero, 'במה חשוכה') }, WORDS, { type: 'picture', picture: pic(hero, 'שוב הבמה') },
      { type: 'picture', picture: pic(extra, 'תמונה לוותיקים'), showTo: { groupId: vip, mode: 'in' } }], { logo: { ...pic(logo), alt: undefined } })).body;
    assert.equal(d.design.blocks[0]!.picture!.sha256, hero.sha256, 'the browser\'s facts are not believed');
    assert.equal(d.design.blocks[0]!.picture!.bytes, hero.sizeBytes);
    assert.equal((await send(d.id)).ok, true); await t.app.worker.drain();
    const [a] = got('a@reader.example', 'הופעה'), [b] = got('b@reader.example', 'הופעה');
    assert.deepEqual(a!.inlinePictures!.map((p) => sha(p.content)).sort(), [hero.sha256, extra.sha256, logo.sha256].sort());
    assert.deepEqual(b!.inlinePictures!.map((p) => sha(p.content)).sort(), [hero.sha256, logo.sha256].sort());
    assert.doesNotMatch(b!.htmlBody! + b!.textBody, /תמונה לוותיקים/);
    assert.match(b!.textBody, /\[תמונה: במה חשוכה\]/); assert.match(b!.htmlBody!, /alt="במה חשוכה"/); assert.match(b!.textBody, /unsub-/);
    assert.doesNotMatch(b!.htmlBody!, /src="(?!cid:)/, 'nothing loads from an address');
    const one = (await call<{ picture: Picture; uses: { kind: string; title: string }[] }>('GET', `/api/pictures/${hero.id}`)).body;
    assert.equal(one.uses.length, 1); assert.equal(one.uses[0]!.kind, 'broadcast');
  });

  it('what was approved does not change: a picture taken out of the library still goes out', async () => {
    const p = await add(png(90, 90, { seed: 9 })), bytes = p.sha256;
    const d = (await draft('קבוע', [WORDS, { type: 'picture', picture: pic(p, 'כיכר') }])).body;
    assert.equal((await send(d.id)).ok, true);
    const gone = await call<{ kept: boolean }>('DELETE', `/api/pictures/${p.id}`); assert.equal(gone.body.kept, true);
    assert.equal((await call('GET', `/api/pictures/${p.id}`)).status, 404, 'out of the library');
    await t.app.worker.drain();
    assert.equal(sha(got('a@reader.example', 'קבוע')[0]!.inlinePictures![0]!.content), bytes);
    const free = await add(png(91, 91, { seed: 10 })), key = (await stored(free.id))!;
    assert.equal((await call<{ kept: boolean }>('DELETE', `/api/pictures/${free.id}`)).body.kept, false);
    assert.equal(await stored(free.id), null); await assert.rejects(t.app.ports.blobStore.get({ key }));
    assert.equal((await draft('x', [{ type: 'picture', picture: pic(free) }])).body.error, 'design_picture_not_found');
  });

  it('bytes that are not the approved ones reach nobody', async () => {
    const p = await add(png(80, 80, { seed: 11 })), q = await add(png(80, 80, { seed: 12 }));
    const d = (await draft('הוחלף', [WORDS, { type: 'picture', picture: pic(p, 'כיכר') }])).body;
    assert.equal((await send(d.id)).ok, true);
    const [a, b] = [(await stored(p.id))!, (await stored(q.id))!];
    const get = t.app.ports.blobStore.get.bind(t.app.ports.blobStore);
    t.app.ports.blobStore.get = (r) => get(r.key === a ? { key: b } : r);
    try { await t.app.worker.drain().catch(() => {}); } finally { t.app.ports.blobStore.get = get; }
    assert.equal(got('a@reader.example', 'הוחלף').length, 0);
  });

  it('refuses another account\'s picture, too many, and too much', async () => {
    const theirs = (await addPicture(t, os, JPEG)).body.picture;
    assert.equal((await draft('x', [{ type: 'picture', picture: pic(theirs) }])).body.error, 'design_picture_not_found');
    assert.equal((await draft('x', [WORDS], { logo: { ...pic(theirs), alt: undefined } })).body.error, 'design_picture_not_found');
    const big = await Promise.all([21, 22, 23].map((seed) => add(png(320, 240, { seed, noise: true }))));
    assert.ok(big.every((p) => p.sizeBytes > 200_000));
    assert.equal((await draft('כבד', big.slice(0, 2).map((p) => ({ type: 'picture', picture: pic(p) })))).status, 200);
    assert.equal((await draft('כבד', big.map((p) => ({ type: 'picture', picture: pic(p) })))).body.error, 'design_pictures_too_heavy');
  });

  it('the preview shows the picture, and the same message as a filter leaves it', async () => {
    const p = await add(JPEG);
    const d = (await draft('תצוגה', [{ type: 'hero', title: 'שלום', picture: pic(p, 'שלט מואר') }, WORDS])).body;
    const shown = await call<string>('GET', `/api/broadcasts/${d.id}/preview`), off = await call<string>('GET', `/api/broadcasts/${d.id}/preview?pictures=off`);
    assert.match(shown.body, /<img src="data:image\/jpeg;base64,/); assert.doesNotMatch(off.body, /<img/); assert.match(off.body, /שלט מואר/);
  });

  it('the brand dresses what starts from now on, and is only the owner\'s to change', async () => {
    const logo = await add(png(200, 60, { seed: 30 }), { name: 'לוגו חדש' });
    const look = { palette: 'wine', accent: '#7a1f3d', font: 'classic', masthead: true, logoPictureId: logo.id };
    assert.equal((await call<{ saved: boolean }>('GET', '/api/brand')).body.saved, false);
    assert.equal((await call<{ error: string }>('PATCH', '/api/brand', { ...look, accent: 'red' })).body.error, 'brand_invalid');
    assert.equal((await call<{ error: string }>('PATCH', '/api/brand', look, os)).body.error, 'picture_not_found');
    assert.equal((await call('PATCH', '/api/brand', look)).status, 200);
    const made = (await call<{ design: { palette: string; logo: { sha256: string } } }>('POST', '/api/design/from-text', { subject: 'שלום', bodyText: 'גוף ההודעה' })).body.design;
    assert.equal(made.palette, 'wine'); assert.equal(made.logo.sha256, logo.sha256);
    const list = (await call<{ branded: boolean; items: { key: string; design?: unknown }[] }>('GET', '/api/design-gallery')).body;
    assert.equal(list.branded, true); assert.ok(list.items.length >= 60); assert.ok(list.items.every((i) => i.design === undefined), 'the list is names; a design is asked for alone');
    const item = (await call<{ item: { spots: string[]; branded: { palette: string } } }>('GET', '/api/design-gallery/item?key=show')).body.item;
    assert.equal(item.branded.palette, 'wine'); assert.equal(item.spots.length, 2);
    assert.equal((await call('GET', '/api/design-gallery/item?key=nothing')).status, 404);
    assert.match((await call<string>('GET', '/api/design-gallery/preview?key=show&brand=1')).body, /data-part="logo"/);
    assert.equal((await call<{ kept: boolean }>('DELETE', `/api/pictures/${logo.id}`)).body.kept, false);
    assert.equal((await call<{ brand: { logo: unknown } }>('GET', '/api/brand')).body.brand.logo, null);
  });

  it('a file can be renamed and taken off the list; what was sent keeps working, and it can come back', async () => {
    await seedStorageAccounts(t.db);
    const f = (await uploadTestFile(t, shop, { name: 'מחירון 2026.pdf', sizeBytes: 900 })).file.id;
    const list = async (q = '') => (await call<{ files: { id: string; name: string }[]; total: number }>('GET', `/api/files${q}`)).body;
    const paths = async () => (await call<{ file: { paths: unknown; name: string } }>('GET', `/api/files/${f}`)).body.file;
    const before = await paths();
    assert.equal((await call<{ file: { name: string } }>('PATCH', `/api/files/${f}`, { name: 'מחירון חורף' })).body.file.name, 'מחירון חורף.pdf', 'the ending stays');
    assert.equal((await list(`?q=${encodeURIComponent('חורף')}`)).total, 1);
    assert.equal((await call<{ file: { hidden: boolean } }>('PATCH', `/api/files/${f}`, { hidden: true })).body.file.hidden, true);
    assert.equal((await list()).files.some((x) => x.id === f), false); assert.equal((await list('?hidden=1')).total, 1);
    assert.deepEqual((await paths()).paths, before.paths, 'the same link and the same address');
    assert.equal((await call('PATCH', `/api/files/${f}`, { hidden: true }, os)).status, 404);
    await call('PATCH', `/api/files/${f}`, { hidden: false }); assert.equal((await list()).files.some((x) => x.id === f), true);
  });

  describe('the assistant', () => {
    type Llm = Record<string, unknown> & { ok: boolean; error?: string; draft_id?: string; content_version?: number; design?: ModelDesign | null; pictures?: { picture_id: string; alt: string }[] };
    const tool = async (name: string, args: unknown): Promise<Llm> => {
      const r = await t.db.withAssistant(shop.id, null, (tx) => runTool({ tx, tenantId: shop.id, env: { clock, platformMailDomain: t.config.platformMailDomain, linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: [] } }, name, JSON.stringify(args)));
      return (r.ok ? r.outcome.llm : { ok: false, error: r.code }) as Llm;
    };
    const text = (x: string) => ({ type: 'text', text: x, align: 'start', size: 'normal' });

    it('sees the words of a picture with contacts hidden, never its name, address or bytes', async () => {
      const p = await add(png(60, 60, { seed: 40 }), { name: 'שם-פנימי', altText: 'שלט עם הטלפון 050-7654321' }); await add(png(60, 60, { seed: 41 }), { name: 'בלי מילים', altText: '' });
      const raw = JSON.stringify(await tool('list_pictures', {}));
      assert.match(raw, new RegExp(p.id)); assert.match(raw, /⟦טלפון 1⟧/); assert.doesNotMatch(raw, /7654321|שם-פנימי|בלי מילים|blob|sha256|[0-9a-f]{64}/);
      const denied = await t.db.withAssistant(shop.id, null, (tx) => tx.query(`SELECT blob_key FROM pictures`)).then(() => 'read', () => 'denied'); assert.equal(denied, 'denied');
      const r = await tool('design_draft', { id: null, based_on_version: null, subject: 'עם תמונה', design: { palette: 'teal', preheader: '', blocks: [{ type: 'hero', kicker: '', title: 'שלום', subtitle: '', look: 'accent', picture_id: p.id, picture_alt: 'מילים שהמודל המציא' }, text('גוף')] } });
      assert.equal(r.ok, true, JSON.stringify(r));
      const made = (await call<Draft>('GET', `/api/broadcasts/${r.draft_id}/review`)).body.design;
      assert.equal(made.blocks[0]!.picture!.alt, 'שלט עם הטלפון 050-7654321', 'the owner\'s words, not the model\'s'); assert.equal(made.blocks[0]!.picture!.sha256, p.sha256);
    });
    it('an edit keeps every picture and the logo; one it invents or drops is refused', async () => {
      const p = await add(png(60, 60, { seed: 42 })), logo = await add(png(60, 60, { seed: 43 }));
      const d = (await draft('של הבעלים', [{ type: 'hero', title: 'א', look: 'dark', picture: pic(p, 'חזית החנות') }, WORDS], { logo: { ...pic(logo), alt: undefined } })).body;
      const seen = await tool('get_draft', { id: d.id });
      assert.equal(seen.design!.blocks[0]!['picture_alt'], 'חזית החנות'); assert.doesNotMatch(JSON.stringify(seen), /[0-9a-f]{64}/);
      const write = (blocks: unknown[]) => tool('design_draft', { id: d.id, based_on_version: seen.content_version, subject: 'קצר', design: { ...seen.design!, blocks } });
      const [hero, words] = seen.design!.blocks;
      assert.equal((await write([{ ...hero!, picture_id: '', picture_alt: '' }, words])).error, 'placeholder_changed');
      assert.equal((await write([{ ...hero! }, { ...words! }, { type: 'picture', picture_id: '99999999-9999-4999-8999-999999999999', picture_alt: '', size: 'full', caption: '', url: '' }])).error, 'placeholder_changed');
      const ok = await write([words, { ...hero!, title: 'ב' }]); assert.equal(ok.ok, true, JSON.stringify(ok));
      const now = (await call<Draft>('GET', `/api/broadcasts/${d.id}/review`)).body.design;
      assert.equal(now.logo!.sha256, logo.sha256); assert.equal(now.blocks[1]!.picture!.sha256, p.sha256); assert.equal((now.blocks[1] as { look?: string }).look, 'dark');
    });
  });
});
