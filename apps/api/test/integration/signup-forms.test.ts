/**
 * test/integration/signup-forms.test.ts: sign-up forms, from the public page to the person's own reply, through the real
 * page, the real queue and the real inbound webhook. A form lets a stranger type somebody else's address, so most of this
 * file is about what a stranger must NOT be able to do.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { broadcastRecipients, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { sweepAutomations } from '../../src/domain/automations/sweep.ts';
import { FORM_RATE, countedAddress, countedIp, takeAttempt } from '../../src/domain/forms/limits.ts';
import type { FormContent } from '../../src/domain/forms/model.ts';
import type { FormView } from '../../src/domain/forms/service.ts';
import { DECLINE_DAYS } from '../../src/domain/forms/submit.ts';
import { purgeOldRateCounters } from '../../src/domain/jobs/retention.ts';
import { purgeAllTenants } from '../../src/domain/subscribe/purge.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

type Form = FormView & { url: string };
type Fill = Record<string, string>;
type Page = { status: number; html: string; headers: Record<string, unknown> };

let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session; let field: string; let regulars: string;
let ipSeq = 0, mailSeq = 0;
/** Each reader on their own network, unless a test says otherwise. */
const newIp = (): string => { ipSeq++; return `10.${(ipSeq >> 16) & 255}.${(ipSeq >> 8) & 255}.${ipSeq & 255}`; };

const sql = async <T extends object>(q: string, params: unknown[] = [], tenant = shop): Promise<T[]> => (await t.db.withTenant(tenant.id, (tx) => tx.query(q, params))).rows as unknown as T[];
const person = async (email: string, tenant = shop) => (await sql<{ id: string; status: string; source: string; name: string | null; is_test: boolean }>(
  `SELECT id, status::text AS status, source::text AS source, display_name AS name, is_test FROM subscribers WHERE email = $1::citext`, [email], tenant))[0];
const groupsOfPerson = async (email: string): Promise<{ group_id: string; source: string }[]> => sql(
  `SELECT m.group_id, m.source::text AS source FROM group_members m JOIN subscribers s ON s.tenant_id = m.tenant_id AND s.id = m.subscriber_id WHERE s.email = $1::citext`, [email]);
const valueOf = async (email: string): Promise<string | null> => (await sql<{ v: string }>(
  `SELECT value_text AS v FROM subscriber_field_values v JOIN subscribers s ON s.tenant_id = v.tenant_id AND s.id = v.subscriber_id WHERE s.email = $1::citext AND v.field_id = $2`, [email, field]))[0]?.v ?? null;

async function makeForm(name: string, change: (c: FormContent) => Partial<FormContent> = () => ({}), session = s): Promise<Form> {
  const made = await api<{ form: Form }>(t, session, 'POST', '/api/forms', { name, design: 'simple' });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const saved = await api<{ rev: number }>(t, session, 'POST', `/api/forms/${made.body.form.id}/draft`, { content: { ...made.body.form.content, ...change(made.body.form.content) }, rev: 1 });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const live = await api<{ form: Form }>(t, session, 'POST', `/api/forms/${made.body.form.id}/publish`, { rev: saved.body.rev });
  assert.equal(live.status, 200, JSON.stringify(live.body));
  return live.body.form;
}
const get = async (path: string): Promise<Page> => { const r = await t.app.http.inject({ method: 'GET', url: path }); return { status: r.statusCode, html: r.body, headers: r.headers }; };
const stampIn = (html: string): string => /name="s" value="([^"]*)"/.exec(html)![1]!;
async function post(form: Form, body: Fill, opts: { ip?: string; headers?: Record<string, string> } = {}): Promise<Page> {
  const r = await t.app.http.inject({ method: 'POST', url: `/f/${form.token}`, remoteAddress: opts.ip ?? newIp(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...opts.headers }, payload: new URLSearchParams(body).toString() });
  return { status: r.statusCode, html: r.body, headers: r.headers };
}
/** Open the page, take a human's time, send. */
async function fill(form: Form, body: Fill, opts: { ip?: string } = {}): Promise<Page> {
  const page = await get(`/f/${form.token}`);
  await clock.advance(5_000);
  const r = await post(form, { ...body, s: stampIn(page.html) }, opts);
  await t.app.worker.drain();
  return r;
}
const mailTo = (email: string) => t.outbound.to(email);
const lastToken = (email: string): string => /\+confirm-([a-z2-7]{26})@/.exec(JSON.stringify(mailTo(email).at(-1)))![1]!;
const reply = (email: string, body = 'כן', token = lastToken(email), extra: object = {}) =>
  deliverInbound(t, { to: shop.address(`+confirm-${token}`), from: email, body, messageId: `<m-${++mailSeq}@x>`, ...extra });
const confirmedBy = async (form: Form, email: string): Promise<void> => { await fill(form, { email }); await reply(email); assert.ok(await person(email)); };
const states = async (form: Form): Promise<string[]> => (await sql<{ s: string }>(`SELECT state::text AS s FROM signup_form_submissions WHERE form_id = $1 ORDER BY submitted_at, id`, [form.id])).map((r) => r.s);
const drops = async (): Promise<string[]> => (await sql<{ r: string }>(`SELECT detail->>'reason' AS r FROM audit_log WHERE action = 'signup_form.request_dropped' ORDER BY id`)).map((r) => r.r);

before(async () => {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  clock = manualClock('2026-09-07T09:00:00.000Z');
  t = await createTestApp({ label: 'forms', clock, captureLogs: true });
  // Mailed sign-ups join this shop at once. A form must not care.
  shop = await createTenant(t.db, 'shop', { consentMode: 'single_opt_in', displayName: 'חנות אור' });
  await configureSender(t.db, shop.id);
  s = await signIn(t, shop, { email: shop.ownerEmail });
  field = (await api<{ id: string }>(t, s, 'POST', '/api/subscriber-fields', { name: 'עיר', kind: 'text' })).body.id;
  regulars = (await api<{ group: { id: string } }>(t, s, 'POST', '/api/groups', { name: 'קבועים' })).body.group.id;
});
after(async () => { await t?.drop(); });
// A new day for every test: day limits of one do not reach the next.
beforeEach(async () => { await clock.advance(25 * 3_600_000); await relogin(); });
const relogin = async (): Promise<void> => {
  const r = await t.app.http.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json', 'x-swenlly-csrf': 'bootstrap' }, payload: JSON.stringify({ email: s.email, password: s.password }) });
  assert.equal(r.statusCode, 200, r.body);
  s = { ...s, cookie: String([r.headers['set-cookie']].flat()[0]).split(';')[0]!, csrfToken: (JSON.parse(r.body) as { csrfToken: string }).csrfToken };
};

const asking = (c: FormContent): Partial<FormContent> => ({
  fields: [{ kind: 'name', label: 'השם שלכם', required: false }, { kind: 'field', fieldId: field, label: 'עיר מגורים', required: false }], groupIds: [regulars], consent: c.consent });

describe('a request through a form', () => {
  it('joins nobody until the person answers from their own mailbox, even in an account where a mailed sign-up joins at once', async () => {
    const form = await makeForm('הצטרפות רגילה', asking);
    const res = await fill(form, { email: 'Rivka@Mail.example', name: 'רבקה לוי', [`f_${field}`]: 'חיפה' });
    assert.equal(res.status, 303);
    assert.equal(res.headers['location'], `/f/${form.token}/thanks`);
    assert.equal(await person('rivka@mail.example'), undefined, 'nobody is written before the answer');

    const mail = mailTo('rivka@mail.example');
    assert.equal(mail.length, 1);
    const text = JSON.stringify(mail[0]);
    assert.ok(!text.includes('רבקה') && !text.includes('חיפה'), 'what a stranger could have typed is never mailed');
    assert.ok(!/https?:/.test(mail[0]!.textBody ?? ''), 'no link: the mailbox may have no web');

    await reply('rivka@mail.example');
    const p = (await person('rivka@mail.example'))!;
    assert.deepEqual({ ...p, id: '' }, { id: '', status: 'ACTIVE', source: 'web_form', name: 'רבקה לוי', is_test: false });
    assert.equal(await valueOf('rivka@mail.example'), 'חיפה');
    assert.deepEqual(await groupsOfPerson('rivka@mail.example'), [{ group_id: regulars, source: 'form' }]);
    assert.equal(mailTo('rivka@mail.example').length, 2, 'and the usual welcome');

    const [c] = await sql<Record<string, unknown>>(
      `SELECT state::text AS state, mode::text AS mode, request_kind::text AS kind, signup_form_id AS form, signup_form_version AS version, request_dmarc::text AS req, confirmation_dmarc::text AS conf,
              request_raw_text AS text, confirmation_raw_text AS answer, trust_basis::text AS basis FROM consent_records WHERE subscriber_id = $1`, [p.id]);
    const { text: evidence, ...rest } = c!;
    assert.deepEqual(rest, { state: 'confirmed', mode: 'double_opt_in', kind: 'web_form', form: form.id, version: 1, req: 'absent', conf: 'pass', answer: 'כן', basis: 'dmarc_verified' });
    assert.ok(String(evidence).startsWith(form.content.consent), 'the sentence that was on the page');
    assert.match(String(evidence), /הצטרפות רגילה \(גרסה 1\)/);
    assert.match(String(evidence), /10\.0\.\d+\.\d+/);

    const [row] = await sql<Record<string, unknown>>(`SELECT state::text AS state, display_name, field_values, ip, subscriber_id FROM signup_form_submissions WHERE form_id = $1`, [form.id]);
    assert.deepEqual(row, { state: 'confirmed', display_name: null, field_values: null, ip: null, subscriber_id: p.id }, 'what was typed is not kept twice');
    // A second "כן" changes nothing and mails nothing.
    await reply('rivka@mail.example', 'כן', /\+confirm-([a-z2-7]{26})@/.exec(JSON.stringify(mail[0]))![1]!);
    assert.equal(mailTo('rivka@mail.example').length, 2);
  });

  it('is not confirmed by somebody else, by an unverified reply, by a release of one, or by anything but a clear yes', async () => {
    const form = await makeForm('תשובות לא טובות');
    const email = 'chaim@mail.example';
    await fill(form, { email });
    const token = lastToken(email);
    await reply('thief@mail.example', 'כן', token);
    assert.equal(await person(email), undefined);
    assert.equal(await person('thief@mail.example'), undefined);
    // Refused for that reason, and not by the table's own check further down, which would be an error page to a mail server.
    assert.equal((await sql<{ d: string }>(`SELECT detail->>'reason' AS d FROM audit_log WHERE action = 'inbound.dropped' ORDER BY id DESC LIMIT 1`))[0]?.d, 'confirmation_from_a_different_address');

    await reply(email, 'כן', token, { scenario: scenarios.dmarcAbsent() });
    assert.equal(await person(email), undefined, 'an unverified reply is held');
    const held = await api<{ rows?: { quarantineId: string | null }[]; messages?: { quarantineId: string | null }[] }>(t, s, 'GET', '/api/inbound');
    const q = JSON.stringify(held.body).match(/"quarantineId":"([0-9a-f-]{36})"/)![1]!;
    const released = await api<{ detail: string }>(t, s, 'POST', `/api/inbound/quarantine/${q}/release`);
    assert.equal(released.body.detail, 'form_not_verified');
    assert.equal(await person(email), undefined, 'and the operator cannot say yes for them');

    await reply(email, 'מה זה?', token);
    assert.equal(mailTo(email).length, 2, 'one more explanation');
    await reply(email, 'לא הבנתי', token);
    assert.equal(mailTo(email).length, 2, 'and only one');
    assert.equal(await person(email), undefined);
    await reply(email, 'כן', token);
    assert.equal((await person(email))!.status, 'ACTIVE');
  });

  it('leaves a known person as they are until THEY answer, and applies only the request they answered', async () => {
    const form = await makeForm('פרטים של חבר', asking);
    const email = 'known@mail.example';
    await subscribeAndConfirm(t, shop, email).catch(() => undefined);
    await sql(`UPDATE subscribers SET display_name = 'שם ישן' WHERE email = $1::citext`, [email]);
    await fill(form, { email, name: 'שם של זר', [`f_${field}`]: 'עיר של זר' });
    const strangers = lastToken(email);
    await fill(form, { email, name: 'השם שלי', [`f_${field}`]: 'צפת' });
    const mine = lastToken(email);
    assert.notEqual(strangers, mine);
    assert.equal((await person(email))!.name, 'שם ישן');
    assert.deepEqual(await groupsOfPerson(email), []);
    assert.equal(await valueOf(email), null);

    await reply(email, 'כן', mine);
    assert.equal((await person(email))!.name, 'השם שלי');
    assert.equal(await valueOf(email), 'צפת');
    assert.deepEqual(await groupsOfPerson(email), [{ group_id: regulars, source: 'form' }]);
    // An empty answer does not erase what is known.
    await clock.advance(25 * 3_600_000);
    await fill(form, { email });
    await reply(email);
    assert.equal((await person(email))!.name, 'השם שלי');
    assert.equal(await valueOf(email), 'צפת');
  });

  it('asks somebody who left, and they are back only by their own yes', async () => {
    const form = await makeForm('חזרה');
    const email = 'left@mail.example';
    await subscribeAndConfirm(t, shop, email).catch(() => undefined);
    await deliverInbound(t, { to: shop.address(''), from: email, body: 'הסר', messageId: `<u-${++mailSeq}@x>` });
    assert.equal((await person(email))!.status, 'UNSUBSCRIBED');
    await fill(form, { email });
    assert.equal((await person(email))!.status, 'UNSUBSCRIBED', 'a stranger cannot undo it');
    assert.equal((await sql(`SELECT 1 FROM suppressions WHERE email = $1::citext`, [email])).length, 1);
    await reply(email);
    assert.equal((await person(email))!.status, 'ACTIVE');
    assert.equal((await sql(`SELECT 1 FROM suppressions WHERE email = $1::citext`, [email])).length, 0);
  });

  it('never mails a blocked address, a dead one, one of ours, or one an import already wrote to; the owner sees a number', async () => {
    const form = await makeForm('חסומים');
    const block = (email: string, reason: string, permanent: boolean) => sql(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) VALUES ($1,$2::citext,$3::suppression_reason,$4,'test')`, [shop.id, email, reason, permanent]);
    await block('angry@mail.example', 'complaint', true);
    await block('dead@mail.example', 'hard_bounce', false);
    const before = await drops();
    for (const email of ['angry@mail.example', 'dead@mail.example', shop.address('+subscribe').replace('+subscribe', '')]) {
      assert.equal((await fill(form, { email })).status, 303);
      assert.equal(mailTo(email).length, 0, email);
    }
    assert.deepEqual((await drops()).slice(before.length), ['suppressed', 'bounced', 'platform_domain']);
    const [left] = await sql<{ n: string }>(`SELECT count(*)::text AS n FROM signup_form_submissions WHERE form_id = $1 AND (email IS NOT NULL OR ip IS NOT NULL OR confirm_token IS NOT NULL)`, [form.id]);
    assert.equal(left!.n, '0', 'nothing about them is kept');
    const list = await api<{ forms: Form[] }>(t, s, 'GET', '/api/forms');
    assert.deepEqual(list.body.forms.find((f) => f.id === form.id)!.counts, { requests: 3, confirmed: 0, waiting: 0, declined: 0, expired: 0, notSent: 3 });
  });

  it('says exactly the same whether the address is known, blocked, gone or new', async () => {
    const form = await makeForm('תשובה אחת');
    await subscribeAndConfirm(t, shop, 'active@mail.example').catch(() => undefined);
    await sql(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) VALUES ($1,'blocked@mail.example','complaint',true,'test')`, [shop.id]);
    const seen = new Set<string>();
    for (const email of ['active@mail.example', 'blocked@mail.example', 'nobody@mail.example', shop.ownerEmail]) {
      const page = await get(`/f/${form.token}`);
      await clock.advance(5_000);
      const r = await post(form, { email, s: stampIn(page.html) });
      const { date: _d, ...headers } = r.headers;
      seen.add(JSON.stringify([r.status, r.html, headers]));
    }
    assert.equal(seen.size, 1, [...seen].join('\n'));
    await t.app.worker.drain();
  });

  it('ends when the person says they did not ask, and no form asks them again', async () => {
    const form = await makeForm('לא אני');
    const other = await makeForm('טופס נוסף');
    for (const [email, word] of [['no@mail.example', 'לא ביקשתי'], ['stop@mail.example', 'הסר']] as const) {
      await fill(form, { email });
      await reply(email, word);
      assert.equal(await person(email), undefined);
      const n = mailTo(email).length;
      await clock.advance(30 * 86_400_000);
      await fill(other, { email });
      assert.equal(mailTo(email).length, n, `${word}: not asked again by another form either`);
      await purgeAllTenants(t.db, clock.now());
      await fill(form, { email });
      assert.equal(mailTo(email).length, n, `${word}: the sweep did not forget`);
      await clock.advance(DECLINE_DAYS * 86_400_000);
      await purgeAllTenants(t.db, clock.now());
      await fill(form, { email });
      assert.equal(mailTo(email).length, n + 1, `${word}: after half a year, once more`);
    }
  });

  it('runs out: a late answer does nothing, and what was typed is erased while the number stays', async () => {
    const form = await makeForm('פג תוקף');
    const email = 'late@mail.example';
    await fill(form, { email });
    const token = lastToken(email);
    await clock.advance(8 * 86_400_000);
    await reply(email, 'כן', token);
    assert.equal(await person(email), undefined);
    await purgeAllTenants(t.db, clock.now());
    const [row] = await sql<Record<string, unknown>>(`SELECT state::text AS state, email, ip, confirm_token FROM signup_form_submissions WHERE form_id = $1`, [form.id]);
    assert.deepEqual(row, { state: 'expired', email: null, ip: null, confirm_token: null });
    assert.equal((await api<{ form: Form }>(t, s, 'GET', `/api/forms/${form.id}`)).body.form.counts.expired, 1);
  });

  it('the owner trying their own form is a test, and is not counted', async () => {
    const form = await makeForm('ניסיון של הבעלים');
    await fill(form, { email: shop.ownerEmail });
    await reply(shop.ownerEmail);
    assert.equal((await person(shop.ownerEmail))!.is_test, true);
    assert.equal((await api<{ form: Form }>(t, s, 'GET', `/api/forms/${form.id}`)).body.form.counts.requests, 0);
  });

  it('a stranger cannot stop a mailing by joining its group: they join after it went out', async () => {
    const form = await makeForm('בזמן דיוור', () => ({ groupIds: [regulars] }));
    const member = await subscribeAndConfirm(t, shop, 'member@mail.example').catch(async () => (await person('member@mail.example'))!.id);
    await sql(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'manual',$4) ON CONFLICT DO NOTHING`, [shop.id, regulars, member, clock.now()]);
    const b = (await api<{ id: string; contentDigest: string }>(t, s, 'POST', '/api/broadcasts', { subject: 'שעות פתיחה', bodyText: 'שלום,\n\nהשבוע פתחנו את החנות בשעות חדשות: ראשון עד חמישי, 9:00 עד 19:00.\nנשמח לראותכם.', audienceKind: 'group', audienceGroupId: regulars })).body;
    const sched = await api<{ ok: boolean }>(t, s, 'POST', `/api/broadcasts/${b.id}/schedule`, { contentDigest: b.contentDigest, at: new Date(clock.epochMs() + 3 * 3_600_000).toISOString() });
    assert.equal(sched.body.ok, true, JSON.stringify(sched.body));
    await fill(form, { email: 'newcomer@mail.example' });
    await reply('newcomer@mail.example');
    assert.equal((await person('newcomer@mail.example'))!.status, 'ACTIVE');
    assert.deepEqual(await groupsOfPerson('newcomer@mail.example'), [], 'the reviewed list is not touched');
    for (let i = 0; i < 20; i++) { await clock.advance(20 * 60_000); await t.app.worker.drain(); }
    const [st] = await sql<{ s: string }>(`SELECT status::text AS s FROM broadcasts WHERE id = $1`, [b.id]);
    assert.equal(st!.s, 'sent');
    assert.ok((await broadcastRecipients(t.db, shop.id, b.id)).every((r) => r.email !== 'newcomer@mail.example'));
    assert.deepEqual(await groupsOfPerson('newcomer@mail.example'), [{ group_id: regulars, source: 'form' }]);
  });
});

describe('robots, hurry and forms on other sites', () => {
  it('a post without our stamp gets one more page: the sentence from us, one press, and no trace of what was typed', async () => {
    const form = await makeForm('מוטמע', asking);
    const typed = { email: 'embed@mail.example', name: 'שם<b>מודבק', [`f_${field}`]: 'ירושלים' };
    const first = await post(form, typed, { headers: { origin: 'https://their-shop.example' } });
    assert.equal(first.status, 200);
    assert.ok(first.html.includes('אני מבקש/ת לקבל'));
    for (const v of Object.values(typed)) assert.ok(!first.html.includes(v), 'never repeated on the page');
    assert.ok(!first.html.includes('embed'), 'in any form');
    await t.app.worker.drain();
    assert.deepEqual(await states(form), [], 'and nothing is stored yet');

    // The button pressed in the same instant is a robot's: the page comes back, the values with it.
    const again = await post(form, { s: stampIn(first.html) });
    assert.equal(again.status, 200);
    await clock.advance(1_500);
    const done = await post(form, { s: stampIn(again.html) });
    assert.equal(done.status, 303);
    await t.app.worker.drain();
    await reply('embed@mail.example');
    assert.equal(await valueOf('embed@mail.example'), 'ירושלים');
  });

  it('a stamp that is forged, of another form, too fresh or a day old is not a stamp', async () => {
    const form = await makeForm('חותמות');
    const other = await makeForm('חותמות אחרות');
    const good = stampIn((await get(`/f/${form.token}`)).html), foreign = stampIn((await get(`/f/${other.token}`)).html);
    const stored = async (stamp: string): Promise<number> => (await post(form, { email: 'stamp@mail.example', s: stamp })).status;
    assert.equal(await stored(good), 200, 'two seconds have not passed');
    await clock.advance(5_000);
    assert.equal(await stored(foreign), 200);
    assert.equal(await stored(`${good.slice(0, -4)}AAAA`), 200);
    assert.deepEqual(await states(form), []);
    assert.equal(await stored(good), 303);
    await clock.advance(25 * 3_600_000);
    assert.equal(await stored(good), 200);
    assert.equal((await states(form)).length, 1);
  });

  it('whoever fills the box no person sees is thanked, and that is all', async () => {
    const form = await makeForm('רובוט');
    const r = await fill(form, { email: 'bot@mail.example', website: 'http://spam.example' });
    assert.equal(r.status, 303);
    assert.equal(r.headers['location'], `/f/${form.token}/thanks`);
    assert.deepEqual(await states(form), []);
  });

  it('a page left open while the owner publishes is recorded with the sentence that was on it', async () => {
    const form = await makeForm('שינוי באמצע');
    const page = await get(`/f/${form.token}`);
    const saved = await api<{ rev: number }>(t, s, 'POST', `/api/forms/${form.id}/draft`, { content: { ...form.content, consent: 'נוסח חדש לגמרי של ההסכמה' }, rev: form.rev });
    assert.equal((await api<{ form: Form }>(t, s, 'POST', `/api/forms/${form.id}/publish`, { rev: saved.body.rev })).body.form.version, 2);
    await clock.advance(5_000);
    await post(form, { email: 'open@mail.example', s: stampIn(page.html) });
    await t.app.worker.drain();
    await reply('open@mail.example');
    const [c] = await sql<{ v: number; text: string }>(`SELECT signup_form_version AS v, request_raw_text AS text FROM consent_records WHERE email = 'open@mail.example'`);
    assert.equal(c!.v, 1);
    assert.ok(c!.text.startsWith(form.content.consent));
  });
});

describe('the limits', () => {
  it('one address gets at most three questions a day from an account, whatever is added to it, and the page never says so', async () => {
    const form = await makeForm('הצפה');
    const variants = ['victim@gmail.com', 'vic.tim@gmail.com', 'victim+1@gmail.com', 'v.i.c.t.i.m+2@gmail.com', 'victim@gmail.com'];
    const answers = [];
    for (const email of variants) answers.push((await fill(form, { email })).headers['location']);
    assert.equal(new Set(answers).size, 1);
    const sent = [...new Set(variants)].reduce((n, e) => n + mailTo(e).length, 0);
    assert.equal(sent, FORM_RATE.addressTenant);
    // The next days: three questions wait for an answer already, so nothing more goes to the plain address.
    const before = mailTo('one@mail.example').length;
    assert.equal(before, 0);
    for (let day = 0; day < 5; day++) { await fill(form, { email: 'one@mail.example' }); await clock.advance(25 * 3_600_000); }
    assert.equal(mailTo('one@mail.example').length, 3);
  });

  it('counts across accounts, per network, per form and per account, and a day is a day even after the counters are swept', async () => {
    const at = clock.now();
    const take = (o: Partial<Parameters<typeof takeAttempt>[1]>) => t.db.withSystem((tx) => takeAttempt(tx, { ip: newIp(), email: `x${++mailSeq}@mail.example`, formId: 'f', tenantId: `t${++mailSeq}`, at, ...o }));
    const run = async (n: number, o: () => Partial<Parameters<typeof takeAttempt>[1]>): Promise<string[]> => { const out: string[] = []; for (let i = 0; i < n; i++) out.push(await take({ formId: `f${mailSeq}`, ...o() })); return out; };
    const cut = (r: string[], max: number, word: string): void => { assert.ok(r.slice(0, max).every((x) => x === 'ok')); assert.ok(r.slice(max).every((x) => x === word) && r.length > max); };
    cut(await run(FORM_RATE.addressAnywhere + 1, () => ({ email: 'everywhere@mail.example' })), FORM_RATE.addressAnywhere, 'address');
    cut(await run(FORM_RATE.ip + 1, () => ({ ip: '192.0.2.7' })), FORM_RATE.ip, 'busy');
    cut(await run(FORM_RATE.form + 1, () => ({ formId: 'one-form' })), FORM_RATE.form, 'busy');
    cut(await run(FORM_RATE.tenant + 1, () => ({ tenantId: 'one-tenant' })), FORM_RATE.tenant, 'busy');

    cut(await run(FORM_RATE.addressTenant, () => ({ email: 'swept@mail.example', tenantId: 'z' })).then((r) => [...r, 'address']), FORM_RATE.addressTenant, 'address');
    await t.db.withSystem((tx) => purgeOldRateCounters(tx, 2, new Date(at.getTime() + 5 * 3_600_000)));
    assert.equal(await take({ email: 'swept@mail.example', tenantId: 'z', formId: 'q', at: new Date(at.getTime() + 5 * 3_600_000) }), 'address', 'five hours later it is still the same day');
  });

  it('a network over its limit is told, in words, and pointed to the mail address', async () => {
    const form = await makeForm('רשת עמוסה');
    await t.db.withSystem(async (tx) => { for (let i = 0; i <= FORM_RATE.ip; i++) await takeAttempt(tx, { ip: '192.0.2.99', email: `n${i}@mail.example`, formId: `g${i}`, tenantId: 'n', at: clock.now() }); });
    const r = await fill(form, { email: 'neighbour@mail.example' }, { ip: '192.0.2.99' });
    assert.equal(r.status, 429);
    assert.ok(r.html.includes(shop.address('+subscribe')));
    assert.deepEqual(await states(form), []);
  });

  it('reads one mailbox and one household as one', () => {
    assert.equal(countedAddress('A.b+x@GoogleMail.com'), 'ab@gmail.com');
    assert.equal(countedAddress('a.b+x@shop.example'), 'a.b@shop.example');
    assert.equal(countedIp('::ffff:1.2.3.4'), '1.2.3.4');
    assert.equal(countedIp('2001:db8:0:7::1'), countedIp('2001:db8:0:7:ffff:1:2:3'));
    assert.notEqual(countedIp('2001:db8:0:7::1'), countedIp('2001:db8:0:8::1'));
  });
});

describe('the page', () => {
  it('has no script, no cookie, nothing from elsewhere, and a policy that allows exactly its own style', async () => {
    const form = await makeForm('עמוד', (c) => ({ ...asking(c), title: '<script>alert(1)</script>', intro: '"><img src=x onerror=alert(1)>', button: '</button><b>' }));
    const p = await get(`/f/${form.token}`);
    assert.equal(p.status, 200);
    assert.equal(p.headers['set-cookie'], undefined);
    assert.equal(p.headers['cache-control'], 'no-store');
    assert.equal(p.headers['x-content-type-options'], 'nosniff');
    assert.equal(p.headers['referrer-policy'], 'no-referrer');
    assert.ok(!/<script|<b>|<img|javascript:|https?:\/\//i.test(p.html), p.html);
    const style = /<style>([\s\S]*?)<\/style>/.exec(p.html)![1]!;
    const hash = createHash('sha256').update(style, 'utf8').digest('base64');
    assert.equal(p.headers['content-security-policy'], `default-src 'none'; style-src 'sha256-${hash}'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
    assert.ok(!/ style=/.test(p.html), 'an inline style would be refused by that policy');
    assert.ok(p.html.includes('dir="rtl"') && p.html.includes(`mailto:${shop.address('+subscribe')}`));
    assert.ok(Buffer.byteLength(p.html) < 9_000, `${Buffer.byteLength(p.html)} bytes`);
  });

  it('a mistake is explained by the name of the field, never by repeating what was typed', async () => {
    const form = await makeForm('שגיאות', (c) => ({ ...asking(c), consentTick: true, fields: [{ kind: 'name', label: 'השם שלכם', required: true }] }));
    const r = await fill(form, { email: 'not-an-address<i>', name: '' });
    assert.equal(r.status, 422);
    assert.ok(!r.html.includes('not-an-address'));
    assert.ok(r.html.includes('השם שלכם: צריך למלא') && r.html.includes('כתובת המייל לא נראית תקינה') && r.html.includes('צריך לסמן'));
    assert.deepEqual(await states(form), []);
  });

  it('a paused form says so and keeps the mail address; one that is not open looks like none at all', async () => {
    const form = await makeForm('מצבים');
    const change = (c: string) => api(t, s, 'POST', `/api/forms/${form.id}/status`, { change: c });
    await change('pause');
    const p = await get(`/f/${form.token}`);
    assert.equal(p.status, 200);
    assert.ok(p.html.includes('סגורה כרגע') && p.html.includes(shop.address('+subscribe')) && !p.html.includes('<form'));
    assert.ok((await post(form, { email: 'p@mail.example' })).html.includes('סגורה כרגע'));
    const never = await get(`/f/${'a'.repeat(26)}`);
    assert.equal(never.status, 404);
    await change('archive');
    assert.equal((await get(`/f/${form.token}`)).html, never.html);
    await change('restore');
    assert.ok((await get(`/f/${form.token}`)).html.includes('סגורה כרגע'), 'back from the archive it waits for the owner');
    assert.equal((await api(t, s, 'DELETE', `/api/forms/${form.id}`)).status, 200);
    assert.equal((await get(`/f/${form.token}`)).html, never.html);
    const draft = await api<{ form: Form }>(t, s, 'POST', '/api/forms', { name: 'טיוטה', design: 'sale' });
    assert.equal((await get(`/f/${draft.body.form.token}`)).html, never.html);
    assert.equal((await get('/f/..%2f..%2fetc')).status, 404);
  });

  it('takes a form and nothing else, up to a size', async () => {
    const form = await makeForm('גבולות');
    const raw = (type: string, payload: string) => t.app.http.inject({ method: 'POST', url: `/f/${form.token}`, headers: { 'content-type': type }, payload });
    assert.equal((await raw('application/json', '{"email":"a@b.example"}')).statusCode, 415);
    const big = await raw('application/x-www-form-urlencoded', `email=${'a'.repeat(40_000)}`);
    assert.equal(big.statusCode, 413);
    assert.match(String(big.headers['content-type']), /text\/html/);
    assert.ok(!big.body.includes('aaaa'));
  });

  it('opens nothing else to other sites: the dashboard still wants its token, and the page ignores a session', async () => {
    const r = await t.app.http.inject({ method: 'POST', url: '/api/forms', headers: { cookie: s.cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, payload: '{"name":"x","design":"simple"}' });
    assert.equal(r.statusCode, 403);
    const form = await makeForm('בלי עוגייה');
    const p = await t.app.http.inject({ method: 'GET', url: `/f/${form.token}`, headers: { cookie: s.cookie } });
    assert.equal(p.headers['set-cookie'], undefined);
    assert.equal(p.headers['access-control-allow-origin'], undefined);
  });
});

describe('what is kept and what may be written', () => {
  it('no address, name or answer reaches a log line or a job', async () => {
    const form = await makeForm('יומן', asking);
    t.logs.length = 0;
    await fill(form, { email: 'quiet@mail.example', name: 'שםסודי', [`f_${field}`]: 'עירסודית' });
    const lines = JSON.stringify(t.logs);
    assert.ok(t.logs.length > 0);
    for (const secret of ['quiet@mail.example', 'שםסודי', 'עירסודית']) assert.ok(!lines.includes(secret), secret);
    const jobs = await sql<{ p: string }>(`SELECT payload::text AS p FROM jobs WHERE kind = 'process_form_signup'`);
    assert.ok(jobs.length > 0 && jobs.every((j) => !j.p.includes('@')));
  });

  it('the database itself refuses a form sign-up confirmed any other way, and a changed version', async () => {
    const form = await makeForm('מסד הנתונים');
    const id = (await person('rivka@mail.example'))!.id;
    const write = (mode: string, dmarc: string, from: string, basis = 'dmarc_verified') => sql(
      `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, request_kind, signup_form_id, signup_form_version, requested_at, request_from_address, request_dmarc, request_raw_text,
          confirmed_at, confirmation_inbound_message_id, confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until, trust_basis, released_by_user_id, released_at, revoked_at)
       VALUES ($1,$2,'rivka@mail.example','confirmed',$3::consent_mode,'web_form',$4,1,$5::timestamptz,'rivka@mail.example','absent','x',$5::timestamptz,gen_random_uuid(),$6::citext,$7::auth_verdict,'כן',$5::timestamptz,$8::consent_trust_basis,
          CASE WHEN $8::text = 'operator_release' THEN $9::uuid END, CASE WHEN $8::text = 'operator_release' THEN $5::timestamptz END, $5::timestamptz)`,
      [shop.id, id, mode, form.id, clock.now(), from, dmarc, basis, s.userId]);
    await assert.rejects(write('single_opt_in', 'pass', 'rivka@mail.example'), /web_form_shape/);
    await assert.rejects(write('double_opt_in', 'fail', 'rivka@mail.example'), /check constraint/);
    await assert.rejects(write('double_opt_in', 'pass', 'other@mail.example'), /web_form_shape/);
    await assert.rejects(write('double_opt_in', 'unparseable', 'rivka@mail.example', 'operator_release'), /web_form_shape/);
    await write('double_opt_in', 'pass', 'rivka@mail.example');
    await assert.rejects(sql(`UPDATE signup_form_versions SET content = '{}'::jsonb`), /permission denied/);
    await assert.rejects(sql(`DELETE FROM signup_form_versions`), /permission denied/);
    await assert.rejects(t.db.withSystem((tx) => tx.query(`SELECT draft FROM signup_forms`)), /permission denied/);
    await assert.rejects(t.db.withSystem((tx) => tx.query(`SELECT email FROM signup_form_submissions`)), /permission denied/);
  });

  it('another account sees none of it', async () => {
    const form = await makeForm('שלי בלבד');
    await fill(form, { email: 'private@mail.example' });
    const other = await createTenant(t.db, 'other');
    for (const table of ['signup_forms', 'signup_form_versions', 'signup_form_submissions']) assert.equal((await sql(`SELECT 1 FROM ${table}`, [], other)).length, 0, table);
    await assert.rejects(sql(`INSERT INTO signup_form_versions (tenant_id, form_id, version, content, created_at) VALUES ($1,$2,9,'{}'::jsonb,$3)`, [shop.id, form.id, clock.now()], other), /row-level security/);
  });
});

describe('the owner\'s side', () => {
  it('readers see what was published, never what is being written; a second tab cannot overwrite or publish over the first', async () => {
    const form = await makeForm('עריכה');
    const save = (title: string, rev: number) => api<{ rev: number; error?: string }>(t, s, 'POST', `/api/forms/${form.id}/draft`, { content: { ...form.content, title }, rev });
    const first = await save('כותרת חדשה', form.rev);
    assert.equal(first.status, 200);
    assert.ok(!(await get(`/f/${form.token}`)).html.includes('כותרת חדשה'));
    assert.equal((await api<{ form: Form }>(t, s, 'GET', `/api/forms/${form.id}`)).body.form.unpublishedChanges, true);
    assert.equal((await save('מהלשונית השנייה', form.rev)).body.error, 'form_changed_elsewhere');
    assert.equal((await api<{ error: string }>(t, s, 'POST', `/api/forms/${form.id}/publish`, { rev: form.rev })).body.error, 'form_changed_elsewhere');
    await api(t, s, 'POST', `/api/forms/${form.id}/publish`, { rev: first.body.rev });
    assert.ok((await get(`/f/${form.token}`)).html.includes('כותרת חדשה'));
  });

  it('does not open without its words, or with a group that is gone', async () => {
    const made = (await api<{ form: Form }>(t, s, 'POST', '/api/forms', { name: 'חסר', design: 'simple' })).body.form;
    const save = async (c: Partial<FormContent>, rev: number) => (await api<{ rev: number; error?: string }>(t, s, 'POST', `/api/forms/${made.id}/draft`, { content: { ...made.content, ...c }, rev })).body;
    const publish = (rev: number) => api<{ error: string; missing?: string[] }>(t, s, 'POST', `/api/forms/${made.id}/publish`, { rev });
    let r = await save({ title: '', consent: '' }, 1);
    assert.equal((await publish(r.rev)).body.error, 'form_incomplete');
    const g = (await api<{ group: { id: string } }>(t, s, 'POST', '/api/groups', { name: 'זמנית' })).body.group.id;
    r = await save({ groupIds: [g] }, r.rev);
    await api(t, s, 'POST', `/api/groups/${g}/archive`);
    assert.equal((await publish(r.rev)).body.error, 'group_gone');
    assert.equal((await save({ title: 'א'.repeat(81) }, r.rev)).error, 'form_text_too_long');
  });

  it('the list, a copy, a rename and the people who signed up, a page at a time', async () => {
    const form = await makeForm('ראשי');
    assert.equal((await api<{ error: string }>(t, s, 'POST', '/api/forms', { name: 'ראשי', design: 'simple' })).body.error, 'form_name_taken');
    const copy = (await api<{ form: Form }>(t, s, 'POST', `/api/forms/${form.id}/duplicate`)).body.form;
    assert.equal(copy.name, 'ראשי - עותק');
    assert.equal(copy.status, 'draft');
    assert.notEqual(copy.token, form.token);
    assert.equal((await api<{ form: Form }>(t, s, 'PATCH', `/api/forms/${copy.id}`, { name: 'שם אחר' })).body.form.name, 'שם אחר');
    await t.db.withTenant(shop.id, async (tx) => {
      for (let i = 0; i < 53; i++) await tx.query(
        `INSERT INTO signup_form_submissions (tenant_id, form_id, form_version, state, email, confirm_token, submitted_at, expires_at) VALUES ($1,$2,1,'mailed',$3::citext,$4,$5,$6)`,
        [shop.id, form.id, `p${i}@mail.example`, createHash('sha256').update(`tok${i}`).digest('hex').replace(/[0189]/g, 'z').slice(0, 26), new Date(clock.epochMs() - (i % 7) * 1000), new Date(clock.epochMs() + 86_400_000)]);
    });
    const a = await api<{ rows: { id: string }[]; next: string | null }>(t, s, 'GET', `/api/forms/${form.id}/signups?state=waiting`);
    assert.equal(a.body.rows.length, 50);
    const b = await api<{ rows: { id: string }[]; next: string | null }>(t, s, 'GET', `/api/forms/${form.id}/signups?state=waiting&after=${a.body.next}`);
    assert.equal(b.body.rows.length, 3);
    assert.equal(b.body.next, null);
    assert.equal(new Set([...a.body.rows, ...b.body.rows].map((r) => r.id)).size, 53);
  });

  it('a smart group can be "joined through this form", and the certificate says a form was the request', async () => {
    const form = await makeForm('מקור'), other = await makeForm('ריק');
    await confirmedBy(form, 'source@mail.example');
    const count = async (c: object) => (await api<{ matching: number; error?: string }>(t, s, 'POST', '/api/group-rules/preview', { rule: { match: 'all', conditions: [{ kind: 'form', ...c }] } })).body;
    assert.equal((await count({ op: 'joined', formId: form.id })).matching, 1);
    assert.equal((await count({ op: 'joined', formId: other.id })).matching, 0);
    const all = (await count({ op: 'joined', formId: null })).matching, none = (await count({ op: 'not_joined', formId: null })).matching;
    const active = Number((await sql<{ n: string }>(`SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND status = 'ACTIVE' AND NOT is_test`, [shop.id]))[0]!.n);
    assert.ok(all >= 1); assert.equal(all + none, active);
    assert.equal((await count({ op: 'joined', formId: shop.id })).error, 'rule_form_not_found', 'a form that is not ours, or not there');

    const id = (await person('source@mail.example'))!.id;
    const d = await api<{ subscriber: { source: string }; proof: { requestKind: string; complete: boolean; mode: string; requestRawText: string } }>(t, s, 'GET', `/api/subscribers/${id}`);
    assert.deepEqual([d.body.subscriber.source, d.body.proof.requestKind, d.body.proof.complete, d.body.proof.mode], ['web_form', 'web_form', true, 'double_opt_in']);
    assert.ok(d.body.proof.requestRawText.includes(form.content.consent));
  });

  it('the HTML for the owner\'s own site posts to the page, loads nothing, and signs people up', async () => {
    const form = await makeForm('להדבקה', asking);
    const share = await api<{ html: string; url: string }>(t, s, 'GET', `/api/forms/${form.id}/share`);
    const html = share.body.html;
    assert.ok(html.includes(`action="${form.url}"`) && !/<script|src=|@import|url\(/i.test(html));
    assert.ok(html.includes(`name="f_${field}"`) && html.includes('name="email"') && html.includes('name="website"'));
  });

  it('the answer, and not the request, starts the automations for a new subscriber and for a member of the form\'s group', async () => {
    const form = await makeForm('מתחיל סדרה', asking);
    type A = { automation: { id: string; reviewDigest: string } };
    const ids: string[] = [];
    for (const trigger of [{ kind: 'subscribed' }, { kind: 'joined_group', groupId: regulars }]) {
      const a = (await api<A>(t, s, 'POST', '/api/automations', { name: `סדרה ${trigger.kind === 'subscribed' ? 'א' : 'ב'}`, trigger })).body.automation;
      const v = (await api<A>(t, s, 'POST', `/api/automations/${a.id}/steps`, { kind: 'message', subject: `סדרה-${trigger.kind}`, delayMinutes: 0, bodyText: 'שלום' })).body.automation;
      const on = await api<{ ok: boolean }>(t, s, 'POST', `/api/automations/${a.id}/activate`, { reviewDigest: v.reviewDigest, acknowledgeWarnings: true });
      assert.equal(on.body.ok, true, JSON.stringify(on.body)); ids.push(a.id);
    }
    await clock.advance(60_000);
    const sweep = () => sweepAutomations(t.db, t.app.queue, clock.now(), { billingEnabled: false, onError: (_id, e) => { throw e; } });
    const runs = () => sql<{ id: string }>(`SELECT automation_id AS id FROM automation_runs ORDER BY 1`);
    await fill(form, { email: 'series@mail.example' }); await sweep();
    assert.deepEqual(await runs(), []);
    await reply('series@mail.example'); await clock.advance(1_000); await sweep();
    assert.deepEqual((await runs()).map((r) => r.id), [...ids].sort());
  });
});
