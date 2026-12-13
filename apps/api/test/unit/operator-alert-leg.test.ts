/**
 * R20-5: the operator-alert EMAIL leg travels over the active outbound provider — the very thing a
 * provider-wide pause has disabled. The webhook leg must still be queued when the email throws, or
 * the one alert that matters most reaches nobody.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sendOperatorAlertHandler } from '../../src/jobs/handlers/sendOperatorAlert.ts';
import { ProviderSuspendedError } from '../../src/lib/errors.ts';
import type { JobRecord } from '../../src/jobs/queue.ts';

const job = { id: 'job-1', payload: { class: 'outbound.provider_suspended', tenantId: null, subject: 'ses paused', detail: { provider: 'ses' }, at: '2026-11-29T09:00:00.000Z' } } as unknown as JobRecord;

function deps(emailFails: boolean, webhook: boolean) {
  const enqueued: { kind: string; idempotencyKey?: string }[] = [];
  const audits: unknown[] = [];
  return {
    enqueued, audits,
    handler: sendOperatorAlertHandler({
      db: { withSystem: async (fn: (tx: unknown) => unknown) => fn({ query: async (_sql: string, p: unknown[]) => { audits.push(p); return { rows: [], rowCount: 1 }; } }) } as never,
      queue: { enqueueStandalone: async (j: { kind: string; idempotencyKey?: string }) => { enqueued.push(j); return 'id'; } } as never,
      outboundMail: { provider: 'ses', send: async () => { if (emailFails) throw new ProviderSuspendedError('ses'); return { providerMessageId: 'm' }; } } as never,
      platformMailDomain: 'mg.swenlly.test', operatorEmail: 'ops@swenlly.test', webhookConfigured: webhook,
    }),
  };
}

describe('sendOperatorAlert: the email leg cannot starve the webhook leg', () => {
  it('MADE TO FAIL: with the provider paused the webhook is STILL queued, then the email failure is re-thrown for retry', async () => {
    const d = deps(true, true);
    await assert.rejects(d.handler(job), ProviderSuspendedError);
    assert.deepEqual(d.enqueued.map((j) => j.kind), ['post_operator_webhook']);
    assert.equal(d.enqueued[0]!.idempotencyKey, 'operator-webhook:job-1', 'a retry of the email leg cannot double-queue the webhook');
    assert.equal(d.audits.length, 1, 'the alert.raised audit row is written first, unconditionally');
  });
  it('with a healthy provider both legs run and nothing is thrown', async () => {
    const d = deps(false, true);
    await d.handler(job);
    assert.deepEqual(d.enqueued.map((j) => j.kind), ['post_operator_webhook']);
  });
  it('with no webhook configured a failing email still fails the job (it must retry)', async () => {
    const d = deps(true, false);
    await assert.rejects(d.handler(job), ProviderSuspendedError);
    assert.deepEqual(d.enqueued, []);
  });
});
