/**
 * The preference centre by mail, end to end: real inbound webhook, real send job, fake provider.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { broadcastRecipients, composeBroadcast, configureSender, subscribeAndConfirm, tenantRow } from '../helpers/broadcast.ts';
import { api, signIn } from '../helpers/dashboard.ts';
import { activate, insertPlan } from '../helpers/billing.ts';
import { baseScenario } from '../../src/adapters/fakes/scenarios.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { resolveAudience } from '../../src/domain/broadcast/audience.ts';
import { createDraft, scheduleSend, updateDraft } from '../../src/domain/broadcast/compose.ts';
import { countExcluded, countSendable } from '../../src/domain/broadcast/materialize.ts';
import { sweepAutomations } from '../../src/domain/automations/service.ts';

const DAY = 86_400_000;

describe('the preference centre by mail', { skip: !clusterIsUp() }, () => {
  const clock = manualClock('2026-09-07T09:00:00.000Z');
  let t: TestApp, shop: TestTenant, torah: string, sales: string, plain: string;

  const group = (name: string): Promise<string> => t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
    `INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1,$2,'owner_typed',$3) RETURNING id`, [shop.id, name, clock.now()])).rows[0]!.id);
  const config = (patch: Record<string, unknown> = {}) => t.db.withSystem((tx) => tx.query(
    `UPDATE tenants SET settings = settings || jsonb_build_object('preferences', $2::jsonb) WHERE id = $1`,
    [shop.id, JSON.stringify({ enabled: true, pause: true, topicsOnly: false, topics: [
      { groupId: torah, name: 'שיעורי תורה', about: 'פעם בשבוע' }, { groupId: sales, name: 'מבצעים', about: '' }], ...patch })]));

  const mailsTo = (who: string) => t.outbound.to(who);
  const last = (who: string) => mailsTo(who).at(-1)!;
  const say = async (who: string, to: string, body: string, extra: { subject?: string; headers?: [string, string][] } = {}) => {
    await clock.advance(1000);
    await deliverInbound(t, { to, from: who, body, messageId: `<m-${Math.random()}>`, ...extra });
  };
  const person = async (who: string) => { const id = await subscribeAndConfirm(t, shop, who, `${who}-${Math.random()}`); await clock.advance(1000); return id; };
  /** Ask for the list and hand back the address the numbers go to. */
  const ask = async (who: string): Promise<string> => { await say(who, shop.address(''), 'העדפות'); return last(who).replyTo; };
  const groupsOf = (id: string) => t.db.withTenant(shop.id, async (tx) => (await tx.query<{ group_id: string }>(
    `SELECT group_id FROM group_members WHERE subscriber_id = $1`, [id])).rows.map((r) => r.group_id).sort());
  const statusOf = (id: string) => t.db.withTenant(shop.id, async (tx) => (await tx.query<{ status: string }>(`SELECT status::text AS status FROM subscribers WHERE id = $1`, [id])).rows[0]!.status);
  const changes = (id: string) => t.db.withTenant(shop.id, async (tx) => (await tx.query(`SELECT 1 FROM preference_changes WHERE subscriber_id = $1`, [id])).rowCount);
  const count = (groupId: string | null) => t.db.withTenant(shop.id, (tx) => countSendable(tx, shop.id, clock.now(), groupId));

  /** A mailing through the real gate, to a group or to everyone, not yet run. */
  async function schedule(groupId: string | null, inDays = 0): Promise<string> {
    const tenant = await tenantRow(t.db, shop.id);
    const out = await t.db.withTenant(shop.id, async (tx) => {
      const draft = await createDraft(tx, { tenant, subject: 'עדכון', bodyText: 'שלום, יש לנו עדכון קטן לשתף אתכם.', bodyHtml: null, isSelfTest: false });
      const audience = await resolveAudience(tx, shop.id, groupId === null ? 'all' : 'group', groupId);
      const saved = await updateDraft(tx, { tenant, broadcastId: draft.id, subject: draft.subject, bodyText: draft.bodyText, bodyHtml: null, audience });
      return scheduleSend(tx, t.app.queue, { tenant, broadcastId: saved.id, contentDigest: saved.contentDigest, at: new Date(clock.now().getTime() + inDays * DAY), config: t.app.compose, attachmentBytes: [], immediate: false });
    });
    assert.ok(out.ok, JSON.stringify(out));
    return out.broadcast.id;
  }
  const run = async () => { await clock.advance(120_000); await t.app.worker.drain(); };
  const got = async (id: string) => (await broadcastRecipients(t.db, shop.id, id)).filter((r) => r.status === 'sent').map((r) => r.email).sort();

  before(async () => {
    // One file writes far more than the fake provider's default day of 300.
    const base = baseScenario('default');
    t = await createTestApp({ label: 'prefs', clock, scenario: { ...base, outbound: { ...base.outbound, dailyBudget: 100_000 } } });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    torah = await group('תורה'); sales = await group('מבצעים'); plain = await group('ותיקים');
    await config();
  });
  after(async () => { await t.drop(); });

  it('a list arrives, numbers choose, a confirmation says what changed, and it is recorded', async () => {
    const who = 'dina@reader.example';
    const id = await person(who);
    const replyTo = await ask(who);
    assert.match(replyTo, /\+prefs-[a-z2-7]{26}@/);
    const menu = last(who);
    assert.match(menu.textBody, /1\. שיעורי תורה\n\u200f? {3}פעם בשבוע|1\. שיעורי תורה/);
    assert.match(menu.textBody, /3\. עדכונים כלליים {2}\(מקבלים\)/);
    assert.ok(menu.textBody.split('\n').every((l) => l.length <= 72), 'readable lines');

    await say(who, replyTo, '1, 3');
    assert.deepEqual(await groupsOf(id), [torah]);
    assert.match(last(who).textBody, /נוסף: שיעורי תורה/);
    assert.equal(await changes(id), 1);
    const row = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ their_words: string; dmarc: string; from_address: string; general: boolean }>(
      `SELECT their_words, dmarc::text AS dmarc, from_address::text AS from_address, general FROM preference_changes WHERE subscriber_id = $1`, [id])).rows[0]!);
    assert.deepEqual(row, { their_words: '1, 3', dmarc: 'pass', from_address: who, general: true });
  });

  it('a reply that quotes the whole list, marked or not, reads only the new words', async () => {
    const who = 'quoter@reader.example';
    const id = await person(who);
    const replyTo = await ask(who);
    const quoted = last(who).textBody.split('\n').map((l) => `> ${l}`).join('\n');
    await say(who, replyTo, `2\n\nבתאריך יום ב׳, 7 בספט׳ 2026 ב-12:00 מאת shop <a@b.co>:\n${quoted}`);
    assert.deepEqual(await groupsOf(id), [sales]);
    // No mark at all: the lines of our own mail are still not theirs ("הסר" among them must not remove anybody).
    const replyTo2 = await ask(who);
    await say(who, replyTo2, `1\n\n${last(who).textBody}`);
    assert.equal(await statusOf(id), 'ACTIVE');
    assert.deepEqual(await groupsOf(id), [torah]);
  });

  it('anything unclear changes nothing and gets one helpful answer a day', async () => {
    const who = 'unclear@reader.example';
    const id = await person(who);
    const replyTo = await ask(who);
    const before = mailsTo(who).length;
    for (const body of ['לא 1', '12/3/2026', '1-3', '052-1234567', '1.3', '7', 'אשמח לקבל 1', 'Fwd\n\n---------- Forwarded message ---------\n1', '']) {
      await say(who, replyTo, body);
    }
    assert.equal(await changes(id), 0);
    assert.deepEqual(await groupsOf(id), []);
    assert.equal(mailsTo(who).length, before + 1, 'one helpful answer, never a loop');
    assert.match(last(who).subject, /לא שיניתי כלום/);
    await clock.advance(DAY);
    await say(who, replyTo, 'מה?');
    assert.equal(mailsTo(who).length, before + 2);
  });

  it('a forwarded subject changes nothing', async () => {
    const who = 'fwd@reader.example';
    const id = await person(who);
    const replyTo = await ask(who);
    await say(who, replyTo, '1', { subject: 'Fwd: בחרו מה לקבל' });
    assert.equal(await changes(id), 0);
  });

  it('a program is never answered and changes nothing', async () => {
    const who = 'robot@reader.example';
    const id = await person(who);
    const replyTo = await ask(who);
    const before = mailsTo(who).length;
    await say(who, replyTo, '1', { headers: [['Auto-Submitted', 'auto-replied']] });
    await say(who, replyTo, '1', { headers: [['Precedence', 'list'], ['List-Id', '<x.example>']] });
    await say(who, replyTo, '1', { subject: 'מענה אוטומטי: בחרו מה לקבל' });
    await say(who, shop.address(''), 'העדפות', { headers: [['X-Autoreply', 'yes']] });
    assert.equal(await changes(id), 0);
    assert.equal(mailsTo(who).length, before);
  });

  it('the word works in the subject too, and the preferences address needs no word', async () => {
    const who = 'subject@reader.example';
    await person(who);
    await say(who, shop.address('+subscribe'), '', { subject: 'העדפות' });
    assert.match(last(who).subject, /בחרו מה לקבל/);
    await say(who, shop.address('+prefs'), '');
    assert.match(last(who).subject, /בחרו מה לקבל/);
  });

  it('leaving wins, also next to numbers or the word, and during a break', async () => {
    for (const [who, body] of [['l1@reader.example', 'הסר'], ['l2@reader.example', '1, 3 הסר'], ['l3@reader.example', 'העדפות\nהסר']] as const) {
      const id = await person(who);
      const replyTo = body.startsWith('העדפות') ? shop.address('') : await ask(who);
      await say(who, replyTo, body);
      assert.equal(await statusOf(id), 'UNSUBSCRIBED', body);
      assert.equal(await changes(id), 0, body);
    }
    const who = 'l4@reader.example';
    const id = await person(who);
    const replyTo = await ask(who);
    await say(who, replyTo, 'הפסקה');
    await say(who, replyTo, 'הסר');
    assert.equal(await statusOf(id), 'UNSUBSCRIBED');
    // And nothing here ever brings them back.
    const before = mailsTo(who).length;
    const recorded = await changes(id);
    await say(who, replyTo, '1');
    assert.equal(await changes(id), recorded, 'who left cannot choose');
    await say(who, shop.address('+prefs'), '');
    assert.equal(await statusOf(id), 'UNSUBSCRIBED');
    assert.equal(mailsTo(who).length, before);
  });

  it('a stranger, another person\'s list and an unverified mail change nothing', async () => {
    const owner = 'holder@reader.example';
    const id = await person(owner);
    const replyTo = await ask(owner);
    const other = 'other@reader.example';
    const otherId = await person(other);
    await say(other, replyTo, '1');
    assert.equal(await changes(id), 0);
    assert.equal(await changes(otherId), 0);
    const stranger = 'nobody@reader.example';
    await say(stranger, replyTo, '1');
    await say(stranger, shop.address('+prefs'), '');
    await say(stranger, shop.address(''), 'העדפות');
    assert.equal(mailsTo(stranger).length, 0, 'the same silence as before the feature');
    await clock.advance(1000);
    await deliverInbound(t, { to: replyTo, from: owner, body: '1', messageId: '<spoof>', scenario: { name: 'spoof', inbound: { authMode: 'field', spf: 'fail', dkim: 'fail', dmarc: 'fail', timestampSkewSeconds: 0 }, outbound: {} } as never });
    assert.equal(await changes(id), 0);
  });

  it('switched off: whoever writes the word is told how to leave, once a day, and nothing changes', async () => {
    const who = 'off@reader.example';
    const id = await person(who);
    await config({ enabled: false });
    const before = mailsTo(who).length;
    await say(who, shop.address(''), 'העדפות');
    await say(who, shop.address('+prefs'), '');
    assert.equal(mailsTo(who).length, before + 1);
    assert.match(last(who).textBody, /אי אפשר לבחור[\s\S]*הסר/);
    await say(who, last(who).replyTo, '1');
    assert.equal(await changes(id), 0);
    await say(who, last(who).replyTo, 'הסר');
    assert.equal(await statusOf(id), 'UNSUBSCRIBED');
    // A business that never set any topic answers nothing, as before the feature.
    const quiet = 'quiet@reader.example';
    await person(quiet);
    await config({ enabled: false, topics: [] });
    const n = mailsTo(quiet).length;
    await say(quiet, shop.address(''), 'העדפות');
    assert.equal(mailsTo(quiet).length, n);
    await config();
  });

  it('limits per person per day: three lists, five changes', async () => {
    const who = 'many@reader.example';
    const id = await person(who);
    for (let i = 0; i < 6; i++) await say(who, shop.address('+prefs'), '');
    assert.equal(mailsTo(who).filter((m) => /בחרו מה לקבל/.test(m.subject)).length, 3);
    const replyTo = last(who).replyTo;
    for (let i = 0; i < 7; i++) { await clock.advance(2 * 3_600_000); await say(who, replyTo, i % 2 ? '1' : '2'); }
    assert.equal(await changes(id), 5);
  });

  it('past the daily limit, what only takes mail away is still done', async () => {
    const who = 'narrow@reader.example';
    const id = await person(who);
    const replyTo = await ask(who);
    for (const body of ['1', '2', '1', '2', '1, 2, 3']) { await clock.advance(3_600_000); await say(who, replyTo, body); }
    assert.equal(await changes(id), 5);
    await say(who, replyTo, 'כלום');
    assert.equal(await changes(id), 6, 'fewer topics');
    await say(who, replyTo, 'הפסקה');
    assert.equal(await changes(id), 7, 'a break');
    await say(who, replyTo, 'חזרה');
    await say(who, replyTo, 'הכול');
    assert.equal(await changes(id), 7, 'more mail waits for tomorrow');
  });

  /** A published form offering the given topics, and a submission of it with the first one ticked. */
  let formSeq = 0;
  async function submitForm(who: string, groupId: string, label: string) {
    const s = await signIn(t, shop, { email: `forms${++formSeq}@shop.example` });
    const made = await api<{ form: { id: string; content: Record<string, unknown> } }>(t, s, 'POST', '/api/forms', { name: `באתר ${formSeq}`, design: 'simple' });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const content = { ...made.body.form.content, groupIds: [], choice: { label: 'מה מעניין אתכם', options: [{ groupId, label }] } };
    const saved = await api<{ rev: number }>(t, s, 'POST', `/api/forms/${made.body.form.id}/draft`, { content, rev: 1 });
    const live = await api<{ form: { token: string } }>(t, s, 'POST', `/api/forms/${made.body.form.id}/publish`, { rev: saved.body.rev });
    assert.equal(live.status, 200, JSON.stringify(live.body));
    const url = `/f/${live.body.form.token}`;
    const html = (await t.app.http.inject({ method: 'GET', url })).body;
    const stamp = /name="s" value="([^"]*)"/.exec(html)![1]!;
    const tick = /<input[^>]*type="checkbox"[^>]*value="([^"]*)"[^>]*>/.exec(html.slice(html.indexOf('מה מעניין אתכם')))!;
    const field = /name="([^"]*)"/.exec(tick[0])![1]!;
    await clock.advance(5000);
    const page = await t.app.http.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ email: who, s: stamp, [field]: tick[1]! }).toString() });
    await t.app.worker.drain();
    return { mail: last(who), page: `${page.statusCode} ${String(page.headers['location'] ?? '').replace(live.body.form.token, '')}` };
  }
  const yes = (who: string, mail: { textBody: string; subject: string }) => say(who, shop.address(`+confirm-${/\+confirm-([a-z2-7]{26})@/.exec(JSON.stringify(mail))![1]!}`), 'כן');
  const picked = (id: string) => t.db.withTenant(shop.id, async (tx) => (await tx.query<{ picked: string[] }>(`SELECT picked::text[] AS picked FROM preference_changes WHERE subscriber_id = $1 ORDER BY seq DESC LIMIT 1`, [id])).rows[0]!.picked.sort());
  /** On the list, having left "torah" out. */
  async function leftTorah(who: string) {
    const id = await person(who);
    const replyTo = await ask(who);
    await say(who, replyTo, '2');
    return { id, replyTo };
  }

  it('the same through the real public form: the mail names the topic they had left, and כן brings back that one', async () => {
    const who = 'webform@reader.example';
    const { id, replyTo } = await leftTorah(who);
    await say(who, replyTo, 'הפסקה');
    const { mail, page } = await submitForm(who, torah, 'תורה');
    assert.match(mail.textBody, /בעבר בחרתם לא לקבל[\s\S]*שיעורי תורה[\s\S]*אם תשיבו "כן", תחזרו לקבל/);
    const stranger = await submitForm('nobody-knows@reader.example', torah, 'תורה');
    assert.equal(page, stranger.page, 'the public page does not say who is known');
    assert.doesNotMatch(stranger.mail.textBody, /בעבר בחרתם/);
    assert.deepEqual(await picked(id), [sales], 'nothing without a yes');
    assert.ok(!(await groupsOf(id)).includes(torah));
    await yes(who, mail);
    assert.deepEqual(await picked(id), [torah, sales].sort());
    assert.ok((await groupsOf(id)).includes(torah));
  });

  it('a yes covers only what its mail named: not a topic left after it was written', async () => {
    const who = 'stranger-tick@reader.example';
    const id = await person(who);
    const replyTo = await ask(who);
    const { mail } = await submitForm(who, torah, 'תורה');
    assert.doesNotMatch(mail.textBody, /בעבר בחרתם/);
    await say(who, replyTo, '2');
    await yes(who, mail);
    assert.deepEqual(await picked(id), [sales]);
    assert.ok(!(await groupsOf(id)).includes(torah));
    const m = await schedule(torah); await run();
    assert.ok(!(await got(m)).includes(who));
  });

  it('a topic renamed, removed, or answered again by the reader since the mail does not come back', async () => {
    const renamed = 'renamed@reader.example', removed = 'removed@reader.example', again = 'again@reader.example';
    const [a, b, c] = [await leftTorah(renamed), await leftTorah(removed), await leftTorah(again)];
    const [ma, mb, mc] = [(await submitForm(renamed, torah, 'תורה')).mail, (await submitForm(removed, torah, 'תורה')).mail, (await submitForm(again, torah, 'תורה')).mail];
    await config({ topics: [{ groupId: torah, name: 'שיעורים חדשים', about: '' }, { groupId: sales, name: 'מבצעים', about: '' }] });
    await yes(renamed, ma);
    await config({ topics: [{ groupId: sales, name: 'מבצעים', about: '' }] });
    await yes(removed, mb);
    await config();
    await say(again, c.replyTo, '2');
    await yes(again, mc);
    for (const x of [a, b, c]) { assert.deepEqual(await picked(x.id), [sales]); assert.ok(!(await groupsOf(x.id)).includes(torah)); }
  });

  it('several requests pending: each yes brings only what that mail named', async () => {
    const who = 'two-forms@reader.example';
    const id = await person(who);
    const replyTo = await ask(who);
    await say(who, replyTo, 'כלום');
    const first = (await submitForm(who, torah, 'תורה')).mail;
    const second = (await submitForm(who, sales, 'מבצעים')).mail;
    await yes(who, first);
    assert.deepEqual(await picked(id), [torah]);
    await yes(who, second);
    assert.deepEqual(await picked(id), [torah, sales].sort());
  });

  it('a mailing to a topic reaches who picked it; to everyone, who kept general; the number held back is shown', async () => {
    const [a, b, c] = ['all@s.example', 'topicsonly@s.example', 'sales@s.example'];
    for (const who of [a, b, c]) await person(who);
    const rb = await ask(b); await say(b, rb, '1');           // the lessons only: no general updates
    const rc = await ask(c); await say(c, rc, '2, 3');        // sales and general

    const every = await schedule(null); await run();
    const got1 = await got(every);
    assert.ok(got1.includes(a) && got1.includes(c));
    assert.ok(!got1.includes(b), 'who left general updates out is not sent a general mailing');
    assert.ok(!(await broadcastRecipients(t.db, shop.id, every)).some((r) => r.email === b), 'and was never put on its list');
    const report = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ held_by_choice: number }>(`SELECT held_by_choice FROM broadcasts WHERE id = $1`, [every])).rows[0]!);
    assert.ok(report.held_by_choice >= 1);

    const toTorah = await schedule(torah); await run();
    assert.ok((await got(toTorah)).includes(b));
    assert.ok(!(await got(toTorah)).includes(c));

    // The owner puts somebody back into a topic they left out: still not sent.
    await t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at)
      SELECT $1, $2, id, 'manual', $3 FROM subscribers WHERE email = $4::citext ON CONFLICT DO NOTHING`, [shop.id, torah, clock.now(), c]));
    const again = await schedule(torah); await run();
    assert.ok(!(await got(again)).includes(c));
  });

  it('a group that is not a topic is general mail; "none" is not removal', async () => {
    const who = 'none@s.example';
    const id = await person(who);
    await t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'manual',$4)`, [shop.id, plain, id, clock.now()]));
    const replyTo = await ask(who);
    await say(who, replyTo, 'כלום');
    assert.match(last(who).textBody, /זו לא הסרה/);
    assert.match(last(who).textBody, /הסר/);
    assert.equal(await statusOf(id), 'ACTIVE');
    const m = await schedule(plain); await run();
    assert.deepEqual(await got(m), [who]);
    await say(who, replyTo, '1');
    assert.equal(await count(plain), 0, 'with numbers and without the general line, a group that is not a topic is left out');
  });

  it('only topics: a mailing to everyone leaves out who is in none', async () => {
    const who = 'notopic@s.example';
    await person(who);
    await config({ topicsOnly: true });
    const x = await t.db.withTenant(shop.id, (tx) => countExcluded(tx, shop.id, clock.now(), null));
    assert.ok(x.notChosen > 0);
    const m = await schedule(null); await run();
    assert.ok(!(await got(m)).includes(who));
    await config();
  });

  it('between approval and sending, an answer can only take people out; a group waits and the mailing is not stopped', async () => {
    const [leaver, joiner, widen] = ['out@w.example', 'in@w.example', 'wide@w.example'];
    const leaverId = await person(leaver);
    const joinerId = await person(joiner);
    await person(widen);
    const r1 = await ask(leaver); await say(leaver, r1, '1');
    const rw = await ask(widen); await say(widen, rw, '1');   // no general when the next mailing is approved

    const toTorah = await schedule(torah);
    const every = await schedule(null);
    await say(leaver, r1, '2');                                // out of the topic after approval
    const rj = await ask(joiner); await say(joiner, rj, '1, 3'); // into it after approval
    await say(widen, rw, '1, 3');                              // asks for general after approval
    assert.ok((await groupsOf(leaverId)).includes(torah), 'the change waits for the approved mailing');
    assert.ok(!(await groupsOf(joinerId)).includes(torah));
    await run();
    const status = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ status: string }>(`SELECT status::text AS status FROM broadcasts WHERE id = $1`, [toTorah])).rows[0]!.status);
    assert.equal(status, 'sent', 'a reader must never be able to stop a mailing');
    assert.ok(!(await got(toTorah)).includes(leaver), 'removed although still in the group at send time');
    assert.ok(!(await got(toTorah)).includes(joiner), 'never added');
    assert.ok(!(await got(every)).includes(widen), 'never added');
    assert.ok((await got(every)).includes(joiner));
    for (let i = 0; i < 3; i++) { await clock.advance(16 * 60_000); await t.app.worker.drain(); }
    assert.ok((await groupsOf(joinerId)).includes(torah), 'joined after it went out');
    assert.ok(!(await groupsOf(leaverId)).includes(torah));
  });

  it('an answer that arrives while a paced mailing is going out is checked at the person\'s turn', async () => {
    const who = 'turn@c.example';
    await person(who);
    const replyTo = await ask(who);
    const m = await schedule(null);
    // The list is made now, and the person answers before their turn.
    const { materializeRecipients } = await import('../../src/domain/broadcast/materialize.ts');
    await t.db.withTenant(shop.id, (tx) => materializeRecipients(tx, { tenantId: shop.id, broadcastId: m, isSelfTest: false, at: clock.now() }));
    await say(who, replyTo, '1');
    await run();
    assert.ok(!(await got(m)).includes(who));
    assert.equal((await broadcastRecipients(t.db, shop.id, m)).find((r) => r.email === who)!.skipReason, 'reader_choice');
  });

  it('a break holds mail until its date, says when it ends, and coming back needs nothing', async () => {
    const who = 'break@s.example';
    await person(who);
    const replyTo = await ask(who);
    await say(who, replyTo, 'הפסקה');
    assert.match(last(who).textBody, /07\/10\/2026|\d\d\/\d\d\/2026/);
    assert.match(last(who).textBody, /הפסקה עד/);
    const during = await schedule(null); await run();
    assert.ok(!(await got(during)).includes(who));
    await clock.advance(31 * DAY);
    const after31 = await schedule(null); await run();
    assert.ok((await got(after31)).includes(who));
    // And it can be ended early.
    const r2 = await ask(who);
    await say(who, r2, 'הפסקה');
    await say(who, r2, 'חזרה');
    assert.match(last(who).textBody, /ההפסקה הסתיימה/);
    assert.ok(await count(null) > 0);
    const m = await schedule(null); await run();
    assert.ok((await got(m)).includes(who));
  });

  it('a choice can start a "joined the group" automation, once, and a break holds its message', async () => {
    const who = 'auto@s.example', resting = 'auto2@s.example';
    await person(who); await person(resting);
    const owner = await signIn(t, shop, { email: 'flows@shop.example' });
    const made = await api<{ automation: { id: string } }>(t, owner, 'POST', '/api/automations', { name: 'ברוכים', trigger: { kind: 'joined_group', groupId: torah } });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const aid = made.body.automation.id;
    const added = await api<{ automation: { steps: { id: string }[] } }>(t, owner, 'POST', `/api/automations/${aid}/steps`,
      { kind: 'message', subject: 'ברוכים הבאים לשיעורים', delayMinutes: 0, bodyText: 'שמחים שהצטרפתם לשיעורי התורה.' });
    const messageId = added.body.automation.steps[0]!.id;
    const fresh = await api<{ automation: { reviewDigest: string } }>(t, owner, 'GET', `/api/automations/${aid}`);
    const on = await api<{ ok: boolean }>(t, owner, 'POST', `/api/automations/${aid}/activate`, { reviewDigest: fresh.body.automation.reviewDigest, acknowledgeWarnings: true });
    assert.equal(on.body.ok, true, JSON.stringify(on.body));
    await clock.advance(60_000);
    const sweep = async () => { await clock.advance(60_000); await sweepAutomations(t.db, t.app.queue, clock.now(), { billingEnabled: false, restPause: false, onError: (_id, e) => { throw e; } }); await t.app.worker.drain(); };
    const r = await ask(who);
    const r2 = await ask(resting); await say(resting, r2, '1'); await say(resting, r2, 'הפסקה');
    await say(who, r, '1');
    await sweep();
    assert.deepEqual(await got(messageId), [who], 'the person on a break waits');
    assert.ok(!(await broadcastRecipients(t.db, shop.id, messageId)).some((r) => r.email === resting), 'the step is not even queued for them');
    await say(who, r, '2'); await say(who, r, '1'); await sweep(); await sweep();
    assert.equal(mailsTo(who).filter((m) => m.subject.includes('ברוכים הבאים לשיעורים')).length, 1, 'never twice, however often they change their mind');
    await clock.advance(31 * DAY);
    await sweep();
    assert.equal((await got(messageId)).includes(resting), false, 'a step that fell due during the break is not sent afterwards');
  });

  it('the footer offers it under the removal lines, only when switched on', async () => {
    const who = 'footer@s.example';
    await person(who);
    const m = await schedule(null); await run();
    const body = last(who).textBody;
    assert.ok(body.indexOf('להסרה מהרשימה') < body.indexOf('cust-shop+prefs@'));
    await config({ enabled: false });
    await person('footer2@s.example');
    await schedule(null); await run();
    assert.ok(!last('footer2@s.example').textBody.includes('+prefs@'));
    await config();
    void m;
  });

  it('who leaves and joins again starts clean', async () => {
    const who = 'rejoin@s.example';
    await person(who);
    const replyTo = await ask(who);
    await say(who, replyTo, '1');
    await say(who, shop.address(''), 'הסר');
    await clock.advance(DAY);
    await person(who);
    const m = await schedule(null); await run();
    assert.ok((await got(m)).includes(who));
  });

  it('the owner\'s screen: saved, previewed, counted; refusals; and no other business sees it', async () => {
    const owner = await signIn(t, shop, { email: 'screen@shop.example' });
    const read = await api<{ groups: { id: string }[]; stats: { answered: number; topics: Record<string, number> }; address: string }>(t, owner, 'GET', '/api/preferences');
    assert.equal(read.status, 200);
    assert.ok(read.body.stats.answered > 0);
    assert.match(read.body.address, /^cust-shop\+prefs@/);
    const good = { enabled: true, pause: false, topicsOnly: false, topics: [{ groupId: torah, name: 'תורה', about: '' }] };
    const preview = await api<{ mail: { textBody: string } }>(t, owner, 'POST', '/api/preferences/preview', good);
    assert.match(preview.body.mail.textBody, /1\. תורה/);
    for (const [patch, code] of [
      [{ topics: [{ groupId: torah, name: 'ראו www.example.com', about: '' }] }, 'topic_name'],
      [{ topics: [{ groupId: torah, name: 'א', about: 'כתבו ל a@b.co' }] }, 'topic_about'],
      [{ topics: [{ groupId: torah, name: 'טיפים להסיר כתמים', about: '' }] }, 'topic_leave_word'],
      [{ topics: [{ groupId: torah, name: 'א', about: 'איך לבטל ריחות' }] }, 'topic_leave_word'],
      [{ topics: [] }, 'topics_required'],
      [{ topics: Array.from({ length: 9 }, () => ({ groupId: torah, name: 'א', about: '' })) }, 'topics_too_many'],
      [{ topics: [{ groupId: '00000000-0000-4000-8000-000000000000', name: 'א', about: '' }] }, 'topic_group'],
    ] as const) {
      const r = await api<{ error: string }>(t, owner, 'POST', '/api/preferences', { ...good, ...patch });
      assert.equal(r.status, 400, code);
      assert.equal(r.body.error, code);
    }
    const other = await createTenant(t.db, 'other');
    const theirs = await signIn(t, other);
    const foreign = await api(t, theirs, 'POST', '/api/preferences', good);
    assert.equal(foreign.status, 400, 'another business\'s group is not a topic');
    const sid = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ subscriber_id: string }>(`SELECT subscriber_id FROM preference_changes LIMIT 1`)).rows[0]!.subscriber_id);
    assert.equal((await api(t, theirs, 'GET', `/api/subscribers/${sid}/preferences`)).status, 404);
    const mine = await api<{ changes: unknown[] }>(t, owner, 'GET', `/api/subscribers/${sid}/preferences`);
    assert.ok(mine.body.changes.length > 0);
    const seen = await t.db.withTenant(other.id, async (tx) => (await tx.query(`SELECT 1 FROM preference_changes UNION ALL SELECT 1 FROM preference_mails UNION ALL SELECT 1 FROM preference_group_waits`)).rowCount);
    assert.equal(seen, 0, 'row security');
    void composeBroadcast;
  });

  it('somebody who left out the topic is not reported as waiting for plan room', async () => {
    // Its own business (a tiny plan stays on it), last in the file.
    shop = await createTenant(t.db, 'room'); await configureSender(t.db, shop.id);
    torah = await group('תורה ב'); sales = await group('מבצעים ב'); await config();
    const [a, b] = ['room1@s.example', 'room2@s.example'];
    const owner = await signIn(t, shop, { email: 'room@shop.example' });
    const topic = sales;
    const made = await api<{ automation: { id: string } }>(t, owner, 'POST', '/api/automations', { name: 'מקום', trigger: { kind: 'joined_group', groupId: topic } });
    const aid = made.body.automation.id;
    await api(t, owner, 'POST', `/api/automations/${aid}/steps`, { kind: 'message', subject: 'מבצע ראשון', delayMinutes: 1440, bodyText: 'שלום, יש מבצע.' });
    const fresh = await api<{ automation: { reviewDigest: string } }>(t, owner, 'GET', `/api/automations/${aid}`);
    const on = await api<{ ok: boolean }>(t, owner, 'POST', `/api/automations/${aid}/activate`, { reviewDigest: fresh.body.automation.reviewDigest, acknowledgeWarnings: true });
    assert.equal(on.body.ok, true, JSON.stringify(on.body));
    await clock.advance(60_000);
    const sweep = async () => { await sweepAutomations(t.db, t.app.queue, clock.now(), { billingEnabled: true, restPause: false, onError: (_id, e) => { throw e; } }); await t.app.worker.drain(); };
    await activate(t, shop.id, (await insertPlan(t, { periodBroadcastSends: 1, maxActiveSubscribers: 1000 })).id,
      new Date(clock.now().getTime() - DAY), new Date(clock.now().getTime() + 30 * DAY));
    await person(a); await person(b);
    const ra = await ask(a); await say(a, ra, '2');
    await clock.advance(1000);
    const rb = await ask(b); await say(b, rb, '2');
    await sweep();
    // A mailing to the topic is scheduled, so b stays in the group (and in the run) until it has its list.
    await schedule(sales, 10);
    await say(b, rb, '1');
    assert.ok((await groupsOf((await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM subscribers WHERE email = $1::citext`, [b])).rows[0]!.id)))).includes(sales));
    await clock.advance(DAY + 60_000); await sweep(); await sweep();
    const limited = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ at: Date | null }>(`SELECT plan_limited_at AS at FROM automations WHERE id = $1`, [aid])).rows[0]!.at);
    assert.equal(mailsTo(a).filter((m) => m.subject.includes('מבצע ראשון')).length, 1);
    assert.equal(limited, null, 'nobody is waiting for room: the other one left the topic out');
  });
});
