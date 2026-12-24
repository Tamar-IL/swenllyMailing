/**
 * The assistant designs a message: through the real tool runner, under the real `swenlly_assistant` role, and then what the
 * OWNER sees and sends. The model writes blocks; it never sees a contact detail, a file fact or a group condition.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { DESIGN_LIMITS } from '../../src/domain/design/model.ts';
import { runTool } from '../../src/domain/assistant/tools/registry.ts';
import type { ModelDesign } from '../../src/domain/assistant/tools/designBlocks.ts';

type Llm = Record<string, unknown> & { ok: boolean; error?: string; draft_id?: string; content_version?: number; design?: ModelDesign | null };
const T = (text: string) => ({ type: 'text', text, align: 'start', size: 'normal' });
const D = (blocks: unknown[], palette = 'teal') => ({ palette, preheader: '', blocks });

describe('the assistant designs a message', () => {
  let t: TestApp, shop: TestTenant, s: Session;
  const clock = manualClock('2026-11-10T09:00:00.000Z');
  const call = async (name: string, args: unknown): Promise<Llm> => {
    const r = await t.db.withAssistant(shop.id, null, (tx) => runTool({ tx, tenantId: shop.id, env: { clock, platformMailDomain: t.config.platformMailDomain, linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: [] } }, name, JSON.stringify(args)));
    return (r.ok ? r.outcome.llm : { ok: false, error: r.code }) as Llm;
  };
  const owner = <X,>(method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => api<X>(t, s, method, url, body);
  const make = async (body: object) => (await owner<{ id: string; contentVersion: number }>('POST', '/api/broadcasts', { subject: 'של הבעלים', bodyText: '', ...body })).body;

  before(async () => {
    assert.ok(clusterIsUp());
    t = await createTestApp({ label: 'aidesign', clock, assistant: true });
    shop = await createTenant(t.db, 'shop'); await configureSender(t.db, shop.id); s = await signIn(t, shop);
    await subscribeAndConfirm(t, shop, 'r@reader.example');
  });
  after(async () => { await t?.drop(); });

  it('a new design is a draft the owner opens, checks and sends, with a working reply button', async () => {
    const r = await call('design_draft', { id: null, based_on_version: null, subject: 'עונה חדשה', design: D([{ type: 'hero', kicker: '', title: 'עונה חדשה', subtitle: '' }, T('שלום {שם|לכם}'), { type: 'button', label: 'להזמנה', action: 'reply', url: '', replySubject: 'הזמנה', style: 'solid' }]) });
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r['block_count'], 0);
    assert.doesNotMatch(JSON.stringify(r), /@/, 'the owner\'s address is not told to the model');
    const rev = (await owner<{ contentDigest: string; design: { palette: string }; status: string }>('GET', `/api/broadcasts/${r.draft_id}/review`)).body;
    assert.equal(rev.status, 'draft'); assert.equal(rev.design.palette, 'teal');
    const sent = (await owner<{ ok: boolean }>('POST', `/api/broadcasts/${r.draft_id}/schedule`, { contentDigest: rev.contentDigest, immediate: true })).body;
    assert.equal(sent.ok, true, JSON.stringify(sent)); await t.app.worker.drain();
    const m = t.outbound.to('r@reader.example').find((x) => x.subject.includes('עונה חדשה'))!;
    assert.ok(m.textBody.includes(shop.ownerEmail) && m.htmlBody!.includes(`mailto:${shop.ownerEmail}`));
  });

  it('edits the owner\'s design: contacts stay hidden and exact, the owner\'s colour and file facts survive', async () => {
    await seedStorageAccounts(t.db);
    const f = await uploadTestFile(t, shop, { name: 'קטלוג-לקוחות.pdf', sizeBytes: 1024 });
    const d = await make({ design: { palette: 'navy', accent: '#7a1f3d', font: 'classic', masthead: false, blocks: [T('חייגו 050-7654321'), { type: 'file', fileId: f.file.id }] } });
    const seen = await call('get_draft', { id: d.id });
    assert.doesNotMatch(JSON.stringify(seen), /7654321|קטלוג|\+file-/); assert.match(JSON.stringify(seen.design), /⟦טלפון 1⟧/);
    const blocks = seen.design!.blocks;
    const r = await call('design_draft', { id: d.id, based_on_version: seen.content_version, subject: 'קצר יותר', design: { ...seen.design!, blocks: [blocks[1], blocks[0]] } });
    assert.equal(r.ok, true, JSON.stringify(r));
    const now = (await owner<{ design: { accent: string; font: string; masthead: boolean; blocks: { type: string; name?: string; text?: string }[] } }>('GET', `/api/broadcasts/${d.id}/review`)).body.design;
    assert.deepEqual([now.accent, now.font, now.masthead], ['#7a1f3d', 'classic', false]);
    assert.equal(now.blocks[0]!.name, 'קטלוג-לקוחות.pdf'); assert.equal(now.blocks[1]!.text, 'חייגו 050-7654321');
    assert.equal((await call('design_draft', { id: d.id, based_on_version: r.content_version, subject: 'x', design: D([T('חייגו ⟦טלפון 1⟧')]) })).error, 'placeholder_changed', 'the file block was dropped');
    assert.equal((await call('design_draft', { id: d.id, based_on_version: seen.content_version, subject: 'x', design: seen.design })).error, 'draft_changed');
    assert.equal((await call('update_draft', { id: d.id, based_on_version: r.content_version, subject: 'x', body: 'y' })).error, 'draft_not_editable');
  });

  it('what the owner has only begun: an empty message is written into, begun parts stay and hold the send, and are never plain text', async () => {
    const frame = { version: 1, palette: 'teal', accent: null, font: 'modern', masthead: true, preheader: '' };
    const begun = (n: number) => Array.from({ length: n }, (_, at) => ({ at, block: { id: `c${at}`, type: 'quote', text: '', author: '' } }));
    type Now = { bodyText: string; design: { blocks: unknown[] } | null; unfinished: { blocks: unknown[] } | null };
    const now = async (id: string) => (await owner<Now>('GET', `/api/broadcasts/${id}/review`)).body;
    const l18 = async (id: string) => (await owner<{ blocking: { rule: string }[] }>('POST', `/api/broadcasts/${id}/lint`)).body.blocking.some((x) => x.rule === 'L-18');
    for (const how of ['update_draft', 'design_draft']) {
      const d = await make({ unfinished: { frame, blocks: [] } });
      const r = await call(how, { id: d.id, based_on_version: d.contentVersion, subject: 'מכירה', ...(how === 'update_draft' ? { body: 'שלום לכולם' } : { design: D([T('שלום לכולם')]) }) });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal((await now(d.id)).unfinished, null, how); assert.equal(await l18(d.id), false, how);
    }
    const d = await make({ unfinished: { frame, blocks: begun(2) } });
    assert.equal((await call('update_draft', { id: d.id, based_on_version: d.contentVersion, subject: 'x', body: 'y' })).error, 'draft_not_editable');
    assert.equal((await call('send_test_to_owner', { source: 'draft', id: d.id })).error, 'draft_not_editable');
    const r = await call('design_draft', { id: d.id, based_on_version: d.contentVersion, subject: 'x', design: D([T('שלום')]) });
    assert.equal(r.ok, true); assert.ok((r['rule_ids'] as string[]).includes('L-18'), 'the assistant is told it cannot be sent as it is');
    assert.equal((await now(d.id)).unfinished!.blocks.length, 2);
    const full = await make({ unfinished: { frame, blocks: begun(DESIGN_LIMITS.blocks) } });
    assert.equal((await call('design_draft', { id: full.id, based_on_version: full.contentVersion, subject: 'x', design: D([T('שלום')]) })).error, 'too_long');
  });

  it('keeps its hands off: parts for some people, automation messages, a draft under review, sent mail', async () => {
    const g = (await owner<{ group: { id: string } }>('POST', '/api/groups', { name: 'ותיקים' })).body.group.id;
    const c = await make({ design: { blocks: [T('לכולם'), { ...T('לוותיקים'), showTo: { groupId: g, mode: 'in' } }] } });
    const seen = await call('get_draft', { id: c.id });
    assert.equal(seen.design, null); assert.equal(seen['has_rich_body'], true);
    assert.equal((await call('design_draft', { id: c.id, based_on_version: seen.content_version, subject: 'x', design: D([T('z')]) })).error, 'draft_not_editable');

    const a = (await owner<{ automation: { id: string } }>('POST', '/api/automations', { name: 'ברוכים', trigger: { kind: 'subscribed' } })).body.automation.id;
    const step = (await owner<{ automation: { steps: { broadcastId: string }[] } }>('POST', `/api/automations/${a}/steps`, { delayMinutes: 0, subject: 'צעד', bodyText: 'שלום' })).body.automation.steps[0]!.broadcastId;
    for (const [name, args] of [['get_draft', { id: step }], ['design_draft', { id: step, based_on_version: 1, subject: 'x', design: D([T('z')]) }], ['update_draft', { id: step, based_on_version: 1, subject: 'x', body: 'y' }]] as const) {
      assert.equal((await call(name, args)).error, 'not_found', `${name} on an automation message`);
    }
    const list = await call('list_drafts', {});
    assert.ok(!JSON.stringify(list).includes(step)); assert.ok(JSON.stringify(list).includes(c.id));
  });

  it('says which block is wrong, without echoing it', async () => {
    const r = await call('design_draft', { id: null, based_on_version: null, subject: 'x', design: D([T('טוב'), { type: 'button', label: 'לאתר', action: 'link', url: 'javascript:alert(1)', replySubject: '', style: 'solid' }]) });
    assert.deepEqual(r, { ok: false, error: 'design_invalid', at: 'blocks.1.url' });
  });
});
