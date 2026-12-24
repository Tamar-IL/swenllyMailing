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
import { api, endGroup, signIn, type Session } from '../helpers/dashboard.ts';
import { broadcastRecipients, configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { sweepAutomations } from '../../src/domain/automations/sweep.ts';
import { FORM_HEALTH, judge } from '../../src/domain/forms/health.ts';
import { FORM_RATE, countedAddress, creditYes, networksOf, takeAttempt, yesFrom } from '../../src/domain/forms/limits.ts';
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
    const [onPage, inMail] = String(evidence).split('\n\n');
    assert.ok(onPage!.includes(form.content.consent) && inMail!.includes(form.content.consent), 'the sentence, once as the page showed it and once as the mail did');
    assert.ok(text.replace(/\\n/g, ' ').includes(form.content.consent), 'and the mail really had it');
    assert.match(String(evidence), /הטופס לבדו אינו מוכיח מי מילא אותו/);
    assert.ok(!String(evidence).includes('המצטרף'), 'nobody knows who filled the form in');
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
    assert.equal((await person(email))!.name, 'שם ישן', 'what is known is not written over: the person never saw what was typed');
    assert.equal(await valueOf(email), 'צפת', 'what was empty is filled');
    assert.deepEqual(await groupsOfPerson(email), [{ group_id: regulars, source: 'form' }]);
    const marks = async (): Promise<string[]> => (await api<{ profile: { fromForm: string[] } }>(t, s, 'GET', `/api/subscribers/${(await person(email))!.id}`)).body.profile.fromForm;
    assert.deepEqual(await marks(), [field], 'and marked as typed into a form');
    // Their next yes, to something else a stranger typed.
    await clock.advance(25 * 3_600_000); await relogin();
    await fill(form, { email, name: 'התקשרו 050', [`f_${field}`]: 'זר' });
    await reply(email);
    assert.deepEqual([(await person(email))!.name, await valueOf(email)], ['שם ישן', 'צפת']);
    // The owner writes it themselves: it is theirs now.
    const edit = await api(t, s, 'PATCH', `/api/subscribers/${(await person(email))!.id}`, { fields: { [field]: 'חיפה' } });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.deepEqual([await valueOf(email), await marks()], ['חיפה', []]);
  });

  it('tells somebody on the list that they are on it, does not count them, and still adds a topic they say yes to', async () => {
    const plain = await makeForm('רגיל'); const topic = await makeForm('עם נושא', () => ({ groupIds: [regulars] }));
    const email = 'already@mail.example', fresh = 'really-new@mail.example';
    await subscribeAndConfirm(t, shop, email).catch(() => undefined);
    const countsOf = async (f: Form) => (await api<{ forms: Form[] }>(t, s, 'GET', '/api/forms')).body.forms.find((x) => x.id === f.id)!.counts;
    await fill(plain, { email }); await fill(plain, { email: fresh });
    assert.match(mailTo(email).at(-1)!.subject, /^אתם כבר ברשימת התפוצה/); assert.ok(!/^כן$/m.test(mailTo(email).at(-1)!.textBody), 'nothing to say yes to');
    assert.match(mailTo(fresh).at(-1)!.subject, /^אישור הצטרפות/);
    assert.deepEqual(await countsOf(plain), { requests: 1, confirmed: 0, waiting: 1, declined: 0, expired: 0, notSent: 0, existing: 1 });
    const people = await api<{ rows: { email: string }[] }>(t, s, 'GET', `/api/forms/${plain.id}/signups`);
    assert.deepEqual(people.body.rows.map((r) => r.email), [fresh]);

    await fill(topic, { email });
    assert.match(mailTo(email).at(-1)!.textBody, /נושאים שעוד לא קיבלתם[\s\S]*^כן$/m);
    assert.deepEqual(await groupsOfPerson(email), [], 'nothing before their own yes');
    await reply(email);
    assert.deepEqual(await groupsOfPerson(email), [{ group_id: regulars, source: 'form' }]);
    assert.deepEqual(await countsOf(topic), { requests: 0, confirmed: 0, waiting: 0, declined: 0, expired: 0, notSent: 0, existing: 1 });
    assert.equal((await person(email))!.status, 'ACTIVE');
  });

  it('"הסר" in answer to it takes them off the list; "לא ביקשתי" only ends the asking', async () => {
    const form = await makeForm('הסר');
    const [stays, leaves] = ['stays@mail.example', 'leaves@mail.example'];
    for (const e of [stays, leaves]) { await subscribeAndConfirm(t, shop, e).catch(() => undefined); await fill(form, { email: e }); }
    await reply(stays, 'לא ביקשתי'); await reply(leaves, 'הסר');
    assert.equal((await person(stays))!.status, 'ACTIVE'); assert.equal((await person(leaves))!.status, 'UNSUBSCRIBED');
    const before = mailTo(stays).length;
    await fill(form, { email: stays });
    assert.equal(mailTo(stays).length, before, 'and nobody can have us write to them again through a form');
  });

  it('people on the list who do not answer never close a form', async () => {
    const form = await makeForm('ותיקים');
    await sql(`INSERT INTO signup_form_submissions (tenant_id, form_id, form_version, state, email, confirm_token, submitted_at, mailed_at, expires_at, already_member)
      SELECT $1, $2, 1, 'mailed', 'old' || n || '@mail.example', translate(lpad(n::text, 26, 'a'), '0189', 'bcde'), $3, $3, $3::timestamptz + interval '30 days', true FROM generate_series(1, 200) n`, [shop.id, form.id, new Date(clock.now().getTime() - 5 * 86_400_000)]);
    await fill(form, { email: 'one-more@mail.example' });
    assert.equal((await sql<{ s: string }>(`SELECT status::text AS s FROM signup_forms WHERE id = $1`, [form.id]))[0]!.s, 'active');
  });

  it('a name typed into the form of somebody new is marked, until the owner writes it', async () => {
    const form = await makeForm('שם חדש', asking);
    await fill(form, { email: 'fresh@mail.example', name: 'רות' }); await reply('fresh@mail.example');
    const id = (await person('fresh@mail.example'))!.id;
    const marks = async (): Promise<string[]> => (await api<{ profile: { fromForm: string[] } }>(t, s, 'GET', `/api/subscribers/${id}`)).body.profile.fromForm;
    assert.deepEqual(await marks(), ['name']);
    await api(t, s, 'PATCH', `/api/subscribers/${id}`, { name: 'רות כהן' });
    assert.deepEqual(await marks(), []);
  });

  it('does not write to somebody who left, however they left and however they are spelled; writing in brings them back', async () => {
    const form = await makeForm('חזרה');
    const leave: Record<string, (email: string, id: string) => Promise<unknown>> = {
      word: (email) => deliverInbound(t, { to: shop.address(''), from: email, body: 'הסר', messageId: `<u-${++mailSeq}@x>` }),
      click: async (_email, id) => {
        const [row] = await sql<{ token: string }>(`SELECT unsubscribe_token AS token FROM subscribers WHERE id = $1`, [id]);
        const res = await t.app.http.inject({ method: 'POST', url: `/u/${shop.slug}/${row!.token}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
        assert.equal(res.statusCode, 200);
      },
      owner: (_email, id) => api(t, s, 'POST', `/api/subscribers/${id}/unsubscribe`, {}),
    };
    for (const [how, go] of Object.entries(leave)) {
      await relogin();
      // What is stored is the longer spelling: comparing the typed address, or the bare one, with it would not do.
      const email = `left-${how}+list@mail.example`, alias = `left-${how}@mail.example`;
      const id = await subscribeAndConfirm(t, shop, email).catch(async () => (await person(email))!.id);
      await go(email, id);
      await t.app.worker.drain();
      assert.equal((await person(email))!.status, 'UNSUBSCRIBED', how);
      const n = mailTo(email).length;
      for (const days of [1, 30, DECLINE_DAYS - 32]) {
        await clock.advance(days * 86_400_000);
        for (const e of [email, alias]) assert.equal((await fill(form, { email: e })).status, 303);
      }
      assert.equal(mailTo(email).length + mailTo(alias).length, n, `${how}: nothing, for half a year`);
      assert.deepEqual((await drops()).slice(-6), Array(6).fill('left'));
      // Their own mail to the sign-up address works at any time.
      if (how === 'word') {
        await deliverInbound(t, { to: shop.address('+subscribe'), from: email, body: 'הצטרפות', messageId: `<b-${++mailSeq}@x>` });
        await t.app.worker.drain();
        assert.equal((await person(email))!.status, 'ACTIVE');
      } else {
        await clock.advance(2 * 86_400_000);
        await fill(form, { email });
        assert.equal(mailTo(email).length, n + 1, `${how}: after that, one question, and only their yes joins them`);
        assert.equal((await person(email))!.status, 'UNSUBSCRIBED');
        await reply(email);
        assert.equal((await person(email))!.status, 'ACTIVE');
      }
    }
  });

  it('left, wrote in, never confirmed and was swept: still remembered as somebody who left', async () => {
    const form = await makeForm('נשכח');
    const email = 'swept-away@mail.example';
    const id = await subscribeAndConfirm(t, shop, email).catch(async () => (await person(email))!.id);
    await deliverInbound(t, { to: shop.address(''), from: email, body: 'הסר', messageId: `<u-${++mailSeq}@x>` });
    await t.app.worker.drain();
    await sql(`UPDATE subscribers SET status = 'PENDING', pending_expires_at = $2 WHERE id = $1`, [id, new Date(clock.epochMs() + 1_000)]);
    await clock.advance(10_000); await purgeAllTenants(t.db, clock.now());
    assert.equal(await person(email), undefined);
    const n = mailTo(email).length;
    await fill(form, { email });
    assert.equal(mailTo(email).length, n);
  });

  it('another spelling of an address is the same person when we refuse, and never when we join', async () => {
    const form = await makeForm('כינויים');
    const quiet = async (email: string, reason: string): Promise<void> => { await fill(form, { email }); assert.equal(mailTo(email).length, 0, email); assert.equal((await drops()).at(-1), reason, email); };
    // Said "I did not ask", under one spelling, with a second request of another still open.
    await fill(form, { email: 'vic+a@mail.example' }); await fill(form, { email: 'vic+0@mail.example' });
    await reply('vic+a@mail.example', 'לא ביקשתי');
    assert.deepEqual(await states(form), ['declined', 'declined'], 'the other open question ends too');
    await clock.advance(86_400_000);
    for (const e of ['vic@mail.example', 'VIC+2@mail.example']) await quiet(e, 'declined_before');
    const block = (email: string, reason: string, permanent: boolean) => sql(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) VALUES ($1,$2::citext,$3::suppression_reason,$4,'test')`, [shop.id, email, reason, permanent]);
    await block('cross.person+x@gmail.com', 'complaint', true); await block('ghost+1@mail.example', 'hard_bounce', false);
    await quiet('crossperson@googlemail.com', 'suppressed'); await quiet('ghost@mail.example', 'bounced');
    for (let i = 0; i < 3; i++) await fill(form, { email: `many+${i}@mail.example` });
    await clock.advance(86_400_000);
    await quiet('many+9@mail.example', 'too_many_unanswered');
    // Joining: the exact address, and only it.
    await fill(form, { email: 'me@mail.example' }); await reply('me@mail.example');
    await fill(form, { email: 'me+shop@mail.example' });
    assert.equal(await person('me+shop@mail.example'), undefined);
    const token = lastToken('me+shop@mail.example');
    await reply('me@mail.example', 'כן', token);
    assert.equal(await person('me+shop@mail.example'), undefined, 'one spelling cannot say yes for the other');
    // The database reads a spelling as the code does.
    for (const e of ['A.b+x@GoogleMail.com', 'a.b+x@shop.example', '+a+b@shop.example', 'x@y.example', 'a++b@gmail.com']) {
      assert.equal((await sql<{ k: string }>(`SELECT address_key($1) AS k`, [e]))[0]!.k, countedAddress(e), e);
    }
  });

  it('a yes after the form was put away counts; after it was deleted it still joins the list, without its groups', async () => {
    for (const [change, groups] of [['archive', 1], ['delete', 0]] as const) {
      const form = await makeForm(`נסגר ${change}`, asking);
      const email = `closed-${change}@mail.example`;
      await fill(form, { email });
      const res = change === 'delete' ? await api(t, s, 'DELETE', `/api/forms/${form.id}`) : await api(t, s, 'POST', `/api/forms/${form.id}/status`, { change });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      await reply(email);
      assert.equal((await person(email))!.status, 'ACTIVE');
      assert.equal((await groupsOfPerson(email)).length, groups, change);
    }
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
    assert.deepEqual(list.body.forms.find((f) => f.id === form.id)!.counts, { requests: 3, confirmed: 0, waiting: 0, declined: 0, expired: 0, notSent: 3, existing: 0 });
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
    assert.ok(c!.text.includes(form.content.consent) && !c!.text.includes('נוסח חדש'));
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

  it('a request over the limit of its address goes the way of any other, and is dropped at its end', async () => {
    const form = await makeForm('אותה דרך');
    for (let i = 0; i < 4; i++) await fill(form, { email: 'same@mail.example' });
    // The fourth was stored and queued like the first three; only the job knew.
    assert.equal((await states(form)).length, 4);
    assert.ok(['too_many_unanswered', 'over_address'].includes((await drops()).at(-1)!));
    await sql(`UPDATE signup_form_submissions SET state = 'confirmed', decided_at = $2, email = NULL, confirm_token = NULL WHERE form_id = $1`, [form.id, clock.now()]);
    await fill(form, { email: 'same@mail.example' });
    assert.equal((await drops()).at(-1), 'over_address');
    assert.equal(mailTo('same@mail.example').length, 3);
  });

  type Try = Partial<Parameters<typeof takeAttempt>[1]>;
  const day = (): Date => { const d = new Date(clock.epochMs() + 86_400_000); d.setUTCHours(0, 0, 1, 0); return d; };
  const take = async (o: Try): Promise<string> => {
    const r = await t.db.withSystem((tx) => takeAttempt(tx, { ip: newIp(), email: `x${++mailSeq}@mail.example`, formId: `f${++mailSeq}`, tenantId: `t${mailSeq}`, at: day(), ...o }));
    return r.kind === 'busy' ? r.ceiling : r.kind;
  };
  /** How many pass before the first refusal, and what it says. Hours go by, so that an hour's limit does not answer for a day's. */
  const until = async (o: (i: number) => Try, perHour = 15): Promise<[number, string]> => {
    const at = day();
    for (let i = 0; i < 3_000; i++) { const r = await take({ at: new Date(at.getTime() + Math.floor(i / perHour) * 3_600_000), ...o(i) }); if (r !== 'ok') return [i, r]; }
    return [3_000, 'ok'];
  };
  const hex = (n: number): string => n.toString(16);

  it('one network has a day of its own over all accounts, and changing the end of an IPv6 address buys nothing', async () => {
    const { v4, v64, v56, v48 } = FORM_RATE.network;
    assert.deepEqual(await until(() => ({ ip: '192.0.2.7' })), [v4.start, 'network']);
    assert.deepEqual(await until((i) => ({ ip: `2001:db8:1:1:${hex(i)}::1` }), 5), [v64.start, 'network']);
    assert.deepEqual(await until((i) => ({ ip: `2001:db8:2:${hex(i % 200)}::1` }), 9), [v56.start, 'network']);
    assert.deepEqual(await until((i) => ({ ip: `2001:db8:3:${hex(i * 256)}::1` })), [v48.start, 'network']);
    assert.deepEqual(await until(() => ({ ip: '192.0.2.8' }), 100), [v4.start / 5, 'network'], 'and an hour of its own');
  });

  it('an account starts low, one network gets at most half of it, and the platform has a ceiling', async () => {
    assert.deepEqual(await until(() => ({ tenantId: 'one-tenant' })), [FORM_RATE.tenant.start, 'tenant']);
    assert.deepEqual(await until(() => ({ tenantId: 'two-tenant', ip: '192.0.2.9' })), [FORM_RATE.tenant.start / 2, 'network']);
    assert.deepEqual(await until(() => ({ formId: 'one-form' }), 1_000), [FORM_RATE.form, 'form']);
    const at = day(), end = new Date(at.getTime() - 1_000 + 86_400_000);
    await t.db.withSystem((tx) => tx.query(`INSERT INTO rate_counters (scope_key, window_start, count) VALUES ('form-platform', $1, $2) ON CONFLICT (scope_key, window_start) DO UPDATE SET count = $2`, [end, FORM_RATE.platform - 1]));
    assert.deepEqual([await take({}), await take({})], ['ok', 'platform']);
    await t.db.withSystem((tx) => tx.query(`DELETE FROM rate_counters WHERE scope_key = 'form-platform'`));
  });

  it('room grows with people who really joined, once for each, and not with one person of many names', async () => {
    const credit = (tenantId: string, email: string, ip = '192.0.2.20'): Promise<void> => t.db.withSystem((tx) => creditYes(tx, tenantId, yesFrom(email, ip), day()));
    for (let i = 0; i < 20; i++) await credit('grown', `reader${i}@gmail.com`);
    assert.deepEqual(await until(() => ({ tenantId: 'grown' })), [FORM_RATE.tenant.start + 20 * FORM_RATE.tenantPerYes, 'tenant']);
    assert.deepEqual(await until(() => ({ ip: '192.0.2.20' }), 20), [FORM_RATE.network.v4.start + 20 * FORM_RATE.networkPerYes, 'network'], 'a filtered provider earns its room too');
    for (let i = 0; i < 20; i++) { await credit('farm', `me+${i}@gmail.com`, '192.0.2.21'); await credit('farm', `u${i}@catchall.example`, '192.0.2.21'); }
    assert.deepEqual(await until(() => ({ tenantId: 'farm' })), [FORM_RATE.tenant.start + (1 + FORM_RATE.yesPerDomain) * FORM_RATE.tenantPerYes, 'tenant']);
    // For real: the reply is what earns it.
    const form = await makeForm('צומח');
    const yes = async (): Promise<number> => Number((await t.db.withSystem((tx) => tx.query<{ n: string }>(`SELECT coalesce(sum(count), 0)::text AS n FROM rate_counters WHERE scope_key = $1`, [`form-yes:tenant:${shop.id}`]))).rows[0]!.n);
    const before = await yes();
    await fill(form, { email: 'grower@gmail.com' });
    assert.equal(await yes(), before);
    await reply('grower@gmail.com'); await t.app.worker.drain();
    assert.equal(await yes(), before + 1);
    const jobs = await t.db.withSystem((tx) => tx.query<{ p: string }>(`SELECT payload::text AS p FROM jobs WHERE kind = 'credit_form_yes'`));
    assert.ok(jobs.rows.length > 0 && jobs.rows.every((j) => !/@|\d+\.\d+\.\d+/.test(j.p)), 'no address of any kind in the queue');
  });

  it('counts an address across accounts, and a day is a day even after the counters are swept', async () => {
    assert.deepEqual(await until(() => ({ email: 'everywhere@mail.example' })), [FORM_RATE.addressAnywhere, 'over_address']);
    const at = day(), later = new Date(at.getTime() + 5 * 3_600_000), one = { email: 'swept@mail.example', tenantId: 'z' };
    for (let i = 0; i < FORM_RATE.addressTenant; i++) assert.equal(await take({ ...one, at }), 'ok');
    await t.db.withSystem((tx) => purgeOldRateCounters(tx, 2, later));
    assert.equal(await take({ ...one, at: later }), 'over_address', 'five hours later it is still the same day');
  });

  it('whoever meets a full account is told how to join by mail, and the operator hears once', async () => {
    const other = await createTenant(t.db, 'busyshop', { displayName: 'חנות עמוסה' });
    const theirs = await signIn(t, other, { email: other.ownerEmail });
    const form = await makeForm('עמוס', () => ({}), theirs);
    const end = new Date((Math.floor(clock.epochMs() / 86_400_000) + 1) * 86_400_000);
    await t.db.withSystem((tx) => tx.query(`INSERT INTO rate_counters (scope_key, window_start, count) VALUES ($1, $2, $3)`, [`form-tenant:${other.id}`, end, FORM_RATE.tenant.start]));
    for (const who of ['a', 'b']) {
      const r = await fill(form, { email: `${who}-full@mail.example` });
      assert.equal(r.status, 429);
      assert.ok(r.html.includes(other.address('+subscribe')) && r.html.includes('אפשר להצטרף עכשיו במייל'));
      assert.equal(mailTo(`${who}-full@mail.example`).length, 0);
    }
    const alerts = await t.db.withSystem((tx) => tx.query(`SELECT 1 FROM jobs WHERE kind = 'send_operator_alert' AND payload->>'class' = 'forms.ceiling_reached' AND tenant_id = $1`, [other.id]));
    assert.equal(alerts.rowCount, 1);
  });

  it('reads one mailbox and one household as one', () => {
    assert.equal(countedAddress('A.b+x@GoogleMail.com'), 'ab@gmail.com');
    assert.equal(countedAddress('a.b+x@shop.example'), 'a.b@shop.example');
    const keys = (ip: string): string[] => networksOf(ip).map((n) => n.key);
    assert.deepEqual(keys('::ffff:1.2.3.4'), keys('1.2.3.4'));
    assert.deepEqual(keys('2001:db8:0:7::1'), keys('2001:db8:0:7:ffff:1:2:3'));
    assert.deepEqual(keys('2001:db8:0:7::1').map((k, i) => k === keys('2001:db8:0:8::1')[i]), [false, true, true]);
    assert.deepEqual(keys('2001:db8:0:7::1').map((k, i) => k === keys('2001:db8:0:107::1')[i]), [false, false, true]);
  });
});

describe('a form whose mails are not wanted', () => {
  /** Requests as a stranger's list leaves them: mailed two days ago. */
  const flood = (form: Form, n: number, state: 'mailed' | 'confirmed' | 'declined', tag: string) => sql(
    `INSERT INTO signup_form_submissions (tenant_id, form_id, form_version, state, email, confirm_token, submitted_at, expires_at, mailed_at, decided_at)
     SELECT $1, $2::uuid, 1, $3::signup_state, ($4 || i || '@list.example')::citext, translate(lpad(i::text, 4, '0') || substr(md5($4 || $2::uuid::text || i), 1, 22), '0189', 'abcd'), $5, $6, $5, CASE WHEN $3 = 'mailed' THEN NULL ELSE $5::timestamptz END
       FROM generate_series(1, $7::int) i`, [shop.id, form.id, state, tag, new Date(clock.epochMs() - 48 * 3_600_000), new Date(clock.epochMs() + 5 * 86_400_000), n]);
  const statusOf = async (form: Form) => { const f = (await api<{ form: Form }>(t, s, 'GET', `/api/forms/${form.id}`)).body.form; return [f.status, f.pausedReason]; };
  const notices = (): number => t.outbound.sent.filter((m) => m.tag === 'dashboard:form_paused_notice').length;

  it('closes by itself when almost nobody answers; the owner and the operator hear, and the page still says how to join', async () => {
    const form = await makeForm('רשימה של זר');
    await flood(form, FORM_HEALTH.fewAnswers.atLeast, 'mailed', 'silent');
    const n = notices();
    await fill(form, { email: 'next@mail.example' });
    assert.equal(mailTo('next@mail.example').length, 0, 'not even one more');
    assert.deepEqual(await statusOf(form), ['paused', 'few_answers']);
    assert.equal(notices(), n + 1);
    const mail = t.outbound.sent.filter((m) => m.tag === 'dashboard:form_paused_notice').at(-1)!;
    assert.ok(mail.to === shop.ownerEmail && mail.textBody.includes('רשימה של זר') && mail.textBody.includes('כמעט אף אחד לא ענה'));
    assert.equal((await t.db.withSystem((tx) => tx.query(`SELECT 1 FROM jobs WHERE kind = 'send_operator_alert' AND payload->>'class' = 'forms.auto_paused' AND payload->'detail'->>'formId' = $1`, [form.id]))).rowCount, 1);
    assert.ok((await get(`/f/${form.token}`)).html.includes(shop.address('+subscribe')));
    // The owner opens it again, and the past does not close it a second time.
    assert.equal((await api(t, s, 'POST', `/api/forms/${form.id}/status`, { change: 'resume' })).status, 200);
    await fill(form, { email: 'next@mail.example' });
    assert.equal(mailTo('next@mail.example').length, 1);
    assert.deepEqual(await statusOf(form), ['active', null]);
  });

  it('closes on objections, dead addresses and complaints, and stays open for a form people answer', async () => {
    const good = await makeForm('טופס טוב');
    await flood(good, 60, 'mailed', 'slow'); await flood(good, 20, 'confirmed', 'yes'); await flood(good, 3, 'declined', 'no');
    await fill(good, { email: 'good@mail.example' });
    assert.deepEqual(await statusOf(good), ['active', null]);
    for (const [name, reason, spoil] of [
      ['מתנגדים', 'declines', (f: Form) => flood(f, 5, 'declined', 'objects')],
      ['כתובות מתות', 'bounces', async (f: Form) => { await flood(f, 5, 'mailed', 'dead'); await sql(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) SELECT tenant_id, email, 'hard_bounce', false, 'test' FROM signup_form_submissions WHERE form_id = $1`, [f.id]); }],
      ['תלונות', 'complaints', async (f: Form) => { await flood(f, 2, 'mailed', 'angry'); await sql(`INSERT INTO suppressions (tenant_id, email, reason, permanent, source) SELECT tenant_id, email, 'complaint', true, 'test' FROM signup_form_submissions WHERE form_id = $1`, [f.id]); }],
    ] as const) {
      const form = await makeForm(name);
      await spoil(form);
      await fill(form, { email: `after-${reason}@mail.example` });
      assert.deepEqual(await statusOf(form), ['paused', reason]);
      assert.equal(mailTo(`after-${reason}@mail.example`).length, 0);
    }
    assert.equal(judge({ mailed: 49, settled: 49, confirmed: 0, declined: 0, bounced: 0, complained: 0 }), null, 'too few to say');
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
    assert.equal((await endGroup(t, s, g)).status, 200);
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
