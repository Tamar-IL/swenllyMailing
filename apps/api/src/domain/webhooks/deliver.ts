/**
 * apps/api/src/domain/webhooks/deliver.ts — one delivery: decide, send, record.
 *
 * The network call is between two short transactions, never inside one. The job itself always finishes: a failed attempt books
 * the next one in the same transaction that records it, so the schedule is ours and the queue's own retries are left for a
 * crash, where a second copy with the same `id` may be sent. The receiver is told to expect that.
 *
 * A DEAD ADDRESS COSTS ONE ROUND OF ATTEMPTS, NOT ONE PER EVENT. The first failure closes the address until `retry_not_before`; what
 * comes meanwhile waits without being tried and without losing any of its own attempts. Failures of attempts that started
 * together count once, or ten events in flight would pause an address over one bad minute.
 */
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { KeyManagementPort } from '../../ports/kms.ts';
import type { WebhookHttpPort, WebhookHttpResult } from '../../ports/webhookHttp.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { SendDashboardMailPayload } from '../mail/dashboardMail.ts';
import { audit } from '../audit/log.ts';
import { buildBody, type WebhookEvent } from './events.ts';
import { openWebhookSecret } from './service.ts';
import { signatureHeader } from './signing.ts';

const MIN = 60_000, HOUR = 60 * MIN;
/** The wait after the 1st, 2nd … failure. The eighth failure in a row is the last: about 22 hours of trying. */
export const BACKOFF_MS: readonly number[] = [MIN, 5 * MIN, 15 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR];
export const MAX_ATTEMPTS = BACKOFF_MS.length + 1;
const waitAfter = (failures: number): number => BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1]!;

export type DeliverDeps = { db: Db; clock: Clock; queue: Queue; kms: KeyManagementPort; http: WebhookHttpPort };

export async function deliverWebhook(deps: DeliverDeps, tenantId: string, deliveryId: string): Promise<'delivered' | 'failed' | 'retry' | 'deferred' | 'skipped' | 'gone'> {
  const { db, clock, queue } = deps;
  const startedAt = clock.now();

  const plan = await db.withTenant(tenantId, async (tx) => {
    const r = await tx.query<{
      endpoint_id: string; event_type: WebhookEvent; subject_id: string | null; occurred_at: Date; is_test: boolean; status: string; attempts: number;
      url: string; endpoint_status: string; tenant_status: string; retry_not_before: Date | null; secret: unknown; previous_secret: unknown; previous_until: Date | null;
    }>(
      `SELECT d.endpoint_id, d.event_type, d.subject_id, d.occurred_at, d.is_test, d.status, d.attempts,
              e.url, e.status AS endpoint_status, t.status::text AS tenant_status, e.retry_not_before, e.secret, e.previous_secret, e.previous_until
         FROM webhook_deliveries d JOIN webhook_endpoints e ON e.tenant_id = d.tenant_id AND e.id = d.endpoint_id JOIN tenants t ON t.id = d.tenant_id
        WHERE d.tenant_id = $1 AND d.id = $2 FOR UPDATE OF d`, [tenantId, deliveryId]);
    const d = r.rows[0];
    if (!d || d.status !== 'pending') return 'gone' as const;
    const skip = async (code: string) => {
      await tx.query(`UPDATE webhook_deliveries SET status = 'skipped', error_code = $3, next_attempt_at = NULL WHERE tenant_id = $1 AND id = $2`, [tenantId, deliveryId, code]);
      return 'skipped' as const;
    };
    // An account that was stopped talks to nobody, not even for a test.
    if (d.tenant_status !== 'active') return skip('account_inactive');
    if (!d.is_test && d.endpoint_status !== 'active') return skip('endpoint_paused');
    if (!d.is_test && d.retry_not_before && d.retry_not_before > startedAt) {
      await tx.query(`UPDATE webhook_deliveries SET next_attempt_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, deliveryId, d.retry_not_before]);
      await queue.enqueue(tx, { kind: 'deliver_webhook', tenantId, payload: { deliveryId }, delayMs: d.retry_not_before.getTime() - startedAt.getTime(),
        idempotencyKey: `webhook:${deliveryId}:${d.attempts + 1}:${d.retry_not_before.getTime()}` });
      return 'deferred' as const;
    }
    const body = await buildBody(tx, tenantId, { id: deliveryId, type: d.event_type, subjectId: d.subject_id, at: d.occurred_at, isTest: d.is_test });
    if (!body) return skip('subject_gone');
    await tx.query(`UPDATE webhook_deliveries SET attempts = attempts + 1, last_attempt_at = $3, next_attempt_at = NULL WHERE tenant_id = $1 AND id = $2`, [tenantId, deliveryId, startedAt]);
    return { ...d, attempts: d.attempts + 1, body: JSON.stringify(body) };
  });
  if (typeof plan === 'string') return plan;

  let result: WebhookHttpResult | { status: null; error: 'secret_unreadable'; durationMs: number };
  // Each on its own: after our key changes, the previous secret never opens again, and must not take the new one down with it.
  const open = (sealed: unknown): Promise<string | null> => openWebhookSecret(deps.kms, tenantId, plan.endpoint_id, sealed).catch(() => null);
  const current = await open(plan.secret);
  const previous = current !== null && plan.previous_until && plan.previous_until > startedAt ? await open(plan.previous_secret) : null;
  const secrets = current === null ? null : previous === null ? [current] : [current, previous];
  // Never sent unsigned: a receiver that checks would reject it, and one that does not would learn not to.
  if (secrets === null) result = { status: null, error: 'secret_unreadable', durationMs: 0 };
  else result = await deps.http.post({
    url: plan.url, body: plan.body,
    headers: { 'content-type': 'application/json; charset=utf-8', 'user-agent': 'Swenlly-Webhooks/1', 'x-swenlly-event': plan.event_type,
      'x-swenlly-delivery': deliveryId, 'x-swenlly-signature': signatureHeader(secrets, plan.body, startedAt) },
  });

  return db.withTenant(tenantId, async (tx) => {
    const now = clock.now(), ok = result.error === null;
    const set = (status: string, next: Date | null) => tx.query(
      `UPDATE webhook_deliveries SET status = $3, http_status = $4, error_code = $5, duration_ms = $6, next_attempt_at = $7 WHERE tenant_id = $1 AND id = $2`,
      [tenantId, deliveryId, status, result.status, result.error, result.durationMs, next]);
    if (plan.is_test) { await set(ok ? 'delivered' : 'failed', null); return ok ? 'delivered' : 'failed'; }
    if (ok) {
      await set('delivered', null);
      await tx.query(`UPDATE webhook_endpoints SET consecutive_failures = 0, retry_not_before = NULL, last_error_code = NULL, last_success_at = $3 WHERE tenant_id = $1 AND id = $2`,
        [tenantId, plan.endpoint_id, now]);
      return 'delivered';
    }

    const e = (await tx.query<{ consecutive_failures: number; retry_not_before: Date | null; status: string }>(
      `SELECT consecutive_failures, retry_not_before, status FROM webhook_endpoints WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, plan.endpoint_id])).rows[0];
    if (!e) return 'gone';
    const alreadyCounted = e.retry_not_before !== null && e.retry_not_before > startedAt;
    const failures = alreadyCounted ? e.consecutive_failures : e.consecutive_failures + 1;
    const closedUntil = alreadyCounted ? e.retry_not_before! : new Date(now.getTime() + waitAfter(failures));
    await tx.query(`UPDATE webhook_endpoints SET consecutive_failures = $3, retry_not_before = $4, last_failure_at = $5, last_error_code = $6 WHERE tenant_id = $1 AND id = $2`,
      [tenantId, plan.endpoint_id, failures, closedUntil, now, result.error]);

    if (failures >= MAX_ATTEMPTS && e.status === 'active') {
      await tx.query(`UPDATE webhook_endpoints SET status = 'paused', paused_reason = 'failures', paused_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, plan.endpoint_id, now]);
      const host = new URL(plan.url).hostname;
      await audit(tx, { tenantId, action: 'webhook_endpoint.paused', decision: 'accepted', actorType: 'system', subjectType: 'webhook_endpoint', subjectId: plan.endpoint_id,
        at: now, detail: { reason: 'failures', error: result.error, failures } });
      const owner = (await tx.query<{ to: string; name: string }>(`SELECT owner_email::text AS to, display_name AS name FROM tenants WHERE id = $1`, [tenantId])).rows[0]!;
      const mail: SendDashboardMailPayload = { templateId: 'webhook_paused_notice', to: owner.to, at: now.toISOString(), reason: result.error ?? 'http_error', webhookHost: host, tenantId };
      await queue.enqueue(tx, { kind: 'send_dashboard_mail', tenantId, payload: mail as unknown as Record<string, unknown>,
        idempotencyKey: `webhook-paused:${plan.endpoint_id}:${now.toISOString().slice(0, 10)}` });
      await set('failed', null);
      return 'failed';
    }
    if (plan.attempts >= MAX_ATTEMPTS) { await set('failed', null); return 'failed'; }
    const next = new Date(Math.max(now.getTime() + waitAfter(plan.attempts), closedUntil.getTime()));
    await set('pending', next);
    await queue.enqueue(tx, { kind: 'deliver_webhook', tenantId, payload: { deliveryId }, delayMs: next.getTime() - now.getTime(), idempotencyKey: `webhook:${deliveryId}:${plan.attempts + 1}` });
    return 'retry';
  });
}
