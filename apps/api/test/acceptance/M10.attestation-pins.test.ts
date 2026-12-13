/**
 * M10 — an owner attestation is an ADDITION to the consent evidence model, never a relaxation of it.
 * `consent_records_owner_attestation_shape` pins six things (P1-P6). A pin that has never been seen
 * to fail has not been tested, so for EACH pin this file shows both halves:
 *
 *   1. a row violating ONLY that pin is refused by the real constraint (23514), and
 *   2. with just that pin's clause removed from the constraint, the same row is ACCEPTED —
 *      proving that clause, and nothing else, was what refused it.
 *
 * The clause texts below are copies; the first test rebuilds the full constraint from them and
 * compares it with the live one, so a copy that drifted from the migration fails loudly.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { clusterIsUp, connectSuperuser, token } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { signIn } from '../helpers/dashboard.ts';

const CLAUSES: Record<string, string> = {
  P1: `mode = 'double_opt_in'`,
  P2: `request_inbound_message_id IS NULL`,
  P3: `request_dmarc = 'absent'`,
  P4: `trust_basis = 'dmarc_verified'`,
  P5: `import_batch_id IS NOT NULL AND attested_by_user_id IS NOT NULL AND consent_basis IS NOT NULL AND attestation_version IS NOT NULL`,
  P6: `(state <> 'confirmed' OR (confirmation_dmarc = 'pass' AND confirmation_raw_text IS NOT NULL AND confirmation_inbound_message_id IS NOT NULL AND confirmation_from_address = email))`,
};
const NAME = 'consent_records_owner_attestation_shape';
const build = (without: string | null): string =>
  `request_kind <> 'owner_attestation' OR (${Object.entries(CLAUSES).filter(([k]) => k !== without).map(([, c]) => c).join(' AND ')})`;

describe('M10: the owner_attestation shape pins (P1-P6)', () => {
  let t: TestApp; let shop: TestTenant; let su: pg.Client; let userId: string; let batchId: string;
  let n = 0;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'm10' });
    shop = await createTenant(t.db, 'shop');
    userId = (await signIn(t, shop)).userId;
    su = await connectSuperuser(t.database);
    batchId = (await su.query<{ id: string }>(
      `INSERT INTO import_batches (tenant_id, source, status, staged_expires_at) VALUES ($1,'file_csv','staged', now() + interval '1 day') RETURNING id`, [shop.id])).rows[0]!.id;
  });
  after(async () => { await su?.end(); await t?.drop(); });

  /** One PENDING subscriber + its consent row; `over` replaces columns of the consent insert. */
  async function insertRow(over: Record<string, unknown>): Promise<string> {
    const email = `p${n++}@lists.example`;
    const sid = (await su.query<{ id: string }>(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, source, unsubscribe_token, confirm_token, pending_expires_at)
       VALUES ($1,$2::citext,'double_opt_in','import',$3,$4, now() + interval '7 days') RETURNING id`,
      [shop.id, email, token(`u${n}`), token(`c${n}`)])).rows[0]!.id;
    const row: Record<string, unknown> = {
      tenant_id: shop.id, subscriber_id: sid, email, state: 'pending', mode: 'double_opt_in', requested_at: new Date(),
      request_from_address: shop.ownerEmail, request_dmarc: 'absent', request_raw_text: 'attestation', retain_until: new Date(Date.now() + 1e10),
      trust_basis: 'dmarc_verified', request_kind: 'owner_attestation', import_batch_id: batchId, attested_by_user_id: userId,
      consent_basis: 'paper_form', attestation_version: 1, ...over,
    };
    for (const [k, v] of Object.entries(row)) if (v === '$email') row[k] = email;
    const cols = Object.keys(row);
    await su.query(`INSERT INTO consent_records (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
    return sid;
  }

  const swap = async (without: string | null) => {
    await su.query(`ALTER TABLE consent_records DROP CONSTRAINT ${NAME}`);
    await su.query(`ALTER TABLE consent_records ADD CONSTRAINT ${NAME} CHECK (${build(without)})`);
  };
  const confirmed = { state: 'confirmed', confirmed_at: new Date(), confirmation_dmarc: 'pass', confirmation_raw_text: 'כן',
    confirmation_inbound_message_id: '00000000-0000-0000-0000-0000000000aa', confirmation_from_address: '$email' };

  it('the copies of the six clauses in this file ARE the live constraint', async () => {
    const live = (await su.query<{ d: string }>(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = $1`, [NAME])).rows[0]!.d;
    await swap(null);
    const rebuilt = (await su.query<{ d: string }>(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = $1`, [NAME])).rows[0]!.d;
    assert.equal(rebuilt, live);
  });

  it('a well-formed pending attestation and a well-formed confirmed one are accepted', async () => {
    await insertRow({});
    await insertRow(confirmed);
  });

  const cases: [string, string, Record<string, unknown>][] = [
    ['P1 never single opt-in', 'P1', { mode: 'single_opt_in' }],
    ['P2 no inbound request message', 'P2', { request_inbound_message_id: '00000000-0000-0000-0000-0000000000bb' }],
    ['P3 never claims a verified request', 'P3', { request_dmarc: 'pass' }],
    ['P4 never an operator release', 'P4', { trust_basis: 'operator_release', released_by_user_id: '$user', released_at: new Date() }],
    ['P5 provenance: attested_by_user_id', 'P5', { attested_by_user_id: null }],
    ['P5 provenance: consent_basis', 'P5', { consent_basis: null }],
    ['P6 confirmed only from the person\'s own address', 'P6', { ...confirmed, confirmation_from_address: 'someone-else@example.com' }],
    ['P6 confirmed only with the confirmation message recorded', 'P6', { ...confirmed, confirmation_inbound_message_id: null }],
  ];

  for (const [label, pin, over] of cases) {
    it(`${label}: refused by the constraint; accepted once ${pin}'s clause is dropped`, async () => {
      const row = Object.fromEntries(Object.entries(over).map(([k, v]) => [k, v === '$user' ? userId : v]));
      await swap(null);
      await assert.rejects(() => insertRow(row), (e: { code?: string; constraint?: string }) => e.code === '23514' && e.constraint === NAME,
        `${label} must be refused by ${NAME}`);
      await swap(pin);
      const sid = await insertRow(row);                        // accepted: THIS clause was the only thing refusing it
      await su.query(`DELETE FROM subscribers WHERE id = $1`, [sid]);   // the consent row cascades; the full constraint can return
      await swap(null);
    });
  }

  it('verbal is not a consent basis at the schema layer either', async () => {
    await assert.rejects(() => insertRow({ consent_basis: 'verbal' }), /invalid input value for enum import_consent_basis/);
  });
});
