/** Nothing typed is lost: unfinished blocks are kept with the draft and hold the send; a stale save is refused. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import type { Unfinished } from '../../src/domain/design/unfinished.ts';

type Draft = { id: string; bodyText: string; design: { blocks: { id: string; text?: string }[] } | null; unfinished: Unfinished | null; contentVersion: number; contentDigest: string; subject: string };
type Lint = { sendable: boolean; blocking: { rule: string; message: string }[] };
type Err = { error: string; contentVersion?: number; problem?: string };
const text = (id: string, t: string) => ({ id, type: 'text', text: t, showTo: null });
const half = (at: number, words = 'רק הטור הראשון') => ({ at, block: { id: `c${at}`, type: 'columns', showTo: null, columns: [{ title: '', text: words }, { title: '', text: '' }] } });
const frame = { version: 1, palette: 'teal', accent: null, font: 'modern', masthead: true, preheader: '' };

describe('unfinished parts and stale saves', () => {
  let t: TestApp; let shop: TestTenant; let other: TestTenant; let s: Session; let so: Session;
  before(async () => {
    assert.ok(clusterIsUp());
    t = await createTestApp({ label: 'writing', clock: manualClock('2026-11-10T09:00:00.000Z') });
    shop = await createTenant(t.db, 'shop'); other = await createTenant(t.db, 'other');
    await configureSender(t.db, shop.id); await configureSender(t.db, other.id);
    s = await signIn(t, shop); so = await signIn(t, other);
    await subscribeAndConfirm(t, shop, 'reader@reader.example');
  });
  after(async () => { await t?.drop(); });
  const post = <T,>(url: string, body?: unknown) => api<T>(t, s, 'POST', url, body);
  const patch = <T = Draft & Err>(id: string, body: object, as = s) => api<T>(t, as, 'PATCH', `/api/broadcasts/${id}`, body);
  const review = async (id: string) => (await api<Draft>(t, s, 'GET', `/api/broadcasts/${id}/review`)).body;
  const make = async (body: object): Promise<Draft> => { const r = await post<Draft>('/api/broadcasts', { subject: 'חדש', bodyText: '', audienceKind: 'all', ...body }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

  it('a begun block is stored in its place, holds the send in the server itself, and is never in what is sent', async () => {
    const d = await make({ design: { blocks: [text('t1', 'שלום')] }, unfinished: { blocks: [half(0)] } });
    const r = await review(d.id);
    assert.deepEqual(r.unfinished, { blocks: [half(0)] });
    assert.ok(!r.bodyText.includes('הטור הראשון'));
    const lint = (await post<Lint>(`/api/broadcasts/${d.id}/lint`)).body;
    assert.equal(lint.sendable, false); assert.deepEqual(lint.blocking.map((x) => x.rule), ['L-18']);
    const go = await post<{ ok: boolean; reason?: string }>(`/api/broadcasts/${d.id}/schedule`, { contentDigest: r.contentDigest, immediate: true });
    assert.deepEqual([go.body.ok, go.body.reason], [false, 'lint_blocking']);
    const page = (await api<{ rows: { id: string; designed: boolean; steps: { content: { missing: string } } }[] }>(t, s, 'GET', '/api/campaigns?tab=drafts')).body;
    assert.equal(page.rows.find((x) => x.id === d.id)!.steps.content.missing, 'unfinished');

    assert.equal((await patch(d.id, { design: { blocks: [text('t1', 'שלום'), half(0).block, ].map((b) => ('columns' in b ? { ...b, columns: [{ title: '', text: 'א' }, { title: '', text: 'ב' }] } : b)) }, unfinished: null })).status, 200);
    assert.equal((await review(d.id)).unfinished, null);
    assert.equal((await post<Lint>(`/api/broadcasts/${d.id}/lint`)).body.sendable, true);
  });

  it('a message with nothing complete yet is a draft too: only a begun block, or only a look and a subject', async () => {
    const a = await make({ unfinished: { frame, blocks: [half(0)] } });
    const r = await review(a.id);
    assert.equal(r.design, null); assert.equal(r.unfinished!.frame!['palette'], 'teal');
    const b = await make({ subject: 'רק נושא', unfinished: { frame, blocks: [] } });
    assert.deepEqual((await review(b.id)).unfinished, { frame, blocks: [] });
    assert.match((await post<Lint>(`/api/broadcasts/${b.id}/lint`)).body.blocking.find((x) => x.rule === 'L-18')!.message, /ריקה/);
    assert.equal((await post('/api/broadcasts', { subject: 'x', bodyText: '' })).status, 400, 'a request with no words and no message at all is still a mistake');
  });

  it('a save that does not mention them keeps them; a copy has them; plain text has none', async () => {
    const d = await make({ design: { blocks: [text('t1', 'שלום')] }, unfinished: { blocks: [half(1)] } });
    await patch(d.id, { design: { blocks: [text('t1', 'שלום לכולם')] } });
    assert.equal((await review(d.id)).unfinished!.blocks.length, 1);
    const copy = (await post<{ broadcast: { id: string } }>(`/api/broadcasts/${d.id}/duplicate`)).body;
    assert.equal((await review(copy.broadcast.id)).unfinished!.blocks.length, 1);
    await patch(d.id, { design: null });
    assert.equal((await review(d.id)).unfinished, null);
  });

  it('a change of an unfinished block is a change: the reviewed version is no longer the one', async () => {
    const d = await make({ design: { blocks: [text('t1', 'שלום')] }, unfinished: { blocks: [half(1)] } });
    const v1 = await review(d.id);
    await patch(d.id, { unfinished: { blocks: [half(1, 'אחר')] } });
    const v2 = await review(d.id);
    assert.equal(v2.contentVersion, v1.contentVersion + 1); assert.notEqual(v2.contentDigest, v1.contentDigest);
  });

  it('what is not a block is refused, and hidden characters are dropped', async () => {
    const problem = async (unfinished: unknown) => { const r = await post<Err>('/api/broadcasts', { subject: 'x', bodyText: '', unfinished }); return [r.status, r.body.error]; };
    const bad = (block: object) => ({ blocks: [{ at: 0, block }] });
    for (const u of [
      'x', { blocks: 'x' }, { blocks: [{ at: -1, block: half(0).block }] }, bad({ id: 'a', type: 'script' }), bad({ id: '<b>', type: 'text' }),
      JSON.parse('{"blocks":[{"at":0,"block":{"id":"a","type":"text","__proto__":{"x":1}}}]}'), bad({ id: 'a', type: 'picture', picture: { pictureId: "x' OR 1=1" } }),
      bad({ id: 'a', type: 'text', text: 'x'.repeat(130_000) }), bad({ id: 'a', type: 'text', a: [[[[['x']]]]] }), { blocks: Array.from({ length: 61 }, () => half(0)) },
    ]) assert.deepEqual(await problem(u), [400, 'unfinished_invalid'], JSON.stringify(u).slice(0, 80));
    const d = await make({ unfinished: { frame, blocks: [{ at: 0, block: { id: 'a', type: 'quote', text: 'א\u202Eב\u0000', author: '' } }] } });
    assert.equal((await review(d.id)).unfinished!.blocks[0]!.block['text'], 'אב');
  });

  it('a save made on an older version is refused and changes nothing; repeating a save that did arrive is not', async () => {
    const d = await make({ bodyText: 'שלום לכולם' });
    const v = d.contentVersion;
    assert.equal(typeof v, 'number');
    const first = await patch(d.id, { bodyText: 'גרסה של לשונית א', baseVersion: v });
    assert.deepEqual([first.status, first.body.contentVersion], [200, v + 1]);
    const again = await patch(d.id, { bodyText: 'גרסה של לשונית א', baseVersion: v });
    assert.deepEqual([again.status, again.body.contentVersion], [200, v + 1], 'the answer was lost on the way, the save was not');
    const stale = await patch(d.id, { bodyText: 'גרסה של לשונית ב', baseVersion: v });
    assert.deepEqual([stale.status, stale.body.error, stale.body.contentVersion], [409, 'draft_changed', v + 1]);
    assert.equal((await review(d.id)).bodyText, 'גרסה של לשונית א');
    assert.equal((await patch(d.id, { bodyText: 'גרסה חדשה', baseVersion: v + 1 })).status, 200);
  });

  it('a create whose answer was lost is sent again and finds its draft; nothing of the second request is written', async () => {
    const clientKey = '11111111-2222-4333-8444-555555555555';
    type Made = Draft & { repeated?: boolean };
    const first = await make({ bodyText: 'ראשון', clientKey }) as Made;
    const again = await make({ bodyText: 'שני', clientKey }) as Made;
    assert.deepEqual([again.id, again.bodyText, again.contentVersion, again.repeated, first.repeated], [first.id, 'ראשון', first.contentVersion, true, undefined]);
    const both = await Promise.all([1, 2, 3].map((n) => make({ bodyText: `יחד ${n}`, clientKey: '11111111-2222-4333-8444-666666666666' })));
    assert.equal(new Set(both.map((x) => x.id)).size, 1, 'even when they arrive together');
    const theirs = await api<Made>(t, so, 'POST', '/api/broadcasts', { subject: 'x', bodyText: 'של אחר', clientKey });
    assert.equal(theirs.status, 200); assert.notEqual(theirs.body.id, first.id); assert.equal(theirs.body.repeated, undefined);
    assert.notEqual((await make({ bodyText: 'א' })).id, (await make({ bodyText: 'א' })).id, 'without a name, two are two');
    assert.equal((await post('/api/broadcasts', { subject: 'x', bodyText: 'א', clientKey: "x' OR 1=1" })).status, 400);
  });

  it('words end the emptiness of an empty message, whoever writes them', async () => {
    const sendable = async (id: string) => (await post<Lint>(`/api/broadcasts/${id}/lint`)).body.blocking.map((x) => x.rule);
    const a = await make({ unfinished: { frame, blocks: [] } });
    assert.deepEqual((await sendable(a.id)).filter((r) => r === 'L-18'), ['L-18']);
    const r1 = await patch(a.id, { bodyText: 'יש מילים' });
    assert.equal(r1.body.unfinished, null); assert.deepEqual(await sendable(a.id), []);
    assert.equal((await patch(a.id, { bodyText: 'יש מילים', unfinished: { frame, blocks: [] }, baseVersion: r1.body.contentVersion })).body.contentVersion, r1.body.contentVersion, 'and saying it again changes nothing');
    // By a path that does not know the column at all.
    const b = await make({ unfinished: { frame, blocks: [] } });
    await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE broadcasts SET body_text = 'מילים' WHERE id = $1`, [b.id]));
    assert.equal((await review(b.id)).unfinished, null); assert.deepEqual(await sendable(b.id), []);
    // A begun block is not emptiness: it stays, and only its look goes once a design carries that.
    const c = await make({ unfinished: { frame, blocks: [half(0)] } });
    await patch(c.id, { design: { blocks: [text('t1', 'שלום')] } });
    assert.deepEqual((await review(c.id)).unfinished, { blocks: [half(0)] });
  });

  it('a test is refused while a part is unfinished, and again if it became so after the click', async () => {
    const d = await make({ design: { blocks: [text('t1', 'שלום')] }, unfinished: { blocks: [half(1)] } });
    const ask = (id: string) => post<Err & { testSend: { id: string } }>('/api/test-sends', { source: 'draft', id });
    const no = await ask(d.id);
    assert.deepEqual([no.status, no.body.error], [409, 'draft_unfinished']);
    const empty = await ask((await make({ unfinished: { frame, blocks: [] } })).id);
    assert.deepEqual([empty.status, empty.body.error], [409, 'draft_unfinished']);
    await patch(d.id, { unfinished: null });
    const yes = await ask(d.id); assert.equal(yes.status, 200, JSON.stringify(yes.body));
    await patch(d.id, { unfinished: { blocks: [half(1)] } });
    const before = t.outbound.to(shop.ownerEmail).length;
    await t.app.worker.drain();
    const now = (await api<{ testSend: { status: string; failureCode: string } }>(t, s, 'GET', `/api/test-sends/${yes.body.testSend.id}`)).body.testSend;
    assert.deepEqual([now.status, now.failureCode, t.outbound.to(shop.ownerEmail).length], ['failed', 'draft_unfinished', before]);
  });

  it('another business can neither read nor write them', async () => {
    const d = await make({ unfinished: { frame, blocks: [half(0)] } });
    assert.equal((await patch(d.id, { unfinished: null }, so)).status, 404);
    assert.equal((await api(t, so, 'GET', `/api/broadcasts/${d.id}/review`)).status, 404);
    assert.equal((await review(d.id)).unfinished!.blocks.length, 1);
  });
});
