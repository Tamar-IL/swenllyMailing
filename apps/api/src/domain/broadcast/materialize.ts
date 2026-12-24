/**
 * apps/api/src/domain/broadcast/materialize.ts — segmentation (AC-B1, AC-S4, D12).
 *
 * PRD §5 Flow B step 2: "Segment = this customer's ACTIVE subscribers only (tenant-scoped; no
 * cross-tenant read)." UX §2.4 makes the same point from the other side: there is no recipient
 * picker in the composer, and its absence is the guarantee.
 *
 * FOUR CONDITIONS, and each one is enforced twice — once in this query, once in the database:
 *
 *   | condition                        | here                    | and again in the database        |
 *   |----------------------------------|-------------------------|----------------------------------|
 *   | same tenant                      | `tenant_id = $1` + RLS  | composite FK on (tenant_id, id)  |
 *   | ACTIVE                           | `status = 'ACTIVE'`     | FK on the generated `is_active`  |
 *   | a live, SENDABLE consent record  | `EXISTS (...)`          | `broadcast_recipients_guard_insert` |
 *   | not suppressed                   | `NOT EXISTS (...)`      | the same trigger                 |
 *
 * The duplication is deliberate and is not defensive coding for its own sake. The trigger RAISES,
 * which would abort an entire `INSERT … SELECT` because of one bad row; filtering here means the
 * normal path never touches it. The trigger is what makes the property TRUE — this query is what
 * makes it usable. If they ever disagree, the trigger wins and the materialisation fails loudly,
 * which is the correct direction.
 *
 * D12: `is_test` rows are excluded from an ordinary broadcast and are the ONLY rows a self-test
 * addresses. A broadcast can never contain both, so proving the automation works cannot pollute a
 * real send and a real send cannot secretly include the owner's test row.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (RT4-01, AI red team, pass 4, CRITICAL, `docs/review/31-red-team-pass4.md`; Round 12,
 * binding, `docs/design/13-orchestrator-decisions.md`). "A live confirmed consent record" used to
 * mean exactly `state = 'confirmed' AND revoked_at IS NULL` — no `trust_basis` predicate at all.
 * `domain/inbound/release.ts`'s operator override writes precisely such a record
 * (`trust_basis = 'operator_release'`) for a message the auth gate never verified; a forged
 * quarantine backlog, released in bulk on a single-opt-in tenant, materialised straight onto the
 * next `פרסומת`-labelled broadcast — nobody who wrote that consent record ever heard from this
 * tenant. **SENDABLE now additionally requires `trust_basis = 'dmarc_verified'`** — kept
 * byte-identical to the trigger's own copy of this predicate in migration `0192` (see that
 * migration's header for why the predicate is inline in both places rather than one shared
 * function: `db/policies/rls.sql`, the file every new grant lives in, is on a parallel worktree
 * this round does not touch). An `operator_release` leg unblocks a MESSAGE; it never manufactures
 * consent — the "כן" reply a released subscribe now always requires (`domain/subscribe/
 * confirm.ts`'s `recordVerifiedConfirmation`) is what actually earns a `dmarc_verified` row.
 * ---------------------------------------------------------------------------------------------
 */
import type { FieldLookup } from '../design/personalize.ts';
import { lookupForSubscriber } from '../people/fields.ts';
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { leftOutSql, notChosenSql, pausedSql } from '../preferences/held.ts';

export type MaterializeInput = {
  tenantId: string;
  broadcastId: string;
  /** D12. `false` = the real list; `true` = the owner's own test addresses, and nothing else. */
  isSelfTest: boolean;
  at: Date;
  /**
   * FT-2 section 3.3: the group the owner chose, read from the broadcast row they saved (never from a
   * request at send time). `null` = the whole list. The conjunct below can only NARROW the set; the four
   * conditions and the guard trigger are untouched, and a self-test never has a group.
   */
  audienceGroupId?: string | null;
};

export type MaterializeOutcome = {
  recipientCount: number;
  /** The counts UX §2.4's send-confirmation modal shows as "לא ייכללו". */
  excluded: { pending: number; unsubscribed: number; bounced: number; suppressed: number; test: number; notChosen: number; paused: number };
};

const APPROVED = `(SELECT b.approved_at FROM broadcasts b WHERE b.tenant_id = $1 AND b.id = $APPROVED_ID)`;
const approvedOf = (param: string): string => APPROVED.replace('$APPROVED_ID', param);

/**
 * Insert one recipient row per eligible subscriber. Idempotent: `UNIQUE (broadcast_id,
 * subscriber_id, occurrence)` plus `ON CONFLICT DO NOTHING` means a retried job re-materialises to exactly
 * the same set, and a subscriber who unsubscribed in between is simply no longer selected.
 *
 * `email` is deliberately NOT in the column list. The guard trigger copies it from the subscriber
 * row, so a caller-supplied address is unrepresentable — that is half of AC-B1 (the other half is
 * the composite foreign key).
 */
export async function materializeRecipients(tx: Tx, input: MaterializeInput): Promise<MaterializeOutcome> {
  // A self-test addresses only the owner's own test rows, whatever the row says.
  const audienceGroupId = input.isSelfTest ? null : (input.audienceGroupId ?? null);
  const inserted = await tx.query<{ n: string }>(
    `WITH eligible AS (
       INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id)
       SELECT $1, $2, s.id
         FROM subscribers s
        WHERE s.tenant_id = $1
          AND s.status = 'ACTIVE'
          AND s.is_test = $3
          -- RT4-01: SENDABLE consent only — kept identical to migration 0192's copy of this
          -- predicate in broadcast_recipients_guard_insert (see that migration's header).
          AND EXISTS (
                SELECT 1 FROM consent_records c
                 WHERE c.tenant_id = s.tenant_id AND c.subscriber_id = s.id
                   AND c.state = 'confirmed' AND c.revoked_at IS NULL
                   AND c.trust_basis = 'dmarc_verified')
          AND NOT EXISTS (
                SELECT 1 FROM suppressions sup
                 WHERE sup.tenant_id = s.tenant_id AND sup.email = s.email
                   AND (sup.permanent OR sup.expires_at > $4))
          AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM group_members gm
                WHERE gm.tenant_id = s.tenant_id AND gm.subscriber_id = s.id AND gm.group_id = $5))
          -- What the reader chose (preferences/held.ts): a break, or not this kind of mail. A test goes to the owner's own rows.
          AND (s.is_test OR NOT (${pausedSql('$4', approvedOf('$2'))} OR ${notChosenSql('$5::uuid', approvedOf('$2'))}))
        ORDER BY s.created_at, s.id
       ON CONFLICT (broadcast_id, subscriber_id, occurrence) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::text AS n FROM eligible`,
    [input.tenantId, input.broadcastId, input.isSelfTest, input.at, audienceGroupId]);

  // A/B subject: an exact half each, in an order nobody chose (a hash, not sign-up date: the oldest half of a list
  // is not a fair sample of it). Assigned once, with the list, so a retry can never move anyone between halves.
  await tx.query(
    `UPDATE broadcast_recipients r SET subject_variant = CASE WHEN x.k % 2 = 0 THEN 'a' ELSE 'b' END
       FROM (SELECT id, row_number() OVER (ORDER BY md5(broadcast_id::text || subscriber_id::text), id) AS k
               FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = $2) x
      WHERE r.id = x.id AND r.tenant_id = $1 AND r.subject_variant IS NULL
        AND EXISTS (SELECT 1 FROM broadcasts b WHERE b.tenant_id = $1 AND b.id = $2 AND b.subject_b IS NOT NULL)`,
    [input.tenantId, input.broadcastId]);

  const total = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM broadcast_recipients WHERE tenant_id=$1 AND broadcast_id=$2`,
    [input.tenantId, input.broadcastId]);
  const recipientCount = Number(total.rows[0]?.n ?? '0');

  const excluded = await countExcluded(tx, input.tenantId, input.at, audienceGroupId, input.broadcastId);

  await tx.query(
    `UPDATE broadcasts SET materialized_at = COALESCE(materialized_at, $3), recipient_count = $4,
            held_by_choice = CASE WHEN materialized_at IS NULL THEN $5 ELSE held_by_choice END,
            held_by_pause = CASE WHEN materialized_at IS NULL THEN $6 ELSE held_by_pause END
      WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.broadcastId, input.at, recipientCount, input.isSelfTest ? 0 : excluded.notChosen, input.isSelfTest ? 0 : excluded.paused]);

  await audit(tx, {
    tenantId: input.tenantId, action: 'broadcast.materialized', decision: 'accepted',
    actorType: 'system', broadcastId: input.broadcastId,
    detail: { audienceGroupId, recipientCount, newlyInserted: Number(inserted.rows[0]?.n ?? '0'), isSelfTest: input.isSelfTest, excluded },
  });

  return { recipientCount, excluded };
}

/**
 * How many recipients `materializeRecipients` WOULD insert for a real (non-self-test) broadcast
 * right now — the number the billing send gate reserves against the monthly quota
 * (`domain/billing/entitlements.ts`, §5.3). The WHERE clause is kept byte-identical to the one
 * above (and so to migration 0192's trigger copy): a count that disagreed with the set actually
 * materialized would reserve the wrong amount.
 */
export async function countSendable(tx: Tx, tenantId: string, at: Date, audienceGroupId: string | null = null): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n
       FROM subscribers s
      WHERE s.tenant_id = $1
        AND s.status = 'ACTIVE'
        AND s.is_test = false
        AND EXISTS (
              SELECT 1 FROM consent_records c
               WHERE c.tenant_id = s.tenant_id AND c.subscriber_id = s.id
                 AND c.state = 'confirmed' AND c.revoked_at IS NULL
                 AND c.trust_basis = 'dmarc_verified')
        AND NOT EXISTS (
              SELECT 1 FROM suppressions sup
               WHERE sup.tenant_id = s.tenant_id AND sup.email = s.email
                 AND (sup.permanent OR sup.expires_at > $2))
        AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM group_members gm
              WHERE gm.tenant_id = s.tenant_id AND gm.subscriber_id = s.id AND gm.group_id = $3))
        AND NOT (${pausedSql('$2')} OR ${notChosenSql('$3::uuid')})`,
    [tenantId, at, audienceGroupId]);
  return Number(r.rows[0]?.n ?? '0');
}

/**
 * Who is on the list and NOT being addressed, by reason. UX §2.4's modal says this out loud
 * ("6 ממתינים לאישור, 11 שהוסרו, 4 שלא ניתן להשיג") because a list that silently shrinks is the
 * fastest way to lose an owner's trust.
 */
export async function countExcluded(
  tx: Tx, tenantId: string, at: Date, audienceGroupId: string | null = null, broadcastId: string | null = null,
): Promise<MaterializeOutcome['excluded']> {
  // Only people who would otherwise receive it are counted as held by their own choice: whoever left is counted as left.
  const eligible = `s.status = 'ACTIVE' AND NOT s.is_test AND NOT EXISTS (
                 SELECT 1 FROM suppressions sup WHERE sup.tenant_id = s.tenant_id AND sup.email = s.email AND (sup.permanent OR sup.expires_at > $2))`;
  const approved = approvedOf('$4::uuid');
  const r = await tx.query<{
    pending: string; unsubscribed: string; bounced: string; suppressed: string; test: string; not_chosen: string; paused: string;
  }>(
    `SELECT
       count(*) FILTER (WHERE s.status = 'PENDING'      AND NOT s.is_test)::text AS pending,
       count(*) FILTER (WHERE s.status = 'UNSUBSCRIBED' AND NOT s.is_test)::text AS unsubscribed,
       count(*) FILTER (WHERE s.status = 'BOUNCED'      AND NOT s.is_test)::text AS bounced,
       count(*) FILTER (WHERE s.status = 'ACTIVE' AND NOT s.is_test AND EXISTS (
                 SELECT 1 FROM suppressions sup
                  WHERE sup.tenant_id = s.tenant_id AND sup.email = s.email
                    AND (sup.permanent OR sup.expires_at > $2)))::text            AS suppressed,
       count(*) FILTER (WHERE s.is_test)::text                                    AS test,
       count(*) FILTER (WHERE ${eligible} AND ${pausedSql('$2', approved)})::text AS paused,
       count(*) FILTER (WHERE ${eligible} AND NOT ${pausedSql('$2', approved)} AND ${notChosenSql('$3::uuid', approved)})::text AS not_chosen
     FROM subscribers s WHERE s.tenant_id = $1
        AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM group_members gm
              WHERE gm.tenant_id = s.tenant_id AND gm.subscriber_id = s.id AND gm.group_id = $3))`,
    [tenantId, at, audienceGroupId, broadcastId]);
  const row = r.rows[0];
  return {
    pending: Number(row?.pending ?? '0'),
    unsubscribed: Number(row?.unsubscribed ?? '0'),
    bounced: Number(row?.bounced ?? '0'),
    suppressed: Number(row?.suppressed ?? '0'),
    test: Number(row?.test ?? '0'),
    notChosen: Number(row?.not_chosen ?? '0'),
    paused: Number(row?.paused ?? '0'),
  };
}

/**
 * Asked again for the one person about to be written to (minutes, or a paced day, after the list was made). A mailing:
 * a break or a choice. An automation's message: a break, or the topic it starts from was left out. True = write to nobody.
 */
export async function heldAtClaim(tx: Tx, tenantId: string, recipientId: string, at: Date): Promise<boolean> {
  const paused = pausedSql('$3', 'b.approved_at');
  const r = await tx.query(
    `UPDATE broadcast_recipients r
        SET status = 'skipped', sending_at = NULL, skip_reason = CASE WHEN ${paused} THEN 'reader_pause' ELSE 'reader_choice' END
       FROM subscribers s, broadcasts b LEFT JOIN automations a ON a.tenant_id = b.tenant_id AND a.id = b.automation_id
      WHERE r.tenant_id = $1 AND r.id = $2 AND r.status = 'sending'
        AND s.tenant_id = r.tenant_id AND s.id = r.subscriber_id AND b.tenant_id = r.tenant_id AND b.id = r.broadcast_id
        AND NOT s.is_test AND NOT b.is_self_test
        AND (${paused} OR (b.automation_id IS NULL AND ${notChosenSql('b.audience_group_id', 'b.approved_at')})
             OR (a.trigger_group_id IS NOT NULL AND ${leftOutSql('a.trigger_group_id')}))`,
    [tenantId, recipientId, at]);
  return (r.rowCount ?? 0) > 0;
}

export type SendableRecipient = {
  id: string;
  subscriberId: string;
  email: string;
  unsubscribeToken: string;
  consentAt: Date | null;
  consentRecordId: string | null;
  sendAttempts: number;
  /** Untrusted: from the subscriber's own `From:` header or an import. Only ever read through `cleanName`. */
  displayName?: string | null;
  /** The owner's own fields for this person. Untrusted the same way: only ever read through `personalise`. */
  fields?: FieldLookup;
  /** For blocks shown to one group. */
  groupIds?: readonly string[] | null;
  subjectVariant?: 'a' | 'b' | null;
};

/**
 * Claim the next recipient to send to, atomically: `FOR UPDATE SKIP LOCKED` on the `queued` rows
 * so two workers never take the same person, then a status move to `sending` that the
 * `broadcast_recipients_guard_send` trigger will REFUSE if the subscriber stopped being ACTIVE
 * since materialisation. That refusal is AC-S4 at send time, and it is the database's, not ours.
 *
 * A row left in `sending` by a crashed process is reclaimed only after `staleAfter`, and its
 * `send_attempts` is what bounds the duplicate window (see 0010's comment).
 */
export async function claimNextRecipient(
  tx: Tx, tenantId: string, broadcastId: string, at: Date,
  opts: { staleAfter: Date; maxAttempts: number },
): Promise<SendableRecipient | null> {
  const claimed = await tx.query<{ id: string }>(
    `SELECT id FROM broadcast_recipients
      WHERE tenant_id = $1 AND broadcast_id = $2
        AND subscriber_is_active
        AND send_attempts < $4
        AND (status = 'queued' OR (status = 'sending' AND sending_at < $3))
        -- "Stop" stops: a pause in the middle of a batch is seen before the next person, not after the batch.
        AND EXISTS (SELECT 1 FROM broadcasts b WHERE b.tenant_id = $1 AND b.id = $2 AND b.status = 'sending')
      ORDER BY queued_at, id
      FOR UPDATE SKIP LOCKED
      LIMIT 1`,
    [tenantId, broadcastId, opts.staleAfter, opts.maxAttempts]);
  const id = claimed.rows[0]?.id;
  if (!id) return null;

  const r = await tx.query<{
    id: string; subscriber_id: string; email: string; unsubscribe_token: string;
    consent_at: Date | null; consent_id: string | null; send_attempts: number;
    display_name: string | null; group_ids: string[]; subject_variant: 'a' | 'b' | null;
  }>(
    `UPDATE broadcast_recipients r
        SET status = 'sending', sending_at = $3, send_attempts = r.send_attempts + 1
       FROM subscribers s
      WHERE r.tenant_id = $1 AND r.id = $2
        AND s.tenant_id = r.tenant_id AND s.id = r.subscriber_id
      RETURNING r.id, r.subscriber_id, r.email::text AS email, s.unsubscribe_token,
                r.send_attempts, s.display_name, r.subject_variant,
                ARRAY(SELECT gm.group_id::text FROM group_members gm
                       WHERE gm.tenant_id = r.tenant_id AND gm.subscriber_id = r.subscriber_id) AS group_ids,
                (SELECT c.confirmed_at FROM consent_records c
                  WHERE c.tenant_id = r.tenant_id AND c.subscriber_id = r.subscriber_id
                    AND c.state = 'confirmed' AND c.revoked_at IS NULL LIMIT 1) AS consent_at,
                (SELECT c.id FROM consent_records c
                  WHERE c.tenant_id = r.tenant_id AND c.subscriber_id = r.subscriber_id
                    AND c.state = 'confirmed' AND c.revoked_at IS NULL LIMIT 1) AS consent_id`,
    [tenantId, id, at]);
  const row = r.rows[0];
  if (!row) return null;
  const fields = await lookupForSubscriber(tx, tenantId, row.subscriber_id);

  return {
    ...(fields ? { fields } : {}),
    id: row.id, subscriberId: row.subscriber_id, email: row.email,
    unsubscribeToken: row.unsubscribe_token, consentAt: row.consent_at,
    consentRecordId: row.consent_id, sendAttempts: row.send_attempts,
    displayName: row.display_name, groupIds: row.group_ids, subjectVariant: row.subject_variant,
  };
}

/** Recipients still to be addressed. Drives the report's "sent X of Y" and the pacing loop. */
export async function countRemaining(tx: Tx, tenantId: string, broadcastId: string): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM broadcast_recipients
      WHERE tenant_id=$1 AND broadcast_id=$2 AND status IN ('queued','sending') AND subscriber_is_active`,
    [tenantId, broadcastId]);
  return Number(r.rows[0]?.n ?? '0');
}

/**
 * A recipient whose subscriber left ACTIVE between materialisation and their turn. The FK's
 * `ON UPDATE CASCADE` has already flipped `subscriber_is_active` to false; this records WHY they
 * were not sent to, so the report can say it in words instead of the row silently vanishing.
 */
export async function skipInactiveRecipients(
  tx: Tx, tenantId: string, broadcastId: string,
): Promise<number> {
  const r = await tx.query(
    `UPDATE broadcast_recipients
        SET status = 'skipped', skip_reason = 'no_longer_active'
      WHERE tenant_id = $1 AND broadcast_id = $2 AND status IN ('queued','sending')
        AND NOT subscriber_is_active`,
    [tenantId, broadcastId]);
  return r.rowCount ?? 0;
}

/**
 * A recipient that can never be sent to again: stuck in `sending` past the stale window with its
 * attempt budget spent. Without this the broadcast would never finish — `countRemaining` would
 * keep counting the row while `claimNextRecipient` refuses to claim it, and the send job would
 * loop or stall forever on a list of one dead address. The row is marked `failed` with the reason
 * on it, which is what UX §2.5's "מי לא קיבל" column reads.
 */
export async function failExhaustedRecipients(
  tx: Tx, tenantId: string, broadcastId: string, at: Date,
  opts: { staleAfter: Date; maxAttempts: number },
): Promise<number> {
  const r = await tx.query(
    `UPDATE broadcast_recipients
        SET status = 'failed', failed_at = $3, skip_reason = 'send_attempts_exhausted'
      WHERE tenant_id = $1 AND broadcast_id = $2
        AND send_attempts >= $5
        AND (status = 'queued' OR (status = 'sending' AND sending_at < $4))`,
    [tenantId, broadcastId, at, opts.staleAfter, opts.maxAttempts]);
  return r.rowCount ?? 0;
}

/** Likewise for an address a bounce or complaint suppressed after the list was materialised. */
export async function skipSuppressedRecipients(
  tx: Tx, tenantId: string, broadcastId: string, at: Date,
): Promise<number> {
  const r = await tx.query(
    `UPDATE broadcast_recipients r
        SET status = 'skipped', skip_reason = 'suppressed'
      WHERE r.tenant_id = $1 AND r.broadcast_id = $2 AND r.status IN ('queued','sending')
        AND EXISTS (SELECT 1 FROM suppressions sup
                     WHERE sup.tenant_id = r.tenant_id AND sup.email = r.email
                       AND (sup.permanent OR sup.expires_at > $3))`,
    [tenantId, broadcastId, at]);
  return r.rowCount ?? 0;
}
