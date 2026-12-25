/**
 * 50,000 people in one flow (docs/design/26 section 4.5). What is asserted is the shape of the work: every person is moved
 * exactly once, one sweep is bounded, and a sweep with nothing to do stays cheap. The times are printed.
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase, connectSuperuser } from '../helpers/db.ts';
import { sweepTenant } from '../../src/domain/automations/sweep.ts';
import { getAutomation } from '../../src/domain/automations/service.ts';
import type { Queue } from '../../src/jobs/queue.ts';

const PEOPLE = 50_000;

it('fifty thousand people: each step reaches everyone once, in bounded sweeps', async (t) => {
  const { database, db, drop } = await createTestDatabase('flowscale');
  const su = await connectSuperuser(database);
  try {
    const tenant = (await su.query<{ id: string }>(`INSERT INTO tenants (slug, display_name, owner_email) VALUES ('big','גדול','o@big.example') RETURNING id`)).rows[0]!.id;
    const on = new Date('2026-11-01T08:00:00Z'), joined = new Date('2026-11-10T08:00:00Z');
    await su.query(`INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
      SELECT $1, 'p' || g || '@big.example', 'double_opt_in', translate(substr(md5(g::text) || md5('x' || g), 1, 26), '0189', 'wxyz'), now() + interval '7 days' FROM generate_series(1, $2::int) g`, [tenant, PEOPLE]);
    await su.query(`INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at, request_from_address, request_dmarc, request_raw_text, confirmed_at, confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
      SELECT tenant_id, id, email, 'confirmed', 'double_opt_in', $2, email, 'pass', 'כן', $2, email, 'pass', 'כן', now() + interval '7 years' FROM subscribers WHERE tenant_id = $1`, [tenant, joined]);
    await su.query(`UPDATE subscribers SET status = 'ACTIVE', activated_at = $2 WHERE tenant_id = $1`, [tenant, joined]);
    const group = (await su.query<{ id: string }>(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at, created_at) VALUES ($1,'יעד','owner_typed',$2,$2) RETURNING id`, [tenant, on])).rows[0]!.id;
    const a = (await su.query<{ id: string }>(`INSERT INTO automations (tenant_id, name, status, trigger_kind, activated_at, created_at, updated_at) VALUES ($1,'גדולה','active','subscribed',$2,$2,$2) RETURNING id`, [tenant, on])).rows[0]!.id;
    let position = 0;
    const message = async (parent: string | null, path: string | null, delay: number): Promise<string> => {
      const id = (await su.query<{ id: string }>(`INSERT INTO broadcasts (tenant_id, subject, body_text, audience_kind, automation_id, status, lint_status, has_advertising_label, has_sender_identification, has_optout_instructions, materialized_at) VALUES ($1,'ש','ג',NULL,$2,'sending','pass',true,true,true,$3) RETURNING id`, [tenant, a, on])).rows[0]!.id;
      await su.query(`INSERT INTO automation_steps (id, tenant_id, automation_id, kind, position, delay_minutes, since, broadcast_id, parent_id, path) VALUES ($1,$2,$3,'message',$4,$5,$6,$1,$7,$8)`, [id, tenant, a, ++position, delay, on, parent, path]);
      return id;
    };
    const first = await message(null, null, 0);
    const check = (await su.query<{ id: string }>(`INSERT INTO automation_steps (tenant_id, automation_id, kind, position, delay_minutes, since, check_kind, message_id) VALUES ($1,$2,'check',$3,60,$4,'message',$5) RETURNING id`, [tenant, a, ++position, on, first])).rows[0]!.id;
    const yes = await message(check, 'yes', 60); await message(check, 'no', 60);
    await su.query(`INSERT INTO automation_steps (tenant_id, automation_id, kind, position, delay_minutes, since, group_id) VALUES ($1,$2,'add_to_group',$3,60,$4,$5)`, [tenant, a, ++position, on, group]);
    await su.query(`INSERT INTO automation_exits (tenant_id, automation_id, kind) VALUES ($1,$2,'file')`, [tenant, a]);
    await su.query('ANALYZE');

    const queue = { enqueue: async () => undefined } as unknown as Queue;
    const sweep = async (at: Date): Promise<number> => { const s = performance.now(); await db.withTenant(tenant, (tx) => sweepTenant(tx, queue, tenant, at, { billingEnabled: false })); return Math.round(performance.now() - s); };
    const count = async (q: string, ...p: unknown[]) => Number((await su.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${q}`, p)).rows[0]!.n);
    const phase = async (name: string, at: Date, done: () => Promise<boolean>): Promise<void> => {
      const times: number[] = [];
      do { times.push(await sweep(at)); assert.ok(times.length <= 25, `${name}: no end in sight`); } while (!(await done()));
      t.diagnostic(`${name}: ${times.length} sweeps, longest ${Math.max(...times)} ms, together ${times.reduce((x, y) => x + y, 0)} ms`);
      assert.ok(Math.max(...times) < 12_000, `${name}: a sweep must fit well inside a minute, and 24 s was a real regression`);
    };
    await phase('entering and the first message', new Date(joined.getTime() + 60_000), async () => (await count(`broadcast_recipients WHERE broadcast_id = $1`, first)) === PEOPLE);
    // The next message waits until this one has left.
    await su.query(`UPDATE broadcast_recipients SET status = 'sent', sent_at = $1`, [new Date(joined.getTime() + 60_000)]);
    await phase('condition, path and group', new Date(joined.getTime() + 3_600_000), async () => (await count(`group_members WHERE group_id = $1`, group)) === PEOPLE);
    assert.equal(await count(`broadcast_recipients WHERE broadcast_id = $1`, yes), PEOPLE); assert.equal(await count(`broadcast_recipients`), 2 * PEOPLE);
    await su.query(`UPDATE broadcast_recipients SET status = 'sent', sent_at = $1`, [joined]);
    await phase('closing', new Date(joined.getTime() + 7_200_000), async () => (await count(`automation_runs WHERE status = 'finished'`)) === PEOPLE);
    const idle = await sweep(new Date(joined.getTime() + 7_260_000)); const s = performance.now();
    const v = (await db.withTenant(tenant, (tx) => getAutomation(tx, tenant, a)))!; const view = Math.round(performance.now() - s);
    t.diagnostic(`nothing to do: ${idle} ms; the owner's page: ${view} ms`);
    assert.equal(v.people.finished, PEOPLE); assert.ok(idle < 5_000); assert.ok(view < 5_000);
  } finally { await su.end(); await drop(); }
});

it('fifty thousand people at once, for each start that is not joining: all of them, once, in bounded sweeps', async (t) => {
  const { database, db, drop } = await createTestDatabase('startscale'); const su = await connectSuperuser(database);
  try {
    const joined = new Date('2026-09-01T08:00:00Z'), on = new Date('2026-11-01T08:00:00Z'), recently = new Date('2026-11-09T09:00:00Z'), now = new Date('2026-11-10T09:00:00Z');
    const make = async (q: string, p: unknown[]): Promise<string> => (await su.query<{ id: string }>(q, p)).rows[0]!.id;
    const tenant = await make(`INSERT INTO tenants (slug, display_name, owner_email) VALUES ('big','גדול','o@big.example') RETURNING id`, []);
    await su.query(`INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
      SELECT $1, 'p' || g || '@big.example', 'double_opt_in', translate(substr(md5(g::text) || md5('x' || g), 1, 26), '0189', 'wxyz'), now() + interval '7 days' FROM generate_series(1, $2::int) g`, [tenant, PEOPLE]);
    await su.query(`INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at, request_from_address, request_dmarc, request_raw_text, confirmed_at, confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
      SELECT tenant_id, id, email, 'confirmed', 'double_opt_in', $2, email, 'pass', 'כן', $2, email, 'pass', 'כן', now() + interval '7 years' FROM subscribers WHERE tenant_id = $1`, [tenant, joined]);
    await su.query(`UPDATE subscribers SET status = 'ACTIVE', activated_at = $2 WHERE tenant_id = $1`, [tenant, joined]);
    let n = 0;
    const group = (): Promise<string> => make(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at, created_at) VALUES ($1,$2,'owner_typed',$3,$3) RETURNING id`, [tenant, `קבוצה ${++n}`, on]);
    const field = (kind: string): Promise<string> => make(`INSERT INTO subscriber_fields (tenant_id, name, kind, position, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [tenant, `שדה ${++n}`, kind, n, on]);
    const automation = (columns: Record<string, unknown>): Promise<string> => make(
      `INSERT INTO automations (tenant_id, name, status, activated_at, created_at, updated_at, ${Object.keys(columns).join(', ')}) VALUES ($1,$2,'active',$3,$3,$3,${Object.keys(columns).map((_, i) => `$${i + 4}`).join(',')}) RETURNING id`,
      [tenant, `אוטומציה ${++n}`, on, ...Object.values(columns)]);
    const count = async (q: string, ...p: unknown[]) => Number((await su.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${q}`, p)).rows[0]!.n);
    const queue = { enqueue: async () => undefined } as unknown as Queue;
    const sweep = async (at: Date): Promise<number> => { const s = performance.now(); await db.withTenant(tenant, (tx) => sweepTenant(tx, queue, tenant, at, { billingEnabled: false })); return Math.round(performance.now() - s); };
    const off = (id: string) => su.query(`UPDATE automations SET status = 'paused' WHERE id = $1`, [id]);
    /** One step that puts them in a group: what is measured is the finding of people, and the group says who was found. */
    const everybody = async (name: string, columns: Record<string, unknown>): Promise<void> => {
      const target = await group(), a = await automation(columns);
      await su.query(`INSERT INTO automation_steps (tenant_id, automation_id, kind, position, delay_minutes, since, group_id) VALUES ($1,$2,'add_to_group',1,0,$3,$4)`, [tenant, a, on, target]);
      await su.query('ANALYZE');
      const times: number[] = [];
      do { times.push(await sweep(now)); assert.ok(times.length <= 14, `${name}: no end in sight`); } while (await count(`group_members WHERE group_id = $1`, target) < PEOPLE);
      const again = await sweep(new Date(now.getTime() + 60_000));
      t.diagnostic(`${name}: ${times.length} sweeps, longest ${Math.max(...times)} ms; with everybody in, ${again} ms`);
      assert.equal(await count(`automation_runs WHERE automation_id = $1`, a), PEOPLE, name);
      assert.ok(Math.max(...times) < 12_000 && again < 5_000, `${name}: a sweep must fit well inside a minute`);
      await off(a);
    };

    // Joined 70 days ago and wrote three days later: quiet for 66 days since yesterday.
    await su.query(`INSERT INTO inbound_messages (tenant_id, provider_message_id, received_at, from_address, recipient, dmarc, purge_after)
      SELECT $1, 'q' || id, $2, email, 'x@big.example', 'pass', $2 FROM subscribers WHERE tenant_id = $1`, [tenant, new Date('2026-09-04T09:00:00Z')]);
    await everybody('quiet', { trigger_kind: 'quiet', trigger_days: 66 });

    const city = await field('text');
    await su.query(`INSERT INTO subscriber_field_values (tenant_id, subscriber_id, field_id, value_text, updated_at) SELECT $1, id, $2, 'X', $3 FROM subscribers`, [tenant, city, recently]);
    await everybody('field_set', { trigger_kind: 'field_set', trigger_field: city, trigger_value: 'x' });

    const date = await field('date');
    await su.query(`INSERT INTO subscriber_field_values (tenant_id, subscriber_id, field_id, value_date, updated_at) SELECT $1, id, $2, DATE '2026-11-15', $3 FROM subscribers`, [tenant, date, on]);
    await everybody('date_offset', { trigger_kind: 'date_offset', trigger_field: date, trigger_days: -7 });
    // And when everybody already had a message for the day before that one: looked at, and left alone.
    const corrected = await automation({ trigger_kind: 'date_offset', trigger_field: date, trigger_days: -7 });
    const mail = await make(`INSERT INTO broadcasts (tenant_id, subject, body_text, audience_kind, automation_id, status, lint_status, has_advertising_label, has_sender_identification, has_optout_instructions, materialized_at) VALUES ($1,'ש','ג',NULL,$2,'sending','pass',true,true,true,$3) RETURNING id`, [tenant, corrected, on]);
    await su.query(`INSERT INTO automation_steps (id, tenant_id, automation_id, kind, position, delay_minutes, since, broadcast_id) VALUES ($1,$2,$3,'message',1,0,$4,$1)`, [mail, tenant, corrected, on]);
    await su.query(`INSERT INTO automation_runs (tenant_id, automation_id, subscriber_id, occurrence, round, status, started_at, ended_at, created_at) SELECT $1, $2, id, DATE '2026-11-14' - DATE '2000-01-01', 1, 'finished', $3, $3, $3 FROM subscribers`, [tenant, corrected, recently]);
    await su.query(`INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, occurrence, status, queued_at, sent_at) SELECT $1, $2, id, DATE '2026-11-14' - DATE '2000-01-01', 'sent', $3, $3 FROM subscribers`, [tenant, mail, recently]);
    await su.query('ANALYZE'); const alone = await sweep(now);
    t.diagnostic(`date_offset, everybody corrected by a day: ${alone} ms`);
    assert.equal(await count(`automation_runs WHERE automation_id = $1`, corrected), PEOPLE); assert.ok(alone < 5_000); await off(corrected);

    const form = await make(`INSERT INTO signup_forms (tenant_id, name, token, draft, created_at, updated_at) VALUES ($1,'טופס',repeat('a', 26),'{}',$2,$2) RETURNING id`, [tenant, on]);
    await su.query(`INSERT INTO signup_form_versions (tenant_id, form_id, version, content, created_at) VALUES ($1,$2,1,'{}',$3)`, [tenant, form, on]);
    await su.query(`INSERT INTO signup_form_submissions (tenant_id, form_id, form_version, state, submitted_at, expires_at, decided_at, subscriber_id) SELECT $1, $2, 1, 'confirmed', $3, $3, $3, id FROM subscribers`, [tenant, form, recently]);
    await everybody('form_confirmed', { trigger_kind: 'form_confirmed', trigger_form_id: form });

    // The leaving is part of it: the database notes each of them, for a group whose leaving starts an automation.
    const left = await group(), watch = await automation({ trigger_kind: 'left_group', trigger_group_id: left });
    await su.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at) SELECT $1, $2, id, 'manual', $3 FROM subscribers`, [tenant, left, on]);
    await su.query('BEGIN'); await su.query(`SELECT set_config('app.now', $1, true)`, [recently.toISOString()]);
    const s = performance.now(); await su.query(`DELETE FROM group_members WHERE group_id = $1`, [left]); const took = Math.round(performance.now() - s); await su.query('COMMIT');
    t.diagnostic(`everybody out of a watched group: ${took} ms`); assert.ok(took < 20_000); await off(watch);
    await everybody('left_group', { trigger_kind: 'left_group', trigger_group_id: left });

    // A birthday today, and last year's greeting behind everybody.
    const born = await field('date');
    await su.query(`INSERT INTO subscriber_field_values (tenant_id, subscriber_id, field_id, value_date, updated_at) SELECT $1, id, $2, DATE '1990-11-10', $3 FROM subscribers`, [tenant, born, on]);
    const yearly = await automation({ trigger_kind: 'yearly_date', trigger_field: born }), lastYear = new Date('2025-11-10T07:00:00Z');
    const wish = await make(`INSERT INTO broadcasts (tenant_id, subject, body_text, audience_kind, automation_id, status, lint_status, has_advertising_label, has_sender_identification, has_optout_instructions, materialized_at) VALUES ($1,'ש','ג',NULL,$2,'sending','pass',true,true,true,$3) RETURNING id`, [tenant, yearly, on]);
    await su.query(`INSERT INTO automation_steps (id, tenant_id, automation_id, kind, position, delay_minutes, since, broadcast_id) VALUES ($1,$2,$3,'message',1,0,$4,$1)`, [wish, tenant, yearly, new Date('2025-01-01T00:00:00Z')]);
    await su.query(`INSERT INTO automation_runs (tenant_id, automation_id, subscriber_id, occurrence, round, status, started_at, ended_at, created_at) SELECT $1, $2, id, 2025, 1, 'finished', $3, $3, $3 FROM subscribers`, [tenant, yearly, lastYear]);
    await su.query(`INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, occurrence, status, queued_at, sent_at) SELECT $1, $2, id, 2025, 'sent', $3, $3 FROM subscribers`, [tenant, wish, lastYear]);
    await su.query('ANALYZE'); const wishes: number[] = [];
    do { wishes.push(await sweep(now)); assert.ok(wishes.length <= 14); } while (await count(`broadcast_recipients WHERE broadcast_id = $1 AND occurrence = 2026`, wish) < PEOPLE);
    t.diagnostic(`yearly_date, a year after the last one: ${wishes.length} sweeps, longest ${Math.max(...wishes)} ms`); assert.ok(Math.max(...wishes) < 12_000); await off(yearly);

    // Everybody comes into a smart group while a mailing holds its list: written down, looked at again, and let in with their own day.
    const smart = await group(), waits = await automation({ trigger_kind: 'joined_group', trigger_group_id: smart });
    await su.query(`UPDATE groups SET rule = $2, rule_synced_at = $3 WHERE id = $1`, [smart, JSON.stringify({ match: 'all', conditions: [{ kind: 'field', op: 'is', fieldId: city, value: 'x' }] }), new Date(now.getTime() - 60_000)]);
    const holds = await make(`INSERT INTO broadcasts (tenant_id, subject, body_text, audience_kind, audience_group_id, status, scheduled_at, lint_status, has_advertising_label, has_sender_identification, has_optout_instructions) VALUES ($1,'ש','ג','group',$2,'scheduled',$3,'pass',true,true,true) RETURNING id`, [tenant, smart, now]);
    const seen = await sweep(now), again = await sweep(new Date(now.getTime() + 60_000));
    assert.equal(await count(`smart_group_waits WHERE group_id = $1`, smart), PEOPLE); assert.equal(await count(`group_members WHERE group_id = $1`, smart), 0);
    await su.query(`DELETE FROM broadcasts WHERE id = $1`, [holds]); const freed = await sweep(new Date(now.getTime() + 120_000));
    t.diagnostic(`a held smart group: first look ${seen} ms, again ${again} ms, let in ${freed} ms`); assert.ok(Math.max(seen, again, freed) < 12_000);
    assert.equal(await count(`group_members WHERE group_id = $1 AND added_at = $2`, smart, now), PEOPLE); await off(waits);
  } finally { await su.end(); await drop(); }
});
