/**
 * apps/api/src/domain/subscribe/unsubscribe.ts — the INBOUND half of AC-B3, and decision D5.
 *
 * SCOPE, stated plainly: this is not AC-B3. AC-B3 also requires the footer, the per-recipient
 * `+unsub-<token>@` address and the RFC 8058 `List-Unsubscribe` header, all of which belong to
 * the broadcast phase. What is built here is the half the inbound pipeline owns, because D5
 * requires unsubscribe intent to be honoured on EVERY tenant address — including the confirm and
 * file addresses — and leaving a classified "הסר" with no handler would mean silently dropping
 * the one request this product must never drop.
 *
 * Two deliberate choices:
 *
 *  1. **The suppression written here is NOT permanent.** `suppressions.permanent` is what the
 *     `subscribers_guard_status` trigger uses to refuse a later activation (A7, for complaints).
 *     An unsubscribe must stay reversible, because UX §4.3 tells the recipient in so many words
 *     that replying "הצטרפות" brings them back. A permanent row here would make that copy a lie
 *     and the schema would enforce the lie.
 *  2. **The acknowledgement is sent once and nothing follows it** (UX §4.3). A second
 *     "are you sure?" would itself be an unlawful send.
 *
 * AMENDMENT (2026-09-08, Trust & Safety, RT-07 — LOW-MEDIUM, `docs/review/22-red-team.md`). Two
 * sibling controls are explicit that a token is not an identity: decision B2 ("a token can be
 * forwarded or leaked", so a subscriber confirmation must come from the subscriber's own
 * address) and AC-F3 (a file goes to the verified `From`, never to the token holder). This path
 * did not apply it: given `+unsub-<token>@`, it acted on whoever the token NAMED, never
 * comparing `input.fromAddress` — and F1 puts that token in a `mailto:` button in every
 * broadcast footer, so it sits in the recipient's own mailbox and travels with any forward. A
 * DMARC-verified stranger who found or was forwarded that token could unsubscribe someone else
 * and have the platform mail THEM an acknowledgement they never asked for.
 *
 * The fix: whenever a token names a row (`input.token !== null`), the row only acts when the
 * DMARC-verified `From` is the address the token belongs to; a mismatch is audited and IGNORED —
 * no state change, no reply to the stranger, no mail to the victim. The single exception is the
 * `one_click` source (RFC 8058, `unsubscribe.oneclick.ts`): that is an unauthenticated HTTP POST
 * with no `From` to check at all, a DIFFERENT, already-reasoned risk acceptance (decision E3,
 * blast radius "one person stops receiving mail"). D5 — unsubscribe intent honoured on every
 * tenant address — is unchanged for the subscriber's OWN verified address, token or no token.
 *
 * AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-08, `docs/review/23-red-team-pass2.md`). E3's
 * accepted blast radius — "one person stops receiving mail" — did not name the half RT-07 itself
 * warned about: the SAME leaked/forwarded token, typed into `POST /u/:slug/:token` instead of a
 * `+unsub-<token>@` reply, produces the SAME outcome the mail path refuses to amplify — except the
 * one-click route has no sender to check at all, so E3 lets it through by design, and the
 * `unsubscribe_ack` mail below then went to the TOKEN'S OWNER regardless of who presented it. That
 * is the platform sending a third party a message an unauthenticated stranger caused — the exact
 * amplification the auth gate and the rate gate both refuse to perform, reached through a route
 * neither of them guards.
 *
 * DECISION: the state change stays accepted under E3 (RFC 8058 needs the token to still act, and
 * the failure direction is "less mail" — fail-safe); making the token single-use was considered
 * and rejected as NOT cheap here — F1 mints one long-lived unsubscribe token per subscriber and
 * reuses it in every broadcast footer for the life of the subscription (a design choice several
 * other paths depend on), so making it single-use is a token-lifecycle change, not a local fix.
 * The MAIL is not accepted, and IS cheap to close: the one-click path (`source === 'one_click'`)
 * never enqueues `unsubscribe_ack`. The recipient's own mail provider already told them the
 * unsubscribe succeeded (that is what RFC 8058 is for); the ack's only OTHER content — the
 * "הצטרפות" re-join instruction — belongs to the reply path a human actually used.
 */
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { revokeConsent } from '../consent/records.ts';
import { enqueueMail } from '../mail/send.ts';
import { findSubscriberByEmail, findSubscriberByUnsubToken } from './subscribe.ts';
import { TEST_UNSUBSCRIBE_TOKEN } from '../testsend/testsendPure.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import type { Verdict } from '../../ports/types.ts';

export type UnsubscribeInput = {
  tenant: TenantRow;
  /** From `+unsub-<token>@`, when that is how the request arrived. */
  token: string | null;
  fromAddress: string;
  dmarc: Verdict;
  inboundMessageId: string | null;
  at: Date;
  /**
   * How the request reached us. `one_click` is Phase 4's RFC 8058 `List-Unsubscribe-Post`
   * path (F1): the recipient's mail provider POSTed on their behalf, carrying the same
   * single-purpose token the `+unsub-<token>@` address carries.
   */
  source: 'address' | 'keyword' | 'one_click';
  /** S-3, item 2: see `subscribe.ts`'s `SubscribeInput.operatorRelease`. An unsubscribe only
   *  REVOKES, so there is no consent row to mark — this reaches the `unsubscribe.applied` audit
   *  row alone. */
  operatorRelease?: { actorUserId: string } | null;
};

export type UnsubscribeOutcome =
  | { kind: 'unsubscribed'; subscriberId: string }
  | { kind: 'already_unsubscribed'; subscriberId: string }
  | { kind: 'unknown' }
  | { kind: 'token_sender_mismatch'; subscriberId: string };

export async function handleUnsubscribe(
  tx: Tx, queue: Queue, input: UnsubscribeInput,
): Promise<UnsubscribeOutcome> {
  const { tenant, at } = input;

  // The token identifies the recipient exactly and needs no matching (UX §4.8 note 1); the
  // keyword path has only the verified From to go on, which is why the auth gate upstream is
  // load-bearing for this path too.
  // m-5: the placeholder address printed in a TEST mail's footer. It names nobody, by construction, so it is answered
  // before any lookup (a real subscriber's token can never equal it: tokens are random), audited as a no-op.
  if (input.token === TEST_UNSUBSCRIBE_TOKEN) {
    await audit(tx, {
      tenantId: tenant.id, action: 'unsubscribe.test_link', decision: 'noop', actorType: 'inbound',
      inboundMessageId: input.inboundMessageId, detail: { source: input.source },
    });
    return { kind: 'unknown' };
  }
  const subscriber = input.token
    ? await findSubscriberByUnsubToken(tx, tenant.id, input.token)
    : await findSubscriberByEmail(tx, tenant.id, input.fromAddress);

  if (!subscriber) {
    await audit(tx, {
      tenantId: tenant.id, action: 'unsubscribe.unknown', decision: 'dropped', actorType: 'inbound',
      actorEmail: input.fromAddress, dmarcResult: input.dmarc, inboundMessageId: input.inboundMessageId,
      detail: { source: input.source, hadToken: input.token !== null },
    });
    return { kind: 'unknown' };
  }

  // RT-07: a token identifies a ROW, never a person. `one_click` (RFC 8058) is the one path with
  // no `From` to check at all — a separate, already-accepted risk (E3) — everything else that
  // arrived with a token must be acted on ONLY by the address it belongs to.
  if (input.token && input.source !== 'one_click'
      && subscriber.email.toLowerCase() !== input.fromAddress.trim().toLowerCase()) {
    await audit(tx, {
      tenantId: tenant.id, action: 'unsubscribe.token_sender_mismatch', decision: 'denied',
      actorType: 'inbound', actorEmail: input.fromAddress, dmarcResult: input.dmarc,
      subscriberId: subscriber.id, inboundMessageId: input.inboundMessageId,
      detail: { source: input.source, reason: 'a token names a row, not the person acting on it' },
    });
    // NO state change, NO reply to the stranger, NO mail to the victim — the token's owner asked
    // for nothing here; the stranger holding it is not entitled to an answer either way.
    return { kind: 'token_sender_mismatch', subscriberId: subscriber.id };
  }

  if (subscriber.status === 'UNSUBSCRIBED') {
    await audit(tx, {
      tenantId: tenant.id, action: 'unsubscribe.applied', decision: 'noop', actorType: 'inbound',
      actorEmail: subscriber.email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId, detail: { reason: 'already_unsubscribed' },
    });
    return { kind: 'already_unsubscribed', subscriberId: subscriber.id };
  }

  // Code review M3 (same class, applied here): the WHERE-guard is what actually decides a race
  // between two concurrent unsubscribe triggers (e.g. a `+unsub-<token>@` reply landing at the
  // same instant as an RFC 8058 one-click POST) — the plain status check above can pass for both
  // before either commits. The rowcount tells the loser it lost, so it takes the SAME path as
  // "already unsubscribed" instead of re-running the suppression insert, the revoke, and — the
  // part that actually mattered — a second acknowledgement enqueue past the day-scoped key.
  const applied = await tx.query(
    `UPDATE subscribers SET status='UNSUBSCRIBED', unsubscribed_at=$3 WHERE tenant_id=$1 AND id=$2 AND status <> 'UNSUBSCRIBED'`,
    [tenant.id, subscriber.id, tx.now?.() ?? null]);
  if ((applied.rowCount ?? 0) === 0) {
    await audit(tx, {
      tenantId: tenant.id, action: 'unsubscribe.applied', decision: 'noop', actorType: 'inbound',
      actorEmail: subscriber.email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId, detail: { reason: 'lost_unsubscribe_race' },
    });
    return { kind: 'already_unsubscribed', subscriberId: subscriber.id };
  }

  // Reversible by construction: `permanent = false`, so the A7 activation guard does not fire on
  // a later genuine re-opt-in, and `confirm.ts` deletes this row when they come back.
  await tx.query(
    `INSERT INTO suppressions (tenant_id, email, reason, permanent, source, detail)
     VALUES ($1,$2::citext,'unsubscribe',false,$3,$4::jsonb)
     ON CONFLICT (tenant_id, email) DO UPDATE
       SET reason = CASE WHEN suppressions.permanent THEN suppressions.reason ELSE 'unsubscribe'::suppression_reason END`,
    [tenant.id, subscriber.email, `inbound:${input.source}`,
     JSON.stringify({ inboundMessageId: input.inboundMessageId })]);

  await revokeConsent(tx, tenant.id, subscriber.id, at, 'unsubscribe');

  await audit(tx, {
    tenantId: tenant.id, action: 'unsubscribe.applied', decision: 'granted', actorType: 'inbound',
    actorEmail: subscriber.email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
    inboundMessageId: input.inboundMessageId,
    ...(input.operatorRelease
      ? { trustBasis: 'operator_release', actorUserId: input.operatorRelease.actorUserId } : {}),
    detail: { source: input.source },
  });

  // RT2-08: a one-click POST has no sender to verify at all — the SAME leaked/forwarded token an
  // unauthenticated stranger could type here would otherwise cause an ack mail to a third party,
  // which is the amplification E3 did not accept (see the file amendment above). Every other
  // source (`address`, `keyword`) already required a DMARC-verified match to reach this point.
  if (input.source !== 'one_click') {
    // Reply-To is the BARE tenant address, not the owner's mailbox: the ack's own copy invites
    // the command "הצטרפות", and a command must reach a machine that can act on it (UX §4.0 rule
    // 9). §4.3's header line says "Reply-To: owner's email"; rule 9 is the more specific
    // instruction and it is the one that makes the copy true. Flagged in the handoff note.
    await enqueueMail(tx, queue, {
      templateId: 'unsubscribe_ack', to: subscriber.email, tenantId: tenant.id,
      replyTo: { kind: 'bare' }, at: at.toISOString(), params: {},
    }, { idempotencyKey: `unsub-ack:${subscriber.id}:${at.toISOString().slice(0, 10)}` });
  }

  return { kind: 'unsubscribed', subscriberId: subscriber.id };
}
