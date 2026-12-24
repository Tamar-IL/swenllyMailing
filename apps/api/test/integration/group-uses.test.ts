/** What uses a group: shown by name before it is archived or deleted, and what each of them does once it is archived. */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, signInEditor, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { mapEmailColumn, readyBody, uploadCsv, type BatchView } from '../helpers/imports.ts';
import { CONSENT, makeKey, v1 } from '../helpers/v1.ts';
import { sweepAutomations, type AutomationView } from '../../src/domain/automations/service.ts';
import type { GroupUses } from '../../src/domain/groups/uses.ts';
import type { FormView } from '../../src/domain/forms/service.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';

describe('what uses a group', () => {
  let t: TestApp, clock: ManualClock, shop: TestTenant, s: Session, key: string;
  before(async () => {
    clock = manualClock('2026-11-10T09:00:00.000Z');
    t = await createTestApp({ label: 'groupuses', clock, env: { IMPORT_COMMIT_ENABLED: 'true' } });
    shop = await createTenant(t.db, 'shop'); await configureSender(t.db, shop.id); s = await signIn(t, shop);
    key = (await makeKey(t, s, ['subscribers'])).secret;
  });
  after(async () => { await t?.drop(); });

  const ok = async <T,>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<T> => { const r = await api<T>(t, s, method, url, body); assert.ok(r.status < 300, `${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const refused = async (method: 'POST' | 'DELETE' | 'GET', url: string, body?: unknown) => { const r = await api<GroupUses & { error: string }>(t, s, method, url, body); assert.equal(r.status, 409, JSON.stringify(r.body)); return r.body; };
  const own = async <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> => (await t.db.withTenant(shop.id, (tx) => tx.query(sql, args))).rows as unknown as T[];
  const newGroup = async (name: string) => (await ok<{ group: { id: string } }>('POST', '/api/groups', { name })).group.id;
  const uses = (id: string) => ok<GroupUses>('GET', `/api/groups/${id}/uses`);
  const archive = async (id: string) => ok('POST', `/api/groups/${id}/archive`, { usesDigest: (await uses(id)).digest });
  const names = (u: GroupUses) => u.uses.map((x) => `${x.how}: ${x.name ?? '-'}`);
  const members = async (id: string) => (await own<{ email: string }>(`SELECT s.email::text AS email FROM group_members m JOIN subscribers s ON s.id = m.subscriber_id WHERE m.group_id = $1 ORDER BY 1`, [id])).map((x) => x.email);
  const person = async (email: string) => { await subscribeAndConfirm(t, shop, email); return (await own<{ id: string }>(`SELECT id FROM subscribers WHERE email = $1`, [email]))[0]!.id; };
  const join = (group: string, id: string) => own(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) VALUES ($1, $2, $3, 'manual', $4)`, [shop.id, group, id, clock.now()]);
  const tick = async () => { await sweepAutomations(t.db, t.app.queue, clock.now(), { billingEnabled: false, restPause: false, onError: (_i, e) => { throw e; } }); await t.app.worker.drain(); };
  const automation = async (name: string, trigger: object, steps: object[]) => {
    let a = (await ok<{ automation: AutomationView }>('POST', '/api/automations', { name, trigger })).automation;
    for (const step of steps) a = (await ok<{ automation: AutomationView }>('POST', `/api/automations/${a.id}/steps`, step)).automation;
    return a;
  };
  const start = async (id: string) => { const a = (await ok<{ automation: AutomationView }>('GET', `/api/automations/${id}`)).automation; const r = await ok<{ ok: boolean }>('POST', `/api/automations/${id}/activate`, { reviewDigest: a.reviewDigest, acknowledgeWarnings: true }); assert.equal(r.ok, true, JSON.stringify(r)); await clock.advance(60_000); };
  const draft = (subject: string, group: string) => ok<{ id: string; contentDigest: string }>('POST', '/api/broadcasts', { subject, bodyText: 'שלום לכם', audienceKind: 'group', audienceGroupId: group });
  const schedule = async (subject: string, group: string, scheduledAt: Date) => { const d = await draft(subject, group); const r = await ok<{ ok: boolean }>('POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest, scheduledAt: scheduledAt.toISOString() }); assert.equal(r.ok, true, JSON.stringify(r)); return d.id; };
  const form = async (name: string, group: string) => {
    const f = (await ok<{ form: FormView }>('POST', '/api/forms', { name, design: 'simple' })).form;
    const { rev } = await ok<{ rev: number }>('POST', `/api/forms/${f.id}/draft`, { content: { ...f.content, groupIds: [group] }, rev: 1 });
    return (await ok<{ form: FormView }>('POST', `/api/forms/${f.id}/publish`, { rev })).form;
  };
  const upload = async (csv: string) => { const up = await uploadCsv(t, s, Buffer.from(csv, 'utf8')); assert.equal(up.status, 200); await t.app.worker.drain(); return up.body.id; };
  const commit = async (id: string, mapped: BatchView) => { const ready = await ok<BatchView>('POST', `/api/imports/${id}/ready`, readyBody(mapped)); await ok('POST', `/api/imports/${id}/commit`, { reviewDigest: ready.reviewDigest }); await t.app.worker.drain(); };

  it('names every one of them first, refuses to go on unseen, and each then does what the screen said', async () => {
    const g = await newGroup('לקוחות'), other = await newGroup('אחרת');
    const dana = await person('dana@reader.example'), avi = await person('avi@reader.example');
    await join(g, dana);
    const flow = await automation('ברוכים', { kind: 'joined_group', groupId: g }, [{ kind: 'message', subject: 'ראשונה', bodyText: 'שלום', delayMinutes: 0 }, { kind: 'message', subject: 'שנייה', bodyText: 'שלום', delayMinutes: 1440 }]);
    const adder = await automation('מוסיפה', { kind: 'joined_group', groupId: other }, [{ kind: 'add_to_group', delayMinutes: 0, groupId: g }]);
    await start(flow.id); await start(adder.id); await clock.advance(60_000);
    const noa = await person('noa@reader.example'); await join(g, noa); await clock.advance(1000); await tick();
    assert.equal(t.outbound.to('noa@reader.example').filter((m) => m.subject.includes('ראשונה')).length, 1, 'inside the automation before the archive');
    const f = await form('טופס', g);
    const smart = await newGroup('חכמה');
    await ok('POST', `/api/groups/${smart}/rule`, { rule: { match: 'all', conditions: [{ kind: 'group', op: 'in', groupId: g }] } });
    const importId = await upload('email,group\nfile1@lists.example,לקוחות\n');
    const mapped = await mapEmailColumn(t, s, importId, { email: 0, group: 1 });
    assert.equal((await v1(t, key, 'POST', '/subscribers', { email: 'api1@reader.example', consent: CONSENT, group_id: g })).status, 202);
    await t.app.worker.drain();
    const topic = (id: string, name: string) => ({ groupId: id, name, about: '' });
    await ok('POST', '/api/preferences', { enabled: true, pause: false, topicsOnly: false, topics: [topic(g, 'מבצעים'), topic(other, 'מתכונים')] });
    const due = new Date(clock.epochMs() + 3 * 3_600_000);
    const waiting = await schedule('מתוזמן', g, due), written = await draft('טיוטה', g);

    const shown = await uses(g);
    assert.deepEqual(names(shown), ['mailing: מתוזמן', 'draft: טיוטה', 'automation_starts: ברוכים', 'automation_changes: מוסיפה', 'rule: חכמה', 'form: טופס', 'topic: מבצעים', 'import: -', 'api: CRM']);
    assert.equal(shown.canDelete, false);
    assert.deepEqual(shown.uses.filter((u) => u.blocksDelete).map((u) => u.how), ['mailing', 'automation_starts', 'automation_changes', 'rule']);

    // Unseen, or seen before something else began to use it: nothing is done, and the answer is the list.
    assert.deepEqual(names(await refused('POST', `/api/groups/${g}/archive`)), names(shown));
    await draft('עוד אחת', g);
    const changed = await refused('POST', `/api/groups/${g}/archive`, { usesDigest: shown.digest });
    assert.deepEqual([changed.error, names(changed).includes('draft: עוד אחת')], ['group_uses_changed', true]);
    assert.equal((await refused('DELETE', `/api/groups/${g}`, { usesDigest: changed.digest })).error, 'group_in_use');
    assert.deepEqual(await own(`SELECT 1 FROM groups WHERE id = $1 AND archived_at IS NOT NULL`, [g]), []);
    await archive(g);

    const before = await members(g);
    // The automation it starts: whoever is inside goes on. The step that adds to it is passed by.
    await join(other, avi); await clock.advance(1000); await tick();
    assert.deepEqual(await own(`SELECT DISTINCT x.outcome::text AS outcome FROM automation_run_steps x JOIN automation_steps a ON a.id = x.step_id WHERE a.automation_id = $1`, [adder.id]), [{ outcome: 'unusable' }]);
    // The form, the import and the API: the person comes to the list, the group stays as it was.
    const page = await t.app.http.inject({ method: 'GET', url: `/f/${f.token}` }); await clock.advance(5000);
    const sent = await t.app.http.inject({ method: 'POST', url: `/f/${f.token}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ email: 'form1@reader.example', s: /name="s" value="([^"]*)"/.exec(page.body)![1]! }).toString() });
    assert.equal(sent.statusCode, 303); await t.app.worker.drain();
    const token = /\+confirm-([a-z2-7]{26})@/.exec(JSON.stringify(t.outbound.to('form1@reader.example').at(-1)))![1]!;
    await deliverInbound(t, { to: shop.address(`+confirm-${token}`), from: 'form1@reader.example', body: 'כן', messageId: '<form1@x>' });
    assert.deepEqual((await ok<{ forms: FormView[] }>('GET', '/api/forms')).forms.find((x) => x.id === f.id)!.attention, ['group_gone']);
    assert.deepEqual((await ok<{ groups: { value: string; closed: string | null }[] }>('GET', `/api/imports/${importId}/groups`)).groups.map((x) => x.closed), ['archived']);
    await commit(importId, mapped);
    assert.deepEqual((await own<{ email: string; status: string }>(`SELECT email::text AS email, status::text AS status FROM subscribers WHERE email IN ('form1@reader.example', 'file1@lists.example') ORDER BY 1`)), [{ email: 'file1@lists.example', status: 'PENDING' }, { email: 'form1@reader.example', status: 'ACTIVE' }]);
    const byKey = await v1(t, key, 'POST', '/subscribers', { email: 'api2@reader.example', consent: CONSENT, group_id: g });
    assert.deepEqual([byKey.status, byKey.body['error']], [409, 'group_not_editable']);
    assert.deepEqual(await members(g), before, 'nobody joined and nobody left');
    // Readers are not offered the topic any more; the other one they are.
    await deliverInbound(t, { to: shop.address(''), from: 'avi@reader.example', body: 'העדפות', messageId: '<prefs@x>' });
    const menu = t.outbound.to('avi@reader.example').at(-1)!.textBody;
    assert.deepEqual([menu.includes('מתכונים'), menu.includes('מבצעים')], [true, false]);
    // The smart group goes by the members as they are.
    await ok('POST', `/api/groups/${smart}/refresh`);
    assert.deepEqual(await members(smart), ['dana@reader.example', 'noa@reader.example']);
    // The mailing stops at its time and waits; the draft cannot be sent.
    clock.set(new Date(due.getTime() + 1000)); await t.app.worker.drain();
    assert.deepEqual(await own(`SELECT status::text AS status, paused_reason::text AS why FROM broadcasts WHERE id = $1`, [waiting]), [{ status: 'paused', why: 'audience_group_unusable' }]);
    assert.equal(t.outbound.sent.filter((m) => m.subject.includes('מתוזמן') && m.to.endsWith('@reader.example')).length, 0);
    s = await signIn(t, shop, { email: 'again@shop.example' });
    const d = await ok<{ contentDigest: string }>('GET', `/api/broadcasts/${written.id}/review`);
    assert.equal((await ok<{ reason: string }>('POST', `/api/broadcasts/${written.id}/schedule`, { contentDigest: d.contentDigest, immediate: true })).reason, 'audience_group_unusable');
    await clock.advance(86_400_000); await tick();
    assert.equal(t.outbound.to('noa@reader.example').filter((m) => m.subject.includes('שנייה')).length, 1, 'went on to the end');
    assert.deepEqual(await members(g), before, 'whoever had to wait for the mailing did not join later either');
  });

  it('a group nothing uses goes at once; a form or a draft is shown before deleting, and does not stop it', async () => {
    s = await signIn(t, shop, { email: 'third@shop.example' });
    const free = await newGroup('פנויה'), f = await newGroup('עם טופס');
    assert.deepEqual([(await uses(free)).uses, (await uses(free)).canDelete], [[], true]);
    await ok('DELETE', `/api/groups/${free}`);
    const made = await form('טופס שני', f), d = await draft('טיוטה שנייה', f);
    const u = await refused('DELETE', `/api/groups/${f}`);
    assert.deepEqual([u.error, names(u), u.canDelete], ['group_uses_changed', ['draft: טיוטה שנייה', 'form: טופס שני'], true]);
    assert.deepEqual(await ok('DELETE', `/api/groups/${f}`, { usesDigest: u.digest }), { deleted: true, draftsCleared: 1 });
    assert.deepEqual((await ok<{ forms: FormView[] }>('GET', '/api/forms')).forms.find((x) => x.id === made.id)!.attention, ['group_gone']);
    assert.deepEqual(await own(`SELECT audience_kind, audience_group_gone FROM broadcasts WHERE id = $1`, [d.id]), [{ audience_kind: null, audience_group_gone: true }]);
  });

  it('a file cannot put people in a smart group either, and choosing a closed group for a whole list is refused', async () => {
    s = await signIn(t, shop, { email: 'fourth@shop.example' });
    const smart = await newGroup('VIP');
    await ok('POST', `/api/groups/${smart}/rule`, { rule: { match: 'all', conditions: [{ kind: 'joined', op: 'within', days: 3 }] } });
    const old = await newGroup('ישנה'); await archive(old);
    const id = await upload('email,group\nv1@lists.example,vip\n');
    const save = (mapping: object) => api<{ error: string }>(t, s, 'POST', `/api/imports/${id}/mapping`, { mapping });
    assert.deepEqual([(await save({ email: 0, groupName: 'Vip' })).body.error, (await save({ email: 0, groupName: 'ישנה' })).body.error], ['import_group_smart', 'import_group_archived']);
    const mapped = await mapEmailColumn(t, s, id, { email: 0, group: 1 });
    assert.deepEqual((await ok<{ groups: { closed: string | null; existing: boolean }[] }>('GET', `/api/imports/${id}/groups`)).groups.map((x) => [x.closed, x.existing]), [['smart', true]]);
    await commit(id, mapped);
    assert.deepEqual(await members(smart).then((m) => m.includes('v1@lists.example')), false);
    assert.equal((await own(`SELECT 1 FROM subscribers WHERE email = 'v1@lists.example'`)).length, 1);
  });

  it('is the owner\'s, and shows nothing of another business', async () => {
    const g = await newGroup('שלי'), other = await createTenant(t.db, 'other'), so = await signIn(t, other), editor = await signInEditor(t, shop);
    assert.equal((await api(t, so, 'GET', `/api/groups/${g}/uses`)).status, 404);
    assert.equal((await api(t, editor, 'GET', `/api/groups/${g}/uses`)).status, 403);
  });
});
