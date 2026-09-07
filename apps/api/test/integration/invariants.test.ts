/**
 * apps/api/test/integration/invariants.test.ts — the guards that live in the schema.
 *
 * Each case tries to write the state the product must never be in, and asserts the DATABASE
 * refuses it. If one of these ever starts passing, the corresponding acceptance criterion has
 * quietly become "the application remembers to check", which is what §0.3 says we do not accept.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, createTestDatabase, token } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant, type SeededTenant } from '../helpers/seed.ts';
import type { Db } from '../../src/db/pool.ts';

const code = (err: unknown) => (err as { code?: string }).code;

describe('schema invariants', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Db; let account: string; let A: SeededTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    ctx = await createTestDatabase('inv');
    db = ctx.db;
    account = await seedStorageAccount(db);
    A = await seedTenant(db, 'gamma', account);
  });
  after(async () => { await ctx?.drop(); });

  // -------------------------------------------------------------------------------------------
  // AC-S1 / AC-S2 / AC-S4 — consent is a state machine, not a text column
  // -------------------------------------------------------------------------------------------
  const newPending = (tx: { query: Function }, email: string) => tx.query(
    `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
     VALUES ($1,$2,'double_opt_in',$3, now() + interval '7 days') RETURNING id`,
    [A.id, email, token(`gamma-${email}`)]) as Promise<{ rows: { id: string }[] }>;

  it('AC-S1: a subscriber cannot be born ACTIVE', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO subscribers (tenant_id, email, status, consent_mode, unsubscribe_token, activated_at)
       VALUES ($1,'born-active@x.example','ACTIVE','double_opt_in',$2, now())`,
      [A.id, token('born-active')])),
      (e) => { assert.equal(code(e), '23514'); return true; });
  });

  it('AC-S2/AC-S4: PENDING -> ACTIVE is refused without a live confirmed consent record', async () => {
    const id = await db.withTenant(A.id, async (tx) => (await newPending(tx, 'noconsent@x.example')).rows[0]!.id);
    await assert.rejects(
      db.withTenant(A.id, (tx) => tx.query(`UPDATE subscribers SET status='ACTIVE' WHERE id=$1`, [id])),
      (e) => { assert.equal(code(e), '23514'); return true; });
    // …and succeeds the moment the evidence exists.
    await db.withTenant(A.id, async (tx) => {
      await tx.query(
        `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
            request_from_address, request_dmarc, request_raw_text, confirmed_at,
            confirmation_dmarc, confirmation_raw_text, retain_until)
         VALUES ($1,$2,'noconsent@x.example','confirmed','double_opt_in', now(),
                 'noconsent@x.example','pass','הצטרפות', now(),'pass','כן', now() + interval '7 years')`,
        [A.id, id]);
      await tx.query(`UPDATE subscribers SET status='ACTIVE' WHERE id=$1`, [id]);
    });
    const s = await db.withTenant(A.id, async (tx) => (await tx.query<{ status: string; is_active: boolean }>(
      `SELECT status, is_active FROM subscribers WHERE id=$1`, [id])).rows[0]!);
    assert.equal(s.status, 'ACTIVE');
    assert.equal(s.is_active, true);
  });

  it('a consent record cannot claim confirmation without DMARC-verified evidence (AC-S3)', async () => {
    const id = await db.withTenant(A.id, async (tx) => (await newPending(tx, 'weak@x.example')).rows[0]!.id);
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
          request_from_address, request_dmarc, request_raw_text, confirmed_at, retain_until)
       VALUES ($1,$2,'weak@x.example','confirmed','double_opt_in', now(),'weak@x.example','fail','x',
               now(), now() + interval '7 years')`, [A.id, id])),
      (e) => { assert.equal(code(e), '23514'); return true; });
  });

  it('illegal consent transitions are refused (ACTIVE -> PENDING)', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `UPDATE subscribers SET status='PENDING' WHERE id=$1`, [A.activeSubscriberIds[0]!])),
      (e) => { assert.equal(code(e), '23514'); return true; });
  });

  it('A7: a complaint suppression must be permanent, and permanently blocks re-activation', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO suppressions (tenant_id, email, reason, permanent)
       VALUES ($1,'soft-complaint@x.example','complaint',false)`, [A.id])),
      (e) => { assert.equal(code(e), '23514'); return true; });

    const id = await db.withTenant(A.id, async (tx) => {
      const r = await newPending(tx, 'complainer@x.example');
      const sid = r.rows[0]!.id;
      await tx.query(
        `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
            request_from_address, request_dmarc, request_raw_text, confirmed_at,
            confirmation_dmarc, confirmation_raw_text, retain_until)
         VALUES ($1,$2,'complainer@x.example','confirmed','double_opt_in', now(),
                 'complainer@x.example','pass','הצטרפות', now(),'pass','כן', now() + interval '7 years')`,
        [A.id, sid]);
      await tx.query(`INSERT INTO suppressions (tenant_id, email, reason) VALUES ($1,'complainer@x.example','complaint')`, [A.id]);
      return sid;
    });
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `UPDATE subscribers SET status='ACTIVE' WHERE id=$1`, [id])),
      (e) => { assert.equal(code(e), '23514'); return true; });
  });

  it('AC-S5: pending rows carry a purge deadline, always', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token)
       VALUES ($1,'no-ttl@x.example','double_opt_in',$2)`, [A.id, token('no-ttl')])),
      (e) => { assert.equal(code(e), '23514'); return true; });
  });

  // -------------------------------------------------------------------------------------------
  // AC-S4 / AC-B1 — a recipient who is not an ACTIVE subscriber is unrepresentable
  // -------------------------------------------------------------------------------------------
  it('AC-S4: a PENDING subscriber cannot be materialised into a broadcast', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email)
       VALUES ($1,$2,$3,'x@x.example')`, [A.id, A.broadcastId, A.pendingSubscriberId])),
      (e) => { assert.ok(['23503', '23514'].includes(code(e) ?? ''), `got ${code(e)}`); return true; });
  });

  it('AC-S4: the recipient address is the subscriber\'s, whatever the caller passed', async () => {
    const email = await db.withTenant(A.id, async (tx) => (await tx.query<{ email: string }>(
      `SELECT email FROM broadcast_recipients WHERE id=$1`, [A.recipientIds[0]!])).rows[0]!.email);
    assert.equal(email, A.emails.active[0], 'the guard trigger must overwrite a caller-supplied address');
  });

  it('AC-S4/AC-B3: unsubscribing invalidates an already-materialised recipient and blocks the send', async () => {
    const sid = A.activeSubscriberIds[1]!;
    const rid = A.recipientIds[1]!;
    await db.withTenant(A.id, (tx) => tx.query(
      `UPDATE subscribers SET status='UNSUBSCRIBED' WHERE id=$1`, [sid]));

    const flag = await db.withTenant(A.id, async (tx) => (await tx.query<{ subscriber_is_active: boolean }>(
      `SELECT subscriber_is_active FROM broadcast_recipients WHERE id=$1`, [rid])).rows[0]!.subscriber_is_active);
    assert.equal(flag, false, 'ON UPDATE CASCADE must invalidate the materialised recipient row');

    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `UPDATE broadcast_recipients SET status='sent', sent_at=now() WHERE id=$1`, [rid])),
      (e) => { assert.equal(code(e), '23514'); return true; });

    // the still-active recipient sends fine
    await db.withTenant(A.id, (tx) => tx.query(
      `UPDATE broadcast_recipients SET status='sent', sent_at=now() WHERE id=$1`, [A.recipientIds[0]!]));
  });

  it('AC-B5: a suppressed address cannot be materialised', async () => {
    const sid = await db.withTenant(A.id, async (tx) => {
      const r = await newPending(tx, 'bouncer@x.example');
      const id = r.rows[0]!.id;
      await tx.query(
        `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
            request_from_address, request_dmarc, request_raw_text, confirmed_at,
            confirmation_dmarc, confirmation_raw_text, retain_until)
         VALUES ($1,$2,'bouncer@x.example','confirmed','double_opt_in', now(),'bouncer@x.example',
                 'pass','x', now(),'pass','כן', now() + interval '7 years')`, [A.id, id]);
      await tx.query(`UPDATE subscribers SET status='ACTIVE' WHERE id=$1`, [id]);
      await tx.query(`INSERT INTO suppressions (tenant_id, email, reason) VALUES ($1,'bouncer@x.example','hard_bounce')`, [A.id]);
      return id;
    });
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id, email)
       VALUES ($1,$2,$3,'x@x.example')`, [A.id, A.broadcastId, sid])),
      (e) => { assert.equal(code(e), '23514'); return true; });
  });

  // -------------------------------------------------------------------------------------------
  // AC-B4 / AC-B6 — a broadcast cannot leave draft unlinted or unlabelled
  // -------------------------------------------------------------------------------------------
  it('AC-B4/AC-B6: an unlinted or unlabelled broadcast cannot be scheduled or sent', async () => {
    const bid = await db.withTenant(A.id, async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO broadcasts (tenant_id, subject, body_text) VALUES ($1,'נושא','גוף') RETURNING id`,
      [A.id])).rows[0]!.id);
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `UPDATE broadcasts SET status='scheduled', scheduled_at=now() WHERE id=$1`, [bid])),
      (e) => { assert.equal(code(e), '23514'); return true; });
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `UPDATE broadcasts SET lint_status='pass', status='scheduled' WHERE id=$1`, [bid])),
      (e) => { assert.equal(code(e), '23514'); return true; });   // labels still missing (AC-B6)
    await db.withTenant(A.id, (tx) => tx.query(
      `UPDATE broadcasts SET lint_status='pass', has_advertising_label=true,
          has_sender_identification=true, has_optout_instructions=true, status='scheduled' WHERE id=$1`, [bid]));
  });

  // -------------------------------------------------------------------------------------------
  // AC-F6 — exactly one ACTIVE copy, and a retried provisioning reuses its intent
  // -------------------------------------------------------------------------------------------
  it('AC-F6: a second ACTIVE copy of the same file is refused by the partial unique index', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO file_copies (tenant_id, file_id, storage_account_id, external_id, state, activated_at)
       VALUES ($1,$2,$3,'drive-dup','active', now())`, [A.id, A.fileId, account])),
      (e) => { assert.equal(code(e), '23505'); return true; });
  });

  it('AC-F6: the copy-intent key is idempotent, including for the first copy (NULL from_copy_id)', async () => {
    const upsert = () => db.withTenant(A.id, async (tx) => (await tx.query<{ id: string; state: string }>(
      `INSERT INTO copy_intents (tenant_id, file_id, from_copy_id, reason, state)
       VALUES ($1,$2,NULL,'first_copy','provisioning')
       ON CONFLICT (file_id, from_copy_id, reason) DO UPDATE SET updated_at = now()
       RETURNING id, state`, [A.id, A.fileId])).rows[0]!);
    const first = await upsert();
    const retry = await upsert();
    assert.equal(retry.id, first.id, 'a retried provisioning must FIND its intent, not spawn another');
    assert.equal(retry.state, 'done', 'and must see the copy the first attempt already made');
    const n = await db.withTenant(A.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*) n FROM copy_intents WHERE file_id=$1 AND reason='first_copy'`, [A.fileId])).rows[0]!.n);
    assert.equal(n, '1');
  });

  it('AC-F3: a repeated request from the same address is a no-op grant', async () => {
    const inserted = await db.withTenant(A.id, async (tx) => (await tx.query(
      `INSERT INTO file_shares (tenant_id, file_id, copy_id, recipient_email)
       VALUES ($1,$2,$3,$4) ON CONFLICT (copy_id, recipient_email) DO NOTHING`,
      [A.id, A.fileId, A.copyId, A.emails.active[0]!])).rowCount);
    assert.equal(inserted, 0, 'file_shares_once must make a repeat grant a no-op');
  });

  it('AC-I2/AC-F3: a file request that was not DMARC-verified cannot even be recorded', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result, trust_basis, state)
       VALUES ($1,$2,$3,'spoof@x.example','fail','unknown','pending_confirmation')`,
      [A.id, A.fileId, A.tokenId])),
      (e) => { assert.equal(code(e), '23514'); return true; });
  });

  it('A3: an UNKNOWN requester can never reach the granted state', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result,
          trust_basis, state, lane_id, resolved_at)
       VALUES ($1,$2,$3,'stranger@x.example','pass','unknown','granted','private_share', now())`,
      [A.id, A.fileId, A.tokenId])),
      (e) => { assert.equal(code(e), '23514'); return true; });
  });

  // -------------------------------------------------------------------------------------------
  // AC-F7 / D8 — audit and consent-mode guards
  // -------------------------------------------------------------------------------------------
  it('AC-F7: audit_log is append-only', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `UPDATE audit_log SET decision='denied' WHERE tenant_id=$1`, [A.id])),
      'audit rows must not be updatable');
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `DELETE FROM audit_log WHERE tenant_id=$1`, [A.id])),
      'audit rows must not be deletable');
  });

  it('D8: the app role cannot weaken a tenant\'s consent mode', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `UPDATE tenants SET consent_mode='single_opt_in' WHERE id=$1`, [A.id])),
      (e) => { assert.equal(code(e), '42501'); return true; });
    // support (the platform role) can, and it is recorded on the tenant row
    await db.withSystem((tx) => tx.query(
      `UPDATE tenants SET consent_mode='single_opt_in' WHERE id=$1`, [A.id]));
    await db.withSystem((tx) => tx.query(
      `UPDATE tenants SET consent_mode='double_opt_in' WHERE id=$1`, [A.id]));
  });

  it('one live confirmed consent record per subscriber', async () => {
    await assert.rejects(db.withTenant(A.id, (tx) => tx.query(
      `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
          request_from_address, request_dmarc, request_raw_text, confirmed_at,
          confirmation_dmarc, confirmation_raw_text, retain_until)
       VALUES ($1,$2,$3,'confirmed','double_opt_in', now(),$3,'pass','x', now(),'pass','כן',
               now() + interval '7 years')`,
      [A.id, A.activeSubscriberIds[0]!, A.emails.active[0]!])),
      (e) => { assert.equal(code(e), '23505'); return true; });
  });
});
