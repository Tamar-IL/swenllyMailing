/**
 * A million requests for files, asked about inside an "or": the shape in which a question about one person at a time reads
 * the whole account once per person. One such group would stop the sweep for the whole business, so there is a limit on it here.
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestDatabase, connectSuperuser } from '../helpers/db.ts';
import { countMatching, parseRule, refreshSmartGroup } from '../../src/domain/groups/rules.ts';
import { countByStatus } from '../../src/domain/people/list.ts';

const PEOPLE = 50_000, EACH = 20, LIMIT = 8_000;

it('fifty thousand people and a million requests: what is asked by address, under an "or"', async (t) => {
  const { database, db, drop } = await createTestDatabase('rulescaleor');
  const su = await connectSuperuser(database);
  try {
    const NOW = new Date('2026-11-10T09:00:00Z');
    const [tenant, file, group] = [randomUUID(), randomUUID(), randomUUID()];
    await su.query(`SET session_replication_role = replica`);
    await su.query(`INSERT INTO tenants (id, slug, display_name, owner_email) VALUES ($1,'big','גדול','o@big.example')`, [tenant]);
    await su.query(`INSERT INTO subscribers (tenant_id, email, status, consent_mode, source, unsubscribe_token, activated_at)
      SELECT $1, 'p' || g || '@big.example', 'ACTIVE', 'double_opt_in', 'import', translate(substr(md5(g::text) || md5('x' || g), 1, 26), '0189', 'wxyz'), $2::timestamptz - interval '400 days' FROM generate_series(1, $3::int) g`, [tenant, NOW, PEOPLE]);
    // The last thousand never asked and never wrote.
    await su.query(`INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result, trust_basis, state, lane_id, resolved_at, created_at)
      SELECT $1, $2, $2, 'p' || g || '@big.example', 'pass', 'subscriber', 'granted', (enum_range(NULL::delivery_lane))[1], at, at
        FROM generate_series(1, $4::int - 1000) g, generate_series(1, $5::int) n, LATERAL (SELECT $3::timestamptz - n * interval '4 days' AS at) x`, [tenant, file, NOW, PEOPLE, EACH]);
    await su.query(`INSERT INTO inbound_messages (tenant_id, provider_message_id, recipient, from_address, dmarc, received_at, purge_after)
      SELECT $1, g || '-' || n, 'x', 'p' || g || '@big.example', 'pass', $2::timestamptz - n * interval '20 days', $2 FROM generate_series(1, $3::int - 1000) g, generate_series(1, 4) n`, [tenant, NOW, PEOPLE]);
    await su.query('ANALYZE');

    const or = (c: object) => parseRule({ match: 'any', conditions: [c, { kind: 'name', op: 'not_empty' }] });
    const timed = async (what: string, work: () => Promise<unknown>, want: unknown): Promise<void> => {
      const s = performance.now(); const out = await work(); const ms = Math.round(performance.now() - s);
      t.diagnostic(`${what}: ${ms} ms`);
      assert.deepEqual(out, want, what); assert.ok(ms < LIMIT, `${what} took ${ms} ms`);
    };
    // Less room than the database gives by default: the size at which a set no longer fits is reached here with fifty
    // thousand people and not with two hundred thousand. The rules make their own room.
    const asked = <T,>(work: (tx: Parameters<Parameters<typeof db.withTenant>[1]>[0]) => Promise<T>): Promise<T> => db.withTenant(tenant, async (tx) => {
      await tx.query(`SET LOCAL statement_timeout = ${LIMIT * 2}`); await tx.query(`SET LOCAL work_mem = '768kB'`);
      return work(tx);
    });
    const kinds: object[] = [
      { kind: 'activity', op: 'silent', days: 90 }, { kind: 'file', op: 'not_requested', fileId: null, days: 90 }, { kind: 'file', op: 'not_requested', fileId: file },
      { kind: 'file_count', op: 'at_most', count: 19, days: null }, { kind: 'wrote', op: 'not_within', days: 90 },
    ];
    for (const c of kinds) await timed(JSON.stringify(c), () => asked((tx) => countMatching(tx, tenant, or(c), NOW)), 1000);
    await timed('the cleanup number on the people screen', async () => (await asked((tx) => countByStatus(tx, tenant, { status: null, q: '', conditions: [{ kind: 'activity', op: 'silent', days: 90 }] }, NOW))).ACTIVE, 1000);
    await su.query(`INSERT INTO groups (id, tenant_id, name, name_origin, owner_saved_at, rule) VALUES ($1,$2,'שקטים','owner_typed',$3,$4)`, [group, tenant, NOW, JSON.stringify(or(kinds[0]!))]);
    await timed('a refresh', () => asked((tx) => refreshSmartGroup(tx, tenant, group, NOW)), 'refreshed');
  } finally { await su.end(); await drop(); }
});
