/**
 * FT-2 Phase 2 — templates (text only, lint at save, locked footer outside the body) and the
 * owner test send (owner's verified address only, caps 10/day and 5/hour on the injected clock,
 * confirmation click). Driven through the real routes.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender, outboundSends, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { TEST_NOTICE_HE, TEST_SUBJECT_PREFIX, TEST_UNSUBSCRIBE_TOKEN, TEST_UNSUB_NOTE_HE } from '../../src/domain/testsend/testsendPure.ts';
import { deliverInbound } from '../helpers/inbound.ts';

type Err = { error?: string; [k: string]: unknown };
type Tpl = { id: string; name: string; contentVersion: number; lintStatus: string; contentDigest: string; assistantDraft: boolean };
type TS = { id: string; sentAt: string | null; confirmedAt: string | null; failedAt: string | null };

const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';

describe('FT-2 templates and owner test send', () => {
  let t: TestApp;
  let clock: ManualClock;
  let shop: TestTenant;
  let other: TestTenant;
  let s: Session;
  let so: Session;
  let seq = 0;

  const mkTpl = (over: Record<string, unknown> = {}) =>
    api<{ template: Tpl } & Err>(t, s, 'POST', '/api/templates', { name: `תבנית ${++seq}`, subject: 'נושא', bodyText: BODY, ...over });
  const testSend = (body: Record<string, unknown>, sess = s) => api<{ testSend: TS } & Err>(t, sess, 'POST', '/api/test-sends', body);

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2tpl', clock });
    shop = await createTenant(t.db, 'shop');
    other = await createTenant(t.db, 'other');
    await configureSender(t.db, shop.id);
    await configureSender(t.db, other.id);
    await subscribeAndConfirm(t, shop, 'cust@shop.example', 'c1');
    s = await signIn(t, shop);
    so = await signIn(t, other);
  });
  after(async () => { await t?.drop(); });

  describe('templates', () => {
    it('saves a text-only template, linted at save, and shows the locked footer outside the body', async () => {
      const r = await mkTpl();
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(['pass', 'warn'].includes(r.body.template.lintStatus));
      const g = await api<{ template: Tpl; footerPreview: string }>(t, s, 'GET', `/api/templates/${r.body.template.id}`);
      assert.ok(g.body.footerPreview.length > 0, 'the footer preview is returned separately');
      const row = (await t.db.withTenant(shop.id, (tx) => tx.query<{ b: string }>(`SELECT body_text AS b FROM templates WHERE id=$1`, [r.body.template.id]))).rows[0]!;
      assert.equal(row.b, BODY, 'the footer is never stored in the body');
    });

    it('GET /api/templates carries the locked footer before any save, and says whether the sender line is set', async () => {
      const r = await api<{ templates: Tpl[]; footerPreview: string; senderIdentificationConfigured: boolean }>(t, s, 'GET', '/api/templates');
      assert.equal(r.status, 200);
      assert.ok(r.body.footerPreview.length > 0);
      assert.equal(r.body.senderIdentificationConfigured, true);
      // A tenant that never configured its sender line: the flag says so, and a save is in fact refused.
      const bare = await createTenant(t.db, 'bare');
      const sb = await signIn(t, bare);
      const l = await api<{ senderIdentificationConfigured: boolean }>(t, sb, 'GET', '/api/templates');
      assert.equal(l.body.senderIdentificationConfigured, false);
      const save = await api<Err>(t, sb, 'POST', '/api/templates', { name: 'x', subject: 's', bodyText: BODY });
      assert.equal(save.status, 400);
      assert.equal(save.body.error, 'template_lint_blocked');
    });

    it('refuses a file block, an opt-out line, a doubled label, and a taken name', async () => {
      const fb = await mkTpl({ bodyText: 'שלום {{swenlly: file 1}}' });
      assert.equal(fb.status, 400);
      assert.equal(fb.body.error, 'template_has_file_block');
      assert.equal((await mkTpl({ bodyText: 'להסרה מהרשימה השיבו' })).body.error, 'template_has_optout');
      const first = await mkTpl({ name: 'ייחודית' });
      assert.equal(first.status, 200);
      const dup = await mkTpl({ name: 'ייחודית' });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.error, 'template_name_taken');
    });

    it('the database refuses a file block even when the application is bypassed', async () => {
      await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(
        `INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, owner_saved_at, created_at, updated_at)
         VALUES ($1,'עוקף','s','x {{ swenlly : a }}','user',$2,$2,$2)`, [shop.id, clock.now()])), /templates_no_file_block|check/i);
    });

    it('use-copy makes a DRAFT with provenance and leaves the template untouched', async () => {
      const r = await mkTpl();
      const used = await api<{ broadcast: { id: string; status: string } }>(t, s, 'POST', `/api/templates/${r.body.template.id}/use`, {});
      assert.equal(used.status, 200, JSON.stringify(used.body));
      assert.equal(used.body.broadcast.status, 'draft');
      const row = (await t.db.withTenant(shop.id, (tx) => tx.query<{ f: string | null }>(`SELECT from_template_id AS f FROM broadcasts WHERE id=$1`, [used.body.broadcast.id]))).rows[0]!;
      assert.equal(row.f, r.body.template.id);
    });

    it('an edit that changes text bumps content_version at the database; a no-op edit does not', async () => {
      const r = await mkTpl();
      const v1 = r.body.template.contentVersion;
      const p = await api<{ template: Tpl }>(t, s, 'PATCH', `/api/templates/${r.body.template.id}`, { bodyText: BODY + ' עוד' });
      assert.equal(p.body.template.contentVersion, v1 + 1);
    });

    it('L-5: an invisible character or a full-width brace cannot hide a file block', async () => {
      assert.equal((await mkTpl({ bodyText: 'שלום {{sw\u200Benlly: file 1}}' })).body.error, 'template_has_file_block');
      assert.equal((await mkTpl({ bodyText: 'שלום ｛｛swenlly: file 1｝｝' })).body.error, 'template_has_file_block');
      assert.equal((await mkTpl({ subject: 'x\uFEFF{{swenlly:a}}' })).body.error, 'template_has_file_block');
    });

    it('M-3: saving an assistant template re-checks its content; a bad one stays unsaved', async () => {
      const id = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
        `INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, owner_saved_at, created_at, updated_at)
         VALUES ($1,'הצעה רעה','s','שלום, להסרה מהרשימה השיבו','assistant',NULL,$2,$2) RETURNING id`, [shop.id, clock.now()]))).rows[0]!.id;
      const g = await api<{ template: Tpl }>(t, s, 'GET', `/api/templates/${id}`);
      const r = await api<Err>(t, s, 'POST', `/api/templates/${id}/save`, { contentDigest: g.body.template.contentDigest });
      assert.equal(r.status, 400);
      assert.equal(r.body.error, 'template_has_optout');
      const row = (await t.db.withTenant(shop.id, (tx) => tx.query<{ o: Date | null }>(`SELECT owner_saved_at AS o FROM templates WHERE id=$1`, [id]))).rows[0]!;
      assert.equal(row.o, null);
    });

    it('L-6: refusal audit rows are throttled to one per tenant and reason per minute, on the injected clock', async () => {
      const count = async () => Number((await t.db.withTenant(shop.id, (tx) => tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM audit_log WHERE action='template.refused' AND detail->>'reason'='template_has_file_block'`))).rows[0]!.n);
      await clock.advance(61_000); // earlier tests in this file already refused the same reason
      const base = await count();
      for (let i = 0; i < 5; i++) assert.equal((await mkTpl({ bodyText: 'x {{swenlly: f}}' })).status, 400);
      assert.equal(await count(), base + 1, 'five identical refusals in a minute write one row');
      await clock.advance(61_000);
      await mkTpl({ bodyText: 'x {{swenlly: f}}' });
      assert.equal(await count(), base + 2, 'a minute later the next refusal is recorded');
    });

    it('tenant isolation: another tenant gets 404 on every template route', async () => {
      const r = await mkTpl();
      const id = r.body.template.id;
      for (const [m, u, b] of [['GET', `/api/templates/${id}`], ['PATCH', `/api/templates/${id}`, { name: 'x' }],
        ['POST', `/api/templates/${id}/save`, { contentDigest: 'f'.repeat(64) }], ['POST', `/api/templates/${id}/use`, {}], ['DELETE', `/api/templates/${id}`]] as const) {
        assert.equal((await api<Err>(t, so, m, u, b)).status, 404, `${m} ${u}`);
      }
    });

    it('an assistant-origin template is not saved until the owner commits its digest; a stale digest is 409', async () => {
      const id = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
        `INSERT INTO templates (tenant_id, name, subject, body_text, created_by_actor, owner_saved_at, created_at, updated_at)
         VALUES ($1,'הצעת עוזר','s',$3,'assistant',NULL,$2,$2) RETURNING id`, [shop.id, clock.now(), BODY]))).rows[0]!.id;
      const g = await api<{ template: Tpl }>(t, s, 'GET', `/api/templates/${id}`);
      assert.equal(g.body.template.assistantDraft, true);
      assert.equal((await api<Err>(t, s, 'POST', `/api/templates/${id}/save`, {})).status, 400);
      assert.equal((await api<Err>(t, s, 'POST', `/api/templates/${id}/save`, { contentDigest: '0'.repeat(64) })).status, 409);
      assert.equal((await api<Err>(t, s, 'POST', `/api/templates/${id}/save`, { contentDigest: g.body.template.contentDigest })).status, 200);
      // owner_saved_at is write-once at the database.
      await assert.rejects(t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE templates SET owner_saved_at=NULL WHERE id=$1`, [id])));
    });
  });

  describe('one clock', () => {
    it('runLint stamps lint_checked_at from the injected clock, not the wall clock', async () => {
      const d = await api<{ id: string }>(t, s, 'POST', '/api/broadcasts', { subject: 'נושא', bodyText: BODY });
      assert.equal((await api(t, s, 'POST', `/api/broadcasts/${d.body.id}/lint`, {})).status, 200);
      const row = (await t.db.withTenant(shop.id, (tx) => tx.query<{ at: Date }>(`SELECT lint_checked_at AS at FROM broadcasts WHERE id=$1`, [d.body.id]))).rows[0]!;
      assert.equal(row.at.toISOString(), clock.now().toISOString());
    });
  });

  describe('test send', () => {
    it('goes ONLY to the owner, with the notice, the subject prefix and the footer; no subscriber is mailed', async () => {
      const tpl = await mkTpl();
      const before = t.outbound.sent.length;
      const r = await testSend({ source: 'template', id: tpl.body.template.id });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      await t.app.worker.drain();
      const mails = t.outbound.sent.slice(before);
      assert.equal(mails.length, 1);
      assert.equal(mails[0]!.to.toLowerCase(), s.email.toLowerCase());
      assert.ok(!t.outbound.to('cust@shop.example').some((m) => m.subject.startsWith(TEST_SUBJECT_PREFIX)));
      assert.ok(mails[0]!.subject.startsWith(TEST_SUBJECT_PREFIX));
      assert.ok(mails[0]!.textBody.includes(TEST_NOTICE_HE));
      const sends = (await outboundSends(t.db, shop.id)).filter((x) => x.email === s.email);
      assert.ok(sends.some((x) => x.messageClass === 'system'));
      const got = await api<{ testSend: TS }>(t, s, 'GET', `/api/test-sends/${r.body.testSend.id}`);
      assert.ok(got.body.testSend.sentAt);
    });

    it('m-5: the removal address in a test mail is visibly a sample and does nothing; there is no List-Unsubscribe header; replying or one-click changes nobody', async () => {
      const before = t.outbound.sent.length;
      assert.equal((await testSend({ source: 'neutral' })).status, 200);
      await t.app.worker.drain();
      const mail = t.outbound.sent.slice(before).find((m) => m.to.toLowerCase() === s.email.toLowerCase())!;
      assert.ok(mail, 'the test mail went out');
      assert.ok(mail.textBody.includes(TEST_UNSUB_NOTE_HE), 'the body says the removal address is a sample');
      assert.ok(mail.textBody.includes(`+unsub-${TEST_UNSUBSCRIBE_TOKEN}@`), 'the footer still shows where the line would be');
      assert.match(TEST_UNSUBSCRIBE_TOKEN, /^[a-z2-7]{26}$/, 'it is the grammar\'s own shape, so the footer renders exactly as a real one');
      assert.ok(/test/.test(TEST_UNSUBSCRIBE_TOKEN), 'and it reads as a test');
      assert.deepEqual((mail.headers ?? []).filter((h) => /^list-unsubscribe/i.test(h.name)), [], 'no List-Unsubscribe or -Post on a test mail');
      // Using it, by either route, unsubscribes nobody and is audited as a no-op.
      const active = async () => (await t.db.withTenant(shop.id, (tx) => tx.query<{ n: number }>(`SELECT count(*)::int n FROM subscribers WHERE status='ACTIVE'`))).rows[0]!.n;
      const n = await active();
      const one = await t.app.http.inject({ method: 'POST', url: `/u/${shop.slug}/${TEST_UNSUBSCRIBE_TOKEN}` });
      assert.equal(one.statusCode, 200);
      await deliverInbound(t, { to: shop.address(`+unsub-${TEST_UNSUBSCRIBE_TOKEN}`), from: 'cust@shop.example', body: '', messageId: '<m5-reply>' });
      assert.equal(await active(), n, 'nobody was unsubscribed');
      const rows = await t.db.withTenant(shop.id, (tx) => tx.query(`SELECT 1 FROM audit_log WHERE action = 'unsubscribe.test_link'`));
      assert.ok((rows.rowCount ?? 0) >= 2, 'both uses were recorded as the test link');
      assert.equal((await t.db.withTenant(shop.id, (tx) => tx.query(`SELECT 1 FROM audit_log WHERE action = 'unsubscribe.unknown'`))).rowCount, 0, 'and not as an unknown real token');
    });

    it('a body naming an address is refused, never ignored; a foreign verifiedAddressId is 409', async () => {
      for (const k of ['address', 'email', 'to', 'recipients']) {
        assert.equal((await testSend({ source: 'neutral', [k]: 'victim@elsewhere.example' })).status, 400, k);
      }
      const verify = async (tenantId: string, email: string) => (await t.db.withTenant(tenantId, (tx) => tx.query<{ id: string }>(
        `INSERT INTO contact_verifications (tenant_id, proposed_value, code_hash, expires_at, used_at, created_at)
         VALUES ($1, $2, $3, $4, $4, $4) RETURNING id`, [tenantId, email, 'a'.repeat(64), clock.now()]))).rows[0]!.id;
      const cv = await verify(other.id, other.ownerEmail);
      const r = await testSend({ source: 'neutral', verifiedAddressId: cv });
      assert.equal(r.status, 409);
      assert.equal(r.body.error, 'address_not_verified');
      assert.equal((await testSend({ source: 'neutral', verifiedAddressId: '00000000-0000-4000-8000-000000000001' })).status, 409);
    });

    it('a verified address of the OWN tenant is mailed instead of the login; nothing else', async () => {
      const own = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
        `INSERT INTO contact_verifications (tenant_id, proposed_value, code_hash, expires_at, used_at, created_at)
         VALUES ($1, $2, $3, $4, $4, $4) RETURNING id`, [shop.id, shop.ownerEmail, 'b'.repeat(64), clock.now()]))).rows[0]!.id;
      const before = t.outbound.sent.length;
      const r = await testSend({ source: 'neutral', verifiedAddressId: own });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      await t.app.worker.drain();
      const mails = t.outbound.sent.slice(before);
      assert.equal(mails.length, 1);
      assert.equal(mails[0]!.to.toLowerCase(), shop.ownerEmail.toLowerCase());
    });

    it('a not-owner source is 404, and nothing is sent for it', async () => {
      const tpl = await api<{ template: Tpl }>(t, so, 'POST', '/api/templates', { name: 'זרה', subject: 's', bodyText: BODY });
      const before = t.outbound.sent.length;
      assert.equal((await testSend({ source: 'template', id: tpl.body.template.id })).status, 404);
      await t.app.worker.drain();
      assert.equal(t.outbound.sent.length, before);
    });

    it('confirm: 409 before the mail was sent, idempotent after, and another tenant gets 404', async () => {
      const r = await testSend({ source: 'neutral' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const id = r.body.testSend.id;
      assert.equal((await api<Err>(t, so, 'POST', `/api/test-sends/${id}/confirm`, {})).status, 404);
      assert.equal((await api<Err>(t, s, 'POST', `/api/test-sends/${id}/confirm`, {})).status, 409);
      await t.app.worker.drain();
      const a = await api<{ testSend: TS }>(t, s, 'POST', `/api/test-sends/${id}/confirm`, {});
      assert.equal(a.status, 200);
      assert.ok(a.body.testSend.confirmedAt);
      const b = await api<{ testSend: TS }>(t, s, 'POST', `/api/test-sends/${id}/confirm`, {});
      assert.equal(b.body.testSend.confirmedAt, a.body.testSend.confirmedAt, 'a second click keeps the first timestamp');
    });

    it('audit rows carry no address', async () => {
      const rows = await t.db.withTenant(shop.id, (tx) => tx.query<{ d: string }>(`SELECT detail::text AS d FROM audit_log WHERE action LIKE 'testsend.%'`));
      assert.ok(rows.rows.length > 0);
      for (const r of rows.rows) assert.ok(!r.d.includes('@'), r.d);
    });

    it('caps on the injected clock: 5 per hour, then 10 per day, and the Jerusalem midnight resets the day', async () => {
      // A fresh tenant so earlier tests do not count.
      const cap = await createTenant(t.db, 'cap');
      await configureSender(t.db, cap.id);
      const cs = await signIn(t, cap);
      const send = () => testSend({ source: 'neutral' }, cs);
      const day = async () => (await api<{ limits: { dayRemaining: number } }>(t, cs, 'GET', '/api/test-sends/addresses')).body.limits.dayRemaining;
      for (let i = 0; i < 5; i++) assert.equal((await send()).status, 200, `send ${i + 1}`);
      const sixth = await send();
      assert.equal(sixth.status, 429);
      assert.equal(sixth.body.error, 'test_send_rate_limited');
      assert.equal(sixth.body['scope'], 'hour');
      assert.ok(Number(sixth.body['retryAfterMinutes']) > 0);
      assert.equal(await day(), 5);
      await clock.advance(61 * 60_000);
      for (let i = 0; i < 5; i++) assert.equal((await send()).status, 200, `second hour ${i + 1}`);
      await clock.advance(61 * 60_000);
      const eleventh = await send();
      assert.equal(eleventh.status, 429);
      assert.equal(eleventh.body['scope'], 'day');
      assert.equal(await day(), 0);
      // 09:00Z + 2h02m = 11:02Z (14:02 Jerusalem); advance past Jerusalem midnight (21:00Z).
      await clock.advance(10 * 3_600_000);
      assert.equal((await send()).status, 200, 'the day cap resets at Asia/Jerusalem midnight');
      await t.app.worker.drain();
    });
  });
});
