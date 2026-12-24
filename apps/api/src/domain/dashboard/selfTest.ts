/**
 * apps/api/src/domain/dashboard/selfTest.ts — legibility mechanism **L2**, the highest-leverage
 * thing in the whole design document (UX §2.1A, §5.3, visual §4.13).
 *
 * The owner mails their own address and watches the pipeline narrate itself, second by second.
 * It converts "you have to take our word for it" into a five-second lived experience, and it is
 * a PERMANENT feature, not onboarding scaffolding — the quiet-state card re-opens it (§2.1F).
 *
 * THE ONE RULE THIS FILE MUST NOT BREAK, from visual §4.13:
 *
 *   > Lines appear when the backend actually reports them. **No typewriter effect, no staged
 *   > pacing.** Faking the rhythm of a pipeline the owner is being asked to trust is the one
 *   > thing this screen must not do.
 *
 * So every line below is derived from a row that exists: a timestamp from `inbound_messages`, a
 * verdict from its `dmarc` column, a decision from `audit_log`. There is no synthesised step, no
 * interpolated "processing…", and no line that appears before the thing it describes happened.
 * If the pipeline stalls, the narration stalls — which is the true and useful behaviour.
 *
 * Starting a test does NOT send anything. We cannot send mail *from* the owner's mailbox, and
 * the point is that they see their own message arrive: §2.1A step 2 is literally
 * "שלחו עכשיו מייל ריק מהטלפון שלכם לכתובת הזו". `startSelfTest` only records the instant the
 * owner said "watching now", so the narration can show this run rather than last week's.
 *
 * D12/B5: a subscriber created from the owner's own verified address carries `is_test`, is
 * excluded from every count and from the sendable list, so proving the automation works never
 * moves a number the owner reads as their real list.
 *
 * AMENDMENT (2026-09-08, Trust & Safety, RT-03 — MEDIUM, `docs/review/22-red-team.md`).
 * `inbound_messages.from_address` is the CLAIMED `From`, written at webhook time — before the
 * auth gate has run and regardless of its verdict. RT-03 spoofed the owner's own address 21
 * times (free: the rate gate sits BEHIND the auth gate at pipeline stage ③, so a DMARC-failing
 * message is never metered) and showed the OLD query — `ORDER BY received_at ASC LIMIT 20`,
 * narrated line-by-line, `blocked = ANY row failed the gate` — did two things an unauthenticated
 * row must never be allowed to do: paint the owner's trust-building screen as "we could not
 * verify you", and push their one GENUINE message out of the 20-row window entirely.
 *
 * The fix: the per-message narration is now driven ONLY by rows that PASSED the auth gate
 * (`dmarc = 'pass'`) — a claimed address that never authenticated is not evidence about what the
 * real owner did, so it is not read here at all, at any volume. A spoof flood is still made
 * visible (an owner who is being impersonated should know), but as a bounded COUNT alongside the
 * genuine narration, never as rows that can outnumber or displace it. And the query now takes
 * the NEWEST 20 real messages (`ORDER BY received_at DESC LIMIT 20`, reversed back to
 * chronological order for display) rather than the oldest — the run the owner is watching RIGHT
 * NOW is the one that must survive the limit.
 *
 * AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-04, `docs/review/23-red-team-pass2.md`). The
 * fix above closed the MESSAGE query; it did not close the DECISION query five lines below, which
 * still filters `audit_log` on `actor_email` ALONE. `pipeline.ts` stage ①.5 (the RT-04 pre-auth
 * meter) writes `inbound.rate_limited` with `actorEmail: message.fromAddress` — the CLAIMED
 * `From`, before any verification — so a spoofed flood of the owner's own address painted this
 * screen `blocked` again, through a different table, and (because the pre-auth meter shares a
 * domain-keyed budget) could ALSO drop the owner's own genuine self-test message at stage ①.5,
 * before this narration ever saw it. RT2-03's fix (`rateGate.ts`) closes the second half by
 * exempting a claimed `dmarc=pass` from that meter entirely; this file's own half is the query
 * below: an `inbound.rate_limited` row is read here ONLY when it did NOT come from the pre-auth
 * stage (`detail->>'stage' IS DISTINCT FROM 'pre_auth'`) — the post-auth rate gate (stage ③) only
 * ever runs on a message that already passed the auth gate, so ITS rate-limit rows remain
 * trustworthy evidence about the real owner exactly as before.
 */
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { unsentMail } from './feed.ts';

/** The closed set of narration steps. The client owns the Hebrew sentence for each. */
export type SelfTestStep =
  | 'received'          // we got a message from <address>
  | 'verified'          // sender identity verified (the entire user-facing surface of DMARC)
  | 'classified'        // we recognised the intent
  | 'confirmation_sent' // we mailed a confirmation request back
  | 'confirmed'         // they replied "כן" and joined
  | 'welcome_sent'
  | 'blocked'           // quarantined: identity could not be verified
  | 'rate_limited';

export type SelfTestLine = {
  at: string;
  step: SelfTestStep;
  address: string | null;
  /** L3: the `[הצגת המייל שנשלח]` disclosure, when this step sent something. */
  sentMessageAuditId: string | null;
  detail: Record<string, unknown>;
};

export type SelfTestState = {
  /** When the owner last said "I am watching now". Null means the card is in its idle state. */
  armedAt: string | null;
  /** The address they should mail. Printed, copyable — never a link. */
  subscribeAddress: string;
  /** The owner's own address, which is what makes an arriving message a self-test (B5). */
  ownerEmail: string;
  /** `waiting` until the message lands; then the narration. */
  status: 'idle' | 'waiting' | 'running' | 'complete' | 'blocked';
  lines: SelfTestLine[];
  /**
   * RT-03: a COUNT of messages claiming the owner's address that could NOT be verified in this
   * window — never the rows themselves, which is exactly the unauthenticated-row problem this
   * fix closes. Zero unless someone is actually spoofing the owner.
   */
  unverifiedAttempts: number;
};

const SETTINGS_KEY = 'selfTestArmedAt';

export async function readArmedAt(tx: Tx, tenantId: string): Promise<Date | null> {
  const r = await tx.query<{ v: string | null }>(
    `SELECT settings->>$2 AS v FROM tenants WHERE id = $1`, [tenantId, SETTINGS_KEY]);
  const v = r.rows[0]?.v;
  if (!v) return null;
  const at = new Date(v);
  return Number.isNaN(at.getTime()) ? null : at;
}

export async function startSelfTest(
  tx: Tx, input: { tenantId: string; actorUserId: string; actorEmail: string; at: Date },
): Promise<Date> {
  await tx.query(
    `UPDATE tenants SET settings = settings || jsonb_build_object($2::text, $3::text) WHERE id = $1`,
    [input.tenantId, SETTINGS_KEY, input.at.toISOString()]);
  await audit(tx, {
    tenantId: input.tenantId, action: 'dashboard.self_test_started', decision: 'accepted',
    actorType: 'user', actorUserId: input.actorUserId, actorEmail: input.actorEmail, detail: {},
  });
  return input.at;
}

/**
 * Build the narration for the run that started at `since`.
 *
 * `since` is the armed instant minus a small grace window: an owner who mails first and clicks
 * the button second is doing the natural thing, and losing their message because it beat the
 * click by four seconds would break the mechanism at exactly the moment it is meant to earn
 * trust. The grace is generous on purpose and the lines carry real timestamps, so nothing is
 * ambiguous even when an older message is picked up.
 */
export const ARM_GRACE_MS = 120_000;

export async function readSelfTest(
  tx: Tx,
  input: {
    tenantId: string; tenantSlug: string; ownerEmail: string; platformMailDomain: string;
    armedAt: Date | null; now: Date;
  },
): Promise<SelfTestState> {
  const subscribeAddress = `cust-${input.tenantSlug}+subscribe@${input.platformMailDomain}`;
  const base: Omit<SelfTestState, 'status' | 'lines' | 'unverifiedAttempts'> = {
    armedAt: input.armedAt?.toISOString() ?? null,
    subscribeAddress,
    ownerEmail: input.ownerEmail,
  };
  if (!input.armedAt) return { ...base, status: 'idle', lines: [], unverifiedAttempts: 0 };

  const since = new Date(input.armedAt.getTime() - ARM_GRACE_MS);

  // RT-03: `from_address` is the CLAIMED From, written before the auth gate runs and regardless
  // of its verdict — an unauthenticated row is not evidence about what the real owner did, at
  // any volume, so it is excluded from the query itself rather than filtered after the fact.
  // Newest-first + reversed (not oldest-first): the run the owner is watching NOW must survive
  // the 20-row limit even if their own address has a long, genuine history.
  const messages = await tx.query<{
    id: string; received_at: Date; from_address: string | null; dmarc: string;
    status: string; intent: string | null;
  }>(
    `SELECT id, received_at, from_address::text AS from_address, dmarc::text AS dmarc,
            status::text AS status, intent
       FROM inbound_messages
      WHERE from_address = $1::citext AND received_at >= $2 AND dmarc = 'pass'::auth_verdict
      ORDER BY received_at DESC LIMIT 20`,
    [input.ownerEmail, since]);
  messages.rows.reverse();

  // The count-only signal (RT-03 fix, second half): how many messages CLAIMED this address in
  // the window and could not be verified. Never narrated row-by-row, never able to displace or
  // outnumber the genuine narration above — but not hidden either, because an owner who is
  // actively being impersonated should know that too.
  const unverified = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM inbound_messages
      WHERE from_address = $1::citext AND received_at >= $2 AND dmarc IS DISTINCT FROM 'pass'::auth_verdict`,
    [input.ownerEmail, since]);
  const unverifiedAttempts = Number(unverified.rows[0]?.n ?? '0');

  if (messages.rows.length === 0) {
    return { ...base, status: 'waiting', lines: [], unverifiedAttempts };
  }

  const lines: SelfTestLine[] = [];
  let blocked = false;

  for (const m of messages.rows) {
    // Every row here already passed the auth gate (the query above enforces it) — there is no
    // "else quarantined" branch left to narrate from an unauthenticated row.
    lines.push({
      at: m.received_at.toISOString(), step: 'received', address: m.from_address,
      sentMessageAuditId: null, detail: {},
    });
    lines.push({
      at: m.received_at.toISOString(), step: 'verified', address: m.from_address,
      sentMessageAuditId: null, detail: { dmarc: m.dmarc },
    });
    if (m.intent) {
      lines.push({
        at: m.received_at.toISOString(), step: 'classified', address: m.from_address,
        sentMessageAuditId: null, detail: { intent: m.intent },
      });
    }
  }

  // Steps 3+ come from the audit trail, which is where every decision this pipeline takes is
  // already recorded — the narration reads the same evidence the auditor would.
  const decisions = await tx.query<{
    id: string; occurred_at: Date; action: string; actor_email: string | null;
    detail: Record<string, unknown>;
  }>(
    `SELECT id::text AS id, occurred_at, action, actor_email::text AS actor_email, detail
       FROM audit_log
      WHERE occurred_at >= $1
        AND actor_email = $2::citext
        AND action IN ('subscribe.confirmation_sent','subscribe.confirmed','subscribe.welcome_sent',
                       'inbound.rate_limited','mail.sent')
        -- RT2-04: an inbound.rate_limited row written at the PRE-AUTH stage (1.5) carries the
        -- CLAIMED From, not a verified one -- it must never decide this screen's verdict. A
        -- post-auth (stage 3) rate-limit row has no 'stage' key and always ran on an already-
        -- verified message, so it is unaffected and still narrated exactly as before.
        AND (action <> 'inbound.rate_limited' OR detail->>'stage' IS DISTINCT FROM 'pre_auth')
      -- audit_log.id is QUALIFIED: a bare "id" would bind to the id::text output column and
      -- sort the tie-breaker lexically. See the note in domain/dashboard/feed.ts.
      ORDER BY occurred_at ASC, audit_log.id ASC LIMIT 50`,
    [since, input.ownerEmail]);

  const STEP_FOR: Record<string, SelfTestStep> = {
    'subscribe.confirmation_sent': 'confirmation_sent',
    'subscribe.confirmed': 'confirmed',
    'subscribe.welcome_sent': 'welcome_sent',
    'inbound.rate_limited': 'rate_limited',
  };
  // `mail.sent` is not a step of its own — it is the EVIDENCE hung on the step that sent it (L3).
  const sends = decisions.rows.filter((d) => d.action === 'mail.sent');

  for (const d of decisions.rows) {
    const step = STEP_FOR[d.action];
    if (!step) continue;
    // The send that followed this decision, within a minute: the same bounded heuristic the feed
    // uses, and stated as one there too.
    const send = sends.find((s) =>
      s.occurred_at >= d.occurred_at
      && s.occurred_at.getTime() - d.occurred_at.getTime() < 60_000);
    lines.push({
      at: d.occurred_at.toISOString(), step, address: d.actor_email,
      sentMessageAuditId: send?.id ?? null, detail: d.detail ?? {},
    });
    if (step === 'rate_limited') blocked = true;
  }

  const unsent = await unsentMail(tx, [input.ownerEmail]);
  for (const l of lines) {
    const template = l.step === 'confirmation_sent' ? 'subscribe_confirmation' : l.step === 'welcome_sent' ? 'welcome' : null;
    const state = template && !l.sentMessageAuditId ? unsent.get(`${template} ${input.ownerEmail.toLowerCase()}`) : undefined;
    if (state) l.detail = { ...l.detail, mailState: state };
  }

  lines.sort((a, b) => a.at.localeCompare(b.at));

  const status: SelfTestState['status'] = blocked
    ? 'blocked'
    : lines.some((l) => l.step === 'confirmed' || l.step === 'welcome_sent')
      ? 'complete'
      : 'running';

  return { ...base, status, lines, unverifiedAttempts };
}
