/**
 * ACCOUNT — what a change in the settings does to the world outside the settings:
 *
 *   the sender's details   never change a message that was already approved without the owner saying so
 *   the owner's mails      each switch really stops its mail, and what an owner must know has no switch
 *   the leaving question   is asked after the removal is done, is only counted, and can never touch a person's status
 *   the bell               an alert is read when it was SHOWN, for one person in one business
 *   the time zone          moves the digest and nothing that is evidence
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, signInEditor, type Session } from '../helpers/dashboard.ts';
import { configureSender, flushDeliveryEvents, postDeliveryEvents, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { findTenantById, type TenantRow } from '../../src/domain/tenant/resolveAddress.ts';
import { noticeBroadcastOver, noticeBroadcastStuck, noticeImportDone, noticeSendingStopped, noticeTrouble } from '../../src/domain/mail/ownerNotices.ts';
import { sweepAutomations } from '../../src/domain/automations/service.ts';
import { findDueDigests } from '../../src/domain/digest/schedule.ts';
import { tenantSettingsPatch } from '../../src/domain/tenant/settings.ts';

const DAY = 86_400_000;
const OLD = 'חנות אור, רחוב הדקל 5';
const NEW = 'חנות אור, רחוב הזית 9';
type World = { t: TestApp; clock: ManualClock; shop: TestTenant; s: Session };
const world = async (label: string): Promise<World> => {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  const clock = manualClock('2026-11-10T09:00:00.000Z');   // a Tuesday morning, inside every sending window
  const t = await createTestApp({ label, clock });
  const shop = await createTenant(t.db, 'shop');
  await configureSender(t.db, shop.id, { senderIdentityLine: OLD });
  return { t, clock, shop, s: await signIn(t, shop) };
};
const call = <T = Record<string, unknown>>(w: World, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => api<T>(w.t, w.s, method, url, body);
/** Reviewed and approved the way the screen does it. */
const approve = async (w: World, subject: string, at?: Date): Promise<string> => {
  const d = (await call<{ id: string; contentDigest: string }>(w, 'POST', '/api/broadcasts', { subject, bodyText: 'שלום, הגיעו ספרים חדשים.' })).body;
  const r = await call<{ ok: boolean }>(w, 'POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest, ...(at ? { at: at.toISOString() } : { immediate: true }) });
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  return d.id;
};
const sentWith = (w: World, to: string, subject: string) => w.t.outbound.to(to).find((m) => m.subject.includes(subject));
const ownerMail = (w: World, words: string) => w.t.outbound.to(w.shop.ownerEmail).filter((m) => m.subject.includes(words));
const tenantOf = (w: World): Promise<TenantRow> => w.t.db.withSystem(async (tx) => (await findTenantById(tx, w.shop.id))!);

describe('ACCOUNT: the sender\'s details and messages that were already approved', () => {
  let w: World;
  before(async () => { w = await world('acctid'); await subscribeAndConfirm(w.t, w.shop, 'reader@x.example'); });
  after(async () => { await w?.t.drop(); });

  it('nothing is saved until the owner says what happens to them', async () => {
    const id = await approve(w, 'ראשון', new Date(w.clock.epochMs() + DAY));
    const r = await call<{ error: string; messages: { id: string; subject: string; kind: string }[] }>(w, 'PATCH', '/api/settings', { senderIdentityLine: NEW, phone: '03-1' });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'approved_messages_affected');
    assert.deepEqual(r.body.messages.map((m) => [m.id, m.kind]), [[id, 'broadcast']]);
    const now = (await call<{ settings: { senderIdentityLine: string; phone: string } }>(w, 'GET', '/api/settings')).body.settings;
    assert.deepEqual([now.senderIdentityLine, now.phone], [OLD, ''], 'not the line, and not the rest of the form either');
  });

  it('a change that no reader sees does not ask', async () => {
    assert.equal((await call(w, 'PATCH', '/api/settings', { phone: '03-1', website: 'shop.example', timezone: 'Europe/London' })).status, 200);
    assert.equal((await call(w, 'PATCH', '/api/settings', { timezone: 'Asia/Jerusalem' })).status, 200);
  });

  it('"keep": the approved message goes out with the details it was approved with; the next one has the new ones', async () => {
    assert.equal((await call(w, 'PATCH', '/api/settings', { senderIdentityLine: NEW, displayName: 'אור החדשה', approvedMessages: 'keep' })).status, 200);
    await w.clock.advance(DAY + 60_000); await w.t.app.worker.drain();
    const first = sentWith(w, 'reader@x.example', 'ראשון');
    assert.ok(first, 'the approved message was sent');
    assert.ok(first.textBody.includes(OLD) && !first.textBody.includes(NEW));
    assert.ok(!JSON.stringify(first.fromName).includes('אור החדשה'), 'the name in From is the approved one too');
    await approve(w, 'שני'); await w.t.app.worker.drain();
    const second = sentWith(w, 'reader@x.example', 'שני')!;
    assert.ok(second.textBody.includes(NEW) && !second.textBody.includes(OLD) && JSON.stringify(second.fromName).includes('אור החדשה'));
  });

  it('"update": the waiting message takes the new details, and it is on the record who decided', async () => {
    const id = await approve(w, 'שלישי', new Date(w.clock.epochMs() + DAY));
    assert.equal((await call(w, 'PATCH', '/api/settings', { senderIdentityLine: 'שורה שלישית', approvedMessages: 'update' })).status, 200);
    await w.clock.advance(DAY + 60_000); await w.t.app.worker.drain();
    assert.ok(sentWith(w, 'reader@x.example', 'שלישי')!.textBody.includes('שורה שלישית'));
    const log = await w.t.db.withTenant(w.shop.id, (tx) => tx.query<{ actor_user_id: string; detail: { messages: string[] } }>(`SELECT actor_user_id, detail FROM audit_log WHERE action = 'broadcast.approved_identity_updated'`));
    assert.deepEqual(log.rows.map((r) => [r.actor_user_id, r.detail.messages]), [[w.s.userId, [id]]]);
  });

  it('a waiting message can never lose its sender', async () => {
    const id = await approve(w, 'רביעי', new Date(w.clock.epochMs() + DAY));
    assert.equal((await call(w, 'PATCH', '/api/settings', { senderIdentityLine: ' ', approvedMessages: 'update' })).status, 400);
    assert.equal((await call(w, 'POST', `/api/broadcasts/${id}/cancel`)).status, 200);
  });

  it('details that changed between looking and approving: the approval is refused', async () => {
    const d = (await call<{ id: string; contentDigest: string }>(w, 'POST', '/api/broadcasts', { subject: 'חמישי', bodyText: 'שלום לכולם.' })).body;
    assert.equal((await call(w, 'PATCH', '/api/settings', { senderIdentityLine: 'שורה אחרת לגמרי' })).status, 200);
    assert.equal((await call(w, 'POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest, immediate: true })).status, 409);
  });

  it('an automation that is on asks too, by its name, and "keep" holds for people who join later', async () => {
    let a = (await call<{ automation: { id: string; reviewDigest: string } }>(w, 'POST', '/api/automations', { name: 'ברוכים', trigger: { kind: 'subscribed' } })).body.automation;
    a = (await call<{ automation: typeof a }>(w, 'POST', `/api/automations/${a.id}/steps`, { subject: 'שלום לכם', delayMinutes: 0, bodyText: 'ברוכים הבאים אל החנות.' })).body.automation;
    const on = await call<{ ok: boolean }>(w, 'POST', `/api/automations/${a.id}/activate`, { reviewDigest: a.reviewDigest });
    assert.equal(on.body.ok, true, JSON.stringify(on.body));
    const ask = await call<{ messages: { kind: string }[] }>(w, 'PATCH', '/api/settings', { senderIdentityLine: 'אחרי ההפעלה' });
    assert.equal(ask.status, 409); assert.deepEqual(ask.body.messages.map((m) => m.kind), ['automation']);
    assert.equal((await call(w, 'PATCH', '/api/settings', { senderIdentityLine: 'אחרי ההפעלה', approvedMessages: 'keep' })).status, 200);
    await w.clock.advance(60_000);
    await subscribeAndConfirm(w.t, w.shop, 'later@x.example');
    for (let i = 0; i < 3; i++) { await sweepAutomations(w.t.db, w.t.app.queue, w.clock.now(), { billingEnabled: false, onError: (_id, e) => { throw e; } }); await w.t.app.worker.drain(); }
    const got = sentWith(w, 'later@x.example', 'שלום לכם');
    assert.ok(got?.textBody.includes('שורה אחרת לגמרי') && !got.textBody.includes('אחרי ההפעלה'));
  });

  it('the preview is the footer of the real message, word for word', async () => {
    const line = 'תצוגה מול מציאות'; const extra = 'תודה שקראתם.';
    const shown = (await call<{ footer: string }>(w, 'GET', `/api/settings/footer?senderIdentityLine=${encodeURIComponent(line)}&unsubscribeIntro=${encodeURIComponent(extra)}`)).body.footer;
    assert.notEqual((await call<{ settings: { senderIdentityLine: string } }>(w, 'GET', '/api/settings')).body.settings.senderIdentityLine, line, 'looking saves nothing');
    assert.equal((await call(w, 'PATCH', '/api/settings', { senderIdentityLine: line, unsubscribeIntro: extra, approvedMessages: 'keep' })).status, 200);
    await approve(w, 'שישי'); await w.t.app.worker.drain();
    const real = sentWith(w, 'reader@x.example', 'שישי')!.textBody;
    const plain = (v: string) => v.replace(/unsub-[a-z0-9]+@/g, 'unsub-X@').replace(/\d{1,2}[./]\d{1,2}[./]\d{4}/g, 'DATE').trim();
    assert.ok(plain(real).endsWith(plain(shown)), `${plain(shown)}\n---\n${plain(real)}`);
  });
});

describe('ACCOUNT: the mails an owner gets', () => {
  let w: World;
  before(async () => { w = await world('acctmail'); for (const n of [1, 2, 3]) await subscribeAndConfirm(w.t, w.shop, `r${n}@x.example`); });
  after(async () => { await w?.t.drop(); });
  const set = async (patch: object) => assert.equal((await call(w, 'PATCH', '/api/settings', patch)).status, 200);

  it('a campaign that finished: on by default, off when switched off', async () => {
    await approve(w, 'אחד'); await w.t.app.worker.drain();
    assert.equal(ownerMail(w, 'הדיוור שלכם יצא').length, 1);
    await set({ notifyDone: false });
    await approve(w, 'שניים'); await w.t.app.worker.drain();
    assert.ok(sentWith(w, 'r1@x.example', 'שניים')); assert.equal(ownerMail(w, 'הדיוור שלכם יצא').length, 1);
  });

  it('new people: off by default; when on, one mail for the hour and not one for each person', async () => {
    assert.equal(ownerMail(w, 'לרשימה').length, 0, 'three people joined and nobody was told: that is the default');
    await set({ notifyNewSubscribers: true });
    await subscribeAndConfirm(w.t, w.shop, 'n1@x.example'); await subscribeAndConfirm(w.t, w.shop, 'n2@x.example');
    await w.t.app.worker.drain();
    assert.equal(ownerMail(w, 'לרשימה').length, 0, 'the hour is not over');
    await w.clock.advance(61 * 60_000); await w.t.app.worker.drain();
    assert.equal(ownerMail(w, 'לרשימה').length, 1);
    await subscribeAndConfirm(w.t, w.shop, 'n3@x.example'); await set({ notifyNewSubscribers: false });
    await w.clock.advance(61 * 60_000); await w.t.app.worker.drain();
    assert.equal(ownerMail(w, 'לרשימה').length, 1, 'switched off before the hour ended');
  });

  it('complaints: told from the second one, through the real webhook, and once a week at most', async () => {
    await flushDeliveryEvents(w.t);
    const sends = (await w.t.db.withTenant(w.shop.id, (tx) => tx.query<{ email: string; id: string }>(`SELECT DISTINCT ON (email) email::text AS email, provider_message_id AS id FROM outbound_sends WHERE broadcast_id IS NOT NULL ORDER BY email LIMIT 3`))).rows;
    for (const [i, s] of sends.entries()) {
      await postDeliveryEvents(w.t, [{ providerEventId: `c${i}`, type: 'complaint', email: s.email, occurredAt: w.clock.now(), providerMessageId: s.id, reason: null }]);
      await w.t.app.worker.drain();
      assert.equal(ownerMail(w, 'דואר זבל').length, i === 0 ? 0 : 1, `after complaint ${i + 1}`);
    }
  });

  it('MUST-KNOW: with every switch off, a failed send, a stuck send and a stopped business are still told; notices are not', async () => {
    await set({ notifyDone: false, notifyNewSubscribers: false, notifyImport: false, notifyTrouble: false, digestEnabled: false });
    const tenant = await tenantOf(w); const before = w.t.outbound.to(w.shop.ownerEmail).length;
    const at = new Date(w.clock.epochMs() + 30 * DAY); const b = { id: 'x1', subject: 'נושא' };
    await w.t.db.withTenant(w.shop.id, async (tx) => {
      const q = w.t.app.queue;
      await noticeBroadcastOver(tx, q, tenant, b, { sent: 5, failed: 0, skipped: 0 }, at);
      await noticeImportDone(tx, q, tenant, 'i1', 5, at);
      await noticeTrouble(tx, q, tenant, { sends: 100, hardBounces: 50, complaints: 9 }, at);
      await noticeBroadcastOver(tx, q, tenant, { ...b, id: 'x2' }, { sent: 0, failed: 3, skipped: 0 }, at);
      await noticeBroadcastStuck(tx, q, tenant, { ...b, id: 'x3' }, 2, at);
      await noticeBroadcastOver(tx, q, tenant, { ...b, id: 'x4' }, { sent: 5, failed: 2, skipped: 1 }, at);
      await noticeBroadcastOver(tx, q, tenant, { ...b, id: 'x5' }, { sent: 5, failed: 0, skipped: 1 }, at);
      await noticeSendingStopped(tx, q, tenant, { metric: 'complaint_rate', mail: 'mailings', count: 1, sends: 300 }, at);
    });
    await w.t.app.worker.drain();
    const subjects = w.t.outbound.to(w.shop.ownerEmail).slice(before).map((m) => m.subject).sort();
    assert.deepEqual(subjects, ['הדיוור שלכם לא הגיע ליעדו', 'הדיוור שלכם לא הגיע ליעדו', 'עצרנו את השליחה שלכם', 'חלק מהדיוור שלכם לא נשלח'].sort());
  });

  it('a switch that does not exist cannot be invented: must-knows have no key', async () => {
    const all = (await call<{ settings: Record<string, unknown> }>(w, 'GET', '/api/settings')).body.settings;
    assert.deepEqual(Object.keys(all).filter((k) => /^notify/.test(k)).sort(), ['notifyDone', 'notifyImport', 'notifyNewSubscribers', 'notifyTrouble']);
  });
});

describe('ACCOUNT: why people leave', () => {
  let w: World; let other: TestTenant; let os: Session;
  before(async () => {
    w = await world('acctwhy');
    for (const n of ['a', 'b', 'c', 'stay']) await subscribeAndConfirm(w.t, w.shop, `${n}@x.example`);
    other = await createTenant(w.t.db, 'other'); os = await signIn(w.t, other);
  });
  after(async () => { await w?.t.drop(); });
  const leave = async (who: string) => {
    const token = await w.t.db.withTenant(w.shop.id, async (tx) => (await tx.query<{ k: string }>(`SELECT unsubscribe_token AS k FROM subscribers WHERE email = $1::citext`, [`${who}@x.example`])).rows[0]!.k);
    await deliverInbound(w.t, { to: w.shop.address(`+unsub-${token}`), from: `${who}@x.example`, body: '', messageId: `<u-${who}>` });
  };
  const status = (who: string) => w.t.db.withTenant(w.shop.id, async (tx) => (await tx.query<{ s: string }>(`SELECT status::text AS s FROM subscribers WHERE email = $1::citext`, [`${who}@x.example`])).rows[0]!.s);
  const reply = (who: string, body: string, n: string) => deliverInbound(w.t, { to: w.shop.address(), from: `${who}@x.example`, body, messageId: `<r-${n}>` });
  const reasons = async (s = w.s) => (await api<{ reasons: { asking: boolean; counts: { reason: string; count: number }[] } }>(w.t, s, 'GET', '/api/reports')).body.reasons;
  const mailsTo = (who: string) => w.t.outbound.to(`${who}@x.example`).length;

  it('off by default: the confirmation asks nothing, and an answer nobody asked for is not counted', async () => {
    await leave('a');
    assert.equal(await status('a'), 'UNSUBSCRIBED');
    assert.ok(!w.t.outbound.to('a@x.example').at(-1)!.textBody.includes('השיבו במספר'));
    await reply('a', '1', '1');
    assert.equal((await reasons()).counts.reduce((n, c) => n + c.count, 0), 0);
  });

  it('on: the removal is done before the question is asked, and the mail says so', async () => {
    assert.equal((await call(w, 'PATCH', '/api/settings', { askReason: true })).status, 200);
    await leave('b');
    assert.equal(await status('b'), 'UNSUBSCRIBED', 'without any answer');
    const mail = w.t.outbound.to('b@x.example').at(-1)!;
    assert.match(mail.textBody, /ההסרה כבר בוצעה, ואין צורך לענות/);
  });

  it('an answer is counted once per person, the last one wins, changes no status and sends no mail', async () => {
    const before = mailsTo('b');
    await reply('b', '1', '2'); await reply('b', 'לא מתאים לי', '3');
    assert.deepEqual((await reasons()).counts.filter((c) => c.count > 0), [{ reason: 'not_relevant', count: 1 }]);
    assert.equal(await status('b'), 'UNSUBSCRIBED'); assert.equal(mailsTo('b'), before, 'no thank-you, no "are you sure"');
  });

  it('a person who is on the list cannot leave a reason, and their "1" removes nobody', async () => {
    await reply('stay', '1', '4');
    assert.equal(await status('stay'), 'ACTIVE');
    assert.equal((await reasons()).counts.find((c) => c.reason === 'too_many')!.count, 0);
  });

  it('coming back is still a word away, and a reason never stands in its way', async () => {
    await leave('c'); await reply('c', '3', '5'); await reply('c', 'הצטרפות', '6');
    assert.notEqual(await status('c'), 'UNSUBSCRIBED');
  });

  it('another business sees none of it', async () => {
    assert.equal((await reasons(os)).counts.reduce((n, c) => n + c.count, 0), 0);
    const rows = await w.t.db.withTenant(other.id, (tx) => tx.query(`SELECT 1 FROM unsubscribe_reasons`));
    assert.equal(rows.rows.length, 0, 'the table itself, under the other business\'s role');
    await assert.rejects(w.t.db.withTenant(other.id, (tx) => tx.query(
      `INSERT INTO unsubscribe_reasons (tenant_id, subscriber_id, reason, at) SELECT $1::uuid, gen_random_uuid(), 'other', now()`, [w.shop.id])), /row-level security/);
  });
});

describe('ACCOUNT: the bell and the clock', () => {
  let w: World; let editor: Session;
  type Bell = { items: { kind: string; latestAt: string; unread: boolean }[]; unread: number };
  before(async () => {
    w = await world('acctbell'); await subscribeAndConfirm(w.t, w.shop, 'p1@x.example'); await subscribeAndConfirm(w.t, w.shop, 'p2@x.example');
    editor = await signInEditor(w.t, w.shop);
    await approve(w, 'אחד'); await w.t.app.worker.drain(); w.t.outbound.drainEvents();
  });
  after(async () => { await w?.t.drop(); });
  const bounce = async (who: string) => {
    const id = (await w.t.db.withTenant(w.shop.id, (tx) => tx.query<{ id: string }>(`SELECT provider_message_id AS id FROM outbound_sends WHERE broadcast_id IS NOT NULL AND email = $1::citext`, [who]))).rows[0]!.id;
    await postDeliveryEvents(w.t, [{ providerEventId: `h-${who}`, type: 'hard_bounce', email: who, occurredAt: w.clock.now(), providerMessageId: id, reason: 'no such user' }]);
    await w.t.app.worker.drain(); await w.clock.advance(1000);
  };
  const bell = async (s = w.s) => (await api<Bell>(w.t, s, 'GET', '/api/notices')).body;
  const one = (b: Bell) => b.items.find((i) => i.kind === 'bounces');

  it('what was shown is read; what arrived meanwhile is new; each person has their own', async () => {
    await bounce('p1@x.example');
    const shown = one(await bell())!;
    assert.equal(shown.unread, true);
    await w.clock.advance(5 * 60_000); await bounce('p2@x.example');   // arrives while the bell is open
    const after = (await call<Bell>(w, 'POST', '/api/notices/seen', { shown: { bounces: shown.latestAt } })).body;
    assert.equal(one(after)!.unread, true, 'the second one was not on the screen');
    const all = (await call<Bell>(w, 'POST', '/api/notices/seen', { shown: { bounces: one(after)!.latestAt } })).body;
    assert.equal(one(all)!.unread, false);
    const theirs = one(await bell(editor));
    assert.ok(theirs === undefined || theirs.unread, 'the owner\'s reading is not the editor\'s');
  });

  it('nobody can mark the future as read', async () => {
    const r = await call<Bell>(w, 'POST', '/api/notices/seen', { shown: { bounces: '2099-01-01T00:00:00.000Z', made_up: '2099-01-01T00:00:00.000Z' } });
    assert.equal(r.status, 200);
    const kept = (await w.t.db.withTenant(w.shop.id, (tx) => tx.query<{ seen: Record<string, string> }>(`SELECT seen FROM notice_seen WHERE user_id = $1`, [w.s.userId]))).rows[0]!.seen;
    assert.ok(kept['bounces']! < '2027' && !('made_up' in kept), JSON.stringify(kept));
  });

  it('the digest hour is the hour of the business, and a zone that does not exist is refused', async () => {
    assert.equal((await call(w, 'PATCH', '/api/settings', { timezone: 'Mars/Olympus' })).status, 400);
    assert.equal((await call(w, 'PATCH', '/api/settings', { timezone: 'America/New_York', digestHourLocal: 8 })).status, 200);
    const due = async (iso: string) => (await w.t.db.withSystem((tx) => findDueDigests(tx, new Date(iso)))).some((d) => d.tenantId === w.shop.id);
    assert.equal(await due('2026-11-11T12:30:00Z'), false, '07:30 in New York');
    assert.equal(await due('2026-11-11T13:30:00Z'), true, '08:30 in New York');
    assert.equal((await call<{ tenant: { timezone: string } }>(w, 'GET', '/api/auth/me')).body.tenant.timezone, 'America/New_York', 'and the screens know it');
    assert.equal(tenantSettingsPatch({ timezone: 'x' })['timezone'], 'x');
  });
});
