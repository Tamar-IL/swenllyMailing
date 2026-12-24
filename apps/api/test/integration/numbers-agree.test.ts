/**
 * One word, one number. A business with people in every state, some of whom also belong to another business, is read through every
 * surface that says "active", "waiting", "left", "recipients", "sent", "sent today" and "groups", and they have to agree.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { BILLING_ON, insertPlan, activate } from '../helpers/billing.ts';
import { composeBroadcast, configureSender, flushDeliveryEvents, postDeliveryEvents, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, endGroup, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { CONSENT, makeKey, v1 } from '../helpers/v1.ts';
import { runTool } from '../../src/domain/assistant/tools/registry.ts';
import type { CampaignPage } from '../../src/domain/dashboard/campaigns.ts';
import { composeDigest } from '../../src/domain/digest/compose.ts';
import { readDigestInput } from '../../src/domain/digest/read.ts';
import type { Report } from '../../src/domain/reports/service.ts';
import { manualClock } from '../../src/lib/clock.ts';

const DAY = 86_400_000;
/** Every surface's answer to one question, by its name, so a failure names the one that disagrees. */
const agree = (word: string, expected: unknown, said: Record<string, unknown>): void =>
  assert.deepEqual(said, Object.fromEntries(Object.keys(said).map((k) => [k, expected])), word);

describe('the numbers agree', () => {
  const clock = manualClock('2026-11-29T09:00:00.000Z');
  let t: TestApp, a: TestTenant, b: TestTenant, sa: Session, sb: Session, key: string, group: string, closed: string, all: string, toGroup: string, dayStart: Date;
  const p = (n: number): string => `p${n}@people.example`;
  const idOf = async (tenant: TestTenant, email: string): Promise<string> => t.db.withTenant(tenant.id, async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM subscribers WHERE email = $1::citext`, [email])).rows[0]!.id);
  const get = async <T,>(path: string, s = sa): Promise<T> => { const r = await api<T>(t, s, 'GET', path); assert.equal(r.status, 200, `${path} ${JSON.stringify(r.body)}`); return r.body; };
  const tool = async (name: string, args: unknown = {}): Promise<Record<string, any>> => {
    const r = await t.db.withAssistant(a.id, null, (tx) => runTool({ tx, tenantId: a.id, env: { clock, platformMailDomain: t.config.platformMailDomain, linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: [] } }, name, JSON.stringify(args)));
    assert.ok(r.ok, JSON.stringify(r)); return r.outcome.llm as Record<string, any>;
  };
  const send = async (tenant: TestTenant, subject: string, to?: string, isSelfTest = false): Promise<string> => {
    const { broadcast } = await composeBroadcast(t, tenant.id, { subject, isSelfTest, ...(to ? { audienceGroupId: to } : { everyone: !isSelfTest }) });
    await t.app.worker.drain();
    return broadcast.id;
  };
  const event = async (tenant: TestTenant, mailing: string, type: 'complaint' | 'hard_bounce', email: string): Promise<void> => {
    const m = await t.db.withTenant(tenant.id, async (tx) => (await tx.query<{ id: string }>(`SELECT provider_message_id AS id FROM broadcast_recipients WHERE broadcast_id = $1 AND email = $2::citext`, [mailing, email])).rows[0]!.id);
    await postDeliveryEvents(t, [{ providerEventId: `${type}-${email}`, type, email, occurredAt: clock.now(), providerMessageId: m, reason: null }]);
    await t.app.worker.drain();
  };

  before(async () => {
    t = await createTestApp({ label: 'numbers', clock, env: { ...BILLING_ON, IMPORT_COMMIT_ENABLED: 'true' } });
    a = await createTenant(t.db, 'alpha'); b = await createTenant(t.db, 'beta');
    const plan = await insertPlan(t, { maxActiveSubscribers: 100, periodBroadcastSends: 1000 });
    for (const x of [a, b]) { await configureSender(t.db, x.id); await activate(t, x.id, plan.id, clock.now(), new Date(clock.now().getTime() + 30 * DAY)); }
    sa = await signIn(t, a); sb = await signIn(t, b);
    key = (await makeKey(t, sa, ['read', 'subscribers'])).secret;
    for (let n = 1; n <= 9; n++) await subscribeAndConfirm(t, a, p(n), `a${n}`);
    // The same people at the other business, where things went otherwise.
    for (const n of [1, 2, 3, 7, 20, 21]) await subscribeAndConfirm(t, b, p(n), `b${n}`);
    // Waiting for a yes: two asked by mail, one was added by a program. And the owner trying it out, who is nobody.
    for (const n of [10, 11]) await deliverInbound(t, { to: a.address('+subscribe'), from: p(n), body: 'הצטרפות', messageId: `<w${n}>` });
    const added = await v1(t, key, 'POST', '/subscribers', { email: p(12), consent: CONSENT }); assert.ok(added.status < 300, JSON.stringify(added.body));
    await subscribeAndConfirm(t, a, a.ownerEmail, 'owner');
    group = (await api<{ group: { id: string } }>(t, sa, 'POST', '/api/groups', { name: 'צפת' })).body.group.id;
    closed = (await api<{ group: { id: string } }>(t, sa, 'POST', '/api/groups', { name: 'ישנה' })).body.group.id;
    const add: string[] = []; for (const n of [1, 2, 3, 4, 7, 8, 10]) add.push(await idOf(a, p(n)));
    for (const g of [group, closed]) {
      const seen = await api<{ reviewDigest: string }>(t, sa, 'POST', `/api/groups/${g}/members/preview`, { add, remove: [] });
      assert.equal((await api(t, sa, 'POST', `/api/groups/${g}/members`, { add, remove: [], reviewDigest: seen.body.reviewDigest })).status, 200);
    }
    assert.equal((await endGroup(t, sa, closed)).status, 200);
    await t.app.worker.drain(); await flushDeliveryEvents(t);
    await clock.advance(2 * DAY); dayStart = clock.now();

    all = await send(a, 'לכולם'); await flushDeliveryEvents(t);
    toGroup = await send(a, 'לצפת', group); await flushDeliveryEvents(t);
    await send(a, 'ניסיון של הבעלים', undefined, true); await flushDeliveryEvents(t);
    await send(b, 'של בטא'); await flushDeliveryEvents(t);
    await clock.advance(3_600_000);
    // After it: one marks spam, one bounces, one leaves, two are removed together, one leaves and comes back, one gives up waiting.
    await event(a, all, 'complaint', p(1)); await event(a, all, 'hard_bounce', p(2));
    const off = async (n: number) => assert.ok((await api(t, sa, 'POST', `/api/subscribers/${await idOf(a, p(n))}/unsubscribe`)).status < 300);
    await off(3); await off(6); await off(11);
    const filter = { selection: { ids: [await idOf(a, p(4)), await idOf(a, p(5))] } };
    const seen = await api<{ reviewDigest: string }>(t, sa, 'POST', '/api/subscribers/bulk/preview', { action: 'unsubscribe', ...filter });
    const done = await api(t, sa, 'POST', '/api/subscribers/bulk', { action: 'unsubscribe', ...filter, reviewDigest: seen.body.reviewDigest });
    assert.equal(done.status, 200, JSON.stringify([seen.body, done.body]));
    await subscribeAndConfirm(t, a, p(6), 'again');
    await t.app.worker.drain(); await flushDeliveryEvents(t);
    // The readers chose too: one takes a break, one gave up general updates, one left the topic their group is.
    const prefs = await api(t, sa, 'POST', '/api/preferences', { enabled: true, pause: true, topicsOnly: false, topics: [{ groupId: group, name: 'חדשות צפת', about: '' }] });
    assert.equal(prefs.status, 200, JSON.stringify(prefs.body));
    const chose = async (n: number, general: boolean, days: number | null) => t.db.withTenant(a.id, async (tx) => tx.query(
      `INSERT INTO preference_changes (tenant_id, subscriber_id, at, offered, general, paused_until, from_address, dmarc, their_words) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pass', '')`,
      [a.id, await idOf(a, p(n)), clock.now(), days === null ? [group] : [], general, days === null ? null : new Date(clock.now().getTime() + days * DAY), p(n)]));
    await chose(7, true, null); await chose(8, true, 30); await chose(9, false, null);
    await clock.advance(1000);
    // Active: 6, 7, 8, 9. Waiting: 10, 12. Left: 1, 3, 4, 5, 11. Bounced: 2.
  });
  after(async () => { await t?.drop(); });

  const digest = () => t.db.withTenant(a.id, (tx) => readDigestInput(tx, { start: new Date(clock.now().getTime() - DAY), end: new Date(clock.now().getTime() + 1) }, 'app.example/home'));
  const draft = async (to: string | null) => (await api<{ id: string }>(t, sa, 'POST', '/api/broadcasts', { subject: 'טיוטה', bodyText: 'גוף', audienceKind: to ? 'group' : 'all', audienceGroupId: to })).body.id;
  type Home = { counters: Record<'active' | 'pending' | 'unsubscribed' | 'bounced' | 'broadcastsSent30d', number>; actionStrip: { kind: string; count: number }[] };
  type People = { counts: Record<string, number>; total: number };
  type Billing = { usage: { activeSubscribers: { count: number }; sends: { sent: number; used: number } } };
  type Review = { audience: { sendable: number; excluded: Record<string, number> } };
  const everyActive = ({ audience: { sendable, excluded: x } }: Review): number => sendable + x['suppressed']! + x['paused']! + x['notChosen']!;
  type Mail = { paced: { sent: number; total: number }; outcomes: Record<string, number>; unsubscribes: { email: string }[]; unsubscribesTotal: number };

  it('active, waiting, removed and bounced', async () => {
    const home = await get<Home>('/api/home'), people = await get<People>('/api/subscribers'), report = await get<Report>('/api/reports'), bill = await get<Billing>('/api/billing');
    const review = await get<Review>(`/api/broadcasts/${await draft(null)}/review`), said = await tool('get_list_summary'), d = await digest();
    const viaApi = async (status: string) => (await v1<{ data: unknown[] }>(t, key, 'GET', `/subscribers?status=${status}`)).body.data.length;
    agree('active', 4, { home: home.counters.active, people: people.counts['ACTIVE'], tab: (await get<People>('/api/subscribers?status=ACTIVE')).total, reports: report.active, plan: bill.usage.activeSubscribers.count,
      sendDialog: everyActive(review), assistant: said['active'], digest: d.activeTotal, api: await viaApi('active') });
    // Four are active; the one on a break and the one without general updates stay active, and get nothing now.
    agree('recipients', 2, { sendDialog: review.audience.sendable });
    const { stats } = await get<{ stats: { paused: number; noGeneral: number } }>('/api/preferences');
    agree('on a break', 1, { sendDialog: review.audience.excluded['paused'], preferences: stats.paused });
    agree('without general updates', 1, { sendDialog: review.audience.excluded['notChosen'], preferences: stats.noGeneral });
    agree('waiting', 2, { home: home.counters.pending, people: people.counts['PENDING'], sendDialog: review.audience.excluded['pending'], assistant: said['pending'], digest: d.pendingTotal, api: await viaApi('pending') });
    agree('removed', 5, { home: home.counters.unsubscribed, people: people.counts['UNSUBSCRIBED'], sendDialog: review.audience.excluded['unsubscribed'], assistant: said['unsubscribed'], api: await viaApi('unsubscribed') });
    agree('bounced', 1, { home: home.counters.bounced, people: people.counts['BOUNCED'], sendDialog: review.audience.excluded['bounced'], assistant: said['bounced'], api: await viaApi('bounced') });
  });

  it('a group', async () => {
    const list = (await get<{ groups: { id: string; active: number; pending: number; members: number }[] }>('/api/groups')).groups, one = list.find((g) => g.id === group)!;
    const api1 = (await v1<{ data: { id: string; active: number; pending: number; people: number }[] }>(t, key, 'GET', '/groups')).body.data.find((g) => g.id === group)!;
    const review = await get<Review>(`/api/broadcasts/${await draft(group)}/review`), report = await get<Report>('/api/reports');
    const said = (await tool('list_groups'))['groups'].find((g: { group_id: string }) => g.group_id === group);
    agree('active in it', 2, { groups: one.active, page: (await get<{ group: { active: number } }>(`/api/groups/${group}`)).group.active, api: api1.active, sendDialog: everyActive(review), reports: report.groups.rows.find((g) => g.id === group)!.active,
      people: (await get<People>(`/api/subscribers?conditions=${encodeURIComponent(JSON.stringify([{ kind: 'group', op: 'in', groupId: group }]))}&status=ACTIVE`)).total });
    assert.deepEqual([review.audience.sendable, review.audience.excluded['paused'], review.audience.excluded['notChosen']], [0, 1, 1], 'one is on a break, and one left the topic');
    agree('waiting in it', 1, { groups: one.pending, api: api1.pending, sendDialog: review.audience.excluded['pending'] });
    agree('everyone in it', 7, { groups: one.members, api: api1.people, assistant: said.member_count });
    agree('how many groups', 1, { groups: list.length, assistant: (await tool('get_list_summary'))['groups'], reports: report.groups.rows.filter((g) => !g.archived).length });
    assert.deepEqual(report.groups.rows.filter((g) => g.archived).map((g) => g.id), [closed], 'an archived group is still there for its history, and says so');
  });

  it('who joined and who left', async () => {
    const r = await get<Report>('/api/reports'), d = await digest();
    // Ten joinings, because one person joined twice. The one who gave up waiting was never on the list, so nobody left it there.
    assert.deepEqual(r.growth.totals, { joined: 10, left: 5, bounced: 1 });
    agree('joined less left less bounced is active', r.active, { reports: r.growth.totals.joined - r.growth.totals.left - r.growth.totals.bounced });
    agree('left today', 5, { digest: d.newlyUnsubscribed, reports: r.growth.buckets.at(-1)!.left });
    agree('joined today', 1, { digest: d.newlyActive, reports: r.growth.buckets.at(-1)!.joined });
    agree('bounced today', 1, { digest: d.newlyBounced, reports: r.growth.buckets.at(-1)!.bounced, home: (await get<Home>('/api/home')).actionStrip.find((c) => c.kind === 'bounces')?.count });
    assert.match(composeDigest(d).lines.join('\n'), /5 נרשמים ירדו מהרשימה/);
  });

  it('one mailing: sent, arrived, bounced, spam, left', async () => {
    for (const [id, want] of [[all, { sent: 9, delivered: 8, bounced: 1, complained: 1, left: 4 }], [toGroup, { sent: 6, delivered: 6, bounced: 0, complained: 0, left: 3 }]] as const) {
      const page = await get<Mail>(`/api/broadcasts/${id}`), row = (await get<CampaignPage>('/api/campaigns?tab=sent')).rows.find((x) => x.id === id)!, r = (await get<Report>('/api/reports')).mailings.rows.find((x) => x.id === id)!;
      const out = (await v1<{ numbers: Record<string, number> }>(t, key, 'GET', `/mailings/${id}`)).body.numbers, said = (await tool('get_broadcast_report', { id }))['by_status'] as Record<string, number>;
      const listed = (await get<{ rows: (Mail & { id: string })[] }>('/api/broadcasts')).rows.find((x) => x.id === id)!;
      agree('sent', want.sent, { page: page.paced.sent, campaigns: row.results!.sent, reports: r.sent, api: out['sent'], list: listed.paced.sent, assistant: Object.values(said).reduce((x, y) => x + y, 0) });
      agree('arrived', want.delivered, { page: page.outcomes['delivered'], reports: r.delivered, list: listed.outcomes['delivered'], assistant: (said['delivered'] ?? 0) + (said['complained'] ?? 0) });
      agree('bounced', want.bounced, { page: page.outcomes['bounced'], campaigns: row.results!.bounced, reports: r.bounced, api: out['bounced'], assistant: said['bounced'] ?? 0 });
      agree('spam', want.complained, { page: page.outcomes['complained'], campaigns: row.results!.complained, reports: r.complained, api: out['complained'], assistant: said['complained'] ?? 0 });
      agree('left within a week of it', want.left, { page: page.unsubscribesTotal, pageList: page.unsubscribes.length, campaigns: row.results!.unsubscribed, reports: r.unsubscribed, api: out['unsubscribed_within_7_days'] });
    }
  });

  it('the mailings together, and what was sent today', async () => {
    const home = await get<Home>('/api/home'), r = await get<Report>('/api/reports'), page = await get<CampaignPage>('/api/campaigns?tab=sent'), bill = await get<Billing>('/api/billing');
    agree('mailings sent', 2, { home: home.counters.broadcastsSent30d, reports: r.mailings.total, campaigns: page.counts.sent, list: (await get<{ rows: { status: string }[] }>('/api/broadcasts')).rows.filter((x) => x.status === 'sent').length,
      api: (await v1<{ data: unknown[] }>(t, key, 'GET', '/mailings')).body.data.length, digest: (await digest()).broadcasts.length });
    agree('messages of mailings', 15, { reports: r.mailings.totals.sent, plan: bill.usage.sends.sent, used: bill.usage.sends.used });
    // Everything the business sent counts against the day, confirmations and notices too, and nothing of the other business: the two
    // of them and the platform's own mail are together exactly what the provider was handed.
    const used = async (s: Session) => (await get<{ usedToday: number }>('/api/sending-capacity', s)).usedToday;
    const nobody = await t.db.withSystem(async (tx) => Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM outbound_handoffs WHERE tenant_id IS NULL AND at >= $1`, [dayStart])).rows[0]!.n));
    const today = await used(sa);
    agree('sent today', t.outbound.sent.filter((m) => m.sentAt >= dayStart).length, { businesses: today + await used(sb) + nobody });
    assert.ok(today > 15, 'more than the mailings');
  });

  it('the other business, with some of the same people, has its own', async () => {
    const home = await get<Home>('/api/home', sb), r = await get<Report>('/api/reports', sb);
    agree('active', 6, { home: home.counters.active, people: (await get<People>('/api/subscribers', sb)).counts['ACTIVE'], reports: r.active, plan: (await get<Billing>('/api/billing', sb)).usage.activeSubscribers.count });
    assert.deepEqual([r.growth.totals, r.mailings.totals.sent, r.mailings.totals.unsubscribed, home.counters.broadcastsSent30d], [{ joined: 6, left: 0, bounced: 0 }, 6, 0, 1]);
  });
});
