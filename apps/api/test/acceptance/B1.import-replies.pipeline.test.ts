/**
 * B1 / R5 — what an imported person's reply does, through the REAL inbound pipeline.
 *
 * The gate this file must hold: a reply from an imported, unconfirmed person produces ZERO outbound
 * mail whatever they write, except that "כן" confirms them (a welcome follows). Every assertion is
 * on the JOBS QUEUE — a mail that was never enqueued cannot be sent, and "no mail went out" read off
 * a fake provider after the fact would also pass when the worker simply had not run yet.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { assertAudited, subscribers } from '../helpers/assertAudit.ts';
import { manualClock } from '../../src/lib/clock.ts';
import type { Session } from '../helpers/dashboard.ts';
import { commitList, importOwner, jobsAfter, lastJobId, sendAllInvites } from '../helpers/imports.ts';
import { enqueueMail } from '../../src/domain/mail/send.ts';

const emails = Array.from({ length: 10 }, (_, i) => `person${i}@lists.example`);

describe('B1: replies from imported, unconfirmed people (full pipeline)', () => {
  let t: TestApp; let shop: TestTenant; let owner: Session; let batchId: string;
  const tokens = new Map<string, string>();

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'b1replies', clock: manualClock() });
    shop = await createTenant(t.db, 'shop');
    owner = await importOwner(t, shop);
    batchId = (await commitList(t, owner, emails)).id;
    await sendAllInvites(t);
    for (const s of await subscribers(t.db, shop.id)) tokens.set(s.email, s.confirmToken ?? '');
  });
  after(async () => { await t?.drop(); });

  const statusOf = async (e: string) => (await subscribers(t.db, shop.id)).find((s) => s.email === e)?.status;
  const reply = (e: string, body: string, to = `+confirm-${tokens.get(e)}`, from = e) =>
    deliverInbound(t, { to: shop.address(to), from, body, messageId: `<r-${Math.random()}>` });

  it('the commit made 10 PENDING imported subscribers and mailed each exactly ONE invite', async () => {
    assert.equal((await subscribers(t.db, shop.id)).filter((s) => s.status === 'PENDING').length, 10);
    for (const e of emails) {
      const sent = t.outbound.to(e);
      assert.equal(sent.length, 1, `${e} must have received exactly one mail`);
      assert.match(sent[0]!.textBody, /לא ביקשתי/);
    }
  });

  it('"כן" confirms: ACTIVE, one welcome queued, nothing else', async () => {
    const e = emails[0]!; const mark = await lastJobId(t);
    await reply(e, 'כן');
    assert.equal(await statusOf(e), 'ACTIVE');
    const jobs = await jobsAfter(t, mark);
    assert.deepEqual(jobs.filter((j) => j.kind === 'send_mail').map((j) => j.template), ['welcome']);
    await assertAudited(t.db, 'import.confirmed', shop.id);
  });

  it('"לא ביקשתי" suppresses permanently and enqueues ZERO mail', async () => {
    const e = emails[1]!; const mark = await lastJobId(t);
    await reply(e, 'לא ביקשתי');
    assert.equal(await statusOf(e), 'UNSUBSCRIBED');
    assert.deepEqual((await jobsAfter(t, mark)).filter((j) => j.kind === 'send_mail'), []);
    const sup = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ reason: string; permanent: boolean }>(
      `SELECT reason::text, permanent FROM suppressions WHERE email = $1::citext`, [e])).rows[0]);
    assert.deepEqual(sup, { reason: 'not_requested', permanent: true });
  });

  it('"הסר" suppresses permanently (import_declined) with ZERO mail — no unsubscribe_ack', async () => {
    const e = emails[2]!; const mark = await lastJobId(t);
    await reply(e, 'הסר');
    assert.equal(await statusOf(e), 'UNSUBSCRIBED');
    assert.deepEqual((await jobsAfter(t, mark)).filter((j) => j.kind === 'send_mail'), []);
    const sup = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ reason: string; permanent: boolean }>(
      `SELECT reason::text, permanent FROM suppressions WHERE email = $1::citext`, [e])).rows[0]);
    assert.deepEqual(sup, { reason: 'import_declined', permanent: true });
  });

  it('an empty message to the +unsub address is a decline, zero mail', async () => {
    const e = emails[3]!; const mark = await lastJobId(t);
    const unsub = (await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ t: string }>(
      `SELECT unsubscribe_token AS t FROM subscribers WHERE email = $1::citext`, [e])).rows[0]!.t));
    await reply(e, '', `+unsub-${unsub}`);
    assert.equal(await statusOf(e), 'UNSUBSCRIBED');
    assert.deepEqual((await jobsAfter(t, mark)).filter((j) => j.kind === 'send_mail'), []);
  });

  it('anything else is IGNORED: no state change, no clarification mail, an audit row', async () => {
    for (const [i, body] of ['מה זה?', 'מי אתם', 'אולי', 'כן אבל תסירו אותי', 'הצטרפות'].entries()) {
      const e = emails[4 + i]!; const mark = await lastJobId(t);
      await reply(e, body);
      if (body === 'כן אבל תסירו אותי') assert.equal(await statusOf(e), 'PENDING');
      assert.equal(await statusOf(e), 'PENDING', `${body} must not change ${e}`);
      assert.deepEqual((await jobsAfter(t, mark)).filter((j) => j.kind === 'send_mail'), [], `${body} must not enqueue mail`);
    }
    await assertAudited(t.db, 'import.reply_ignored', shop.id);
  });

  it('a reply to the bare address from an imported person is also ignored (the subscribe keyword)', async () => {
    const e = emails[9]!; const mark = await lastJobId(t);
    await deliverInbound(t, { to: shop.address(''), from: e, body: 'הצטרפות', messageId: '<bare-1>' });
    assert.equal(await statusOf(e), 'PENDING');
    assert.deepEqual((await jobsAfter(t, mark)).filter((j) => j.kind === 'send_mail'), []);
  });

  it('a token is never the person: a confirm token replied to from ANOTHER address changes nothing', async () => {
    const e = emails[8]!; const mark = await lastJobId(t);
    await reply(e, 'לא ביקשתי', `+confirm-${tokens.get(e)}`, 'attacker@elsewhere.example');
    assert.equal(await statusOf(e), 'PENDING');
    assert.deepEqual((await jobsAfter(t, mark)).filter((j) => j.kind === 'send_mail'), []);
  });

  it('the enqueueMail interlock refuses every non-invite template to an imported unconfirmed person', async () => {
    const e = emails[9]!;
    for (const templateId of ['subscribe_confirmation', 'confirm_clarification', 'unsubscribe_ack', 'subscribe_already_active'] as const) {
      const id = await t.db.withTenant(shop.id, (tx) => enqueueMail(tx, t.app.queue, {
        templateId, to: e, tenantId: shop.id, replyTo: { kind: 'bare' }, at: t.clock.now().toISOString(), params: {} }));
      assert.equal(id, null, `${templateId} must be refused`);
    }
    await assertAudited(t.db, 'mail.refused_imported_pending', shop.id);
  });

  it('REGRESSION: a NON-imported pending subscriber still gets the ordinary clarification and confirm flow', async () => {
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'organic@example.com', body: 'הצטרפות', messageId: '<o-1>' });
    const tok = (await subscribers(t.db, shop.id)).find((s) => s.email === 'organic@example.com')!.confirmToken!;
    t.outbound.reset();
    await deliverInbound(t, { to: shop.address(`+confirm-${tok}`), from: 'organic@example.com', body: 'לא ביקשתי', messageId: '<o-2>' });
    assert.equal(t.outbound.to('organic@example.com').length, 1, 'an organic subscriber is still sent the one clarification');
    assert.equal(await statusOf('organic@example.com'), 'PENDING');
    await deliverInbound(t, { to: shop.address(`+confirm-${tok}`), from: 'organic@example.com', body: 'כן', messageId: '<o-3>' });
    assert.equal(await statusOf('organic@example.com'), 'ACTIVE');
  });

  it('the batch counters followed the replies (not_requested 1, declined 2, confirmed 1)', async () => {
    const row = await t.db.withTenant(shop.id, async (tx) => (await tx.query(
      `SELECT not_requested, declined, confirmed, invites_sent FROM import_batches WHERE id = $1`, [batchId])).rows[0]);
    assert.deepEqual(row, { not_requested: 1, declined: 2, confirmed: 1, invites_sent: 10 });
  });
});
