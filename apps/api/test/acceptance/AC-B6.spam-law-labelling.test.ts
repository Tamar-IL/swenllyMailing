/**
 * AC-B6 — decision-record **D4**, a NEW and stricter criterion the product-designer caught was
 * missing: "every broadcast carries the `פרסומת` label, the sender's identification, and opt-out
 * instructions; the composer cannot send without them."
 *
 * Israeli Communications Law Amendment 40 requires all three of a commercial message. Nothing in
 * the PRD would have checked any of them, which is exactly the "silently wrong success" this
 * product is built against — at ₪1,000 per message, per recipient, with no proof of damage
 * required.
 *
 * The criterion says "cannot send", so this test attacks all three layers:
 *   - the composer applies the label rather than trusting a client to;
 *   - the send gate refuses when a duty is unmet, and says which one;
 *   - the DATABASE refuses the row, so a bypassed gate changes nothing.
 *
 * NOT PROVEN HERE, and it is not an engineering question: whether the Hebrew wording satisfies
 * counsel. D4 says so explicitly and folds it into founder question F4.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { api, signIn } from '../helpers/dashboard.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import {
  broadcastById, composeBroadcast, configureSender, DEFAULT_BODY, subscribeAndConfirm,
} from '../helpers/broadcast.ts';
import { BroadcastGateError } from '../../src/domain/broadcast/compose.ts';
import { ADVERTISING_LABEL } from '../../src/domain/broadcast/filterLint.ts';

describe('AC-B6 / D4: a broadcast cannot be sent without the three Amendment 40 duties', () => {
  let t: TestApp;
  let shop: TestTenant;
  let bare: TestTenant;

  const admin = async (sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> => { const c = await connectSuperuser(t.database); try { return await c.query(sql, values) as never; } finally { await c.end(); } };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acb6' });
    shop = await createTenant(t.db, 'shop');
    // Deliberately NOT configured: no `sender_identification` in settings at all.
    bare = await createTenant(t.db, 'bare');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'reader@shop.example', 's1');
    await subscribeAndConfirm(t, bare, 'reader@bare.example', 'b1');
  });
  after(async () => { await t?.drop(); });

  it('DUTY 1 — the composer prefixes "[פרסומת]" itself; the client never gets to decide', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'שעות פתיחה חדשות' });
    assert.equal(broadcast.subject, `${ADVERTISING_LABEL} שעות פתיחה חדשות`);
    assert.equal(broadcast.hasAdvertisingLabel, true);
    await t.app.worker.drain();
    const message = t.outbound.to('reader@shop.example').find((m) => m.subject.includes('שעות פתיחה'));
    assert.ok(message?.subject.startsWith(ADVERTISING_LABEL), 'the recipient sees the label first');
  });

  it('DUTY 1 — the label is applied ONCE, not stacked when the owner types it themselves', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, {
      subject: `${ADVERTISING_LABEL} מבצע אלול`, immediate: true,
    });
    assert.equal(broadcast.subject, `${ADVERTISING_LABEL} מבצע אלול`);
  });

  it('DUTY 2 + 3 — every message ends with the identification line and the removal instruction', async () => {
    const message = t.outbound.to('reader@shop.example').find((m) => m.subject.includes('שעות פתיחה'));
    assert.ok(message);
    assert.match(message.textBody, /חנות אור בע"מ · 03-1234567/, 'the sender is identified');
    assert.match(message.textBody, /להסרה מהרשימה, שלחו מייל ריק לכתובת:/);
    assert.match(message.textBody, /cust-shop\+unsub-[a-z2-7]{26}@mg\.swenlly\.test/);
  });

  it('THE GATE: a tenant with no identification line configured CANNOT send at all', async () => {
    await assert.rejects(
      composeBroadcast(t, bare.id, { subject: 'ניסיון' }),
      (err: unknown) => {
        assert.ok(err instanceof BroadcastGateError);
        // L-10 fires first (a footer with no identification is not a lawful footer), and the
        // labelling check names the same gap. Either way the send is refused.
        const rules = (err.detail['blocking'] as { rule: string }[]).map((f) => f.rule);
        assert.ok(rules.includes('L-10'), `expected L-10, got ${rules.join(', ')}`);
        return true;
      });
    assert.equal(t.outbound.to('reader@bare.example').filter((m) => m.subject.includes('ניסיון')).length, 0);
  });

  it('and the refusal is audited with the reason, not swallowed', async () => {
    const refusals = (await auditRows(t.db, bare.id)).filter((r) => r.action === 'broadcast.send_refused');
    assert.equal(refusals.length, 1);
    assert.equal(refusals[0]?.decision, 'denied');
  });

  it('the label is not a choice: turning it off is refused by name, and an account that had it off is not stuck', async () => {
    const quiet = await createTenant(t.db, 'quiet');
    await configureSender(t.db, quiet.id);
    await subscribeAndConfirm(t, quiet, 'reader@quiet.example', 'q1');
    const session = await signIn(t, quiet);
    const off = await api<unknown>(t, session, 'PATCH', '/api/settings', { commercialLabel: false });
    assert.equal(off.status, 400);
    assert.match(JSON.stringify(off.body), /commercialLabel: required by law/);

    // The switch as it was stored before 0425: a mailing used to be refused as `labelling_incomplete`, and nothing said why.
    await admin(`UPDATE tenants SET settings = settings || '{"advertising_label": false}' WHERE id = $1`, [quiet.id]);
    await composeBroadcast(t, quiet.id, { subject: 'עדכון קהילה' });
    await t.app.worker.drain();
    assert.equal(t.outbound.to('reader@quiet.example').filter((m) => m.subject === `${ADVERTISING_LABEL} עדכון קהילה`).length, 1);
  });

  it('THE GATE: a subject that lost its label is not sent', async () => {
    const draft = await admin(`INSERT INTO broadcasts (tenant_id, subject, body_text, audience_kind) VALUES ($1, 'בלי סימון', 'גוף', 'all') RETURNING id`, [shop.id]);
    const lint = (await api<{ labelling: { advertisingLabel: boolean }; blocking: { rule: string }[] }>(t, await signIn(t, shop), 'POST', `/api/broadcasts/${draft.rows[0]!['id']}/lint`)).body;
    assert.equal(lint.labelling.advertisingLabel, false);
    assert.ok(lint.blocking.some((f) => f.rule === 'L-09'));
  });

  it('0425 labels the drafts written while it was off, and forgets the switch', async () => {
    const old = await createTenant(t.db, 'oldoff'), on = await createTenant(t.db, 'oldon');
    await admin(`UPDATE tenants SET settings = settings || '{"advertising_label": false}' WHERE id = $1`, [old.id]);
    const add = `INSERT INTO broadcasts (tenant_id, subject, subject_b, body_text) VALUES ($1, 'א', 'ב', 'גוף'), ($1, '[פרסומת] ג', NULL, 'גוף')`;
    await admin(add, [old.id]); await admin(add, [on.id]);
    await admin(readFileSync(new URL('../../../../db/migrations/0425_label_is_not_a_choice.sql', import.meta.url), 'utf8'));
    const subjects = async (id: string) => (await admin(`SELECT subject, subject_b FROM broadcasts WHERE tenant_id = $1 ORDER BY body_text, subject_b NULLS LAST`, [id])).rows.map((r) => [r['subject'], r['subject_b']]);
    assert.deepEqual(await subjects(old.id), [['[פרסומת] א', '[פרסומת] ב'], ['[פרסומת] ג', null]]);
    assert.deepEqual(await subjects(on.id), [['א', 'ב'], ['[פרסומת] ג', null]]);
    assert.equal((await admin(`SELECT count(*)::int AS n FROM tenants WHERE settings ? 'advertising_label'`)).rows[0]!['n'], 0);
  });

  it('THE DATABASE refuses an unlabelled broadcast even with the gate bypassed entirely', async () => {
    for (const flags of [
      { label: false, ident: true, optout: true },
      { label: true, ident: false, optout: true },
      { label: true, ident: true, optout: false },
    ]) {
      await assert.rejects(
        t.db.withTenant(shop.id, (tx) => tx.query(
          `INSERT INTO broadcasts (tenant_id, subject, body_text, status, lint_status,
              has_advertising_label, has_sender_identification, has_optout_instructions)
           VALUES ($1,'עוקף','גוף','scheduled','pass',$2,$3,$4)`,
          [shop.id, flags.label, flags.ident, flags.optout])),
        `a broadcast missing one duty must be unrepresentable outside draft: ${JSON.stringify(flags)}`);
    }
  });

  it('the three duties are recorded on the row, so a regulator\'s question has an answer', async () => {
    const rows = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      id: string; subject: string;
    }>(`SELECT id, subject FROM broadcasts WHERE status='sent' ORDER BY created_at`)).rows);
    assert.ok(rows.length > 0);
    for (const row of rows) {
      const b = await broadcastById(t.db, shop.id, row.id);
      assert.equal(b?.hasAdvertisingLabel, true, row.subject);
      assert.equal(b?.hasSenderIdentification, true, row.subject);
      assert.equal(b?.hasOptoutInstructions, true, row.subject);
    }
  });
});
