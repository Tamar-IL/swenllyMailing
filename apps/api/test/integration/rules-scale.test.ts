/**
 * Smart groups over 50,000 people who were each sent twelve messages. Every kind of condition, the largest rule that can be
 * saved, and the refresh that a send and a running automation wait for. The times are printed; the limits are far above them,
 * and far below what a plan that reads a whole table once per person would take.
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestDatabase, connectSuperuser } from '../helpers/db.ts';
import { MAX_CONDITIONS, MAX_SETS, countMatching, parseRule, previewMatching, refreshSmartGroup } from '../../src/domain/groups/rules.ts';

const PEOPLE = 50_000, MAILS = 12;

it('fifty thousand people: every condition, the largest rule, and a refresh', async (t) => {
  const { database, db, drop } = await createTestDatabase('rulescale');
  const su = await connectSuperuser(database);
  try {
    const NOW = new Date('2026-11-10T09:00:00Z');
    const [tenant, file, form, automation, field, date, batch] = Array.from({ length: 7 }, () => randomUUID()) as [string, string, string, string, string, string, string];
    const groups = Array.from({ length: 3 }, () => randomUUID()), broadcasts = Array.from({ length: MAILS }, () => randomUUID());
    // Only what a rule reads: the keys and triggers that tie it to the rest step aside in this throw-away database.
    await su.query(`SET session_replication_role = replica`);
    await su.query(`INSERT INTO tenants (id, slug, display_name, owner_email) VALUES ($1,'big','גדול','o@big.example')`, [tenant]);
    await su.query(`INSERT INTO subscribers (tenant_id, email, status, consent_mode, source, display_name, import_batch_id, unsubscribe_token, activated_at, last_sent_at)
      SELECT $1, 'p' || g || (CASE WHEN g % 3 = 0 THEN '@gmail.com' ELSE '@big.example' END), 'ACTIVE', 'double_opt_in', 'import', CASE WHEN g % 2 = 0 THEN 'משפחת ' || g END, $2,
             translate(substr(md5(g::text) || md5('x' || g), 1, 26), '0189', 'wxyz'), $3::timestamptz - (g % 700) * interval '1 day', $3::timestamptz - (g % 90) * interval '1 day' FROM generate_series(1, $4::int) g`, [tenant, batch, NOW, PEOPLE]);
    await su.query(`INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email, status, sent_at)
      SELECT s.tenant_id, b.id, s.id, s.email, 'delivered', $2::timestamptz - b.n * interval '9 days' FROM subscribers s, unnest($1::uuid[]) WITH ORDINALITY b(id, n)`, [broadcasts, NOW]);
    await su.query(`INSERT INTO delivery_events (tenant_id, provider_event_id, event_type, email, occurred_at)
      SELECT tenant_id, id::text, CASE WHEN random() < 0.02 THEN 'soft_bounce' ELSE 'delivered' END::delivery_event_type, email, sent_at FROM broadcast_recipients`);
    await su.query(`INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result, trust_basis, state, lane_id, resolved_at, created_at)
      SELECT tenant_id, $1, $1, email, 'pass', 'subscriber', 'granted', (enum_range(NULL::delivery_lane))[1], $2, $2::timestamptz - n * interval '20 days' FROM subscribers, generate_series(1, 3) n WHERE random() < 0.5`, [file, NOW]);
    await su.query(`INSERT INTO inbound_messages (tenant_id, provider_message_id, recipient, from_address, dmarc, received_at, purge_after)
      SELECT tenant_id, id::text || n, 'x', email, 'pass', $1::timestamptz - n * interval '30 days', $1 FROM subscribers, generate_series(1, 2) n`, [NOW]);
    await su.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) SELECT tenant_id, g, id, 'manual', $2 FROM subscribers, unnest($1::uuid[]) g WHERE random() < 0.4`, [groups, NOW]);
    await su.query(`INSERT INTO automation_runs (tenant_id, automation_id, subscriber_id, started_at, created_at, status, ended_at) SELECT tenant_id, $1, id, $2, $2, 'finished', $2 FROM subscribers WHERE random() < 0.5`, [automation, NOW]);
    await su.query(`INSERT INTO signup_form_submissions (tenant_id, form_id, form_version, state, submitted_at, expires_at, decided_at, subscriber_id) SELECT tenant_id, $1, 1, 'confirmed', $2, $2, $2, id FROM subscribers WHERE random() < 0.3`, [form, NOW]);
    await su.query(`INSERT INTO subscriber_field_values (tenant_id, subscriber_id, field_id, value_text, updated_at) SELECT tenant_id, id, $1, 'עיר ' || left(id::text, 1), $2 FROM subscribers WHERE random() < 0.8`, [field, NOW]);
    await su.query(`INSERT INTO subscriber_field_values (tenant_id, subscriber_id, field_id, value_date, updated_at) SELECT tenant_id, id, $1, '1980-01-01'::date + (random() * 9000)::int, $2 FROM subscribers`, [date, NOW]);
    await su.query(`INSERT INTO preference_changes (tenant_id, subscriber_id, at, offered, picked, general, from_address, dmarc, their_words) SELECT tenant_id, id, $2, $1::uuid[], $1::uuid[], random() < 0.8, email, 'pass', 'x' FROM subscribers WHERE random() < 0.4`, [groups, NOW]);
    await su.query(`INSERT INTO import_batches (id, tenant_id, source, status, staged_expires_at) VALUES ($1, $2, 'file_csv', 'staged', $3)`, [batch, tenant, NOW]);
    await su.query('ANALYZE');

    const kinds: object[] = [
      { kind: 'joined', op: 'within', days: 90 }, { kind: 'joined', op: 'between', from: '2026-01-01', to: '2026-06-30' }, { kind: 'group', op: 'not_in', groupId: groups[0] }, { kind: 'groups', op: 'all', groupIds: groups }, { kind: 'groups', op: 'none', groupIds: groups },
      { kind: 'broadcast', op: 'not_received', broadcastId: broadcasts[3] }, { kind: 'mailed', op: 'not_within', days: 30 }, { kind: 'mail_count', op: 'at_least', count: 5, days: 60 }, { kind: 'mail_count', op: 'exactly', count: 12, days: null }, { kind: 'mail_count', op: 'at_most', count: 2, days: 30 },
      { kind: 'source', op: 'is', value: 'file' }, { kind: 'import', op: 'not_from', batchId: batch }, { kind: 'file', op: 'not_requested', fileId: file, days: 30 }, { kind: 'file_count', op: 'at_least', count: 2, days: null }, { kind: 'form', op: 'not_joined', formId: null },
      { kind: 'automation', op: 'not_started', automationId: automation }, { kind: 'address', op: 'domain', value: 'gmail.com' }, { kind: 'name', op: 'not_contains', value: 'לוי' }, { kind: 'wrote', op: 'within', days: 45 }, { kind: 'activity', op: 'silent', days: 20 },
      { kind: 'topic', op: 'not_chosen', groupId: groups[1] }, { kind: 'choice', op: 'not_paused' }, { kind: 'choice', op: 'general_off' }, { kind: 'bounce_count', op: 'at_least', count: 2, days: 90 },
      { kind: 'field', op: 'is_not', fieldId: field, value: 'עיר 3' }, { kind: 'field', op: 'any_of', fieldId: field, value: ['עיר 1', 'עיר 2'] }, { kind: 'field', op: 'day_within', fieldId: date, value: 7 },
    ];
    const timed = async <T,>(what: string, limit: number, work: () => Promise<T>): Promise<T> => {
      const s = performance.now(); const out = await work(); const ms = Math.round(performance.now() - s);
      t.diagnostic(`${what}: ${ms} ms${typeof out === 'number' ? `, ${out} people` : ''}`);
      assert.ok(ms < limit, `${what} took ${ms} ms`);
      return out;
    };
    for (const c of kinds) await timed(JSON.stringify(c).slice(0, 80), 8_000, () => db.withTenant(tenant, (tx) => countMatching(tx, tenant, parseRule({ match: 'all', conditions: [c] }), NOW)));

    // Every set asks everything it can, and "or" outside with "and" inside never stops early on a set that nearly holds.
    const cheapFirst = (i: number) => Array.from({ length: MAX_CONDITIONS }, (_x, k) => kinds[(i * MAX_CONDITIONS + k) % kinds.length]!);
    const largest = parseRule({ match: 'all', conditions: Array.from({ length: MAX_SETS }, (_x, i) => ({ kind: 'set', match: 'any', conditions: cheapFirst(i) })) });
    await timed('the largest rule, with a few of the people', 15_000, () => db.withTenant(tenant, async (tx) => (await previewMatching(tx, tenant, largest, NOW)).matching));

    const smart = randomUUID();
    await su.query(`INSERT INTO groups (id, tenant_id, name, name_origin, owner_saved_at, rule) VALUES ($1,$2,'חכמה','owner_typed',$3,$4)`, [smart, tenant, NOW, JSON.stringify(largest)]);
    await timed('its first refresh', 30_000, () => db.withTenant(tenant, (tx) => refreshSmartGroup(tx, tenant, smart, NOW)));
    await timed('a refresh that changes nothing', 30_000, () => db.withTenant(tenant, (tx) => refreshSmartGroup(tx, tenant, smart, NOW)));
    await su.query(`UPDATE groups SET rule = $2 WHERE id = $1`, [smart, JSON.stringify(parseRule({ match: 'all', conditions: [{ kind: 'joined', op: 'before', days: 1 }] }))]);
    await timed('a refresh to a simple rule that holds for nearly all', 15_000, () => db.withTenant(tenant, (tx) => refreshSmartGroup(tx, tenant, smart, NOW)));
    const members = Number((await su.query<{ n: string }>(`SELECT count(*)::text AS n FROM group_members WHERE group_id = $1`, [smart])).rows[0]!.n);
    assert.ok(members > 49_000 && members < PEOPLE);
  } finally { await su.end(); await drop(); }
});
