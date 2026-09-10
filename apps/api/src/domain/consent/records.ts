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
export type ConsentTrustBasis = 'dmarc_verified' | 'operator_release';

export type ConsentRecord = {
  id: string;
  subscriberId: string;
  state: 'pending' | 'confirmed' | 'revoked';
  mode: ConsentMode;
  trustBasis: ConsentTrustBasis;
};

/**
 * RT4-02 (AI red team, pass 4, HIGH, `docs/review/31-red-team-pass4.md`) / Round 12 (binding,
 * `docs/design/13-orchestrator-decisions.md`): what a RELEASED leg of a consent record may
 * honestly claim about its own authentication.
 *
 * There is no "the real verdict" on a quarantined message — `message.auth.dmarc` is whatever
 * `readAuthResults` concluded, and under the shipped default (`INBOUND_AUTHRESULTS_VERIFIED=
 * false`) the gate quarantines EVERY message regardless of that conclusion, including one whose
 * forged full-shape `authentication-results` field made `auth.dmarc = 'pass'` — that forgery is
 * `authResults.ts`'s own documented residual, and the interlock exists to hold it closed AT THE
 * GATE, not to be trusted the moment an operator overrides the gate. `recordRequest`/`confirmRecord`
 * used to store that claim verbatim, which let `consent_records_confirmed_has_evidence`'s two
 * disjuncts (`request_dmarc = 'pass'` OR `trust_basis = 'operator_release'`) both read true on the
 * SAME row — the exact laundering RT3-02 set out to make unrepresentable, reopened by a forgery
 * this file never re-checks.
 *
 * The rule, applied at the ONE place every release-produced row is written, regardless of which
 * caller reached it: an `operator_release` leg's stored verdict is NEVER `'pass'`. A verdict that
 * was already something other than `pass` (`fail`, `absent`, `softfail`, `neutral`, `none`) is
 * kept — it is honest, and forensically useful, and `authGate.ts` never treats anything but `pass`
 * as sufficient. A verdict that read `pass` only because the interlock (or a downstream structural
 * refusal such as domain misalignment) is the thing that actually stopped the message is
 * downgraded to `unparseable` — this schema's closest honest "we do not have a trustworthy verdict
 * for this leg" — never silently promoted to look like a genuine pass. Migration 0191 pairs this
 * with a CHECK so a future writer that skips this function cannot reopen the hole either.
 */
export function honestReleasedVerdict(claimed: Verdict): Verdict {
  return claimed === 'pass' ? 'unparseable' : claimed;
}

export function retainUntil(at: Date, years: number): Date {
  const d = new Date(at);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d;
}

/** The newest live (non-revoked) record for a subscriber, whatever its state. */
export async function findLiveConsent(
  tx: Tx, tenantId: string, subscriberId: string,
): Promise<ConsentRecord | null> {
  const r = await tx.query<{
    id: string; subscriber_id: string; state: ConsentRecord['state']; mode: ConsentMode;
    trust_basis: ConsentTrustBasis;
  }>(
    `SELECT id, subscriber_id, state::text AS state, mode::text AS mode, trust_basis::text AS trust_basis
       FROM consent_records
      WHERE tenant_id = $1 AND subscriber_id = $2 AND revoked_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    [tenantId, subscriberId]);
  const row = r.rows[0];
  return row
    ? { id: row.id, subscriberId: row.subscriber_id, state: row.state, mode: row.mode, trustBasis: row.trust_basis }
    : null;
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
  // RT4-02: never the message's CLAIM — see `honestReleasedVerdict`'s own doc comment. Applied
  // here, at the one function every request leg is written through, so no caller can reintroduce
  // the laundering by simply forgetting to sanitize its own `dmarc` before calling this.
  const requestDmarc = release ? honestReleasedVerdict(input.dmarc) : input.dmarc;
  const r = await tx.query<{ id: string }>(
    `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode,
        request_inbound_message_id, requested_at, request_from_address, request_dmarc,
        request_raw_text, retain_until, trust_basis, released_by_user_id, released_at)
     VALUES ($1,$2,$3::citext,'pending',$4::consent_mode,$5,$6,$7::citext,$8::auth_verdict,$9,$10,
             $11::consent_trust_basis,$12,$13)
     RETURNING id`,
    [input.tenantId, input.subscriberId, input.email, input.mode, input.inboundMessageId,
     input.requestedAt, input.fromAddress, requestDmarc,
     // An empty body is still evidence of a request — the address carried the intent. Store a
     // marker rather than violating the NOT NULL, so the proof view never shows a blank cell.
     input.rawText.trim() === '' ? '(הודעה ריקה)' : input.rawText,
     retainUntil(input.requestedAt, input.retentionYears),
     release ? 'operator_release' : 'dmarc_verified',
     release?.actorUserId ?? null, release ? input.requestedAt : null],
  );
  return r.rows[0]!.id;
}

/**
 * RT4-01 rule 1/2 (Round 12, binding): the confirmation leg of a request that was only unblocked
 * by an OPERATOR RELEASE writes its OWN, fully independent `dmarc_verified` record — it never
 * upgrades the tainted `operator_release` row in place. `trust_basis` is a per-row fact
 * (`0161`'s own header); a row whose REQUEST leg was overridden can never honestly claim
 * `dmarc_verified` for that lineage even once a real confirmation arrives, because
 * `request_dmarc` was — correctly, per `honestReleasedVerdict` above — never allowed to read
 * `pass`, and `consent_records_confirmed_has_evidence` unconditionally requires
 * `request_dmarc = 'pass' OR trust_basis = 'operator_release'` for ANY confirmed row. The only way
 * to give a genuinely-verified confirmation reply its own, honest, fully-sendable record is a
 * fresh row where BOTH halves are the SAME real, DMARC-passing message.
 *
 * The caller (`domain/subscribe/confirm.ts`) guarantees `dmarc = 'pass'` here: this is only ever
 * invoked from the ORDINARY (non-`operatorRelease`) confirm path, which only reaches this point
 * because the real auth gate already granted a pass on THIS message (a `+confirm-` reply that did
 * not pass the gate for real never reaches `handleConfirm` at all, unless it is itself a separate
 * operator release — a different branch, unaffected by this function). `mode` is recorded as
 * `'double_opt_in'` regardless of the tenant's own default: a genuine request-then-confirmation
 * sequence really happened for this row, which is a stronger, more honest fact than whatever the
 * tenant's ordinary consent mode is configured to.
 *
 * DISCLOSED, NOT ENGINEERED AROUND: the original `operator_release` row is left exactly as it was
 * — still `pending`, forever, an audit trail of the override and nothing else. `findLiveConsent`
 * still finds THIS newer row first (`ORDER BY created_at DESC`), so nothing downstream is
 * confused by the older one, but no function here revokes or otherwise closes it. Building a
 * "supersede by id" primitive for that cleanup is out of this round's scope.
 */
export type RecordVerifiedConfirmationInput = {
  tenantId: string;
  subscriberId: string;
  email: string;
  confirmedAt: Date;
  fromAddress: string;
  rawText: string;
  inboundMessageId: string | null;
  retentionYears: number;
};

/**
 * `null` means this call LOST a race against another concurrent genuine confirmation for the same
 * subscriber — `consent_records_one_live` (one live confirmed record per subscriber) is the same
 * compare-and-set discipline `confirmRecord`'s `WHERE state='pending'` uses, applied via
 * `ON CONFLICT` instead because this call INSERTs a fresh row rather than updating an existing
 * one. The caller must treat `null` exactly like `confirmRecord`'s `wonTheRace === false`.
 */
export async function recordVerifiedConfirmation(
  tx: Tx, input: RecordVerifiedConfirmationInput,
): Promise<string | null> {
  const rawText = input.rawText.trim() === '' ? '(הודעה ריקה)' : input.rawText;
  const r = await tx.query<{ id: string }>(
    `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode,
        requested_at, request_from_address, request_dmarc, request_raw_text,
        confirmed_at, confirmation_inbound_message_id, confirmation_from_address,
        confirmation_dmarc, confirmation_raw_text, retain_until, trust_basis)
     VALUES ($1,$2,$3::citext,'confirmed','double_opt_in',
             $4,$5::citext,'pass',$6,
             $4,$7,$5::citext,'pass',$6,$8,'dmarc_verified')
     ON CONFLICT (tenant_id, subscriber_id) WHERE state = 'confirmed' AND revoked_at IS NULL
     DO NOTHING
     RETURNING id`,
    [input.tenantId, input.subscriberId, input.email, input.confirmedAt, input.fromAddress,
     rawText, input.inboundMessageId, retainUntil(input.confirmedAt, input.retentionYears)],
  );
  return r.rows[0]?.id ?? null;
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
  // RT4-02: the confirmation leg is symmetric with the request leg — never the message's CLAIM
  // when this specific reply is itself an operator release (a released row whose REQUEST was
  // genuine but whose "כן" reply gets released too must not launder a forged pass here either).
  const confirmationDmarc = release ? honestReleasedVerdict(input.dmarc) : input.dmarc;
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
    [input.tenantId, input.consentId, input.confirmedAt, input.fromAddress, confirmationDmarc,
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
