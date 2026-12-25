/**
 * TEAM — what the security review of the smaller roles found. Whose mailbox the business's own mail goes to, and what an editor
 * limited to one area, or a viewer, can read of a message that is not theirs. Everything over HTTP, with the real sweep and jobs.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, logIn, OWNER_PASSWORD, signIn, type Session } from '../helpers/dashboard.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createOwnerUser } from '../../src/domain/auth/login.ts';
import { sweepAutomations } from '../../src/domain/automations/service.ts';
import { API_ROUTES } from '../../src/http/routes.manifest.ts';
import { asksWhichMessage, mayReach } from '../../src/http/editorAccess.ts';

type Err = { error: string };
const READER = 'private.person@reader.example';
const CODE = /\b[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}\b/;

describe('TEAM: whose mailbox, and whose words', () => {
  let t: TestApp; let su: Awaited<ReturnType<typeof connectSuperuser>>; let shop: TestTenant; let elsewhere: TestTenant;
  let founder: Session; let second: Session; let flow = ''; let step = '';
  const clock = manualClock('2026-11-10T09:00:00.000Z');   // a Tuesday
  const holder = async (): Promise<string> => (await su.query<{ e: string }>(`SELECT owner_email::text AS e FROM tenants WHERE id = $1`, [shop.id])).rows[0]!.e;
  const person = async (email: string, role: string, areas: string[] | null = null): Promise<Session> => {
    const userId = await createOwnerUser(t.db, { tenantId: shop.id, email, password: OWNER_PASSWORD, displayName: email.split('@')[0]! });
    await su.query(`UPDATE tenant_members SET role = $3::tenant_role, areas = $4 WHERE tenant_id = $1 AND user_id = $2`, [shop.id, userId, role, areas]);
    return logIn(t, email, OWNER_PASSWORD, { userId, tenantId: shop.id });
  };
  const mailTo = (email: string, from = 0): string[] => t.outbound.sent.slice(from).filter((m) => m.to === email).map((m) => m.textBody ?? '');
  const tick = async (): Promise<void> => {
    await sweepAutomations(t.db, t.app.queue, clock.now(), { billingEnabled: false, restPause: true, onError: (_i, e) => { throw e; } }); await t.app.worker.drain();
  };
  /** Moves the business's own address the way the settings screen does. */
  const move = async (by: Session, to: string): Promise<{ status: number; error?: string }> => {
    const asked = await api<Err>(t, by, 'POST', '/api/settings/reply-to/request', { email: to });
    if (asked.status !== 200) return { status: asked.status, error: asked.body.error };
    await t.app.worker.drain();
    const code = /\b\d{6}\b/.exec(mailTo(to).at(-1)!)![0];
    const r = await api<Err>(t, by, 'POST', '/api/settings/reply-to/confirm', { code });
    return { status: r.status, error: r.body.error };
  };
  const invited = async (email: string, role: string): Promise<string> => {
    const r = await api(t, second, 'POST', '/api/team/invites', { email, role }); assert.equal(r.status, 200, JSON.stringify(r.body));
    await t.app.worker.drain(); return CODE.exec(mailTo(email).at(-1)!)![0];
  };

  before(async () => {
    t = await createTestApp({ label: 'teamreview', clock }); su = await connectSuperuser(t.database);
    shop = await createTenant(t.db, 'reviewshop', { ownerEmail: 'founder@team.example' }); await configureSender(t.db, shop.id);
    elsewhere = await createTenant(t.db, 'reviewother');
    founder = await signIn(t, shop, { email: 'founder@team.example' }); second = await signIn(t, shop, { email: 'second@team.example' });
    flow = (await api<{ automation: { id: string } }>(t, second, 'POST', '/api/automations', { name: 'סדרה', trigger: { kind: 'subscribed' } })).body.automation.id;
    for (const body of [{ kind: 'message', delayMinutes: 0, subject: 'STEP-SUBJECT', bodyText: 'STEP-WORDS' }, { kind: 'notify_owner', delayMinutes: 0, note: '' }]) {
      const r = await api(t, second, 'POST', `/api/automations/${flow}/steps`, body); assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    step = (await su.query<{ id: string }>(`SELECT id FROM broadcasts WHERE automation_id = $1`, [flow])).rows[0]!.id;
    const a = (await api<{ automation: { reviewDigest: string } }>(t, second, 'GET', `/api/automations/${flow}`)).body.automation;
    const on = await api(t, second, 'POST', `/api/automations/${flow}/activate`, { reviewDigest: a.reviewDigest, acknowledgeWarnings: true }); assert.equal(on.status, 200, JSON.stringify(on.body));
    await clock.advance(60_000);
    await subscribeAndConfirm(t, shop, READER); await tick(); await clock.advance(60_000); await tick();
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('the premise: the mail of the business names subscribers, and goes to its own address', () => {
    assert.ok(mailTo('founder@team.example').some((b) => b.includes(READER)), 'the notice of the automation');
  });

  it('F1: whoever holds the address of the business gets no smaller role and is not removed; another owner moves it with a code, and then can', async () => {
    const before = t.outbound.sent.length;
    for (const role of ['member', 'viewer', 'bookkeeper']) {
      const no = await api<Err>(t, second, 'PATCH', `/api/team/members/${founder.userId}`, { role }); assert.deepEqual([no.status, no.body.error], [409, 'owner_address'], role);
    }
    const gone = await api<Err>(t, second, 'DELETE', `/api/team/members/${founder.userId}`); assert.deepEqual([gone.status, gone.body.error], [409, 'owner_address']);
    const self = await api<Err>(t, founder, 'PATCH', `/api/team/members/${founder.userId}`, { role: 'viewer' }); assert.deepEqual([self.status, self.body.error], [409, 'owner_address']);
    assert.equal((await api(t, founder, 'GET', '/api/team')).status, 200, 'and nothing of it happened');
    assert.deepEqual(await move(second, 'second@team.example'), { status: 200, error: undefined });
    const view = await api<{ ownerAddress: string }>(t, second, 'PATCH', `/api/team/members/${founder.userId}`, { role: 'bookkeeper' });
    assert.deepEqual([view.status, view.body.ownerAddress], [200, 'second@team.example']);
    await clock.advance(3_600_000); await subscribeAndConfirm(t, shop, 'another.person@reader.example'); await tick(); await clock.advance(60_000); await tick();
    assert.ok(mailTo('second@team.example', before).some((b) => b.includes('another.person@reader.example')));
    assert.ok(!mailTo('founder@team.example', before).some((b) => b.includes('@reader.example')), 'nobody is named to the bookkeeper');
  });

  it('F1: it cannot be moved to somebody of the team who is not an owner, not even with a code sent while they were one', async () => {
    assert.deepEqual(await move(second, 'Founder@team.example'), { status: 409, error: 'address_not_an_owner' });
    const third = await signIn(t, shop, { email: 'third@team.example' });
    assert.equal((await api(t, second, 'POST', '/api/settings/reply-to/request', { email: 'third@team.example' })).status, 200); await t.app.worker.drain();
    const code = /\b\d{6}\b/.exec(mailTo('third@team.example').at(-1)!)![0];
    assert.equal((await api(t, second, 'PATCH', `/api/team/members/${third.userId}`, { role: 'viewer' })).status, 200);
    const no = await api<Err>(t, second, 'POST', '/api/settings/reply-to/confirm', { code }); assert.deepEqual([no.status, no.body.error], [409, 'address_not_an_owner']);
    assert.equal(await holder(), 'second@team.example');
    assert.equal((await api(t, second, 'PATCH', `/api/team/members/${third.userId}`, { role: 'owner' })).status, 200);
    assert.equal((await api(t, second, 'POST', '/api/settings/reply-to/confirm', { code })).status, 200, 'the same code, once they are an owner again');
    assert.deepEqual(await move(second, 'second@team.example'), { status: 200, error: undefined });
  });

  it('F1: an invitation is another way in: not sent, not shown and not accepted for the address of the business, and still good once it moved', async () => {
    // An address outside the team is the owner's own choice, proved by a code.
    const code = await invited('office@out.example', 'viewer'), joining = await invited('joiner@out.example', 'member');
    const outsider = await signIn(t, elsewhere, { email: 'joiner@out.example' });
    const accept = async (url: string, body: object) => { const r = await t.app.http.inject({ method: 'POST', url, headers: { 'x-swenlly-csrf': 'x' }, payload: body, remoteAddress: '10.9.8.7' }); return [r.statusCode, (r.json() as Err).error]; };
    const form = { email: 'office@out.example', code, password: OWNER_PASSWORD, displayName: 'משרד' };
    assert.equal((await move(second, 'office@out.example')).status, 200);
    assert.deepEqual(await accept('/api/auth/invite/check', form), [409, 'owner_address']);
    assert.deepEqual(await accept('/api/auth/invite/accept', form), [409, 'owner_address']);
    const again = await api<Err>(t, second, 'POST', '/api/team/invites', { email: 'office@out.example', role: 'viewer' }); assert.deepEqual([again.status, again.body.error], [409, 'owner_address']);
    assert.equal((await move(second, 'joiner@out.example')).status, 200);
    const joined = await api<Err>(t, outsider, 'POST', '/api/businesses/join', { code: joining }); assert.deepEqual([joined.status, joined.body.error], [409, 'owner_address']);
    assert.equal((await su.query(`SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND u.email::text LIKE '%@out.example'`, [shop.id])).rowCount, 0);
    assert.equal((await move(second, 'second@team.example')).status, 200);
    assert.equal((await api(t, outsider, 'POST', '/api/businesses/join', { code: joining })).status, 200);
    assert.deepEqual(await accept('/api/auth/invite/accept', form), [200, undefined]);
  });

  it('F2: a copy, a hand-over and a private name are asked about the message too: no step through the routes of a mailing', async () => {
    const camp = await person('camp@team.example', 'member', ['campaigns']);
    for (const [m, u, b] of [['POST', `/api/broadcasts/${step}/duplicate`, {}], ['POST', `/api/broadcasts/${step}/ready`, { contentVersion: 1 }], ['PATCH', `/api/campaigns/${step}`, { internalName: 'x' }]] as const) {
      const r = await api<Err>(t, camp, m, u, b); assert.deepEqual([r.status, r.body.error], [403, 'role_refused'], u);
    }
    // And every line about one message, so the next one added is not forgotten: it asks which, or it is a report.
    const REPORTS = ['GET /api/broadcasts/:id', 'GET /api/broadcasts/:id/preview'];
    for (const r of API_ROUTES.filter((x) => /^\/api\/(broadcasts|campaigns)\/:id/.test(x.url))) {
      const line = `${r.method} ${r.url}`; const who = { role: 'member', areas: ['campaigns', 'automations'] };
      if (mayReach(who, r.method, r.url)) assert.ok(REPORTS.includes(line) || asksWhichMessage(who, r.method, r.url), line);
    }
  });

  it('F3: words changed after an automation was switched off are not in the report, its picture or the reports of whoever does not write them; the numbers are', async () => {
    const [viewer, reports, camp, auto] = [await person('v3@team.example', 'viewer'), await person('r3@team.example', 'member', ['reports']), await person('c3@team.example', 'member', ['campaigns']), await person('a3@team.example', 'member', ['automations', 'reports'])];
    type R = { subject: string; bodyText: string; status: string; alreadyReceived: number; wordsHidden?: true };
    const read = async (s: Session) => (await api<R>(t, s, 'GET', `/api/broadcasts/${step}`)).body;
    assert.equal((await read(viewer)).bodyText, 'STEP-WORDS', 'while it is on, these are the approved words');
    assert.equal((await api(t, second, 'POST', `/api/automations/${flow}/pause`, {})).status, 200);
    const design = (await api<{ design: unknown }>(t, second, 'POST', '/api/design/from-text', { subject: 'NEW-WORDS', bodyText: 'NEW-WORDS' })).body.design;
    assert.equal((await api(t, auto, 'PATCH', `/api/broadcasts/${step}`, { subject: 'NEW-WORDS', design })).status, 200);
    const picture = async (s: Session) => { const r = await t.app.http.inject({ method: 'GET', url: `/api/broadcasts/${step}/preview`, headers: { cookie: s.cookie } }); return [r.statusCode, r.body.includes('NEW-WORDS')]; };
    const inReports = async (s: Session) => (await api<{ automations: { id: string; subject: string; sent: number }[] }>(t, s, 'GET', '/api/reports')).body.automations.map((x) => [x.id, x.subject, x.sent]);
    for (const [name, s] of [['viewer', viewer], ['reports', reports], ['campaigns', camp]] as const) {
      const r = await read(s);
      assert.deepEqual([r.subject, r.bodyText, r.wordsHidden, r.alreadyReceived], ['', '', true, 2], name);
      assert.ok(!JSON.stringify(r).includes('NEW-WORDS'), name);
      assert.deepEqual(await picture(s), [404, false], name);
      if (name !== 'campaigns') assert.deepEqual(await inReports(s), [[step, '', 2]], name);
    }
    for (const s of [second, auto]) {
      assert.match((await read(s)).subject, /NEW-WORDS/); assert.deepEqual(await picture(s), [200, true]);
      assert.match(String((await inReports(s))[0]![1]), /NEW-WORDS/);
    }
  });

  it('F4: a test goes to the login address of whoever works on THAT message, and is asked again when it is sent', async () => {
    const auto = await person('a4@team.example', 'member', ['automations']), camp = await person('c4@team.example', 'member', ['campaigns']);
    const draft = (await api<{ id: string }>(t, second, 'POST', '/api/broadcasts', { subject: 'דיוור', bodyText: 'שלום' })).body.id;
    const ask = (s: Session, id: string) => api<Err>(t, s, 'POST', `/api/broadcasts/${id}/test-to-me`, {});
    for (const [s, mine, notMine] of [[auto, step, draft], [camp, draft, step]] as const) {
      const from = t.outbound.sent.length;
      const ok = await ask(s, mine); assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal((await ask(s, notMine)).status, 403); await t.app.worker.drain();
      assert.equal(mailTo(s.email, from).length, 1, s.email);
    }
    assert.equal((await ask(auto, step)).status, 200);
    await su.query(`UPDATE tenant_members SET areas = '{campaigns}' WHERE user_id = $1`, [auto.userId]);
    const from = t.outbound.sent.length; await t.app.worker.drain(); assert.equal(mailTo(auto.email, from).length, 0);
  });

  it('F5: a draft that came back is news for whoever writes mailings, and not for whoever cannot open it', async () => {
    const camp = await person('c5@team.example', 'member', ['campaigns']), auto = await person('a5@team.example', 'member', ['automations']);
    const id = (await api<{ id: string }>(t, camp, 'POST', '/api/broadcasts', { subject: 'חוזר', bodyText: 'שלום' })).body.id;
    const contentVersion = (await api<{ contentVersion: number }>(t, camp, 'GET', `/api/broadcasts/${id}/review`)).body.contentVersion;
    assert.equal((await api(t, camp, 'POST', `/api/broadcasts/${id}/ready`, { contentVersion })).status, 200);
    assert.equal((await api(t, second, 'POST', `/api/broadcasts/${id}/return`, { note: 'לתקן' })).status, 200);
    const sees = async (s: Session) => [JSON.stringify((await api(t, s, 'GET', '/api/home')).body), JSON.stringify((await api(t, s, 'GET', '/api/notices')).body)].map((x) => x.includes('drafts_returned'));
    assert.deepEqual([await sees(camp), await sees(auto)], [[true, true], [false, false]]);
  });

  it('the map: whoever has the automations and not the subscribers builds with every kind of step, and no answer names a person', async () => {
    const auto = await person('a6@team.example', 'member', ['automations']);
    await api(t, second, 'POST', '/api/subscriber-fields', { name: 'עיר', kind: 'text' });
    const field = (await su.query<{ id: string }>(`SELECT id FROM subscriber_fields WHERE tenant_id = $1`, [shop.id])).rows[0]!.id;
    const sub = (await su.query<{ id: string }>(`SELECT id FROM subscribers WHERE email = $1`, [READER])).rows[0]!.id;
    await su.query(`INSERT INTO subscriber_field_values (tenant_id, field_id, subscriber_id, value_text, updated_at) VALUES ($1,$2,$3,'VALUE-OF-A-PERSON', now())`, [shop.id, field, sub]);
    await su.query(`UPDATE subscribers SET display_name = 'NAME-OF-A-PERSON' WHERE id = $1`, [sub]);
    const PEOPLE = /@reader\.example|OF-A-PERSON/;
    assert.match(JSON.stringify((await api(t, second, 'GET', `/api/subscribers/${sub}`)).body), PEOPLE, 'the search is not blind');
    const made: string[] = [flow];
    for (const trigger of [{ kind: 'field_set', fieldId: field, value: null }, { kind: 'quiet', days: 30 }]) {
      const r = await api<{ automation: { id: string } }>(t, auto, 'POST', '/api/automations', { name: trigger.kind, trigger }); assert.equal(r.status, 200, JSON.stringify(r.body)); made.push(r.body.automation.id);
    }
    for (const b of [{ kind: 'set_field', fieldId: field, value: 'א' }, { kind: 'clear_field', fieldId: field }, { kind: 'notify_owner', note: 'שימו לב' }]) {
      const r = await api(t, auto, 'POST', `/api/automations/${made[2]}/steps`, { delayMinutes: 0, ...b }); assert.equal(r.status, 200, `${b.kind} ${JSON.stringify(r.body)}`); assert.ok(!PEOPLE.test(JSON.stringify(r.body)));
    }
    const urls = made.flatMap((x) => [`/api/automations/${x}`, `/api/automations/${x}/trial`]);
    for (const u of [...urls, '/api/automations', '/api/subscriber-fields', '/api/groups', '/api/home', '/api/notices', `/api/broadcasts/${step}`]) {
      const r = await api(t, auto, 'GET', u); assert.equal(r.status, 200, u); assert.ok(!PEOPLE.test(JSON.stringify(r.body)), u);
    }
    for (const x of made) assert.equal((await api(t, auto, 'GET', `/api/automations/${x}/trial?subscriberId=${sub}`)).status, 403);
    // Which form starts it is the owner's to choose, and the list of forms is theirs too.
    assert.equal((await api(t, auto, 'GET', '/api/forms')).status, 403);
  });
});
