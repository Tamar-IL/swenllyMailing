/**
 * TEAM — the viewer, the bookkeeper and an editor limited to areas, over HTTP.
 *
 * Two questions, asked of every route in the manifest: is a line that is not theirs refused, and does an answer they CAN read
 * name anybody who may not be named to them. The second is asked of the answers themselves: the business is full of people whose
 * addresses, names, answers and bounce reasons are known here, and every body is searched for them.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { seedStorageAccount, seedTenant, type SeededTenant } from '../helpers/seed.ts';
import { API_ROUTES } from '../../src/http/routes.manifest.ts';
import { asksWhichMessage, mayReach, seesPeople } from '../../src/http/editorAccess.ts';
import { createOwnerUser } from '../../src/domain/auth/login.ts';
import { logIn, OWNER_PASSWORD } from '../helpers/dashboard.ts';
import type { DashboardRoute } from '../../src/http/kernel.ts';

const ROUTES = API_ROUTES.filter((r): r is DashboardRoute => r.auth === 'session');
const NOBODY = '00000000-0000-4000-8000-000000000000';
const key = (r: { method: string; url: string }): string => `${r.method} ${r.url}`;
const PEOPLE = /@rolesshop\.example|שרה-לדוגמה|mailbox full for/;
type Who = { role: string; areas: string[] | null };
const PERSONS: { name: string; who: Who }[] = [
  { name: 'viewer', who: { role: 'viewer', areas: null } },
  { name: 'bookkeeper', who: { role: 'bookkeeper', areas: null } },
  ...['campaigns', 'automations', 'subscribers', 'files', 'reports'].map((a) => ({ name: a, who: { role: 'member', areas: [a] } })),
  { name: 'files-and-people', who: { role: 'member', areas: ['files', 'subscribers'] } },
];

describe('TEAM: the smaller roles', () => {
  let t: TestApp; let su: Awaited<ReturnType<typeof connectSuperuser>>; let seed: SeededTenant; let otherSeed: SeededTenant;
  let owner: Session; const session = new Map<string, Session>();
  let automationId = ''; let stepMessage = ''; let draftId = ''; let groupId = '';

  /** Somebody of this role, through the real sign-in. */
  const person = async (tenant: { id: string }, email: string, who: Who): Promise<Session> => {
    const userId = await createOwnerUser(t.db, { tenantId: tenant.id, email, password: OWNER_PASSWORD, displayName: 'איש צוות' });
    await su.query(`UPDATE tenant_members SET role = $3::tenant_role, areas = $4 WHERE tenant_id = $1 AND user_id = $2`, [tenant.id, userId, who.role, who.areas]);
    return logIn(t, email, OWNER_PASSWORD, { userId, tenantId: tenant.id });
  };
  const idFor = (r: DashboardRoute): string => ({
    broadcast: seed.broadcastId, subscriber: seed.activeSubscriberIds[0]!, file: seed.fileId, automation: automationId, group: groupId,
  } as Record<string, string>)[r.resource ?? ''] ?? NOBODY;
  const at = (r: DashboardRoute): string => r.url.replace(/:[a-zA-Z0-9_]+/g, idFor(r));

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'teamroles', assistant: true });
    su = await connectSuperuser(t.database);
    const sa = await seedStorageAccount(t.db);
    seed = await seedTenant(t.db, 'rolesshop', sa); otherSeed = await seedTenant(t.db, 'rolesother', sa);
    owner = await signIn(t, { id: seed.id, slug: 'rolesshop' } as TestTenant, { email: 'boss@team.example' });
    await configureSender(t.db, seed.id);
    // Not a subscriber's address, so the search below must not take it for one.
    await su.query(`UPDATE tenants SET owner_email = 'boss@team.example' WHERE id = $1`, [seed.id]);
    const one = async (sql: string, p: unknown[]): Promise<string> => (await su.query<{ id: string }>(sql, p)).rows[0]!.id;
    // Everything a report could name somebody by: a failure whose reason quotes the address, somebody who left, a name, a phone.
    await su.query(`UPDATE broadcast_recipients SET status = 'bounced', failed_at = now() WHERE id = $1`, [seed.recipientIds[0]]);
    await su.query(`INSERT INTO delivery_events (tenant_id, provider_event_id, event_type, email, broadcast_id, broadcast_recipient_id, reason, occurred_at)
                    VALUES ($1,'evt-roles-b','hard_bounce','a1@rolesshop.example',$2,$3,'mailbox full for a1@rolesshop.example', now())`, [seed.id, seed.broadcastId, seed.recipientIds[0]]);
    await su.query(`UPDATE broadcast_recipients SET status = 'sent', sent_at = now() - interval '1 hour' WHERE id = $1`, [seed.recipientIds[1]]);
    await su.query(`UPDATE broadcasts SET started_at = now() - interval '1 hour' WHERE id = $1`, [seed.broadcastId]);
    await su.query(`UPDATE subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = now() WHERE id = $1`, [seed.activeSubscriberIds[1]]);
    const field = await one(`INSERT INTO subscriber_fields (tenant_id, name, kind, position, created_at) VALUES ($1,'שם מלא','text',0, now()) RETURNING id`, [seed.id]);
    await su.query(`INSERT INTO subscriber_field_values (tenant_id, field_id, subscriber_id, value_text, updated_at) VALUES ($1,$2,$3,'שרה-לדוגמה', now())`, [seed.id, field, seed.activeSubscriberIds[0]]);
    groupId = await one(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at, created_at) VALUES ($1,'לקוחות','owner_typed', now(), now()) RETURNING id`, [seed.id]);
    await su.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1,$2,$3,'manual', now())`, [seed.id, groupId, seed.activeSubscriberIds[0]]);
    draftId = (await api<{ id?: string; broadcast?: { id: string } }>(t, owner, 'POST', '/api/broadcasts', { subject: 'טיוטה-סודית', bodyText: 'שלום' })).body.id ?? '';
    if (!draftId) draftId = await one(`SELECT id FROM broadcasts WHERE tenant_id = $1 AND subject = 'טיוטה-סודית'`, [seed.id]);
    automationId = await one(`INSERT INTO automations (tenant_id, name, trigger_kind, created_at, updated_at) VALUES ($1,'סדרה','subscribed', now(), now()) RETURNING id`, [seed.id]);
    const step = await api(t, owner, 'POST', `/api/automations/${automationId}/steps`, { kind: 'message', delayMinutes: 0, subject: 'שלב ראשון', bodyText: 'שלום' });
    stepMessage = (await su.query<{ id: string }>(`SELECT id FROM broadcasts WHERE automation_id = $1`, [automationId])).rows[0]?.id ?? assert.fail(`no step: ${step.status} ${JSON.stringify(step.body)}`);
    for (const p of PERSONS) session.set(p.name, await person(seed, `${p.name}@team.example`, p.who));
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('403 on every line that is not theirs, and what is theirs is reached', async () => {
    const wrong: string[] = [];
    for (const p of PERSONS) {
      for (const r of ROUTES) {
        if (/\/api\/businesses\/(switch|join)/.test(r.url)) continue;
        const may = mayReach(p.who, r.method, r.url);
        if (may && asksWhichMessage(p.who, r.method, r.url)) continue;   // asked of real messages below
        if (may && r.method !== 'GET') continue;
        const res = await api<{ error?: string }>(t, session.get(p.name)!, r.method, at(r), r.method === 'GET' ? undefined : { confirm: true, role: 'owner', email: 'x@attacker.example' });
        if (may ? res.status === 403 || res.status >= 500 : res.status !== 403 || res.body.error !== 'role_refused') wrong.push(`${p.name}: ${key(r)} -> ${res.status} ${JSON.stringify(res.body).slice(0, 100)}`);
      }
    }
    assert.deepEqual(wrong, []);
  });

  it('NO ANSWER names a subscriber to somebody who may not see subscribers; the same search does find them in the owner\'s answers', async () => {
    const wrong: string[] = []; let read = 0; const found = new Set<string>();
    for (const r of ROUTES.filter((x) => x.method === 'GET')) if (PEOPLE.test(JSON.stringify((await api(t, owner, 'GET', at(r))).body))) found.add(r.url);
    for (const url of ['/api/broadcasts/:id', '/api/subscribers', '/api/subscribers/:id', '/api/file-log', '/api/files/:id/recipients', '/api/groups/:id/members', '/api/activity']) assert.ok(found.has(url), `the search is blind to ${url}`);
    for (const p of PERSONS.filter((x) => !seesPeople(x.who))) {
      for (const r of ROUTES.filter((x) => x.method === 'GET' && mayReach(p.who, x.method, x.url))) {
        for (const url of new Set([at(r), ...(r.resource === 'broadcast' ? [r.url.replace(':id', draftId), r.url.replace(':id', stepMessage)] : [])])) {
          const res = await api(t, session.get(p.name)!, 'GET', url); read++;
          const hit = PEOPLE.exec(JSON.stringify(res.body));
          if (hit) wrong.push(`${p.name}: GET ${url} -> ${hit[0]}`);
        }
      }
    }
    assert.ok(read > 60, `only ${read} answers were read`);
    assert.deepEqual(wrong, []);
  });

  it('the report keeps its numbers and says that the people were left out', async () => {
    type R = { outcomes: object; failures: unknown[]; unsubscribes: unknown[]; peopleHidden?: boolean };
    const url = `/api/broadcasts/${seed.broadcastId}`;
    const mine = (await api<R>(t, owner, 'GET', url)).body; const theirs = (await api<R>(t, session.get('viewer')!, 'GET', url)).body;
    assert.ok(mine.failures.length > 0 && mine.unsubscribes.length > 0); assert.equal(mine.peopleHidden, undefined);
    assert.deepEqual([theirs.failures, theirs.unsubscribes, theirs.peopleHidden], [[], [], true]);
    assert.deepEqual(theirs.outcomes, mine.outcomes);
  });

  it('a draft is a 404 for whoever does not write it, on the report and on the picture of it', async () => {
    const got: Record<string, number[]> = {};
    for (const n of ['viewer', 'reports', 'campaigns', 'automations']) {
      got[n] = [];
      for (const id of [draftId, stepMessage]) got[n].push((await api(t, session.get(n)!, 'GET', `/api/broadcasts/${id}`)).status);
    }
    assert.deepEqual(got, { viewer: [404, 404], reports: [404, 404], campaigns: [200, 404], automations: [404, 200] });
    // The picture of it answers the same: the owner's own designed draft, which the owner does see.
    const from = await api<{ design: unknown }>(t, owner, 'POST', '/api/design/from-text', { subject: 'טיוטה-סודית', bodyText: 'שלום' });
    assert.equal((await api(t, owner, 'PATCH', `/api/broadcasts/${draftId}`, { design: from.body.design })).status, 200);
    const picture = async (who: Session): Promise<number> => (await t.app.http.inject({ method: 'GET', url: `/api/broadcasts/${draftId}/preview`, headers: { cookie: who.cookie } })).statusCode;
    assert.deepEqual([await picture(owner), await picture(session.get('viewer')!), await picture(session.get('reports')!)], [200, 404, 404]);
    assert.equal((await api(t, owner, 'PATCH', `/api/broadcasts/${draftId}`, { design: null })).status, 200);
  });

  it('writing: a mailing is for whoever has the campaigns, a step for whoever has the automations, and neither for the other', async () => {
    for (const [n, mine, notMine] of [['campaigns', draftId, stepMessage], ['automations', stepMessage, draftId]] as const) {
      const s = session.get(n)!;
      for (const [m, u] of [['GET', 'review'], ['POST', 'lint'], ['PATCH', '']] as const) {
        const call = (id: string) => api<{ error?: string }>(t, s, m, `/api/broadcasts/${id}${u && `/${u}`}`, m === 'PATCH' ? { bodyText: `נכתב בידי ${n}` } : undefined);
        const ok = await call(mine); assert.equal(ok.status, 200, `${n} ${m} ${u}: ${JSON.stringify(ok.body)}`);
        const no = await call(notMine); assert.deepEqual([no.status, no.body.error], [403, 'role_refused'], `${n} ${m} ${u}`);
      }
      assert.equal((await api(t, s, 'GET', `/api/broadcasts/${NOBODY}/review`)).status, 404);
    }
    const texts = (await su.query<{ b: string }>(`SELECT body_text AS b FROM broadcasts WHERE id = ANY($1)`, [[draftId, stepMessage]])).rows.map((x) => x.b).sort();
    assert.deepEqual(texts, ['נכתב בידי automations', 'נכתב בידי campaigns']);
  });

  it('what would happen to a real subscriber is not told to whoever may not see subscribers', async () => {
    const url = `/api/automations/${automationId}/trial?subscriberId=${seed.activeSubscriberIds[0]}`;
    assert.equal((await api(t, session.get('automations')!, 'GET', url)).status, 403);
    assert.equal((await api(t, session.get('automations')!, 'GET', `/api/automations/${automationId}/trial`)).status, 200);
  });

  it('alerts: each person hears only of what they can open', async () => {
    await su.query(`INSERT INTO anomalies (tenant_id, kind, severity, scope_key, detail, first_seen_at, last_seen_at) VALUES ($1, 'rate.sender', 'warn', 'roles', '{}', now(), now())`, [seed.id]);
    await su.query(`UPDATE broadcasts SET status = 'failed' WHERE id = $1`, [seed.broadcastId]);
    const kinds = async (s: Session, url: string, f: string) => ((await api<Record<string, { kind: string }[]>>(t, s, 'GET', url)).body[f] ?? []).map((c) => c.kind).sort();
    const all = await kinds(owner, '/api/home', 'actionStrip');
    assert.ok(all.includes('broadcast_failed') && all.includes('rate_limited'), all.join());
    for (const [n, want] of [['viewer', ['broadcast_failed']], ['subscribers', []], ['files', []], ['reports', ['broadcast_failed']]] as const) {
      assert.deepEqual((await kinds(session.get(n)!, '/api/home', 'actionStrip')).filter((k) => k !== 'bounces' && k !== 'sending_stopped'), want, n);
      assert.deepEqual((await kinds(session.get(n)!, '/api/notices', 'items')).filter((k) => k !== 'bounces' && k !== 'sending_stopped'), want, n);
    }
    assert.ok(!(await kinds(session.get('viewer')!, '/api/notices', 'items')).some((k) => k === 'bounces' || k === 'sending_stopped'));
  });

  it('an unknown role, or none of the areas of this release, gets nothing and no error of the server', async () => {
    const s = await person(seed, 'later@team.example', { role: 'member', areas: ['reports'] });
    // The database does not take either value today, so a later release is played by taking its rules away for one row.
    await su.query(`ALTER TABLE tenant_members DROP CONSTRAINT tenant_members_areas`);
    await su.query(`UPDATE tenant_members SET areas = '{surveys}' WHERE user_id = $1`, [s.userId]);
    assert.equal((await api(t, s, 'GET', '/api/reports')).status, 403); assert.equal((await api(t, s, 'GET', '/api/subscribers')).status, 403);
    await su.query(`ALTER TYPE tenant_role ADD VALUE 'auditor'`);
    await su.query(`UPDATE tenant_members SET role = 'auditor', areas = NULL WHERE user_id = $1`, [s.userId]);
    const wrong: string[] = [];
    for (const r of ROUTES) { const st = (await api(t, s, r.method, at(r), r.method === 'GET' ? undefined : {})).status; if (st !== 403) wrong.push(`${key(r)} -> ${st}`); }
    assert.deepEqual(wrong, []);
  });

  it('CHANGING: the next request follows it, both ways; the change of areas is on the record and told to the person', async () => {
    const s = await person(seed, 'moved@team.example', { role: 'member', areas: null });
    const change = (body: object) => api<{ error?: string; members: { userId: string; role: string; areas: string[] | null }[] }>(t, owner, 'PATCH', `/api/team/members/${s.userId}`, body);
    const reach = async () => { const o: number[] = []; for (const u of ['/api/subscribers', '/api/reports', '/api/billing', '/api/automations']) o.push((await api(t, s, 'GET', u)).status); return o; };
    assert.deepEqual(await reach(), [200, 200, 403, 200]);
    const r = await change({ role: 'member', areas: ['reports', 'automations'] });
    assert.deepEqual(r.body.members.find((m) => m.userId === s.userId)!.areas, ['automations', 'reports']);
    assert.deepEqual(await reach(), [403, 200, 403, 200]);
    await change({ role: 'viewer' }); assert.deepEqual(await reach(), [403, 200, 403, 403]);
    await change({ role: 'bookkeeper' }); assert.deepEqual(await reach(), [403, 403, 200, 403]);
    // Back to an editor: with no limit, not with the one from before.
    await change({ role: 'member' }); assert.deepEqual(await reach(), [200, 200, 403, 200]);
    // All of the areas is no limit.
    const all = await change({ role: 'member', areas: ['files', 'reports', 'subscribers', 'automations', 'campaigns'] });
    assert.equal(all.body.members.find((m) => m.userId === s.userId)!.areas, null);
    for (const bad of [{ role: 'member', areas: [] }, { role: 'member', areas: ['forms'] }, { role: 'member', areas: 'reports' }, { role: 'viewer', areas: ['reports'] }, { role: 'owner', areas: ['reports'] }]) {
      const no = await change(bad); assert.deepEqual([no.status, no.body.error], [400, 'areas_invalid'], JSON.stringify(bad));
    }
    assert.equal((await change({ role: 'admin' })).status, 400);
    const log = (await su.query<{ detail: object }>(`SELECT detail FROM audit_log WHERE tenant_id = $1 AND action = 'team.role_changed' ORDER BY id`, [seed.id])).rows.map((x) => x.detail);
    assert.deepEqual(log.slice(0, 2), [{ from: 'member', to: 'member', toAreas: ['automations', 'reports'] }, { from: 'member', to: 'viewer', fromAreas: ['automations', 'reports'] }]);
    await t.app.worker.drain();
    const told = t.outbound.sent.filter((m) => m.to === s.email).map((m) => m.textBody!);
    for (const w of [/השתנו התחומים/, /שונה לצופה/, /שונה למנהל חשבונות/, /שונה לעורך/]) assert.ok(told.some((b) => w.test(b)), `${w}\n${told.join('\n-----\n')}`);
  });

  it('LAST OWNER: cannot be given any smaller role, and an owner who steps down takes their open invitations with them', async () => {
    for (const role of ['member', 'viewer', 'bookkeeper']) {
      await su.query(`DELETE FROM tenant_members WHERE tenant_id = $1 AND role = 'owner' AND user_id <> $2`, [seed.id, owner.userId]);
      const no = await api<{ error: string }>(t, owner, 'PATCH', `/api/team/members/${owner.userId}`, { role });
      assert.deepEqual([no.status, no.body.error], [409, 'last_owner'], role);
      const second = await person(seed, `second-${role}@team.example`, { role: 'owner', areas: null });
      assert.equal((await api(t, second, 'POST', '/api/team/invites', { email: `by-${role}@else.example`, role: 'viewer' })).status, 200);
      const down = await api<{ members: unknown[] }>(t, second, 'PATCH', `/api/team/members/${second.userId}`, { role });
      assert.deepEqual([down.status, down.body.members], [200, []], role);
      assert.equal((await api(t, second, 'GET', '/api/team')).status, 403);
      assert.equal((await su.query(`SELECT 1 FROM team_invites WHERE tenant_id = $1 AND email = $2 AND cancelled_at IS NULL`, [seed.id, `by-${role}@else.example`])).rowCount, 0);
    }
  });

  it('INVITED as a limited editor and as a viewer: the mail says what it is, and they come in as exactly that', async () => {
    for (const [email, body, areas] of [['inv-e@join.example', { role: 'member', areas: ['files'] }, ['files']], ['inv-v@join.example', { role: 'viewer' }, null]] as const) {
      const r = await api<{ invites: { email: string; role: string; areas: string[] | null }[] }>(t, owner, 'POST', '/api/team/invites', { email, ...body });
      assert.deepEqual(r.body.invites.find((i) => i.email === email)!.areas, areas);
      await t.app.worker.drain();
      const mail = t.outbound.sent.filter((m) => m.to === email).at(-1)!.textBody!;
      if (body.role === 'viewer') assert.match(mail, /התפקיד: צופה/);
      const code = /\b[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}\b/.exec(mail)![0];
      const p = await signIn(t, { id: otherSeed.id, slug: 'rolesother' } as TestTenant, { email });
      assert.equal((await api(t, p, 'POST', '/api/businesses/join', { code })).status, 200);
      const before = await api<{ csrfToken: string }>(t, p, 'GET', '/api/auth/me'); p.csrfToken = before.body.csrfToken;
      assert.equal((await api(t, p, 'POST', '/api/businesses/switch', { businessId: seed.id })).status, 200);
      const me = await api<{ csrfToken: string; tenant: { id: string; ownerEmail: string }; user: { role: string; areas: string[] | null } }>(t, p, 'GET', '/api/auth/me');
      assert.deepEqual([me.body.user.role, me.body.user.areas, me.body.tenant.id, me.body.tenant.ownerEmail], [body.role, areas, seed.id, '']);
      // An owner of the other business, on the same session: only what they are in the business that is open.
      p.csrfToken = me.body.csrfToken;
      assert.equal((await api(t, p, 'GET', '/api/subscribers')).status, 403);
      assert.equal((await api(t, p, 'POST', '/api/businesses/switch', { businessId: otherSeed.id })).status, 200);
      assert.equal((await api(t, p, 'GET', '/api/subscribers')).status, 200);
    }
  });

  it('a note about a draft is not mailed to somebody who no longer writes mailings', async () => {
    const s = await person(seed, 'wrote@team.example', { role: 'member', areas: null });
    const made = async (): Promise<string> => {
      const id = (await api<{ id?: string; broadcast?: { id: string } }>(t, s, 'POST', '/api/broadcasts', { subject: 'מוכן', bodyText: 'שלום לכולם' })).body;
      const x = id.id ?? id.broadcast!.id; const r = await api(t, s, 'POST', `/api/broadcasts/${x}/ready`, { contentVersion: (await api<{ contentVersion: number }>(t, s, 'GET', `/api/broadcasts/${x}/review`)).body.contentVersion }); assert.equal(r.status, 200, JSON.stringify(r.body)); return x;
    };
    const told = async (id: string): Promise<number> => {
      await t.app.worker.drain(); const from = t.outbound.sent.length;
      const r = await api(t, owner, 'POST', `/api/broadcasts/${id}/return`, { note: 'לתקן' }); assert.equal(r.status, 200, JSON.stringify(r.body));
      await t.app.worker.drain(); return t.outbound.sent.slice(from).filter((m) => m.to === s.email).length;
    };
    const a = await made(); const b = await made(); const c = await made();
    assert.equal(await told(a), 1);
    await su.query(`UPDATE tenant_members SET areas = '{files}' WHERE user_id = $1`, [s.userId]); assert.equal(await told(b), 0);
    await su.query(`UPDATE tenant_members SET areas = NULL, role = 'viewer' WHERE user_id = $1`, [s.userId]); assert.equal(await told(c), 0);
  });

  it('DATABASE: the rules about areas hold for the role the server writes with, and the dashboard\'s role can change neither', async () => {
    const id = session.get('viewer')!.userId;
    const set = (q: string) => t.db.withSystem((tx) => tx.query(`UPDATE tenant_members SET ${q} WHERE tenant_id = $1 AND user_id = $2`, [otherSeed.id, id]));
    await t.db.withSystem((tx) => tx.query(`INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'viewer')`, [otherSeed.id, id]));
    await set(`areas = NULL, role = 'member'`);
    for (const q of [`role = 'owner'`, `areas = '{reports}'`]) await assert.rejects(t.db.withTenant(seed.id, (tx) => tx.query(`UPDATE tenant_members SET ${q} WHERE user_id = $1`, [id])), /permission denied|infinite recursion/, q);
    for (const col of ['role', 'areas']) assert.equal((await su.query<{ y: boolean }>(`SELECT has_column_privilege('swenlly_app', 'tenant_members', $1, 'UPDATE') AS y`, [col])).rows[0]!.y, false, col);
    // `tenant_members_areas` was dropped above to play a later release; the same rule stands on the invitations.
    for (const [role, areas] of [['viewer', '{reports}'], ['owner', '{reports}'], ['member', '{}'], ['member', '{forms}']]) {
      await assert.rejects(t.db.withSystem((tx) => tx.query(
        `INSERT INTO team_invites (tenant_id, email, role, areas, code_hash, invited_by, created_at, last_sent_at, expires_at) VALUES ($1,'z@z.example',$2::tenant_role,$3::text[],repeat('c',64),$4, now(), now(), now() + interval '1 day')`,
        [seed.id, role, areas, owner.userId])), /team_invites_areas/, `${role} ${areas}`);
    }
  });
});
