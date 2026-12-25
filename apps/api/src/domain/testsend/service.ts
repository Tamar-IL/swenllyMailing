/**
 * apps/api/src/domain/testsend/service.ts — "send me a test" (FT-2 Phase 2, doc 20 section 4).
 *
 * THE INVARIANT: a test send reaches exactly one mailbox, the owner's own, and no caller can name
 * it. The request carries a source (a draft or a template, or nothing for the neutral text) and
 * optionally the id of one of the owner's VERIFIED addresses: never an address string. The job
 * payload carries no address either; the handler resolves the single recipient again at send time
 * (`resolveTestRecipient`), so an address that stopped being verified between the click and the
 * send is not mailed. Recipient lists, subscribers and consent records are not touched anywhere in
 * this module, and nothing here is metered or pushes into the broadcast pacing counters.
 *
 * RATE LIMIT (R3): 5 per hour and 10 per day per tenant, counted from `test_sends.requested_at`
 * against the injected clock, under a per-tenant advisory lock so two simultaneous clicks cannot
 * both read "4 of 5".
 *
 * A refusal is a RETURN VALUE (the caller turns it into an HTTP error after commit), so the
 * `testsend.refused` audit row survives, as `compose.ts`'s send gate does.
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { audit, auditRefusalThrottled } from '../audit/log.ts';
import { writesMessageSql } from '../team/roles.ts';
import { dayStart, evaluateLimit, hourStart, type TestSendLimit } from './testsendPure.ts';

export type TestSourceKind = 'draft' | 'template' | 'neutral';

export type TestSendView = {
  id: string;
  sourceKind: TestSourceKind;
  status: 'queued' | 'sent' | 'failed';
  requestedAt: string;
  sentAt: string | null;
  failedAt: string | null;
  failureCode: string | null;
  confirmedAt: string | null;
  /** The address the mail was actually sent to (the owner's own); null until it is sent. */
  sentTo: string | null;
};

type Raw = {
  id: string; source_kind: string; requested_at: Date; sent_at: Date | null; failed_at: Date | null;
  failure_code: string | null; confirmed_at: Date | null; sent_to: string | null;
};

const toView = (r: Raw): TestSendView => ({
  id: r.id, sourceKind: r.source_kind as TestSourceKind,
  status: r.sent_at ? 'sent' : r.failed_at ? 'failed' : 'queued',
  requestedAt: r.requested_at.toISOString(), sentAt: r.sent_at?.toISOString() ?? null,
  failedAt: r.failed_at?.toISOString() ?? null, failureCode: r.failure_code, confirmedAt: r.confirmed_at?.toISOString() ?? null, sentTo: r.sent_to,
});

const COLUMNS = `id, source_kind::text AS source_kind, requested_at, sent_at, failed_at, failure_code, confirmed_at, sent_to::text AS sent_to`;

export async function getTestSend(tx: Tx, tenantId: string, id: string, at: Date, askedBy: string | null = null): Promise<TestSendView | null> {
  const r = await tx.query<Raw>(`SELECT ${COLUMNS} FROM test_sends WHERE tenant_id = $1 AND id = $2 AND ($3::uuid IS NULL OR requested_by_user_id = $3)`, [tenantId, id, askedBy]);
  const row = r.rows[0];
  if (!row) return null;
  // P2-4c: a job the lease reaper retired to `dead` never ran its last attempt, so nothing settled the row.
  // Settle it here, on the caller's clock, so an unsent test never reads `queued` for ever.
  if (row.sent_at === null && row.failed_at === null) {
    const dead = await tx.query(
      `SELECT 1 FROM jobs WHERE tenant_id = $1 AND idempotency_key = $2 AND state = 'dead'`, [tenantId, `send_owner_test:${id}`]);
    if ((dead.rowCount ?? 0) > 0) {
      await settleTestSendFailed(tx, tenantId, id, 'retries_exhausted', at);
      const again = await tx.query<Raw>(`SELECT ${COLUMNS} FROM test_sends WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
      return toView(again.rows[0]!);
    }
  }
  return toView(row);
}

/** End an unsent test as `failed` with a fixed code (never provider text). A no-op once settled. */
export async function settleTestSendFailed(tx: Tx, tenantId: string, id: string, code: string, at: Date): Promise<void> {
  const r = await tx.query(
    `UPDATE test_sends SET failed_at = $3, failure_code = $4 WHERE tenant_id = $1 AND id = $2 AND sent_at IS NULL AND failed_at IS NULL`,
    [tenantId, id, at, code]);
  if ((r.rowCount ?? 0) === 0) return;
  await audit(tx, { tenantId, action: 'testsend.failed', decision: 'denied', actorType: 'system',
    subjectType: 'test_send', subjectId: id, at, detail: { code } });
}

/**
 * The ONE place a test send's recipient is decided, used both when the owner asks and again by the
 * job at send time. `verifiedAddressId = null` is the owner's login address; otherwise the id must
 * name a reply-to verification of THIS tenant that was proven (`used_at`) and is still the tenant's
 * current verified address. Anything else is `null`: no mail. `draftId`: the message tested, for an
 * editor who works only on mailings, or only on automations.
 */
export async function resolveTestRecipient(
  tx: Tx, tenantId: string, userId: string | null, verifiedAddressId: string | null, draftId: string | null = null,
): Promise<string | null> {
  if (verifiedAddressId === null) {
    if (userId === null) return null;
    const r = await tx.query<{ email: string }>(
      `SELECT u.email::text AS email FROM users u JOIN tenant_members m ON m.user_id = u.id
        WHERE u.id = $1 AND m.tenant_id = $2 AND ${writesMessageSql('$3::uuid')}`, [userId, tenantId, draftId]);
    return r.rows[0]?.email ?? null;
  }
  const r = await tx.query<{ email: string }>(
    `SELECT cv.proposed_value::text AS email
       FROM contact_verifications cv JOIN tenants t ON t.id = cv.tenant_id
      WHERE cv.tenant_id = $1 AND cv.id = $2 AND cv.used_at IS NOT NULL AND cv.proposed_value = t.owner_email`,
    [tenantId, verifiedAddressId]);
  return r.rows[0]?.email ?? null;
}

export type TestAddress = { id: string | null; email: string; kind: 'login' | 'verified' };

/** The owner's own addresses a test may go to, for the popover. Shown only to the owner who owns them. */
export async function listTestAddresses(tx: Tx, tenantId: string, userId: string): Promise<TestAddress[]> {
  const out: TestAddress[] = [];
  const login = await resolveTestRecipient(tx, tenantId, userId, null);
  if (login) out.push({ id: null, email: login, kind: 'login' });
  const v = await tx.query<{ id: string; email: string }>(
    `SELECT DISTINCT ON (cv.proposed_value) cv.id, cv.proposed_value::text AS email
       FROM contact_verifications cv JOIN tenants t ON t.id = cv.tenant_id
      WHERE cv.tenant_id = $1 AND cv.used_at IS NOT NULL AND cv.proposed_value = t.owner_email
      ORDER BY cv.proposed_value, cv.used_at DESC`, [tenantId]);
  for (const row of v.rows) {
    if (login && row.email.toLowerCase() === login.toLowerCase()) continue;
    out.push({ id: row.id, email: row.email, kind: 'verified' });
  }
  return out;
}

export async function currentLimit(tx: Tx, tenantId: string, at: Date): Promise<TestSendLimit> {
  const earliest = dayStart(at) < hourStart(at) ? dayStart(at) : hourStart(at);
  const r = await tx.query<{ requested_at: Date }>(
    `SELECT requested_at FROM test_sends WHERE tenant_id = $1 AND requested_at >= $2 ORDER BY requested_at`, [tenantId, earliest]);
  return evaluateLimit({ requestedAt: r.rows.map((x) => x.requested_at) }, at);
}

export type RequestOutcome =
  | { ok: true; testSend: TestSendView }
  | { ok: false; reason: 'address_not_verified' }
  | { ok: false; reason: 'rate_limited'; limit: Extract<TestSendLimit, { limited: true }> }
  | { ok: false; reason: 'source_not_found' }
  /** The draft has parts that are not finished, or nothing in it: the test would arrive without them, and say nothing. */
  | { ok: false; reason: 'draft_unfinished' };

export async function requestTestSend(
  tx: Tx, queue: Queue,
  input: {
    tenantId: string; userId: string; sourceKind: TestSourceKind; sourceId: string | null;
    verifiedAddressId: string | null; at: Date;
  },
): Promise<RequestOutcome> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('swenlly.test_send:' || $1::text, 0))`, [input.tenantId]);

  const refuse = async (reason: string, detail: Record<string, unknown> = {}) => auditRefusalThrottled(tx, {
    tenantId: input.tenantId, action: 'testsend.refused', decision: 'denied', actorType: 'user', actorUserId: input.userId,
    at: input.at, detail: { reason, sourceKind: input.sourceKind, ...detail },
  });

  if (!(await sourceExists(tx, input.tenantId, input.sourceKind, input.sourceId))) return { ok: false, reason: 'source_not_found' };
  if (input.sourceKind === 'draft' && await draftUnfinished(tx, input.tenantId, input.sourceId!)) return { ok: false, reason: 'draft_unfinished' };

  if (await resolveTestRecipient(tx, input.tenantId, input.userId, input.verifiedAddressId, input.sourceKind === 'draft' ? input.sourceId : null) === null) {
    await refuse('address_not_verified');
    return { ok: false, reason: 'address_not_verified' };
  }
  const limit = await currentLimit(tx, input.tenantId, input.at);
  if (limit.limited) {
    await refuse('rate_limited', { scope: limit.scope });
    return { ok: false, reason: 'rate_limited', limit };
  }

  const r = await tx.query<Raw>(
    `INSERT INTO test_sends (tenant_id, source_kind, source_id, verified_address_id, requested_by, requested_by_user_id, requested_at)
     VALUES ($1,$2::test_send_source,$3,$4,'user',$5,$6) RETURNING ${COLUMNS}`,
    [input.tenantId, input.sourceKind, input.sourceKind === 'neutral' ? null : input.sourceId, input.verifiedAddressId, input.userId, input.at]);
  const row = r.rows[0]!;
  // The job carries an id and nothing else: no address, no content.
  await queue.enqueue(tx, {
    kind: 'send_owner_test', tenantId: input.tenantId, payload: { testSendId: row.id },
    idempotencyKey: `send_owner_test:${row.id}`, maxAttempts: 3,
  });
  await audit(tx, {
    tenantId: input.tenantId, action: 'testsend.queued', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'test_send', subjectId: row.id, at: input.at,
    detail: { sourceKind: input.sourceKind, sourceId: input.sourceId, usedVerifiedAddress: input.verifiedAddressId !== null },
  });
  return { ok: true, testSend: toView(row) };
}

async function draftUnfinished(tx: Tx, tenantId: string, id: string): Promise<boolean> {
  const r = await tx.query(`SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND unfinished_count IS NOT NULL`, [tenantId, id]);
  return (r.rowCount ?? 0) > 0;
}

async function sourceExists(tx: Tx, tenantId: string, kind: TestSourceKind, id: string | null): Promise<boolean> {
  if (kind === 'neutral') return id === null;
  if (id === null) return false;
  const r = kind === 'draft'
    ? await tx.query(`SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND status = 'draft' AND NOT is_self_test`, [tenantId, id])
    : await tx.query(`SELECT 1 FROM templates WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * The owner's click on "הגיע". Stored once, by the owner, and read by setup step 4. A test that was
 * never sent cannot be confirmed (a click is evidence of ARRIVAL), and a second click changes
 * nothing (the database makes the first one write-once).
 */
export async function confirmTestSend(
  tx: Tx, input: { tenantId: string; userId: string; id: string; at: Date },
): Promise<{ ok: true; testSend: TestSendView } | { ok: false; reason: 'not_found' | 'not_sent' }> {
  const r = await tx.query<Raw>(`SELECT ${COLUMNS} FROM test_sends WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [input.tenantId, input.id]);
  const row = r.rows[0];
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.sent_at === null) return { ok: false, reason: 'not_sent' };
  if (row.confirmed_at !== null) return { ok: true, testSend: toView(row) };
  const u = await tx.query<Raw>(
    `UPDATE test_sends SET confirmed_at = $3, confirmed_by_user_id = $4 WHERE tenant_id = $1 AND id = $2 RETURNING ${COLUMNS}`,
    [input.tenantId, input.id, input.at, input.userId]);
  await audit(tx, { tenantId: input.tenantId, action: 'testsend.confirmed', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'test_send', subjectId: input.id, at: input.at, detail: {} });
  return { ok: true, testSend: toView(u.rows[0]!) };
}
