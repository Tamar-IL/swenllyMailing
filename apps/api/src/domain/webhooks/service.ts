/**
 * apps/api/src/domain/webhooks/service.ts — the addresses an owner wants told, and what they see about them.
 *
 * The signing secret is shown once, when it is made. We must keep it to sign with, so it is sealed (`lib/envelope.ts`) to this
 * account and this address: a row copied elsewhere does not open.
 */
import type { Tx } from '../../db/pool.ts';
import type { KeyManagementPort } from '../../ports/kms.ts';
import type { Queue } from '../../jobs/queue.ts';
import { AppError } from '../../lib/errors.ts';
import { openSecret, sealSecret } from '../../lib/envelope.ts';
import { audit } from '../audit/log.ts';
import { checkWebhookUrl } from '../../lib/webAddress.ts';
import { WEBHOOK_EVENTS, type WebhookEvent } from './events.ts';
import { mintWebhookSecret } from './signing.ts';

export const MAX_ENDPOINTS = 5;
export const TESTS_PER_HOUR = 10;
/** Both secrets sign for this long after a rotation. */
export const ROTATION_HOURS = 24;
export const LOG_DAYS = 30;

export class WebhookError extends AppError {
  readonly status: number;
  constructor(status: number, code: string, detail: Record<string, unknown> = {}) { super(code, code, detail); this.status = status; }
}

type Stored = Record<'kekId' | 'aad' | 'wrappedDek' | 'ciphertext' | 'nonce', string> & { dekWrapNonce: string | null };
const context = (tenantId: string, endpointId: string) => ({ tenantId, storageAccountId: endpointId, purpose: 'webhook_signing' });

export async function sealWebhookSecret(kms: KeyManagementPort, tenantId: string, endpointId: string, secret: string): Promise<string> {
  const s = await sealSecret(kms, context(tenantId, endpointId), secret);
  return JSON.stringify({ kekId: s.kekId, aad: s.aad, wrappedDek: s.wrappedDek.toString('base64'), ciphertext: s.ciphertext.toString('base64'),
    nonce: s.nonce.toString('base64'), dekWrapNonce: s.dekWrapNonce?.toString('base64') ?? null } satisfies Stored);
}
export async function openWebhookSecret(kms: KeyManagementPort, tenantId: string, endpointId: string, stored: unknown): Promise<string> {
  const s = stored as Stored, b = (v: string): Buffer => Buffer.from(v, 'base64');
  return openSecret(kms, context(tenantId, endpointId), { kekId: s.kekId, aad: s.aad, wrappedDek: b(s.wrappedDek), ciphertext: b(s.ciphertext), nonce: b(s.nonce),
    dekWrapNonce: s.dekWrapNonce === null ? null : b(s.dekWrapNonce) });
}

export type EndpointView = {
  id: string; url: string; events: WebhookEvent[]; status: 'active' | 'paused'; pausedReason: 'owner' | 'failures' | null; pausedAt: string | null;
  failing: boolean; lastSuccessAt: string | null; lastFailureAt: string | null; lastError: string | null; createdAt: string; previousSecretUntil: string | null;
};
type Row = {
  id: string; url: string; events: WebhookEvent[]; status: 'active' | 'paused'; paused_reason: 'owner' | 'failures' | null; paused_at: Date | null; consecutive_failures: number;
  last_success_at: Date | null; last_failure_at: Date | null; last_error_code: string | null; created_at: Date; previous_until: Date | null;
};
const COLUMNS = 'id, url, events, status, paused_reason, paused_at, consecutive_failures, last_success_at, last_failure_at, last_error_code, created_at, previous_until';
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const toView = (r: Row, now: Date): EndpointView => ({
  id: r.id, url: r.url, events: WEBHOOK_EVENTS.filter((e) => r.events.includes(e)), status: r.status, pausedReason: r.paused_reason, pausedAt: iso(r.paused_at),
  failing: r.consecutive_failures > 0, lastSuccessAt: iso(r.last_success_at), lastFailureAt: iso(r.last_failure_at), lastError: r.last_error_code,
  createdAt: r.created_at.toISOString(), previousSecretUntil: r.previous_until && r.previous_until > now ? r.previous_until.toISOString() : null,
});

export async function listEndpoints(tx: Tx, tenantId: string, now: Date): Promise<EndpointView[]> {
  const r = await tx.query<Row>(`SELECT ${COLUMNS} FROM webhook_endpoints WHERE tenant_id = $1 ORDER BY created_at, id`, [tenantId]);
  return r.rows.map((x) => toView(x, now));
}
async function lockEndpoint(tx: Tx, tenantId: string, id: string): Promise<(Row & { secret: unknown }) | null> {
  return (await tx.query<Row & { secret: unknown }>(`SELECT ${COLUMNS}, secret FROM webhook_endpoints WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id])).rows[0] ?? null;
}
const viewOf = async (tx: Tx, tenantId: string, id: string, now: Date): Promise<EndpointView> =>
  toView((await tx.query<Row>(`SELECT ${COLUMNS} FROM webhook_endpoints WHERE tenant_id = $1 AND id = $2`, [tenantId, id])).rows[0]!, now);

const readUrl = (raw: unknown): { url: string; host: string } => {
  const u = checkWebhookUrl(raw);
  if (!u.ok) throw new WebhookError(400, u.problem);
  return u;
};
const readEvents = (raw: unknown): WebhookEvent[] => {
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((e) => WEBHOOK_EVENTS.includes(e as WebhookEvent))) throw new WebhookError(400, 'events_invalid');
  return WEBHOOK_EVENTS.filter((e) => raw.includes(e));
};

type Who = { tenantId: string; userId: string; at: Date };
const log = (tx: Tx, w: Who, action: Parameters<typeof audit>[1]['action'], id: string, detail: Record<string, unknown>): Promise<void> =>
  audit(tx, { tenantId: w.tenantId, action, decision: 'accepted', actorType: 'user', actorUserId: w.userId, subjectType: 'webhook_endpoint', subjectId: id, at: w.at, detail });

export async function createEndpoint(tx: Tx, kms: KeyManagementPort, w: Who, input: { url: unknown; events: unknown }): Promise<{ endpoint: EndpointView; secret: string }> {
  const { url, host } = readUrl(input.url), events = readEvents(input.events);
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`webhooks:${w.tenantId}`]);
  const have = await tx.query<{ url: string }>(`SELECT url FROM webhook_endpoints WHERE tenant_id = $1`, [w.tenantId]);
  if (have.rows.length >= MAX_ENDPOINTS) throw new WebhookError(409, 'endpoint_limit', { max: MAX_ENDPOINTS });
  if (have.rows.some((r) => r.url === url)) throw new WebhookError(409, 'url_taken');
  const id = (await tx.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
  const secret = mintWebhookSecret();
  await tx.query(
    `INSERT INTO webhook_endpoints (id, tenant_id, created_by_user_id, url, events, secret, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$7)`,
    [id, w.tenantId, w.userId, url, events, await sealWebhookSecret(kms, w.tenantId, id, secret), w.at]);
  await log(tx, w, 'webhook_endpoint.created', id, { host, events });
  return { endpoint: await viewOf(tx, w.tenantId, id, w.at), secret };
}

export async function updateEndpoint(tx: Tx, w: Who, id: string, input: { url: unknown; events: unknown }): Promise<EndpointView | null> {
  const row = await lockEndpoint(tx, w.tenantId, id);
  if (!row) return null;
  const { url, host } = readUrl(input.url ?? row.url), events = readEvents(input.events ?? row.events);
  if ((await tx.query(`SELECT 1 FROM webhook_endpoints WHERE tenant_id = $1 AND url = $2 AND id <> $3`, [w.tenantId, url, id])).rowCount) throw new WebhookError(409, 'url_taken');
  // A new address starts with a clean record: the old one's failures say nothing about it.
  await tx.query(
    `UPDATE webhook_endpoints SET url = $3, events = $4, updated_at = $5,
            consecutive_failures = CASE WHEN url = $3 THEN consecutive_failures ELSE 0 END, retry_not_before = CASE WHEN url = $3 THEN retry_not_before END,
            last_error_code = CASE WHEN url = $3 THEN last_error_code END
      WHERE tenant_id = $1 AND id = $2`, [w.tenantId, id, url, events, w.at]);
  await log(tx, w, 'webhook_endpoint.changed', id, { host, events, urlChanged: url !== row.url });
  return viewOf(tx, w.tenantId, id, w.at);
}

export async function setEndpointPaused(tx: Tx, w: Who, id: string, paused: boolean): Promise<EndpointView | null> {
  const row = await lockEndpoint(tx, w.tenantId, id);
  if (!row) return null;
  if ((row.status === 'paused') !== paused) {
    await tx.query(
      paused ? `UPDATE webhook_endpoints SET status = 'paused', paused_reason = 'owner', paused_at = $3, updated_at = $3 WHERE tenant_id = $1 AND id = $2`
        : `UPDATE webhook_endpoints SET status = 'active', paused_reason = NULL, paused_at = NULL, consecutive_failures = 0, retry_not_before = NULL, updated_at = $3 WHERE tenant_id = $1 AND id = $2`,
      [w.tenantId, id, w.at]);
    await log(tx, w, paused ? 'webhook_endpoint.paused' : 'webhook_endpoint.resumed', id, paused ? { reason: 'owner' } : {});
  }
  return viewOf(tx, w.tenantId, id, w.at);
}

export async function rotateSecret(tx: Tx, kms: KeyManagementPort, w: Who, id: string): Promise<{ endpoint: EndpointView; secret: string } | null> {
  const row = await lockEndpoint(tx, w.tenantId, id);
  if (!row) return null;
  const secret = mintWebhookSecret();
  // One that no longer opens (our key changed) signs nothing, so it is not kept, and the owner is not told that it still works.
  const keep = await openWebhookSecret(kms, w.tenantId, id, row.secret).then(() => true, () => false);
  // Failures that were about the secret are over: what waits goes out now, not at the end of a wait of hours.
  await tx.query(
    `UPDATE webhook_endpoints SET previous_secret = CASE WHEN $6 THEN secret END, previous_until = CASE WHEN $6 THEN $4::timestamptz END, secret = $3::jsonb, updated_at = $5,
            retry_not_before = CASE WHEN last_error_code = 'secret_unreadable' THEN NULL ELSE retry_not_before END,
            consecutive_failures = CASE WHEN last_error_code = 'secret_unreadable' THEN 0 ELSE consecutive_failures END
      WHERE tenant_id = $1 AND id = $2`,
    [w.tenantId, id, await sealWebhookSecret(kms, w.tenantId, id, secret), new Date(w.at.getTime() + ROTATION_HOURS * 3_600_000), w.at, keep]);
  if (row.last_error_code === 'secret_unreadable') await tx.query(
    `UPDATE jobs SET run_after = $2 WHERE tenant_id = $1 AND kind = 'deliver_webhook' AND state = 'queued' AND run_after > $2
        AND payload->>'deliveryId' IN (SELECT id::text FROM webhook_deliveries WHERE tenant_id = $1 AND endpoint_id = $3 AND status = 'pending')`, [w.tenantId, w.at, id]);
  await log(tx, w, 'webhook_endpoint.secret_rotated', id, {});
  return { endpoint: await viewOf(tx, w.tenantId, id, w.at), secret };
}

export async function deleteEndpoint(tx: Tx, w: Who, id: string): Promise<boolean> {
  const r = await tx.query<{ url: string }>(`DELETE FROM webhook_endpoints WHERE tenant_id = $1 AND id = $2 RETURNING url`, [w.tenantId, id]);
  if (!r.rows[0]) return false;
  await log(tx, w, 'webhook_endpoint.deleted', id, { host: new URL(r.rows[0].url).hostname });
  return true;
}

/** Works on a paused address too: that is how the owner checks a repair before turning it on again. */
export async function sendTest(tx: Tx, queue: Queue, w: Who, id: string): Promise<{ deliveryId: string } | null> {
  const row = await lockEndpoint(tx, w.tenantId, id);
  if (!row) return null;
  const recent = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM webhook_deliveries WHERE tenant_id = $1 AND is_test AND occurred_at > $2`, [w.tenantId, new Date(w.at.getTime() - 3_600_000)]);
  if (Number(recent.rows[0]!.n) >= TESTS_PER_HOUR) throw new WebhookError(429, 'test_limit', { max: TESTS_PER_HOUR });
  const d = await tx.query<{ id: string }>(
    `INSERT INTO webhook_deliveries (tenant_id, endpoint_id, event_type, occurred_at, is_test) VALUES ($1,$2,$3,$4,true) RETURNING id`,
    [w.tenantId, id, WEBHOOK_EVENTS.find((e) => row.events.includes(e))!, w.at]);
  const deliveryId = d.rows[0]!.id;
  await queue.enqueue(tx, { kind: 'deliver_webhook', tenantId: w.tenantId, payload: { deliveryId }, idempotencyKey: `webhook:${deliveryId}:1` });
  await log(tx, w, 'webhook_endpoint.tested', id, {});
  return { deliveryId };
}

export type DeliveryView = {
  id: string; event: WebhookEvent; at: string; test: boolean; status: 'pending' | 'delivered' | 'failed' | 'skipped'; attempts: number;
  lastAttemptAt: string | null; nextAttemptAt: string | null; httpStatus: number | null; error: string | null; durationMs: number | null;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What was sent and what came of it. It names events and times, never a person. */
export async function listDeliveries(tx: Tx, tenantId: string, endpointId: string, opts: { cursor: string | null; limit: number }): Promise<{ rows: DeliveryView[]; nextCursor: string | null } | null> {
  if (!(await tx.query(`SELECT 1 FROM webhook_endpoints WHERE tenant_id = $1 AND id = $2`, [tenantId, endpointId])).rowCount) return null;
  if (opts.cursor !== null && !UUID.test(opts.cursor)) throw new WebhookError(400, 'invalid_cursor');
  const r = await tx.query<{
    id: string; event_type: WebhookEvent; occurred_at: Date; is_test: boolean; status: DeliveryView['status']; attempts: number; last_attempt_at: Date | null;
    next_attempt_at: Date | null; http_status: number | null; error_code: string | null; duration_ms: number | null;
  }>(
    `SELECT id, event_type, occurred_at, is_test, status, attempts, last_attempt_at, next_attempt_at, http_status, error_code, duration_ms FROM webhook_deliveries
      WHERE tenant_id = $1 AND endpoint_id = $2
        AND ($3::uuid IS NULL OR (occurred_at, id) < (SELECT occurred_at, id FROM webhook_deliveries WHERE tenant_id = $1 AND id = $3::uuid))
      ORDER BY occurred_at DESC, id DESC LIMIT $4`, [tenantId, endpointId, opts.cursor, opts.limit + 1]);
  const rows = r.rows.slice(0, opts.limit);
  return {
    rows: rows.map((d) => ({ id: d.id, event: d.event_type, at: d.occurred_at.toISOString(), test: d.is_test, status: d.status, attempts: d.attempts,
      lastAttemptAt: iso(d.last_attempt_at), nextAttemptAt: d.status === 'pending' ? iso(d.next_attempt_at) : null, httpStatus: d.http_status, error: d.error_code, durationMs: d.duration_ms })),
    nextCursor: r.rows.length > opts.limit ? rows[rows.length - 1]!.id : null,
  };
}

/** Old log lines, and the API's stored answers past their day. */
export async function purgeApiRecords(tx: Tx, tenantId: string, now: Date, idempotencyHours: number): Promise<{ deliveries: number; answers: number }> {
  const d = await tx.query(`DELETE FROM webhook_deliveries WHERE tenant_id = $1 AND occurred_at < $2`, [tenantId, new Date(now.getTime() - LOG_DAYS * 86_400_000)]);
  const a = await tx.query(`DELETE FROM api_idempotency WHERE tenant_id = $1 AND created_at < $2`, [tenantId, new Date(now.getTime() - idempotencyHours * 3_600_000)]);
  return { deliveries: d.rowCount ?? 0, answers: a.rowCount ?? 0 };
}
