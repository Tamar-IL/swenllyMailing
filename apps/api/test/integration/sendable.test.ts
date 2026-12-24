/**
 * Who may be written to: one answer, whoever asks. People in every combination of state, consent, way in and suppression are
 * written straight into the tables, more than any door of the product can make, and every place that decides is asked about each:
 * a mailing, the count before it, the plan, an automation, its trial, a group, and the database's own guard.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { connectSuperuser } from '../helpers/db.ts';
import { sweepAutomations, type AutomationView } from '../../src/domain/automations/service.ts';
import { countExcluded, countSendable, materializeRecipients } from '../../src/domain/broadcast/materialize.ts';
import { suppressedSql } from '../../src/domain/broadcast/sendable.ts';
import { manualClock } from '../../src/lib/clock.ts';

const STATUS = ['ACTIVE', 'PENDING', 'UNSUBSCRIBED', 'BOUNCED'] as const;
const CONSENT = ['none', 'pending', 'confirmed', 'revoked', 'released'] as const;
/** The request leg: a mail (also what the owner adds and the API invites come from), the owner's statement for a list, a form. */
const DOOR = ['inbound_email', 'owner_attestation', 'web_form'] as const;
const BLOCK = ['none', 'for good', 'for now', 'over', 'until they return'] as const;
type Person = { email: string; status: (typeof STATUS)[number]; consent: (typeof CONSENT)[number]; door: (typeof DOOR)[number]; block: (typeof BLOCK)[number]; test: boolean };

const people: Person[] = [];
for (const status of STATUS) for (const consent of CONSENT) for (const door of DOOR) for (const block of BLOCK) for (const test of [false, true]) {
  // The rest of the test people differ in nothing that is asked about.
  if (test && (door !== 'inbound_email' || status !== 'ACTIVE')) continue;
  people.push({ email: `p${people.length}@people.example`, status, consent, door, block, test });
}
/** The rule, said here in words of its own. */
const may = (p: Person): boolean => !p.test && p.status === 'ACTIVE' && p.consent === 'confirmed' && (p.block === 'none' || p.block === 'over');

describe('who may be written to', () => {
  // The guard in the database reads the database's clock, so the test runs at today's date.
  const clock = manualClock(new Date());
  let t: TestApp, a: TestTenant, b: TestTenant, s: Session, group: string;
  const sql = async <T extends object>(q: string, p: unknown[] = []): Promise<T[]> => { const c = await connectSuperuser(t.database); try { return (await c.query(q, p)).rows as T[]; } finally { await c.end(); } };
  const own = async <T extends object>(q: string, p: unknown[] = []): Promise<T[]> => (await t.db.withTenant(a.id, (tx) => tx.query(q, p))).rows as unknown as T[];
  const expected = people.filter(may).map((p) => p.email).sort();

  before(async () => {
    t = await createTestApp({ label: 'sendable', clock });
    a = await createTenant(t.db, 'alpha'); b = await createTenant(t.db, 'beta');
    await configureSender(t.db, a.id); s = await signIn(t, a);
    group = (await api<{ group: { id: string } }>(t, s, 'POST', '/api/groups', { name: 'הבדיקה' })).body.group.id;
    const c = await connectSuperuser(t.database);
    try {
      // States no door makes are the point, so the table's own checks step aside in this throw-away database.
      const checks = await c.query<{ n: string }>(`SELECT conname AS n FROM pg_constraint WHERE conrelid = 'consent_records'::regclass AND contype = 'c'`);
      for (const { n } of checks.rows) await c.query(`ALTER TABLE consent_records DROP CONSTRAINT "${n}"`);
      await c.query(`SET session_replication_role = replica`);
      const day = 86_400_000, now = clock.now().getTime(), joined = new Date(now - 60_000);
      for (const tenant of [a, b]) for (const [i, p] of people.entries()) {
        // The other business holds the same people, each the other way round: nothing of it may show here.
        const q: Person = tenant === a ? p : { ...p, status: p.status === 'ACTIVE' ? 'UNSUBSCRIBED' : 'ACTIVE', consent: p.consent === 'confirmed' ? 'revoked' : 'confirmed', block: p.block === 'none' ? 'for good' : 'none' };
        const id = (await c.query<{ id: string }>(
          `INSERT INTO subscribers (tenant_id, email, status, consent_mode, is_test, unsubscribe_token, created_at, activated_at, pending_expires_at)
           VALUES ($1::uuid, $2, $3::subscriber_status, 'double_opt_in', $4, translate(rpad(md5($1::uuid::text || $5::int::text), 26, 'a'), '0189', 'wxyz'), $6, $6, $7) RETURNING id`,
          [tenant.id, q.email, q.status, q.test, i, joined, new Date(now + day)])).rows[0]!.id;
        if (q.consent !== 'none') await c.query(
          `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at, request_from_address, request_dmarc, request_raw_text, confirmed_at, revoked_at, retain_until, request_kind, trust_basis)
           VALUES ($1, $2, $3::text::citext, $4::consent_record_state, 'double_opt_in', $5, $3::text::citext, 'pass', '', $5, $6, $7, $8::consent_request_kind, $9::consent_trust_basis)`,
          [tenant.id, id, q.email, q.consent === 'pending' ? 'pending' : 'confirmed', joined, q.consent === 'revoked' ? joined : null, new Date(now + 900 * day), q.door, q.consent === 'released' ? 'operator_release' : 'dmarc_verified']);
        if (q.block !== 'none') await c.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent, expires_at) VALUES ($1, $2, 'hard_bounce', $3, $4)`,
          [tenant.id, q.email, q.block === 'for good', q.block === 'for now' ? new Date(now + day) : q.block === 'over' ? new Date(now - day) : null]);
      }
      await c.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) SELECT tenant_id, $2, id, 'manual', $3 FROM subscribers WHERE tenant_id = $1`, [a.id, group, joined]);
    } finally { await c.end(); }
  });
  after(async () => { await t?.drop(); });

  const mailing = async () => (await own<{ id: string }>(`INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1, '[פרסומת] א', 'גוף') RETURNING id`, [a.id]))[0]!.id;
  const recipients = async (id: string) => (await own<{ email: string }>(`SELECT email::text AS email FROM broadcast_recipients WHERE broadcast_id = $1`, [id])).map((x) => x.email).sort();

  it('covers every state: some may, most may not', () => { assert.ok(expected.length >= 6 && people.length > 300, `${expected.length} of ${people.length}`); });

  it('a mailing, to everyone and to a group, and the counts before it', async () => {
    const at = clock.now();
    for (const g of [null, group]) {
      const id = await mailing();
      await t.db.withTenant(a.id, (tx) => materializeRecipients(tx, { tenantId: a.id, broadcastId: id, isSelfTest: false, at, audienceGroupId: g }));
      assert.deepEqual(await recipients(id), expected);
      assert.equal(await t.db.withTenant(a.id, (tx) => countSendable(tx, a.id, at, g)), expected.length);
      const out = await t.db.withTenant(a.id, (tx) => countExcluded(tx, a.id, at, g));
      const real = people.filter((p) => !p.test), of = (status: string) => real.filter((p) => p.status === status).length;
      // Everybody on the list is somewhere, and active = will get it + active but may not.
      assert.deepEqual(out, { pending: of('PENDING'), unsubscribed: of('UNSUBSCRIBED'), bounced: of('BOUNCED'), suppressed: of('ACTIVE') - expected.length, test: people.length - real.length, notChosen: 0, paused: 0 });
    }
    assert.equal((await api<{ group: { sendable: number } }>(t, s, 'GET', `/api/groups/${group}`)).body.group.sendable, expected.length);
  });

  it('the guard in the database lets in exactly the same people, whoever asks it (and the owner\'s own test address)', async () => {
    const id = await mailing();
    const let_in = await t.db.withTenant(a.id, async (tx) => {
      const ok: string[] = [];
      for (const p of people) {
        await tx.query('SAVEPOINT one');
        try { await tx.query(`INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id) SELECT $1, $2, id FROM subscribers WHERE tenant_id = $1 AND email = $3`, [a.id, id, p.email]); ok.push(p.email); }
        catch { await tx.query('ROLLBACK TO SAVEPOINT one'); }
      }
      return ok;
    });
    assert.deepEqual(let_in.sort(), people.filter((p) => may({ ...p, test: false })).map((p) => p.email).sort());
  });

  it('an automation writes to the same people, and its trial says so of each', async () => {
    let flow = (await api<{ automation: AutomationView }>(t, s, 'POST', '/api/automations', { name: 'סדרה', trigger: { kind: 'subscribed' } })).body.automation;
    flow = (await api<{ automation: AutomationView }>(t, s, 'POST', `/api/automations/${flow.id}/steps`, { kind: 'message', subject: 'שלום', bodyText: 'שלום לכם', delayMinutes: 0 })).body.automation;
    const on = await api<{ ok: boolean }>(t, s, 'POST', `/api/automations/${flow.id}/activate`, { reviewDigest: flow.reviewDigest, acknowledgeWarnings: true });
    assert.equal(on.body.ok, true, JSON.stringify(on.body));
    // It takes only who joins from now on, so they all just did.
    await clock.advance(60_000);
    await sql(`SET session_replication_role = replica; UPDATE subscribers SET activated_at = '${clock.now().toISOString()}' WHERE tenant_id = '${a.id}'`);
    await clock.advance(1000);
    for (let i = 0; i < 3; i++) await sweepAutomations(t.db, t.app.queue, clock.now(), { billingEnabled: false, restPause: false, onError: (_i, e) => { throw e; } });
    assert.deepEqual(await recipients(flow.steps[0]!.id), expected);

    const ids = new Map((await own<{ id: string; email: string }>(`SELECT id, email::text AS email FROM subscribers`)).map((x) => [x.email, x.id]));
    // Asked about somebody who has not had it yet.
    await sql(`DELETE FROM broadcast_recipients WHERE broadcast_id = $1`, [flow.steps[0]!.id]);
    const said: string[] = [];
    for (const p of people.filter((x) => !x.test)) {
      const r = await api<{ trial: { entries: { result: string }[] } }>(t, s, 'GET', `/api/automations/${flow.id}/trial?subscriberId=${ids.get(p.email)}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      if (r.body.trial.entries[0]?.result === 'happens') said.push(p.email);
    }
    assert.deepEqual(said.sort(), expected);
  });

  it('"suppressed" itself: for good, for now and until they return; not once it is over', async () => {
    const r = await own<{ email: string }>(`SELECT s.email::text AS email FROM subscribers s WHERE s.tenant_id = $1 AND ${suppressedSql('s.tenant_id', 's.email', '$2')}`, [a.id, clock.now()]);
    assert.deepEqual(r.map((x) => x.email).sort(), people.filter((p) => !['none', 'over'].includes(p.block)).map((p) => p.email).sort());
  });

  it('what a reader chose holds an automation as it says in its trial: a break, and the topic it starts from', async () => {
    await configureSender(t.db, b.id); const sb = await signIn(t, b, { email: 'chooser@beta.example' });
    const topic = (await api<{ group: { id: string } }>(t, sb, 'POST', '/api/groups', { name: 'מתכונים' })).body.group.id;
    let flow = (await api<{ automation: AutomationView }>(t, sb, 'POST', '/api/automations', { name: 'נושא', trigger: { kind: 'joined_group', groupId: topic } })).body.automation;
    flow = (await api<{ automation: AutomationView }>(t, sb, 'POST', `/api/automations/${flow.id}/steps`, { kind: 'message', subject: 'שלום', bodyText: 'שלום לכם', delayMinutes: 0 })).body.automation;
    assert.equal((await api<{ ok: boolean }>(t, sb, 'POST', `/api/automations/${flow.id}/activate`, { reviewDigest: flow.reviewDigest, acknowledgeWarnings: true })).body.ok, true);
    await clock.advance(60_000);
    const ids: Record<string, string> = {};
    for (const who of ['plain', 'break', 'over', 'topic', 'general']) ids[who] = await subscribeAndConfirm(t, b, `${who}@choice.example`);
    const inB = <T,>(q: string, args: unknown[]) => t.db.withTenant(b.id, async (tx) => (await tx.query(q, args)).rows as T[]);
    const day = 86_400_000, at = clock.now();
    for (const [who, offered, general, until] of [['break', [], true, day], ['over', [], true, -day], ['topic', [topic], true, null], ['general', [], false, null]] as const) await inB(
      `INSERT INTO preference_changes (tenant_id, subscriber_id, at, offered, general, paused_until, from_address, dmarc, their_words) VALUES ($1, $2, $3, $4, $5, $6, 'x@choice.example', 'pass', '')`,
      [b.id, ids[who], at, offered, general, until === null ? null : new Date(at.getTime() + until)]);
    for (const id of Object.values(ids)) await inB(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1, $2, $3, 'manual', $4)`, [b.id, topic, id, at]);
    const said: string[] = [];
    for (const [who, id] of Object.entries(ids)) {
      const r = await api<{ trial: { entries: { result: string }[] } }>(t, sb, 'GET', `/api/automations/${flow.id}/trial?subscriberId=${id}`);
      if (r.body.trial.entries[0]?.result === 'happens') said.push(who);
    }
    await clock.advance(1000);
    for (let i = 0; i < 3; i++) await sweepAutomations(t.db, t.app.queue, clock.now(), { billingEnabled: false, restPause: false, onError: (_i, e) => { throw e; } });
    const got = (await inB<{ email: string }>(`SELECT split_part(email::text, '@', 1) AS email FROM broadcast_recipients WHERE broadcast_id = $1`, [flow.steps[0]!.id])).map((x) => x.email);
    assert.deepEqual([said.sort(), got.sort()], [['general', 'over', 'plain'], ['general', 'over', 'plain']]);
  });

  it('somebody who left and came back is written to again: joining takes the old suppression away', async () => {
    await configureSender(t.db, b.id);
    await subscribeAndConfirm(t, b, 'back@people.example');
    const at = clock.now(), count = () => t.db.withTenant(b.id, (tx) => countSendable(tx, b.id, at));
    const n = await count();
    const id = (await sql<{ id: string }>(`SELECT id FROM subscribers WHERE tenant_id = $1 AND email = 'back@people.example'`, [b.id]))[0]!.id;
    const sb = await signIn(t, b);
    assert.ok((await api(t, sb, 'POST', `/api/subscribers/${id}/unsubscribe`)).status < 300);
    assert.equal(await count(), n - 1);
    await subscribeAndConfirm(t, b, 'back@people.example', 'again');
    assert.equal(await count(), n);
  });
});
