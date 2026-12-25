/**
 * Migration 0386 on a database that already has automations running, with people halfway through (docs/design/26 section 4.5).
 * The old schema is built from the migration files themselves, filled the way the old code filled it, and then upgraded.
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { createDb } from '../../src/db/pool.ts';
import { sweepTenant } from '../../src/domain/automations/sweep.ts';
import type { Queue } from '../../src/jobs/queue.ts';
import { DROP_DEADLINE_MS, dropDatabase, token, url } from '../helpers/db.ts';

const DIR = new URL('../../../../db/', import.meta.url);
const text = (f: string): string => readFileSync(new URL(f, DIR), 'utf8');

it('an upgrade in the middle: nobody gets a message again, nobody loses one, and the order and times are kept', async () => {
  const database = `swenlly_t_flowmig_${process.pid}`;
  const admin = new pg.Client({ connectionString: url('postgres', 'postgres') }); await admin.connect();
  await admin.query(`CREATE DATABASE "${database}" OWNER swenlly_owner`);
  const su = new pg.Client({ connectionString: url('postgres', database) }); await su.connect();
  const owner = new pg.Client({ connectionString: url('swenlly_owner', database) });
  const db = createDb({ appUrl: url('swenlly_app', database), systemUrl: url('swenlly_system', database), secretsUrl: url('swenlly_secrets', database), assistantUrl: url('swenlly_assistant', database) });
  try {
    await su.query(`REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT ALL ON SCHEMA public TO swenlly_owner; GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant`);
    await owner.connect();
    const files = readdirSync(new URL('migrations/', DIR)).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files.filter((x) => x < '0385')) await owner.query(text(`migrations/${f}`));

    const at = (iso: string) => new Date(iso);
    const on = at('2026-11-01T08:00:00Z'), joined = at('2026-11-08T08:00:00Z'), now = at('2026-11-10T09:00:00Z');
    const tenant = (await su.query<{ id: string }>(`INSERT INTO tenants (slug, display_name, owner_email) VALUES ('mig','עסק','o@mig.example') RETURNING id`)).rows[0]!.id;
    const person = async (name: string, when: Date): Promise<string> => {
      const id = (await su.query<{ id: string }>(`INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at) VALUES ($1,$2,'double_opt_in',$3, now() + interval '7 days') RETURNING id`, [tenant, `${name}@reader.example`, token(name)])).rows[0]!.id;
      await su.query(`INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at, request_from_address, request_dmarc, request_raw_text, confirmed_at, confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until)
        VALUES ($1,$2,$3::citext,'confirmed','double_opt_in',$4,$3::citext,'pass','הצטרפות',$4,$3::citext,'pass','כן',now() + interval '7 years')`, [tenant, id, `${name}@reader.example`, when]);
      await su.query(`UPDATE subscribers SET status = 'ACTIVE', activated_at = $2 WHERE id = $1`, [id, when]);
      return id;
    };
    const half = await person('half', joined), waiting = await person('waiting', joined), before = await person('before', at('2026-10-01T08:00:00Z')), fresh = await person('fresh', at('2026-11-10T08:59:00Z')), long = await person('long', at('2026-11-01T09:00:00Z'));
    const automation = (await su.query<{ id: string }>(`INSERT INTO automations (tenant_id, name, status, trigger_kind, activated_at, created_at, updated_at) VALUES ($1,'קבלת פנים','active','subscribed',$2,$2,$2) RETURNING id`, [tenant, on])).rows[0]!.id;
    const step = async (position: number, delay: number, since: Date): Promise<string> => (await su.query<{ id: string }>(
      `INSERT INTO broadcasts (tenant_id, subject, body_text, audience_kind, automation_id, step_position, delay_minutes, step_since, status, lint_status, has_advertising_label, has_sender_identification, has_optout_instructions, materialized_at)
       VALUES ($1,$2,'גוף',NULL,$3,$4,$5,$6,'sending','pass',true,true,true,$6) RETURNING id`, [tenant, `מס ${position}`, automation, position, delay, since])).rows[0]!.id;
    const first = await step(1, 0, on), second = await step(3, 2 * 1440, on), third = await step(7, 5 * 1440, on);
    const got = (b: string, s: string, status: string) => su.query(`INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, status, queued_at, sent_at) VALUES ($1,$2,$3,$4::recipient_status,$5,CASE WHEN $4 = 'sent' THEN $5::timestamptz END)`, [tenant, b, s, status, joined]);
    await got(first, half, 'sent'); await got(first, waiting, 'queued'); for (const b of [first, second, third]) await got(b, long, 'sent');

    for (const f of files.filter((x) => x >= '0385')) await owner.query(text(`migrations/${f}`));
    await owner.query(text('policies/rls.sql'));
    assert.deepEqual((await su.query(`SELECT id, kind, position, delay_minutes, since, broadcast_id FROM automation_steps ORDER BY position`)).rows,
      [[first, 1, 0], [second, 3, 2880], [third, 7, 7200]].map(([id, position, delay_minutes]) => ({ id, kind: 'message', position, delay_minutes, since: on, broadcast_id: id })));

    const queue = { enqueue: async () => undefined } as unknown as Queue;
    const sweep = (when: Date) => db.withTenant(tenant, (tx) => sweepTenant(tx, queue, tenant, when, { billingEnabled: false }));
    await sweep(now); await sweep(now);
    const rows = async () => (await su.query<{ who: string; b: string; status: string }>(`SELECT split_part(s.email::text,'@',1) AS who, br.broadcast_id AS b, br.status::text AS status FROM broadcast_recipients br JOIN subscribers s ON s.id = br.subscriber_id ORDER BY 1, br.queued_at, (SELECT position FROM automation_steps x WHERE x.id = br.broadcast_id)`)).rows
      .reduce<Record<string, string[]>>((o, r) => { (o[r.who] ??= []).push(`${[first, second, third].indexOf(r.b) + 1}:${r.status}`); return o; }, {});
    assert.deepEqual(await rows(), { fresh: ['1:queued'], half: ['1:sent', '2:queued'], long: ['1:sent', '2:sent', '3:sent'], waiting: ['1:queued'] }, 'the second waits until the first has left');
    await su.query(`UPDATE broadcast_recipients SET status = 'sent', sent_at = $1 WHERE status = 'queued'`, [now]);
    await sweep(at('2026-11-13T09:00:00Z')); await sweep(at('2026-11-13T09:01:00Z'));
    assert.deepEqual(await rows(), { fresh: ['1:sent', '2:queued'], half: ['1:sent', '2:sent', '3:queued'], long: ['1:sent', '2:sent', '3:sent'], waiting: ['1:sent', '2:queued'] });
    await su.query(`UPDATE broadcast_recipients SET status = 'sent', sent_at = $1 WHERE status = 'queued'`, [at('2026-11-13T09:01:00Z')]); await sweep(at('2026-11-14T09:01:00Z'));
    assert.deepEqual((await rows())['waiting'], ['1:sent', '2:sent', '3:queued']);
    void before; void fresh;
  } finally {
    await db.close().catch(() => undefined); await owner.end().catch(() => undefined); await su.end();
    const r = await dropDatabase(admin, database, DROP_DEADLINE_MS); await admin.end(); assert.notEqual(r.kind, 'error');
  }
});
