/** Invitations by API: who is never asked again under another spelling, how many a day, and when they stop by themselves. */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { assertDashboardMailRules, renderDashboardMail } from '../../src/domain/mail/dashboardMail.ts';
import { CONSENT, makeKey, v1 } from '../helpers/v1.ts';

type Invites = { pausedAt: string | null; pausedReason: string | null; usedToday: number; roomToday: number };

describe('invitations by API', () => {
  let t: TestApp, a: TestTenant, s: Session, clock: ManualClock, key: string, n = 0;
  before(async () => { clock = manualClock('2026-06-02T09:00:00.000Z'); t = await createTestApp({ label: 'apiinv', clock, env: { IMPORT_COMMIT_ENABLED: 'true' } }); });
  after(async () => { await t?.drop(); });
  // A fresh account for each: the day's counter and the pause belong to the account.
  beforeEach(async () => { a = await createTenant(t.db, `inv${++n}`); s = await signIn(t, a); await configureSender(t.db, a.id); key = (await makeKey(t, s, ['subscribers'])).secret; });

  const invite = (email: string) => v1(t, key, 'POST', '/subscribers', { email, consent: CONSENT });
  const code = async (email: string): Promise<unknown> => { const r = await invite(email); return r.body['error'] ?? r.body['result']; };
  const own = <T extends Record<string, unknown>>(sql: string, args: unknown[] = []) => t.db.withTenant(a.id, async (tx) => (await tx.query<T>(sql, args)).rows);
  const mailTo = (to: string) => t.outbound.sent.filter((m) => m.to === to);
  const invites = async () => (await api<{ invites: Invites }>(t, s, 'GET', '/api/api-keys')).body.invites;
  const used = (count: number) => t.db.withSystem((tx) => tx.query(`INSERT INTO rate_counters (scope_key, window_start, count) VALUES ($1, $2, $3) ON CONFLICT (scope_key, window_start) DO UPDATE SET count = $3`,
    [`form-tenant:${a.id}`, new Date((Math.floor(clock.epochMs() / 86_400_000) + 1) * 86_400_000), count]));
  const notices = () => t.outbound.sent.filter((m) => m.to === a.ownerEmail && m.tag === 'dashboard:api_invites_notice');
  const alerts = async (cls: string) => (await t.db.withSystem((tx) => tx.query(`SELECT 1 FROM jobs WHERE kind = 'send_operator_alert' AND tenant_id = $1 AND payload->>'class' = $2`, [a.id, cls]))).rowCount;
  /** What earlier invitations came to, on the row that counts it. */
  const history = async (numbers: Record<string, number>, over: { api?: boolean; daysAgo?: number } = {}) => {
    assert.equal(await code(`h${Math.floor(clock.epochMs() / 1000)}@reader.example`), 'invited');
    await own(`UPDATE import_batches SET ${Object.entries(numbers).map(([k, v]) => `${k} = ${v}`).join(', ')}, via_api = $3, committed_at = $2 WHERE tenant_id = $1 AND via_api`, [a.id, new Date(clock.epochMs() - (over.daysAgo ?? 2) * 86_400_000), over.api ?? true]);
  };

  it('whoever left, bounced or complained is refused under every spelling of their address, at every door', async () => {
    await subscribeAndConfirm(t, a, 'ruth@gmail.com');
    await deliverInbound(t, { to: a.address(), from: 'ruth@gmail.com', subject: 'הסר', body: 'הסר', messageId: '<bye>' });
    await own(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) VALUES ($1, 'dan+shop@reader.example', 'complaint', true, 'test'), ($1, 'old@reader.example', 'hard_bounce', false, 'test')`, [a.id]);
    const mails = t.outbound.sent.length;
    assert.equal(await code('ruth@gmail.com'), 'left_the_list');
    for (const e of ['ruth+1@gmail.com', 'r.u.th@gmail.com', 'Ruth+x+y@GoogleMail.com', 'dan@reader.example', 'dan+other@reader.example', 'old+2@reader.example']) assert.equal(await code(e), 'not_invitable', e);
    // The same people through the owner's own screen.
    const preview = await api<{ class: string }>(t, s, 'POST', '/api/subscribers/manual/preview', { email: 'r.uth+2@gmail.com' });
    assert.deepEqual([preview.status, preview.body.class], [200, 'not_invitable'], JSON.stringify(preview.body));
    await t.app.worker.drain(); await clock.advance(3_600_000); await t.app.worker.drain();
    assert.equal(t.outbound.sent.length, mails, 'nobody was written to');
    assert.equal((await own(`SELECT 1 FROM subscribers WHERE email::text LIKE '%+%'`)).length, 0);
    // "I did not ask" to one of the account's forms is an answer to the account.
    const form = (await own<{ id: string }>(`INSERT INTO signup_forms (tenant_id, name, token, draft, created_at, updated_at) VALUES ($1::uuid, 'x', translate(rpad(md5($1::uuid::text), 26, 'a'), '0189', 'wxyz'), '{}', $2, $2) RETURNING id`, [a.id, clock.now()]))[0]!.id;
    await own(`INSERT INTO signup_form_versions (tenant_id, form_id, version, content, created_at) VALUES ($1, $2, 1, '{}', $3)`, [a.id, form, clock.now()]);
    await own(`INSERT INTO signup_form_submissions (tenant_id, form_id, form_version, state, email, submitted_at, decided_at, expires_at) VALUES ($1, $2, 1, 'declined', 'gil@reader.example', $3, $3, $4)`, [a.id, form, clock.now(), new Date(clock.epochMs() + 86_400_000 * 100)]);
    assert.equal(await code('gil+3@reader.example'), 'not_invitable');
    // Refusing is all it is used for: another person with a similar name is somebody else, and so are dots outside Gmail.
    for (const e of ['ruthie@gmail.com', 'o.ld@reader.example']) assert.equal(await code(e), 'invited', e);
  });

  it('one open question to a mailbox, however its address is spelled', async () => {
    assert.equal(await code('noa@gmail.com'), 'invited'); await t.app.worker.drain();
    for (const e of ['noa+1@gmail.com', 'n.oa@gmail.com']) assert.equal(await code(e), 'not_invitable', e);
    await clock.advance(3_600_000); await t.app.worker.drain();
    assert.deepEqual([mailTo('noa@gmail.com').length, mailTo('noa+1@gmail.com').length], [1, 0]);
  });

  it('a day has a limit, shared with the account\'s forms; the owner and the operator hear before it is reached, once', async () => {
    await used(78);
    assert.equal(await code('d1@reader.example'), 'invited');
    await t.app.worker.drain(); assert.equal(notices().length, 0);
    for (const e of ['d2', 'd3']) assert.equal(await code(`${e}@reader.example`), 'invited');
    await t.app.worker.drain();
    assert.deepEqual([notices().length, await alerts('api.invites_near_limit')], [1, 1]);
    assert.match(notices()[0]!.subject, /כמעט הגעתם/);
    await used(99);
    assert.equal(await code('d4@reader.example'), 'invited');
    const over = await invite('d5@reader.example');
    assert.deepEqual([over.status, over.body['error']], [429, 'invite_limit']);
    assert.ok(Number(over.headers['retry-after']) > 3_600, String(over.headers['retry-after']));
    assert.deepEqual(await invites(), { pausedAt: null, pausedReason: null, usedToday: 100, roomToday: 100 });
    await clock.advance(24 * 3_600_000);
    assert.equal(await code('d5@reader.example'), 'invited', 'tomorrow there is room again');
  });

  it('people who confirm give the account more room, each of them once', async () => {
    assert.equal(await code('yes@gmail.com'), 'invited');
    await t.app.worker.drain(); await clock.advance(3_600_000); await t.app.worker.drain();
    const mail = mailTo('yes@gmail.com').at(-1)!;
    assert.equal((await invites()).roomToday, 100);
    await deliverInbound(t, { to: mail.replyTo!, from: 'yes@gmail.com', subject: 'כן', body: 'כן', messageId: '<yes>' });
    assert.equal((await own<{ status: string }>(`SELECT status::text AS status FROM subscribers WHERE email = 'yes@gmail.com'`))[0]!.status, 'ACTIVE');
    assert.equal((await invites()).roomToday, 104);
    // A "yes" to a list from a file is not the program's.
    assert.equal(await code('file@gmail.com'), 'invited'); await own(`UPDATE import_batches SET via_api = false WHERE tenant_id = $1 AND confirmed = 0`, [a.id]);
    await t.app.worker.drain(); await clock.advance(3_600_000); await t.app.worker.drain();
    await deliverInbound(t, { to: mailTo('file@gmail.com').at(-1)!.replyTo!, from: 'file@gmail.com', subject: 'כן', body: 'כן', messageId: '<yes2>' });
    assert.equal((await invites()).roomToday, 104);
  });

  for (const [reason, bad, fine] of [
    ['few_answers', { invites_sent: 60, confirmed: 5 }, { invites_sent: 60, confirmed: 6 }], ['complaints', { invites_sent: 100, confirmed: 90, complaints: 2 }, { invites_sent: 100, confirmed: 90, complaints: 1 }],
    ['declines', { invites_sent: 50, confirmed: 40, declined: 3, not_requested: 2 }, { invites_sent: 50, confirmed: 40, declined: 4 }], ['bounces', { invites_sent: 50, confirmed: 40, bounces: 5 }, { invites_sent: 50, confirmed: 40, bounces: 4 }],
  ] as const) it(`stops by itself on ${reason}, tells the owner and the operator, and starts again only when the owner says so`, async () => {
    await history(fine);
    assert.equal(await code('ok@reader.example'), 'invited', 'just under the line');
    await own(`UPDATE import_batches SET ${Object.entries(bad).map(([k, v]) => `${k} = ${v}`).join(', ')} WHERE tenant_id = $1 AND via_api AND invites_sent > 1`, [a.id]);
    const r = await invite('p1@reader.example');
    assert.deepEqual([r.status, r.body['error'], await code('p2@reader.example')], [409, 'invites_paused', 'invites_paused']);
    await t.app.worker.drain();
    assert.deepEqual([notices().length, await alerts('api.invites_paused'), (await invites()).pausedReason], [1, 1, reason]);
    assert.match(notices()[0]!.subject, /הפסקנו/);
    assert.equal((await own(`SELECT 1 FROM subscribers WHERE email::text LIKE 'p_@%'`)).length, 0);
    assert.equal((await api(t, s, 'POST', '/api/api-keys/invites/resume')).status, 200);
    assert.equal(await code('p1@reader.example'), 'invited', 'what came before is not held against it twice');
    assert.equal((await api(t, s, 'POST', '/api/api-keys/invites/resume')).status, 404);
  });

  it('is judged by its own invitations: not by a file\'s, not by last season\'s, and not by silence of one day', async () => {
    const bad = { invites_sent: 80, confirmed: 0, complaints: 9 };
    await history(bad, { api: false }); assert.equal(await code('q1@reader.example'), 'invited');
    await clock.advance(1000); await own(`UPDATE import_batches SET via_api = false WHERE tenant_id = $1`, [a.id]);
    await history(bad, { daysAgo: 31 }); assert.equal(await code('q2@reader.example'), 'invited');
    await clock.advance(1000); await own(`UPDATE import_batches SET via_api = false WHERE tenant_id = $1`, [a.id]);
    await history({ invites_sent: 80 }, { daysAgo: 0.5 }); assert.equal(await code('q3@reader.example'), 'invited');
  });

  it('its mails follow the rules of our mail to owners', () => {
    for (const reason of ['near_limit', 'few_answers', 'declines', 'bounces', 'complaints', 'other']) assert.deepEqual(assertDashboardMailRules(renderDashboardMail('api_invites_notice', { code: '', at: clock.now(), reason })), [], reason);
  });
});
