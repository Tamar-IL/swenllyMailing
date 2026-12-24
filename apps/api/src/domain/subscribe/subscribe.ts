/**
 * apps/api/src/domain/subscribe/subscribe.ts — AC-S1, AC-S3, AC-S6 (PRD Flow A steps 3-4).
 *
 * The order is fixed by the schema and stated in the data model's handoff notes: PENDING
 * subscriber → consent record (`pending`) → confirmation → consent record `confirmed` →
 * `UPDATE subscribers SET status='ACTIVE'`. Activating first raises `23514`. This module never
 * activates anyone under double opt-in; that is `confirm.ts`.
 *
 * RT4-01 rule 1 (AI red team, pass 4, CRITICAL; Round 12, binding,
 * `docs/design/13-orchestrator-decisions.md`): nor does it activate anyone whose request was an
 * OPERATOR RELEASE, even under single opt-in — see `handleSubscribe`'s own amendment below. An
 * operator override may unblock a message; it may never manufacture consent.
 *
 * Everything here runs inside ONE `withTenant` transaction supplied by the pipeline, so the row,
 * its consent record, the audit entry and the confirmation job all commit together or not at all.
 */
import type { Tx } from '../../db/pool.ts';
import { mintToken } from '../../lib/ids.ts';
import { audit, countAudit } from '../audit/log.ts';
import { recordRequest, findLiveConsent, confirmSingleOptIn } from '../consent/records.ts';
import { enqueueMail } from '../mail/send.ts';
import { noticeNewSubscriber } from '../mail/ownerNotices.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import type { Verdict } from '../../ports/types.ts';

export type SubscriberRow = {
  id: string;
  email: string;
  status: 'PENDING' | 'ACTIVE' | 'UNSUBSCRIBED' | 'BOUNCED';
  confirmToken: string | null;
  unsubscribeToken: string;
  isTest: boolean;
};

const SUBSCRIBER_COLUMNS = `id, email::text AS email, status::text AS status,
  confirm_token, unsubscribe_token, is_test`;

type RawSubscriber = {
  id: string; email: string; status: SubscriberRow['status'];
  confirm_token: string | null; unsubscribe_token: string; is_test: boolean;
};

const toSubscriber = (r: RawSubscriber): SubscriberRow => ({
  id: r.id, email: r.email, status: r.status,
  confirmToken: r.confirm_token, unsubscribeToken: r.unsubscribe_token, isTest: r.is_test,
});

export async function findSubscriberByEmail(tx: Tx, tenantId: string, email: string): Promise<SubscriberRow | null> {
  const r = await tx.query<RawSubscriber>(
    `SELECT ${SUBSCRIBER_COLUMNS} FROM subscribers WHERE tenant_id=$1 AND email=$2::citext`, [tenantId, email]);
  const row = r.rows[0];
  return row ? toSubscriber(row) : null;
}

export async function findSubscriberByConfirmToken(tx: Tx, tenantId: string, token: string): Promise<SubscriberRow | null> {
  const r = await tx.query<RawSubscriber>(
    `SELECT ${SUBSCRIBER_COLUMNS} FROM subscribers WHERE tenant_id=$1 AND confirm_token=$2`, [tenantId, token]);
  const row = r.rows[0];
  return row ? toSubscriber(row) : null;
}

export async function findSubscriberByUnsubToken(tx: Tx, tenantId: string, token: string): Promise<SubscriberRow | null> {
  const r = await tx.query<RawSubscriber>(
    `SELECT ${SUBSCRIBER_COLUMNS} FROM subscribers WHERE tenant_id=$1 AND unsubscribe_token=$2`, [tenantId, token]);
  const row = r.rows[0];
  return row ? toSubscriber(row) : null;
}

/** A7: a permanent suppression (a complaint) can never be walked back by re-subscribing. */
export async function hasPermanentSuppression(tx: Tx, tenantId: string, email: string): Promise<boolean> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM suppressions WHERE tenant_id=$1 AND email=$2::citext AND permanent`,
    [tenantId, email]);
  return Number(r.rows[0]?.n ?? '0') > 0;
}

export type SubscribeInput = {
  tenant: TenantRow;
  email: string;
  rawText: string;
  dmarc: Verdict;
  inboundMessageId: string | null;
  at: Date;
  pendingTtlDays: number;
  consentRetentionYears: number;
  /** 'address' means `+subscribe@`; 'keyword' means the bare catch-all read a keyword. */
  source: 'address' | 'keyword';
  /**
   * S-3, item 2 (`domain/inbound/release.ts`): set only when this call is an operator's
   * quarantine release, never by the ordinary pipeline. Recorded on the consent/audit rows this
   * call produces (`trustBasis: 'operator_release'`, `actorUserId`) so a released subscribe is
   * distinguishable from a genuine DMARC-verified one forever — never on the ones that merely
   * observe an already-decided state (`already_active`, `suppressed`), which create nothing new.
   */
  operatorRelease?: { actorUserId: string } | null;
  /** `PLATFORM_MAIL_DOMAIN`: an address on it is refused as a subscriber (R21-1). */
  platformMailDomain: string;
};

export type SubscribeOutcome =
  | { kind: 'confirmation_queued'; subscriberId: string }
  | { kind: 'activated_single_opt_in'; subscriberId: string }
  | { kind: 'already_active'; subscriberId: string }
  | { kind: 'suppressed' }
  /** R21-1 (AS-01): the address is on the platform mail domain, so it can only be ours. */
  | { kind: 'refused_platform_domain' };

/**
 * An address on the platform mail domain (or a subdomain of it) can only be one of OUR sender
 * identities: no reader has a mailbox there. Such an address is never a subscriber, because SES
 * names recipients and our own identities in the same error text (R21-1 / AS-01). Whole-domain
 * comparison on the part after the LAST `@`; `mg.swenlly.com@example.org` is NOT on the domain.
 */
export function isPlatformDomainAddress(email: string, platformMailDomain: string): boolean {
  const domain = email.slice(email.lastIndexOf('@') + 1).trim().toLowerCase().replace(/\.$/, '');
  const platform = platformMailDomain.trim().toLowerCase();
  return email.includes('@') && platform !== '' && (domain === platform || domain.endsWith(`.${platform}`));
}

export async function handleSubscribe(
  tx: Tx, queue: Queue, input: SubscribeInput,
): Promise<SubscribeOutcome> {
  const { tenant, email, at } = input;

  // R21-1 (AS-01): refuse our own domain before anything is written for the address — no
  // subscriber, no consent record, no mail. Audited so the refusal is visible, not silent.
  if (isPlatformDomainAddress(email, input.platformMailDomain)) {
    await audit(tx, {
      tenantId: tenant.id, action: 'subscribe.refused_platform_domain', decision: 'denied',
      actorType: 'inbound', actorEmail: email, dmarcResult: input.dmarc,
      inboundMessageId: input.inboundMessageId,
      detail: { reason: 'platform_mail_domain', source: input.source },
    });
    return { kind: 'refused_platform_domain' };
  }

  // A7 first. Never start a consent flow with an address a complaint has permanently suppressed,
  // and above all never mail it — that is the address most likely to complain again.
  if (await hasPermanentSuppression(tx, tenant.id, email)) {
    await audit(tx, {
      tenantId: tenant.id, action: 'subscribe.suppressed', decision: 'denied', actorType: 'inbound',
      actorEmail: email, dmarcResult: input.dmarc, inboundMessageId: input.inboundMessageId,
      detail: { reason: 'permanent_suppression' },
    });
    return { kind: 'suppressed' };
  }

  const pendingExpiresAt = new Date(at.getTime() + input.pendingTtlDays * 86_400_000);
  // D12: the owner subscribing their own address is the self-test. `is_test` keeps it out of
  // consent counts, legal reporting and broadcast segmentation. Interpretation, flagged in the
  // handoff: the decision record names the flag but not how a row acquires it on this path.
  const isTest = email.toLowerCase() === tenant.ownerEmail.toLowerCase();

  let subscriber = await findSubscriberByEmail(tx, tenant.id, email);

  if (subscriber?.status === 'ACTIVE') {
    // Idempotent, but NOT silent (decision B4). This is a direct reply to a DMARC-verified
    // inbound request from the subscriber's OWN address — the same class as the confirmation
    // mail, not a marketing send — so it carries no new consent event and alters no consent
    // record; it only tells a real person that their email was read. Rate-gate-bounded like
    // every other reply because `handleSubscribe` only ever runs downstream of the inbound
    // pipeline's rate gate (`domain/inbound/rateGate.ts`), which every message here has already
    // passed before classification even happens.
    await audit(tx, {
      tenantId: tenant.id, action: 'subscribe.already_active', decision: 'noop', actorType: 'inbound',
      actorEmail: email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId,
    });

    // SENT ONCE, not once-per-day: the same "count the append-only audit log" rule D6's
    // `sendClarificationOnce` uses (`domain/subscribe/confirm.ts`), and for the identical reason
    // — the queue's own idempotency key only dedupes a QUEUED/RUNNING job (`jobs.ts`'s own
    // comment: "unique among queued/running jobs of this kind"), so it cannot stop a SECOND,
    // separately-processed request from re-sending once the first job is `done`. The audit log
    // can, because it never expires the fact that this address already got its one reply.
    const alreadyAcked = await countAudit(tx, {
      tenantId: tenant.id, action: 'subscribe.already_active_ack_sent', subscriberId: subscriber.id,
    });
    if (alreadyAcked > 0) {
      // The `subscribe.already_active` row just above already records this event; a second ack
      // would be the exact silence-replacing-with-nagging failure D6 exists to avoid.
      return { kind: 'already_active', subscriberId: subscriber.id };
    }

    await enqueueMail(tx, queue, {
      templateId: 'subscribe_already_active', to: email, tenantId: tenant.id,
      // Bare tenant address, same reasoning as B3's unsubscribe ack: this is a service reply, not
      // marketing, so it does not owe the owner's mailbox a reply and it stays out of it.
      replyTo: { kind: 'bare' }, at: at.toISOString(), params: {},
    }, { idempotencyKey: `already-active-ack:${subscriber.id}` });
    await audit(tx, {
      tenantId: tenant.id, action: 'subscribe.already_active_ack_sent', decision: 'accepted',
      actorType: 'system', actorEmail: email, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId,
    });
    return { kind: 'already_active', subscriberId: subscriber.id };
  }

  const confirmToken = mintToken();

  if (!subscriber) {
    const r = await tx.query<RawSubscriber>(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, source, is_test,
          confirm_token, unsubscribe_token, pending_expires_at)
       VALUES ($1,$2::citext,$3::consent_mode,$4::subscriber_source,$5,$6,$7,$8)
       RETURNING ${SUBSCRIBER_COLUMNS}`,
      [tenant.id, email, tenant.consentMode, isTest ? 'self_test' : 'inbound_email', isTest,
       confirmToken, mintToken(), pendingExpiresAt]);
    subscriber = toSubscriber(r.rows[0]!);
  } else {
    // PENDING (a repeat request) or UNSUBSCRIBED / BOUNCED (a genuine re-opt-in). The schema
    // permits UNSUBSCRIBED -> PENDING and BOUNCED -> PENDING; re-opt-in restarts at PENDING,
    // never at ACTIVE, so a returning person confirms again.
    const r = await tx.query<RawSubscriber>(
      `UPDATE subscribers
          SET status = 'PENDING',
              confirm_token = COALESCE(confirm_token, $3),
              pending_expires_at = $4,
              consent_mode = $5::consent_mode
        WHERE tenant_id = $1 AND id = $2
      RETURNING ${SUBSCRIBER_COLUMNS}`,
      [tenant.id, subscriber.id, confirmToken, pendingExpiresAt, tenant.consentMode]);
    subscriber = toSubscriber(r.rows[0]!);
  }

  // Reuse the live pending consent record if there is one: a person who emails three times has
  // made one request, and three near-identical proof records would make the dashboard's consent
  // proof screen a guessing game.
  const live = await findLiveConsent(tx, tenant.id, subscriber.id);
  const consentId = live && live.state === 'pending'
    ? live.id
    : await recordRequest(tx, {
        tenantId: tenant.id, subscriberId: subscriber.id, email, mode: tenant.consentMode,
        requestedAt: at, fromAddress: email, dmarc: input.dmarc, rawText: input.rawText,
        inboundMessageId: input.inboundMessageId, retentionYears: input.consentRetentionYears,
        operatorRelease: input.operatorRelease ?? null,
      });

  await audit(tx, {
    tenantId: tenant.id, action: 'subscribe.requested', decision: 'accepted', actorType: 'inbound',
    actorEmail: email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
    inboundMessageId: input.inboundMessageId,
    ...(input.operatorRelease
      ? { trustBasis: 'operator_release', actorUserId: input.operatorRelease.actorUserId } : {}),
    detail: { source: input.source, consentMode: tenant.consentMode, isTest },
  });

  // RT4-01 rule 1 (AI red team, pass 4, CRITICAL; Round 12, binding): an operator release NEVER
  // takes the immediate-activation branch, regardless of the tenant's consent mode. AC-S6's
  // "the request IS the consent" is a property of a genuine, DMARC-verified request — an
  // operator's override unblocks the MESSAGE, never manufactures the evidence a single-opt-in
  // activation is supposed to rest on. A released subscribe always falls through to the
  // confirmation-required path below: the "כן" reply, DMARC-verified from the subscriber's own
  // address, IS the consent (see `domain/subscribe/confirm.ts`'s own RT4-01 amendment).
  if (tenant.consentMode === 'single_opt_in' && !input.operatorRelease) {
    // AC-S6. The request IS the consent; the schema's evidence CHECK permits a confirmed record
    // with no confirmation text only in this mode. D8 keeps the mode itself support-assisted.
    await confirmSingleOptIn(tx, tenant.id, consentId, at);
    // One clock, and THIS joining: the trigger's own default would keep the date of an earlier one.
    await tx.query(`UPDATE subscribers SET status='ACTIVE', activated_at=$3 WHERE tenant_id=$1 AND id=$2`, [tenant.id, subscriber.id, tx.now?.() ?? null]);
    // RT4-01 rule 1: this branch is unreachable for a release (guarded above), so it can no
    // longer produce a `trustBasis: 'operator_release'` audit row — that annotation moved to the
    // confirmation-required path below, where a release actually lands now.
    await audit(tx, {
      tenantId: tenant.id, action: 'subscribe.confirmed', decision: 'granted', actorType: 'inbound',
      actorEmail: email, dmarcResult: input.dmarc, subscriberId: subscriber.id,
      inboundMessageId: input.inboundMessageId, detail: { mode: 'single_opt_in' },
    });
    await enqueueMail(tx, queue, {
      templateId: 'welcome', to: email, tenantId: tenant.id, replyTo: { kind: 'owner' },
      at: at.toISOString(), params: { ownerWelcomeText: ownerWelcomeText(tenant) },
    }, { idempotencyKey: `welcome:${subscriber.id}` });
    await audit(tx, {
      tenantId: tenant.id, action: 'subscribe.welcome_sent', decision: 'accepted', actorType: 'system',
      actorEmail: email, subscriberId: subscriber.id,
    });
    if (!isTest) await noticeNewSubscriber(tx, queue, tenant, tx.now?.() ?? at);
    return { kind: 'activated_single_opt_in', subscriberId: subscriber.id };
  }

  await enqueueMail(tx, queue, {
    templateId: 'subscribe_confirmation', to: email, tenantId: tenant.id,
    replyTo: { kind: 'confirm', token: subscriber.confirmToken! },
    at: at.toISOString(),
    params: { pendingTtlDays: input.pendingTtlDays },
  }, { idempotencyKey: `confirm:${subscriber.id}:${subscriber.confirmToken}` });

  await audit(tx, {
    tenantId: tenant.id, action: 'subscribe.confirmation_sent', decision: 'accepted', actorType: 'system',
    actorEmail: email, subscriberId: subscriber.id, inboundMessageId: input.inboundMessageId,
  });

  return { kind: 'confirmation_queued', subscriberId: subscriber.id };
}

/** The owner-editable welcome paragraph (UX §4.2), capped at ~400 chars by the settings screen. */
export function ownerWelcomeText(tenant: TenantRow): string | null {
  const v = tenant.settings['welcome_text'];
  return typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 400) : null;
}
