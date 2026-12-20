/**
 * Critic 95 N-2: the model reads at most TOOL_TEXT_EXCERPT_CHARS of a body (`boundToolOutput`) but every write takes a WHOLE body back, so an
 * edit built from the excerpt silently deleted the tail of a long draft. The server now refuses (`draft_not_editable`) when the STORED body is
 * longer than the excerpt, on every write derived from a stored body. A short stored body with a long model-supplied body still works.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { runTool } from '../../src/domain/assistant/tools/registry.ts';
import { boundToolOutput, TOOL_TEXT_EXCERPT_CHARS } from '../../src/domain/assistant/history.ts';

const clock = manualClock('2026-12-20T09:00:00.000Z');
const env = { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } as never;
const LONG = 'פסקה ראשונה של המייל. '.repeat(400) + '\nסוף המייל: פרטי ההרשמה והתאריך החשוב.';
const AT_LIMIT = 'א'.repeat(TOOL_TEXT_EXCERPT_CHARS);

let ctx: Awaited<ReturnType<typeof createTestDatabase>>; let su: Awaited<ReturnType<typeof connectSuperuser>>; let tid: string;
before(async () => {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  ctx = await createTestDatabase('n2longbody', clock); su = await connectSuperuser(ctx.database);
  tid = (await seedTenant(ctx.db, 'n2shop', await seedStorageAccount(ctx.db))).id;
  await configureSender(ctx.db, tid);   // a template is lint-gated on the sender identity
});
after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

const run = (name: string, args: unknown) => ctx.db.withAssistant(tid, null, (tx) => runTool({ tx, tenantId: tid, env }, name, JSON.stringify(args)));
const mkDraft = async (body: string) => (await su.query<{ id: string; content_version: number }>(`INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,'מבצע',$2) RETURNING id, content_version`, [tid, body])).rows[0]!;
const mkTemplate = async (body: string, name: string) => (await su.query<{ id: string; content_version: number }>(
  `INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, created_at, updated_at) VALUES ($1,$2,'נושא',$3,'assistant'::template_actor, now(), now()) RETURNING id, content_version`, [tid, name, body])).rows[0]!;
const bodyOf = async (table: 'broadcasts' | 'templates', id: string) => (await su.query<{ body_text: string }>(`SELECT body_text FROM ${table} WHERE id = $1`, [id])).rows[0]!.body_text;
const refused = (r: Awaited<ReturnType<typeof run>>) => r.ok && (r.outcome.llm as { ok: boolean; error?: string }).ok === false && (r.outcome.llm as { error?: string }).error === 'draft_not_editable';

describe('N-2: a write never takes a bounded excerpt back as the whole body', () => {
  it('the critic scenario: an edit built from the get_draft excerpt is refused and the tail survives', async () => {
    const d = await mkDraft(LONG);
    const read = await run('get_draft', { id: d.id }); assert.ok(read.ok);
    const seen = JSON.parse(boundToolOutput(JSON.stringify(read.outcome.llm))) as { body: string; body_truncated: boolean; content_version: number; subject: string };
    assert.equal(seen.body_truncated, true);
    const upd = await run('update_draft', { id: d.id, based_on_version: seen.content_version, subject: seen.subject, body: seen.body.replace('פסקה ראשונה', 'פסקה ראשונה מתוקנת') });
    assert.ok(refused(upd), JSON.stringify(upd));
    assert.equal(await bodyOf('broadcasts', d.id), LONG, 'the stored draft is untouched, tail included');
  });

  it('update_template on a long assistant template is refused and untouched', async () => {
    const t = await mkTemplate(LONG, 'long-update');
    const upd = await run('update_template', { id: t.id, based_on_version: t.content_version, name: 'long-update', subject: 'נושא', body: LONG.slice(0, 3000) });
    assert.ok(refused(upd), JSON.stringify(upd));
    assert.equal(await bodyOf('templates', t.id), LONG);
  });

  it('save_template derived from a long template is refused, and no copy is made', async () => {
    const t = await mkTemplate(LONG, 'long-source');
    const before_ = (await su.query(`SELECT count(*)::int AS n FROM templates WHERE tenant_id = $1`, [tid])).rows[0].n;
    const r = await run('save_template', { name: 'copy', subject: 'נושא', body: LONG.slice(0, 3000), derived_from_template_id: t.id });
    assert.ok(refused(r), JSON.stringify(r));
    assert.equal((await su.query(`SELECT count(*)::int AS n FROM templates WHERE tenant_id = $1`, [tid])).rows[0].n, before_);
  });

  it('create_draft from a long template is refused (a copy of an excerpt is a truncated draft)', async () => {
    const t = await mkTemplate(LONG, 'long-source-2');
    const r = await run('create_draft', { subject: 'נושא', body: LONG.slice(0, 3000), from_template_id: t.id });
    assert.ok(refused(r), JSON.stringify(r));
  });

  it('a stored body of exactly the excerpt size is fully visible, so it is still editable', async () => {
    const d = await mkDraft(AT_LIMIT);
    const read = await run('get_draft', { id: d.id }); assert.ok(read.ok);
    assert.equal(JSON.parse(boundToolOutput(JSON.stringify(read.outcome.llm))).body_truncated, undefined);
    const upd = await run('update_draft', { id: d.id, based_on_version: d.content_version, subject: 'מבצע', body: AT_LIMIT + 'ב' });
    assert.ok(upd.ok && (upd.outcome.llm as { ok: boolean }).ok, JSON.stringify(upd));
  });

  it('a SHORT stored draft may still be replaced by a LONG model-supplied body, and a short template derives', async () => {
    const d = await mkDraft('קצר');
    const upd = await run('update_draft', { id: d.id, based_on_version: d.content_version, subject: 'מבצע', body: LONG });
    assert.ok(upd.ok && (upd.outcome.llm as { ok: boolean }).ok, JSON.stringify(upd));
    assert.equal(await bodyOf('broadcasts', d.id), LONG);
    const t = await mkTemplate('קצר', 'short-source');
    const s = await run('save_template', { name: 'short-copy', subject: 'נושא', body: LONG, derived_from_template_id: t.id });
    assert.ok(s.ok && (s.outcome.llm as { ok: boolean }).ok, JSON.stringify(s));
  });
});
