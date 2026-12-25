/**
 * Designed messages end to end: the owner's routes, the real send path, and what actually leaves for each reader.
 * Covers per-group blocks, files, names, A/B subjects, scheduling for later, templates, previews and duplicates.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { broadcastRecipients, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';

const HOUR = 3_600_000;
type Draft = { id: string; bodyText: string; design: { blocks: Record<string, unknown>[] } | null; subject: string; subjectB: string | null; contentDigest: string; status: string };
const text = (t: string, showTo: unknown = null) => ({ type: 'text', text: t, showTo });

describe('designed messages, end to end', () => {
  let t: TestApp, clock: ManualClock, shop: TestTenant, other: TestTenant, s: Session, os: Session;
  let vip: string;
  const post = <T,>(url: string, body?: unknown, who = s) => api<T>(t, who, 'POST', url, body);
  const draft = async (body: object): Promise<Draft> => { const r = await post<Draft>('/api/broadcasts', { subject: 'חדש אצלנו', bodyText: '', audienceKind: 'all', ...body }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const review = async (id: string) => (await api<Record<string, unknown> & { contentDigest: string }>(t, s, 'GET', `/api/broadcasts/${id}/review`)).body;
  const send = async (id: string, extra: object = {}) => post<{ ok: boolean; reason?: string; sendAt?: string }>(`/api/broadcasts/${id}/schedule`, { contentDigest: (await review(id)).contentDigest, immediate: true, ...extra });
  const got = (address: string, needle: string) => t.outbound.to(address).filter((m) => m.subject.includes(needle));

  before(async () => {
    assert.ok(clusterIsUp());
    clock = manualClock('2026-11-10T09:00:00.000Z');
    t = await createTestApp({ label: 'designed', clock });
    shop = await createTenant(t.db, 'shop'); other = await createTenant(t.db, 'other');
    await configureSender(t.db, shop.id); await configureSender(t.db, other.id);
    for (const n of ['a', 'b', 'c', 'd']) await subscribeAndConfirm(t, shop, `${n}@reader.example`);
    await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE subscribers SET display_name = 'משה <b>כהן</b>' WHERE email = 'a@reader.example'`));
    s = await signIn(t, shop); os = await signIn(t, other);
    vip = (await post<{ group: { id: string } }>('/api/groups', { name: 'לקוחות ותיקים' })).body.group.id;
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) SELECT tenant_id, $1, id, 'manual', activated_at FROM subscribers WHERE email = 'a@reader.example'`, [vip]));
  });
  after(async () => { await t?.drop(); });

  it('each reader gets both parts, their own name, their own blocks, and the locked footer', async () => {
    const d = await draft({ subject: 'אישי', design: { palette: 'teal', blocks: [{ type: 'hero', title: 'כותרת' }, text('שלום {שם|לקוח יקר}'), text('הטבה לוותיקים', { groupId: vip, mode: 'in' }), { type: 'button', label: 'להזמנה', action: 'reply', replySubject: 'הזמנה' }] } });
    assert.match(d.bodyText, /כותרת/, 'the text part is derived, not typed');
    assert.equal((await post<{ sendable: boolean }>(`/api/broadcasts/${d.id}/lint`)).body.sendable, true);
    assert.equal((await send(d.id)).body.ok, true);
    await t.app.worker.drain();
    const [a] = got('a@reader.example', 'אישי'), [b] = got('b@reader.example', 'אישי');
    assert.ok(a?.htmlBody && b?.htmlBody);
    for (const part of [a.textBody, a.htmlBody]) { assert.match(part, /הטבה לוותיקים/); assert.match(part, /כהן/); assert.match(part, /unsub-/); }
    for (const part of [b.textBody, b.htmlBody]) { assert.doesNotMatch(part, /הטבה לוותיקים/); assert.match(part, /לקוח יקר/); assert.match(part, /unsub-/); }
    assert.doesNotMatch(a.htmlBody, /<b>/, 'the name of a reader is text, never markup');
    const slot = (m: { textBody: string }) => /unsub-[a-z0-9]+/.exec(m.textBody)![0];
    assert.notEqual(slot(a), slot(b));
    assert.ok(a.htmlBody.includes(slot(a)), 'the same way out in both parts');
  });

  it('refuses a design that names another tenant\'s group or file, or carries markup', async () => {
    const theirs = (await post<{ group: { id: string } }>('/api/groups', { name: 'שלהם' }, os)).body.group.id;
    const code = async (design: unknown) => { const r = await post<{ error: string; code?: string }>('/api/broadcasts', { subject: 'x', bodyText: '', design }); return [r.status, JSON.stringify(r.body)] as const; };
    const [st, body] = await code({ blocks: [text('a', { groupId: theirs, mode: 'in' })] }); assert.equal(st, 400); assert.match(body, /design_group_not_found/);
    const [st2, body2] = await code({ blocks: [{ type: 'file', fileId: theirs }] }); assert.equal(st2, 400); assert.match(body2, /design_file_not_found/);
    const [st3, body3] = await code({ blocks: [{ type: 'html', html: '<img src=x>' }] }); assert.equal(st3, 400); assert.match(body3, /design_invalid/);
  });

  it('a designed draft refuses a blind text edit, and turns back to plain text on request', async () => {
    const d = await draft({ design: { blocks: [text('תוכן')] } });
    const blind = await api(t, s, 'PATCH', `/api/broadcasts/${d.id}`, { bodyText: 'אחר' });
    assert.equal(blind.status, 409); assert.match(JSON.stringify(blind.body), /draft_is_designed/);
    const plain = await api<Draft>(t, s, 'PATCH', `/api/broadcasts/${d.id}`, { design: null });
    assert.equal(plain.status, 200); assert.equal(plain.body.design, null); assert.match(plain.body.bodyText, /תוכן/);
  });

  it('changing one block changes the digest, so a stale review cannot send it', async () => {
    const d = await draft({ design: { palette: 'navy', blocks: [text('תוכן')] } });
    const old = (await review(d.id)).contentDigest;
    await api(t, s, 'PATCH', `/api/broadcasts/${d.id}`, { design: { palette: 'wine', blocks: [text('תוכן')] } });
    const r = await post(`/api/broadcasts/${d.id}/schedule`, { contentDigest: old, immediate: true });
    assert.equal(r.status, 409);
  });

  it('a message chosen for next week leaves next week, not a minute after the click', async () => {
    const d = await draft({ subject: 'מתוזמן', design: { blocks: [text('תוכן')] } });
    const at = new Date(clock.now().getTime() + 48 * HOUR);
    const r = await send(d.id, { immediate: false, at: at.toISOString() });
    assert.equal(r.body.ok, true, JSON.stringify(r.body));
    await clock.advance(24 * HOUR); await t.app.worker.drain();
    assert.equal(got('b@reader.example', 'מתוזמן').length, 0, 'one day later: still waiting');
    await clock.advance(24 * HOUR + 120_000); await t.app.worker.drain();
    assert.equal(got('b@reader.example', 'מתוזמן').length, 1);
    for (const bad of [new Date(clock.now().getTime() - HOUR), new Date(clock.now().getTime() + 400 * 24 * HOUR)]) {
      const e = await draft({ design: { blocks: [text('x')] } });
      assert.equal((await send(e.id, { at: bad.toISOString() })).status, 400);
    }
  });

  it('two subjects: an exact half each, both labelled, and the report tells them apart', async () => {
    const d = await draft({ subject: 'נושא-אלף', subjectB: 'נושא-בית', design: { blocks: [text('תוכן')] } });
    assert.match(d.subjectB!, /^\[פרסומת\] /);
    assert.equal((await send(d.id)).body.ok, true); await t.app.worker.drain();
    const all = t.outbound.sent.filter((m) => /נושא-/.test(m.subject));
    assert.equal(all.length, 4);
    assert.equal(all.filter((m) => m.subject.includes('נושא-אלף')).length, 2);
    const rep = (await api<{ variants: { variant: string; sent: number }[] }>(t, s, 'GET', `/api/broadcasts/${d.id}`)).body;
    assert.deepEqual(rep.variants.map((v) => [v.variant, v.sent]), [['a', 2], ['b', 2]]);
  });

  it('a file block carries the server\'s own facts, and its placeholder resolves for each reader', async () => {
    await seedStorageAccounts(t.db);
    const f = await uploadTestFile(t, shop, { name: 'מחירון.pdf', sizeBytes: 2048 });
    const d = await draft({ subject: 'קובץ', design: { blocks: [text('מצורף'), { type: 'file', fileId: f.file.id, name: 'מזויף.exe', requestAddress: 'thief@evil.example' }] } });
    const block = d.design!.blocks[1]!;
    assert.equal(block['name'], 'מחירון.pdf'); assert.doesNotMatch(String(block['requestAddress']), /evil/);
    assert.equal((await send(d.id)).body.ok, true); await t.app.worker.drain();
    const [m] = got('b@reader.example', 'קובץ'); assert.ok(m);
    for (const part of [m.textBody, m.htmlBody!]) { assert.doesNotMatch(part, /\{\{/); assert.match(part, /\+file-/); assert.match(part, /מחירון\.pdf/); }
  });

  it('templates keep the design; using one makes a designed draft; a condition is refused', async () => {
    const made = await post<{ template: { id: string; design: unknown } }>('/api/templates', { name: 'תבנית מעוצבת', subject: 'נושא', body: '', design: { palette: 'gold', blocks: [{ type: 'hero', title: 'שלום' }] } });
    assert.equal(made.status, 200, JSON.stringify(made.body)); assert.ok(made.body.template.design);
    const used = await post<Record<string, unknown>>(`/api/templates/${made.body.template.id}/use`);
    assert.equal(used.status, 200); assert.match(JSON.stringify(used.body), /"palette":"gold"/);
    const bad = await post('/api/templates', { name: 'עם תנאי', subject: 'נושא', body: '', design: { blocks: [text('a', { groupId: vip, mode: 'in' })] } });
    assert.equal(bad.status, 400);
  });

  it('a preview is the real document under a policy that lets nothing run, and only for its owner', async () => {
    const d = await draft({ design: { blocks: [text('שלום {שם|לכם}'), text('ותיקים', { groupId: vip, mode: 'in' })] } });
    const get = (url: string, who: Session) => t.app.http.inject({ method: 'GET', url, headers: { cookie: who.cookie } });
    const r = await get(`/api/broadcasts/${d.id}/preview?name=&group=none`, s);
    assert.equal(r.statusCode, 200);
    assert.match(String(r.headers['content-type']), /text\/html/);
    const csp = String(r.headers['content-security-policy']);
    assert.match(csp, /default-src 'none'/); assert.match(csp, /sandbox/); assert.doesNotMatch(csp, /script-src/);
    assert.match(r.body, /שלום לכם/); assert.doesNotMatch(r.body, /ותיקים/);
    assert.match((await get(`/api/broadcasts/${d.id}/preview?group=${vip}`, s)).body, /ותיקים/);
    assert.equal((await get(`/api/broadcasts/${d.id}/preview`, os)).statusCode, 404);
    assert.equal((await get('/api/design-gallery/preview?key=sale-week', s)).statusCode, 200);
  });

  it('sample words left in stop the send, acknowledged or not; a template with them is saved', async () => {
    const blocks = [{ type: 'prices', title: 'מחירון', rows: [{ name: 'שם הפריט', note: '', price: '00 ₪' }, { name: 'חלה', note: '', price: '00 ₪' }] }, text('לשאלות: מספר הטלפון שלכם')];
    const d = await draft({ subject: 'לא מוכן', design: { blocks } });
    const lint = (await post<{ sendable: boolean; blocking: { rule: string; detail: { samples: string[]; places: number } }[] }>(`/api/broadcasts/${d.id}/lint`)).body;
    assert.equal(lint.sendable, false);
    assert.deepEqual(lint.blocking.map((x) => [x.rule, x.detail.places, x.detail.samples]), [['L-15', 4, ['שם הפריט', '00 ₪', 'לשאלות: מספר הטלפון שלכם']]]);
    await post(`/api/broadcasts/${d.id}/acknowledge-warnings`, { contentDigest: (await review(d.id)).contentDigest });
    const refused = await send(d.id);
    assert.equal(refused.body.ok, false); assert.equal(refused.body.reason, 'lint_blocking');
    await t.app.worker.drain();
    assert.equal(got('a@reader.example', 'לא מוכן').length, 0);
    const saved = await post<{ template: { id: string }; warnings: { rule: string }[] }>('/api/templates', { name: 'מחירון', subject: 'מחירון', design: { blocks } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body)); assert.deepEqual(saved.body.warnings.map((w) => w.rule), ['L-15']);
    const full = await api(t, s, 'PATCH', `/api/broadcasts/${d.id}`, { design: { blocks: [{ type: 'prices', title: 'מחירון', rows: [{ name: 'חלה', note: '', price: '100 ₪' }] }, text('לשאלות: 03 616 00 00')] } });
    assert.equal(full.status, 200); assert.equal((await send(d.id)).body.ok, true);
  });

  it('a template on screen is drawn before it is saved: by the same renderer, for whoever handed it over, and nothing is stored', async () => {
    const count = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ n: number }>(`SELECT (SELECT count(*) FROM templates)::int + (SELECT count(*) FROM broadcasts)::int AS n`))).rows[0]!.n;
    const before = await count();
    const made = await post<{ id: string; bodyText: string }>('/api/design/preview', { subject: 'נושא', design: { palette: 'teal', blocks: [{ type: 'hero', title: 'עוד לא נשמר' }, text('שלום {שם|לקוח יקר}')] } });
    assert.equal(made.status, 200, JSON.stringify(made.body)); assert.match(made.body.bodyText, /עוד לא נשמר/); assert.equal(await count(), before);
    const get = (who: Session, q = '') => t.app.http.inject({ method: 'GET', url: `/api/design/preview?id=${made.body.id}${q}`, headers: { cookie: who.cookie } });
    const r = await get(s);
    assert.equal(r.statusCode, 200); assert.match(r.body, /עוד לא נשמר/); assert.match(r.body, /ישראל/); assert.match(String(r.headers['content-security-policy']), /default-src 'none'.*sandbox/);
    assert.match((await get(s, '&name=')).body, /לקוח יקר/);
    assert.equal((await get(os)).statusCode, 404, 'another business');
    for (const bad of [{ blocks: [{ type: 'html', html: '<b>' }] }, { blocks: [text('א', { groupId: vip, mode: 'in' })] }, null]) assert.equal((await post('/api/design/preview', { subject: 'א', design: bad })).status, 400);
  });

  it('every preview says its unsubscribe address is an example; a real message has a real one', async () => {
    const d = await draft({ design: { blocks: [text('תוכן')] } });
    const made = await post<{ id: string }>('/api/design/preview', { subject: 'א', design: { blocks: [text('תוכן')] } });
    const seen = await Promise.all([`/api/broadcasts/${d.id}/preview`, `/api/design/preview?id=${made.body.id}`, '/api/design-gallery/preview?key=price-list'].map(async (url) => (await t.app.http.inject({ method: 'GET', url, headers: { cookie: s.cookie } })).body));
    seen.push((await api<{ footerPreview: string }>(t, s, 'GET', '/api/templates')).body.footerPreview);
    for (const page of seen) { assert.match(page, /\+unsub-example@/); assert.match(page, /כתובת לדוגמה/); assert.doesNotMatch(page, /unsub-a{5}/); }
  });

  it('duplicate copies the whole message into a new draft; a sent one can go to whoever missed it', async () => {
    const d = await draft({ subject: 'לכולם', design: { palette: 'plum', blocks: [text('תוכן')] } });
    assert.equal((await post(`/api/broadcasts/${d.id}/resend-missed`)).status, 409, 'a draft has missed nobody yet');
    await send(d.id); await t.app.worker.drain();
    const dup = (await post<{ broadcast: Draft & { design: { palette: string } } }>(`/api/broadcasts/${d.id}/duplicate`)).body.broadcast;
    assert.equal(dup.status, 'draft'); assert.equal(dup.design.palette, 'plum'); assert.notEqual(dup.id, d.id);
    await subscribeAndConfirm(t, shop, 'late@reader.example');
    const missed = await post<{ broadcast: Draft; groupId: string }>(`/api/broadcasts/${d.id}/resend-missed`);
    assert.equal(missed.status, 200, JSON.stringify(missed.body));
    assert.equal((await send(missed.body.broadcast.id)).body.ok, true); await t.app.worker.drain();
    assert.deepEqual((await broadcastRecipients(t.db, shop.id, missed.body.broadcast.id)).map((r) => r.email), ['late@reader.example']);
    const again = await post<{ groupId: string }>(`/api/broadcasts/${d.id}/resend-missed`);
    assert.equal(again.body.groupId, missed.body.groupId, 'the same question reuses the same group');
  });
});
