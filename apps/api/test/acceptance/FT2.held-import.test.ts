/**
 * The first import of a trial account (billing §5.4 holds it until we approve the account).
 *
 *   - the owner's click is KEPT, with the digest of what they saw, and the operator hears that somebody waits;
 *   - the approval runs exactly that import, by itself, once, and one mail says so;
 *   - anything that changed since, or an asker who is no longer an owner, sends NOTHING: the owner is asked again;
 *   - nobody is told apart as "waiting for confirmation" before their invitation left (migration 0430).
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { getBatch, HOUR, mapEmailColumn, pasteBatch, readyBody, type BatchView } from '../helpers/imports.ts';
import { attachPaymentMethod, approveTrialSends, startPlan } from '../../src/domain/billing/renewal.ts';
import { billingDeps, insertPlan } from '../helpers/billing.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

type Held = BatchView & {
  waitingForApprovalSince: string | null;
  invites: { plan: { first: number; later: number; laterAfterHours: number } | null; notInvited: number; nextInviteAt: string | null };
};
const apps: TestApp[] = [];
after(async () => { for (const a of apps) await a.drop(); });

async function boot(label: string, env: Record<string, string> = { BILLING_ENABLED: 'true' }) {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  const t = await createTestApp({ label, clock: manualClock(), env });
  apps.push(t);
  const shop = await createTenant(t.db, 'shop');
  return { t, shop, owner: await signIn(t, shop), clock: t.clock as ManualClock };
}
/** The owner saves a list and clicks "import", and is told it waits. */
async function clicked(t: TestApp, s: Session, emails: readonly string[]): Promise<Held> {
  const staged = await pasteBatch(t, s, emails);
  const mapped = await mapEmailColumn(t, s, staged.id);
  const ready = await api<BatchView>(t, s, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
  const c = await api(t, s, 'POST', `/api/imports/${staged.id}/commit`, { reviewDigest: ready.body.reviewDigest });
  assert.equal(c.status, 409); assert.match(JSON.stringify(c.body), /trial_review_pending/);
  await t.app.worker.drain();
  return held(t, s, staged.id);
}
const held = async (t: TestApp, s: Session, id: string) => (await getBatch(t, s, id)) as Held;
const approve = async (t: TestApp, shop: TestTenant) => { await approveTrialSends(t.db, shop.id, 'ops-test', t.clock.now()); await t.app.worker.drain(); };
const ownerMail = (t: TestApp, shop: TestTenant, re: RegExp) => t.outbound.to(shop.ownerEmail).filter((m) => re.test(m.subject));
const actions = async (t: TestApp, shop: TestTenant, a: string) => (await auditRows(t.db, shop.id)).filter((r) => r.action === a);
const FIVE = ['a', 'b', 'c', 'd', 'e'].map((x) => `${x}@held.example`);

describe('a held import goes on by itself when the account is approved', () => {
  it('keeps the click, sends nothing before the approval, then runs exactly that import and tells the owner once', async () => {
    const { t, shop, owner, clock } = await boot('heldgo');
    const b = await clicked(t, owner, FIVE);
    assert.equal(b.status, 'ready'); assert.equal(b.waitingForApprovalSince, clock.now().toISOString());
    assert.equal((await subscribers(t.db, shop.id)).length, 0, 'nobody is added while it waits');

    await clock.advance(20 * HOUR); await t.app.worker.drain();
    assert.equal((await subscribers(t.db, shop.id)).length, 0, 'and time alone changes nothing');

    await approve(t, shop);
    const s2 = await signIn(t, shop);
    const after = await held(t, s2, b.id);
    assert.equal(after.status, 'committed'); assert.equal(after.waitingForApprovalSince, null);
    assert.equal(after.reviewDigest, b.reviewDigest, 'the very list the owner approved');
    assert.deepEqual((await subscribers(t.db, shop.id)).map((x) => x.status), FIVE.map(() => 'PENDING'), 'asked, never put on the list');
    const committed = await actions(t, shop, 'import.committed');
    assert.equal(committed.length, 1); assert.ok((committed[0]!.detail as Record<string, unknown>)['askedAt'], 'the record says when they clicked');
    assert.equal(ownerMail(t, shop, /החשבון אושר, וההזמנות יוצאות/).length, 1);
    assert.equal(ownerMail(t, shop, /ייבוא/).length, 0, 'one mail about it, not two');

    await approve(t, shop);                                                  // the operator presses twice
    assert.equal(t.outbound.to(shop.ownerEmail).filter((m) => /אושר/.test(m.subject)).length, 1);
    await clock.advance(1 * HOUR); await t.app.worker.drain();
    assert.equal(t.outbound.to('a@held.example').length, 1, 'the invitation, once');
  });

  it('a list that changed while it waited sends nothing: the click is forgotten and the owner is asked again', async () => {
    const { t, shop, owner } = await boot('heldchg');
    const b = await clicked(t, owner, FIVE);
    // Between the click and the approval one of the five became a person nobody may write to.
    await t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent) VALUES ($1,'c@held.example','complaint',true)`, [shop.id]));
    await approve(t, shop);
    const after = await held(t, owner, b.id);
    assert.equal(after.status, 'ready'); assert.equal(after.waitingForApprovalSince, null); assert.notEqual(after.reviewDigest, b.reviewDigest);
    assert.equal((await subscribers(t.db, shop.id)).length, 0);
    assert.equal(ownerMail(t, shop, /מחכה לכם/).length, 1);
    assert.equal((await actions(t, shop, 'import.commit_ask_dropped'))[0]!.detail.reason, 'review_changed');
    // The owner looks at the four that are left and approves them.
    const again = await api(t, owner, 'POST', `/api/imports/${b.id}/commit`, { reviewDigest: after.reviewDigest });
    assert.equal(again.status, 202); await t.app.worker.drain();
    assert.equal((await subscribers(t.db, shop.id)).length, 4);
  });

  it('a click by somebody who is no longer an owner is not used', async () => {
    const { t, shop, owner } = await boot('heldown');
    const b = await clicked(t, owner, FIVE);
    await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE import_batches SET commit_asked_by = NULL WHERE id = $1`, [b.id]));   // their account is gone
    await approve(t, shop);
    assert.equal((await held(t, owner, b.id)).status, 'ready');
    assert.equal((await actions(t, shop, 'import.commit_ask_dropped'))[0]!.detail.reason, 'not_owner');
    assert.equal((await subscribers(t.db, shop.id)).length, 0);
  });

  it('a list saved WITHOUT the click stays saved, and the mail only says the account is approved', async () => {
    const { t, shop, owner } = await boot('heldnot');
    const staged = await pasteBatch(t, owner, FIVE);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    await api(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    await approve(t, shop);
    assert.equal((await held(t, owner, staged.id)).status, 'ready');
    assert.equal((await subscribers(t.db, shop.id)).length, 0);
    assert.equal(ownerMail(t, shop, /^החשבון שלכם אושר$/).length, 1);
  });

  it('taking a plan opens the account too', async () => {
    const { t, shop, owner, clock } = await boot('heldplan');
    const b = await clicked(t, owner, FIVE);
    const plan = await insertPlan(t, { maxActiveSubscribers: 50, periodBroadcastSends: 100 });
    const actor = { type: 'operator', name: 'ops-test' } as const;
    await attachPaymentMethod(t.db, shop.id, { provider: 'fake', paymentMethodRef: 'pm_ok', label: 'Visa ····1234', customerRef: 'cus_1' }, actor);
    const r = await startPlan(billingDeps(t), shop.id, plan.code, clock.now(), actor);
    assert.ok(r.ok, JSON.stringify(r));
    await t.app.worker.drain();
    assert.equal((await held(t, owner, b.id)).status, 'committed');
  });

  it('a broadcast that meets the same wait, and a single address, alert the operator too', async () => {
    const { t, shop, owner, clock } = await boot('heldalrt');
    const alerts = () => t.db.withSystem(async (tx) => (await tx.query(`SELECT 1 FROM jobs WHERE kind = 'send_operator_alert' AND payload->>'class' = 'account.awaiting_trial_approval'`)).rowCount);
    assert.equal(await alerts(), 0);
    const pv = await api<{ commitAvailable: boolean }>(t, owner, 'POST', '/api/subscribers/manual/preview', { email: 'one@held.example' });
    assert.equal(pv.body.commitAvailable, false);
    assert.equal(await alerts(), 1);

    await clock.advance(12 * HOUR);
    const s2 = await signIn(t, shop);
    await configureSender(t.db, shop.id); await subscribeAndConfirm(t, shop, 'reader@held.example');
    const d = (await api<{ id: string; contentDigest: string }>(t, s2, 'POST', '/api/broadcasts', { subject: 'שלום', bodyText: 'גוף ההודעה' })).body;
    const before = await alerts();
    const r = await api<{ ok: boolean; reason: string }>(t, s2, 'POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest });
    assert.equal(r.body.reason, 'trial_review_pending', JSON.stringify(r.body));
    assert.equal(await alerts(), before! + 1);
  });
});

describe('the pace of the first invitations is what the screen says', () => {
  it('three people: one now, two after a day; the two are "not invited yet", with the time, and are not counted as asked', async () => {
    const { t, shop, owner, clock } = await boot('pace', {});
    const staged = await pasteBatch(t, owner, FIVE.slice(0, 3));
    const mapped = (await mapEmailColumn(t, owner, staged.id)) as Held;
    assert.deepEqual(mapped.invites.plan, { first: 1, later: 2, laterAfterHours: 24 }, 'said before the click');
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    await api(t, owner, 'POST', `/api/imports/${staged.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    const start = clock.now().getTime();
    await t.app.worker.drain(); await clock.advance(1 * HOUR); await t.app.worker.drain();
    assert.equal(FIVE.filter((e) => t.outbound.to(e).length > 0).length, 1);

    const b = await held(t, owner, staged.id);
    assert.equal(b.invites.notInvited, 2);
    assert.ok(Math.abs(new Date(b.invites.nextInviteAt!).getTime() - start - 24 * HOUR) < HOUR);
    const list = (await api<{ rows: { status: string; inviteDueAt: string | null }[] }>(t, owner, 'GET', '/api/subscribers?status=PENDING')).body.rows;
    assert.deepEqual(list.map((r) => r.inviteDueAt !== null).sort(), [false, true, true]);
    assert.equal((await api<{ counters: { pending: number; notInvited: number } }>(t, owner, 'GET', '/api/home')).body.counters.notInvited, 2);
    const clean = (await api<{ pending: number }>(t, owner, 'GET', '/api/subscribers/cleanup')).body;
    assert.equal(clean.pending, 1, 'only those who were asked can be told they did not answer');

    await clock.advance(25 * HOUR); await t.app.worker.drain();
    const s2 = await signIn(t, shop);
    const done = await held(t, s2, staged.id);
    assert.equal(done.invites.notInvited, 0); assert.equal(done.progress.invitesSent, 3);
  });
});
