/**
 * apps/api/src/domain/consent/records.ts — AC-S3, the legal proof.
 *
 * A consent record holds its OWN COPY of the two consent-bearing texts. It does not reference
 * `inbound_messages`, because that table is on a 14-day clock (A4) and the proof is on a 7-year
 * one (F4). The two requirements only looked contradictory: copy, don't join.
 *
 * The database already refuses a `confirmed` record without its evidence
 * (`consent_records_confirmed_has_evidence`: `confirmed_at`, `request_dmarc = 'pass'`, and under
 * double opt-in a DMARC-passing confirmation text too), and refuses more than one live confirmed
 * record per subscriber. This module does not re-implement those checks — it relies on them, and
 * a violation surfaces as a `23514` / `23505`, which is the intended failure.
 */
import type { Tx } from '../../db/pool.ts';
import type { Verdict } from '../../ports/types.ts';

export type ConsentMode = 'double_opt_in' | 'single_opt_in';

export type ConsentRecord = {
  id: string;
  subscriberId: string;
  state: 'pending' | 'confirmed' | 'revoked';
  mode: ConsentMode;
};

export function retainUntil(at: Date, years: number): Date {
  const d = new Date(at);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d;
}

/** The newest live (non-revoked) record for a subscriber, whatever its state. */
export async function findLiveConsent(
  tx: Tx, tenantId: string, subscriberId: string,
): Promise<ConsentRecord | null> {
  const r = await tx.query<{ id: string; subscriber_id: string; state: ConsentRecord['state']; mode: ConsentMode }>(
    `SELECT id, subscriber_id, state::text AS state, mode::text AS mode
       FROM consent_records
      WHERE tenant_id = $1 AND subscriber_id = $2 AND revoked_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    [tenantId, subscriberId]);
  const row = r.rows[0];
  return row ? { id: row.id, subscriberId: row.subscriber_id, state: row.state, mode: row.mode } : null;
}

export type RecordRequestInput = {
  tenantId: string;
  subscriberId: string;
  email: string;
  mode: ConsentMode;
  requestedAt: Date;
  fromAddress: string;
  dmarc: Verdict;
  /** The raw text of the request. Copied, never referenced (see the header). */
  rawText: string;
  inboundMessageId: string | null;
  retentionYears: number;
  /**
   * RT3-02 (AI red team, pass 3): set only when this request half came from an operator's
   * quarantine release (`domain/inbound/release.ts`), never by the ordinary pipeline. `dmarc`
   * above is the message's REAL verdict — release no longer forces it to `pass` — so when this is
   * set, `dmarc` may legitimately be anything; `trust_basis='operator_release'` (migration 0161)
   * is what makes the row's evidence CHECK pass, and it is what the certificate renders instead
   * of a verified badge.
   */
  operatorRelease?: { actorUserId: string } | null;
};

/** Write the `pending` half of the record: the request, its sender, its timestamp, its text. */
export async function recordRequest(tx: Tx, input: RecordRequestInput): Promise<string> {
  const release = input.operatorRelease ?? null;
  const r = await tx.query<{ id: string }>(
    `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode,
        request_inbound_message_id, requested_at, request_from_address, request_dmarc,
        request_raw_text, retain_until, trust_basis, released_by_user_id, released_at)
     VALUES ($1,$2,$3::citext,'pending',$4::consent_mode,$5,$6,$7::citext,$8::auth_verdict,$9,$10,
             $11::consent_trust_basis,$12,$13)
     RETURNING id`,
    [input.tenantId, input.subscriberId, input.email, input.mode, input.inboundMessageId,
     input.requestedAt, input.fromAddress, input.dmarc,
     // An empty body is still evidence of a request — the address carried the intent. Store a
     // marker rather than violating the NOT NULL, so the proof view never shows a blank cell.
     input.rawText.trim() === '' ? '(הודעה ריקה)' : input.rawText,
     retainUntil(input.requestedAt, input.retentionYears),
     release ? 'operator_release' : 'dmarc_verified',
     release?.actorUserId ?? null, release ? input.requestedAt : null],
  );
  return r.rows[0]!.id;
}

export type ConfirmInput = {
  tenantId: string;
  consentId: string;
  confirmedAt: Date;
  fromAddress: string;
  dmarc: Verdict;
  rawText: string;
  inboundMessageId: string | null;
  /**
   * RT3-02: set only when THIS confirmation reply came from an operator's quarantine release —
   * distinct from whether the ORIGINAL request was released (`recordRequest`'s own field). A row
   * whose request was genuine but whose confirmation reply is what gets released is upgraded to
   * `operator_release` here, for the identical reason: the evidence this row now rests on is an
   * operator's override, not DMARC, and the certificate must say so.
   */
  operatorRelease?: { actorUserId: string } | null;
};

/**
 * Complete the record with the confirmation half. AC-S2 / AC-S3.
 *
 * Returns whether THIS CALL was the one that won the transition. Code review M3: two concurrent
 * "כן" replies can both pass `findLiveConsent`'s read before either commits; the `WHERE
 * state='pending'` guard is what actually decides the race, and the loser's UPDATE affects 0
 * rows. The caller MUST check this and treat a loss exactly like "already confirmed" — proceeding
 * anyway is what let a losing transaction write a duplicate granted audit pair and enqueue a
 * second welcome.
 */
export async function confirmRecord(tx: Tx, input: ConfirmInput): Promise<boolean> {
  const release = input.operatorRelease ?? null;
  const r = await tx.query(
    `UPDATE consent_records
        SET state = 'confirmed',
            confirmed_at = $3,
            confirmation_from_address = $4::citext,
            confirmation_dmarc = $5::auth_verdict,
            confirmation_raw_text = $6,
            confirmation_inbound_message_id = $7,
            trust_basis = CASE WHEN $8::boolean THEN 'operator_release'::consent_trust_basis
                                ELSE trust_basis END,
            released_by_user_id = COALESCE(released_by_user_id, CASE WHEN $8::boolean THEN $9::uuid END),
            released_at = COALESCE(released_at, CASE WHEN $8::boolean THEN $3::timestamptz END)
      WHERE tenant_id = $1 AND id = $2 AND state = 'pending'`,
    [input.tenantId, input.consentId, input.confirmedAt, input.fromAddress, input.dmarc,
     input.rawText.trim() === '' ? '(הודעה ריקה)' : input.rawText, input.inboundMessageId,
     release !== null, release?.actorUserId ?? null]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Single opt-in (AC-S6): the request IS the consent. The schema's evidence CHECK permits a
 * confirmed record with no confirmation text only when `mode = 'single_opt_in'`, which is where
 * the weaker mode is actually bounded — not here.
 */
export async function confirmSingleOptIn(
  tx: Tx, tenantId: string, consentId: string, at: Date,
): Promise<void> {
  await tx.query(
    `UPDATE consent_records SET state='confirmed', confirmed_at=$3
      WHERE tenant_id=$1 AND id=$2 AND state='pending' AND mode='single_opt_in'`,
    [tenantId, consentId, at]);
}

export async function revokeConsent(
  tx: Tx, tenantId: string, subscriberId: string, at: Date, reason: string,
): Promise<void> {
  await tx.query(
    `UPDATE consent_records SET state='revoked', revoked_at=$3, revoke_reason=$4
      WHERE tenant_id=$1 AND subscriber_id=$2 AND revoked_at IS NULL AND state <> 'revoked'`,
    [tenantId, subscriberId, at, reason]);
}
