/**
 * FT-2 Phase 6, eval fix round (doc review 90): F-1 (SG03) and F-7.
 *
 * F-1: `get_setup_state` carries `open_import_id`, the owner's current open import batch, so a chat can reach `get_import_status` and
 * `show_card import_review`. The value is followed end to end: get_setup_state -> get_import_status -> show_card, and another tenant's id is not found.
 * F-7: `save_template` restores owner-authored placeholders (as update_draft / update_template do), so no stored template holds a token.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { runTool } from '../../src/domain/assistant/tools/registry.ts';
import type { ToolEnv } from '../../src/domain/assistant/tools/registry.ts';

const TOKEN = /⟦[^⟧]*⟧/;
const PHONE = '0521234567';

describe('assistant eval fix round: F-1 open import id, F-7 derived template placeholders', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let clock: ReturnType<typeof manualClock>; let storage: string; let env: ToolEnv; let n = 0;
  const tenant = async (): Promise<SeededTenant> => { const t = await seedTenant(ctx.db, `ef${n++}shop`, storage); await configureSender(ctx.db, t.id); return t; };
  const tool = (t: SeededTenant, name: string, args: unknown) => ctx.db.withAssistant(t.id, null, (tx) => runTool({ tx, tenantId: t.id, env }, name, JSON.stringify(args)));
  const told = (r: Awaited<ReturnType<typeof tool>>): any => (r.ok ? r.outcome.llm : { ok: false, error: r.code });
  const batch = async (t: SeededTenant, status: string, createdAt: string, expiresAt: string): Promise<string> =>
    (await su.query<{ id: string }>(
      `INSERT INTO import_batches (tenant_id, source, status, row_count, created_by_user_id, created_at, staged_expires_at)
       VALUES ($1,'file_csv',$2::import_status,3,$3,$4,$5) RETURNING id`, [t.id, status, t.userId, createdAt, expiresAt])).rows[0]!.id;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    ctx = await createTestDatabase('assistant_eff', clock);
    su = await connectSuperuser(ctx.database);
    storage = await seedStorageAccount(ctx.db);
    env = { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] };
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  describe('F-1: get_setup_state.open_import_id', () => {
    it('is null with no batch, and hasOpenBatch agrees', async () => {
      const t = await tenant();
      const s = told(await tool(t, 'get_setup_state', {}));
      assert.equal(s.ok, true); assert.equal(s.open_import_id, null);
      assert.equal(s.setup.steps.find((x: any) => x.step === 'recipients').hasOpenBatch, false);
    });
    it('is the most recent unexpired open batch; failed, cancelled and expired-window batches are never it', async () => {
      const t = await tenant();
      const future = '2026-09-14T09:00:00.000Z'; const past = '2026-09-01T09:00:00.000Z';
      await batch(t, 'cancelled', '2026-09-06T11:00:00Z', future);
      const failed = await batch(t, 'cancelled', '2026-09-06T11:30:00Z', future);
      await su.query(`UPDATE import_batches SET status = 'failed', error_code = 'parse_failed' WHERE id = $1`, [failed]);
      await batch(t, 'staged', '2026-09-06T12:00:00Z', past);                        // staging window over
      const older = await batch(t, 'mapped', '2026-09-07T07:00:00Z', future);
      assert.equal(told(await tool(t, 'get_setup_state', {})).open_import_id, older);
      const newer = await batch(t, 'staged', '2026-09-07T08:00:00Z', future);
      const s = told(await tool(t, 'get_setup_state', {}));
      assert.equal(s.open_import_id, newer);
      assert.equal(s.setup.steps.find((x: any) => x.step === 'recipients').hasOpenBatch, true);
    });
    it('is null when the only open batch is past its staging window', async () => {
      const t = await tenant();
      await batch(t, 'staged', '2026-09-01T09:00:00Z', '2026-09-05T09:00:00Z');
      assert.equal(told(await tool(t, 'get_setup_state', {})).open_import_id, null);
    });
    it('an id made mostly of digits is still returned (the result walk exempts a server uuid only under an *_id key: the field name is load-bearing)', async () => {
      const t = await tenant(); const id = '12345678-1234-4123-8123-123456789012';
      await su.query(`INSERT INTO import_batches (id, tenant_id, source, status, row_count, created_by_user_id, staged_expires_at) VALUES ($1,$2,'file_csv','staged',1,$3,$4)`, [id, t.id, t.userId, '2026-09-14T09:00:00Z']);
      assert.equal(told(await tool(t, 'get_setup_state', {})).open_import_id, id);
    });
    it('end to end: setup state id -> get_import_status -> show_card import_review; another tenant cannot reach it', async () => {
      const mine = await tenant(); const other = await tenant();
      const id = await batch(mine, 'staged', '2026-09-07T08:00:00Z', '2026-09-14T09:00:00Z');
      const otherId = await batch(other, 'staged', '2026-09-07T08:00:00Z', '2026-09-14T09:00:00Z');
      const got = told(await tool(mine, 'get_setup_state', {})).open_import_id;
      assert.equal(got, id);
      const st = told(await tool(mine, 'get_import_status', { import_id: got }));
      assert.equal(st.ok, true, JSON.stringify(st)); assert.equal(st.processing_status, 'staged');
      const card = await tool(mine, 'show_card', { kind: 'import_review', id: got });
      assert.equal(card.ok, true); if (card.ok) assert.deepEqual(card.outcome.cards, [{ kind: 'import_review', id }]);
      // The other tenant's id (even if it leaked into a prompt) is not found, by either tool.
      assert.deepEqual(told(await tool(mine, 'get_import_status', { import_id: otherId })), { ok: false, error: 'not_found' });
      assert.deepEqual(told(await tool(mine, 'show_card', { kind: 'import_review', id: otherId })), { ok: false, error: 'not_found' });
      assert.equal(told(await tool(other, 'get_setup_state', {})).open_import_id, otherId);
    });
  });

  describe('F-7: save_template restores owner-authored fields', () => {
    const owner = async (t: SeededTenant, body: string): Promise<string> =>
      (await su.query<{ id: string }>(
        `INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, owner_saved_at, created_at, updated_at)
         VALUES ($1,'תבנית בעלים','נושא',$2,'user'::template_actor, now(), now(), now()) RETURNING id`, [t.id, body])).rows[0]!.id;
    const bodies = async (t: SeededTenant) => (await su.query<{ body_text: string; subject: string; name: string }>(`SELECT body_text, subject, name FROM templates WHERE tenant_id = $1`, [t.id])).rows;

    it('a copy derived from an owner template with a phone stores the real phone, never the placeholder', async () => {
      const t = await tenant();
      const src = await owner(t, `שלום, מבצע השבוע. להזמנות ${PHONE} בלבד.`);
      const view = told(await tool(t, 'get_template', { id: src }));
      assert.equal(view.ok, true, JSON.stringify(view));
      const tok = String(view.body).match(TOKEN)?.[0]; assert.ok(tok, 'the model sees a placeholder');
      const r = told(await tool(t, 'save_template', { name: 'עותק משופר', subject: 'מבצע', body: `שלום, מבצע השבוע בחנות. להזמנות ${tok} בלבד.`, derived_from_template_id: src }));
      assert.equal(r.ok, true, JSON.stringify(r));
      const row = (await su.query<{ body_text: string }>(`SELECT body_text FROM templates WHERE id = $1`, [r.template_id])).rows[0]!;
      assert.ok(row.body_text.includes(PHONE), row.body_text);
      for (const x of await bodies(t)) assert.ok(!TOKEN.test(`${x.name}\n${x.subject}\n${x.body_text}`), `a stored template holds a placeholder: ${x.body_text}`);
    });
    it('a placeholder that is not the source template\'s, or no source at all, is refused and nothing is stored', async () => {
      const t = await tenant();
      const src = await owner(t, `להזמנות ${PHONE}`);
      const bad = told(await tool(t, 'save_template', { name: 'x1', subject: 'מבצע', body: 'שלום ⟦טלפון 9⟧ מבצע', derived_from_template_id: src }));
      assert.equal(bad.ok, false);
      const none = told(await tool(t, 'save_template', { name: 'x2', subject: 'מבצע', body: 'שלום ⟦טלפון 1⟧ מבצע', derived_from_template_id: null }));
      assert.equal(none.ok, false);
      const lit = told(await tool(t, 'save_template', { name: 'x3', subject: 'מבצע', body: `שלום ${PHONE}`, derived_from_template_id: null }));
      assert.deepEqual(lit, { ok: false, error: 'contact_detail_in_text' });
      for (const x of await bodies(t)) assert.ok(!/x[123]/.test(x.name), 'nothing stored');
    });
  });
});
