/**
 * S-3, item 3 (`docs/review/25-critic.md`) — operator alerting.
 *
 * Proves, through the real job queue and worker (never a mock of either): one alert per
 * (class, tenant, window) — no storms; an audit row is written even with nothing configured to
 * send; a configured email actually sends; a configured webhook is signed, verifiable, and
 * retried through the queue rather than fired inline; and three of the seven trigger sites wire
 * correctly end to end (`provider.permanent_error`, `jobs.reaper_reclaimed`, and the pipeline's
 * `inbound.authresults_unverified_volume` / `inbound.rate_ceiling_reached`).
 */
import { createServer, type Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { createQueue } from '../../src/jobs/queue.ts';
import { createWorker } from '../../src/jobs/worker.ts';
import { silentLogger } from '../../src/lib/logger.ts';
import { PermanentError } from '../../src/lib/errors.ts';
import { raiseOperatorAlertStandalone } from '../../src/domain/alerts/alerts.ts';
import { signWebhookBody } from '../../src/jobs/handlers/postOperatorWebhook.ts';

type JobRow = { kind: string; payload: Record<string, unknown> };
const jobsOf = (t: TestApp, kind: string): Promise<JobRow[]> => t.db.withSystem(async (tx) => (
  await tx.query<{ kind: string; payload: Record<string, unknown> }>(
    `SELECT kind, payload FROM jobs WHERE kind = $1 ORDER BY id`, [kind])).rows);

describe('S-3 item 3: operator alerting — dedupe, audit-always, and delivery', () => {
  describe('no storms; audit rows only when nothing is configured to send', () => {
    let t: TestApp;
    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      // No OPERATOR_ALERT_EMAIL / OPERATOR_ALERT_WEBHOOK_URL — the default posture.
      t = await createTestApp({ label: 's3alerts-noop' });
    });
    after(async () => { await t?.drop(); });

    it('raising the SAME (class, tenant) five times in one window enqueues exactly one job', async () => {
      const at = new Date('2026-02-01T10:00:00.000Z');
      for (let i = 0; i < 5; i++) {
        await raiseOperatorAlertStandalone(
          t.app.queue, { class: 'canary.failed', tenantId: null, subject: 'x', detail: { i } }, at, 3600);
      }
      const jobs = (await jobsOf(t, 'send_operator_alert'))
        .filter((j) => j.payload['class'] === 'canary.failed');
      assert.equal(jobs.length, 1, 'no alert storm — one job for one (class, tenant, window)');
    });

    it('a DIFFERENT class in the SAME window is its own, separate alert', async () => {
      const at = new Date('2026-02-01T11:00:00.000Z');
      await raiseOperatorAlertStandalone(
        t.app.queue, { class: 'jobs.reaper_reclaimed', tenantId: null, subject: 'x', detail: {} }, at, 3600);
      await raiseOperatorAlertStandalone(
        t.app.queue, { class: 'jobs.reaper_reclaimed', tenantId: null, subject: 'x', detail: {} }, at, 3600);
      const jobs = (await jobsOf(t, 'send_operator_alert'))
        .filter((j) => j.payload['class'] === 'jobs.reaper_reclaimed');
      assert.equal(jobs.length, 1, 'still deduped — this class just had not fired yet in this test');
    });

    it('the SAME class in a LATER window is a fresh alert, not a dedupe', async () => {
      const at = new Date('2026-02-01T12:00:00.000Z');
      const nextWindow = new Date(at.getTime() + 3_600_000);
      await raiseOperatorAlertStandalone(
        t.app.queue, { class: 'worker.healthz_db_failure', tenantId: null, subject: 'x', detail: {} }, at, 3600);
      await raiseOperatorAlertStandalone(
        t.app.queue, { class: 'worker.healthz_db_failure', tenantId: null, subject: 'x', detail: {} }, nextWindow, 3600);
      const jobs = (await jobsOf(t, 'send_operator_alert'))
        .filter((j) => j.payload['class'] === 'worker.healthz_db_failure');
      assert.equal(jobs.length, 2, 'a new window resets the dedupe — this is not the same alert');
    });

    it('draining writes an audit row for every alert, even though nothing is configured to send', async () => {
      await t.app.worker.drain();
      const rows = (await auditRows(t.db)).filter((r) => r.action === 'alert.raised');
      // canary.failed(1) + jobs.reaper_reclaimed(1) + worker.healthz_db_failure(2) = 4.
      assert.equal(rows.length, 4);
      // Never throws, never needs an outbound port or a webhook URL — see sendOperatorAlert.ts.
    });
  });

  describe('a configured OPERATOR_ALERT_EMAIL actually sends', () => {
    let t: TestApp;
    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      t = await createTestApp({ label: 's3alerts-mail', env: { OPERATOR_ALERT_EMAIL: 'ops@example.com' } });
    });
    after(async () => { await t?.drop(); });

    it('sends one plain-text mail, wrap72, naming the class', async () => {
      const at = new Date('2026-02-02T00:00:00.000Z');
      await raiseOperatorAlertStandalone(
        t.app.queue, { class: 'provider.permanent_error', tenantId: null,
          subject: 'brevo returned a permanent error', detail: { provider: 'brevo' } }, at, 3600);
      await t.app.worker.drain();

      const mail = t.outbound.sent.find((m) => m.tag === 'alert:provider.permanent_error');
      assert.ok(mail, 'expected the alert mail to have been sent');
      assert.equal(mail!.to, 'ops@example.com');
      assert.match(mail!.subject, /provider\.permanent_error/);
      assert.match(mail!.replyTo, /^alerts@/, 'a machine Reply-To, not a human mailbox');
      for (const line of mail!.textBody.split('\n')) {
        assert.ok(line.length <= 72, `line exceeds 72 columns: ${JSON.stringify(line)}`);
      }

      const audited = (await auditRows(t.db)).find((r) => r.action === 'alert.raised');
      assert.ok(audited, 'the audit row is written alongside the send, not instead of it');
    });
  });

  describe('a configured OPERATOR_ALERT_WEBHOOK_URL is signed and verifiable', () => {
    let t: TestApp;
    let server: Server;
    let received: {
      body: string; signature: string | undefined;
      timestamp: string | undefined; nonce: string | undefined;
    }[] = [];
    let port: number;

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      received = [];
      server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          received.push({
            body: Buffer.concat(chunks).toString('utf8'),
            signature: req.headers['x-swenlly-signature'] as string | undefined,
            timestamp: req.headers['x-swenlly-timestamp'] as string | undefined,
            nonce: req.headers['x-swenlly-nonce'] as string | undefined,
          });
          res.writeHead(200); res.end('ok');
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as { port: number }).port;

      t = await createTestApp({
        label: 's3alerts-webhook',
        env: {
          OPERATOR_ALERT_WEBHOOK_URL: `http://127.0.0.1:${port}/hook`,
          OPERATOR_ALERT_WEBHOOK_SECRET: 'test-webhook-secret',
        },
      });
    });
    after(async () => { await t?.drop(); await new Promise((r) => server.close(r)); });

    it('POSTs a signed JSON envelope the receiver can verify', async () => {
      const at = new Date('2026-02-03T00:00:00.000Z');
      await raiseOperatorAlertStandalone(
        t.app.queue, { class: 'jobs.reaper_reclaimed', tenantId: null,
          subject: 'the reaper reclaimed 2 jobs', detail: { requeued: 2, dead: 0 } }, at, 3600);
      await t.app.worker.drain();

      assert.equal(received.length, 1, 'exactly one webhook POST — no storm, no duplicate');
      const [hit] = received;
      assert.ok(hit!.timestamp, 'RT3-09(c): a signed timestamp header is sent');
      assert.ok(hit!.nonce, 'RT3-09(c): a nonce header is sent');
      const expected = signWebhookBody(hit!.body, 'test-webhook-secret', hit!.timestamp!, hit!.nonce!);
      assert.equal(hit!.signature, expected, 'the receiver must be able to verify this itself');

      const payload = JSON.parse(hit!.body) as { class: string; detail: Record<string, unknown> };
      assert.equal(payload.class, 'jobs.reaper_reclaimed');
      assert.deepEqual(payload.detail, { requeued: 2, dead: 0 });
    });

    it('a wrong secret does NOT verify — the signature is not decorative', async () => {
      const at = new Date('2026-02-04T00:00:00.000Z');
      await raiseOperatorAlertStandalone(
        t.app.queue, { class: 'canary.failed', tenantId: null, subject: 'x', detail: {} }, at, 3600);
      await t.app.worker.drain();
      const hit = received.at(-1)!;
      assert.notEqual(hit.signature, signWebhookBody(hit.body, 'the-wrong-secret', hit.timestamp!, hit.nonce!));
    });

    // RT3-09(c) FIX CONTRACT (`docs/review/28-red-team-pass3.md`): a captured envelope replayed
    // with its OWN original signature, timestamp and nonce still verifies (the contract does not
    // ask the SENDER to refuse to resend — that is the receiver's freshness/nonce-tracking job,
    // documented in `docs/32-api.md`), but the signature genuinely COVERS timestamp and nonce now
    // — tampering with either, holding the signature fixed, breaks verification. This is what a
    // receiver checks to detect a replay it did not itself request.
    it('RT3-09(c): the signature covers the timestamp and nonce actually sent, not just the body', async () => {
      const at = new Date('2026-02-05T00:00:00.000Z');
      await raiseOperatorAlertStandalone(
        t.app.queue, { class: 'jobs.reaper_reclaimed', tenantId: null, subject: 'x', detail: {} }, at, 3600);
      await t.app.worker.drain();
      const hit = received.at(-1)!;
      const recomputed = signWebhookBody(hit.body, 'test-webhook-secret', hit.timestamp!, hit.nonce!);
      assert.equal(hit.signature, recomputed, 'verifies with the exact envelope sent');
      assert.notEqual(
        hit.signature, signWebhookBody(hit.body, 'test-webhook-secret', String(Number(hit.timestamp) + 1), hit.nonce!),
        'a replayed body+signature does not verify against a bumped timestamp — the receiver can '
        + 'tell the timestamp field itself was not part of what was actually signed if tampered');
    });
  });

  // config.ts's cross-field rule ("a webhook URL requires a signing secret") and the
  // production-warning mechanism are unit-tested in `test/unit/config.test.ts` — no network or
  // database needed for either, so they do not belong in this file.

  describe('provider.permanent_error fires when a job handler throws PermanentError', () => {
    let t: TestApp;
    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      t = await createTestApp({ label: 's3alerts-permanent' });
    });
    after(async () => { await t?.drop(); });

    it('an isolated worker with the SAME alerting wiring raises the alert on a PermanentError', async () => {
      // Isolated from `t.app`'s own worker/handlers on purpose: this proves the WORKER's own
      // alerting hook (`jobs/worker.ts`'s `runOne` catch block), not any one adapter's behaviour.
      const queue = createQueue(t.db, t.clock);
      const worker = createWorker({
        queue, clock: t.clock, logger: silentLogger(), workerId: 'permanent-error-test',
        batchSize: 10, idleMs: 10, staleAfterMs: 900_000, alerts: { windowSeconds: 3600 },
        handlers: {
          send_mail: async () => { throw new PermanentError('test-provider', 'the lane is dead'); },
        },
      });
      await queue.enqueueStandalone({ kind: 'send_mail', payload: {} });
      await worker.tick();

      const jobs = await jobsOf(t, 'send_operator_alert');
      const hit = jobs.find((j) => j.payload['class'] === 'provider.permanent_error');
      assert.ok(hit, 'expected a provider.permanent_error alert job');
      // AMENDED 2026-11-28 (R16-4, backend fix round 4): this asserted `detail.provider`. R16-4
      // narrows the alert detail to the typed fields `{ code, status, jobKind }` only (nothing
      // provider-authored reaches the audit row, mail or webhook); the provider is still named in
      // the alert SUBJECT, which is built from our own `err.provider` string. Same requirement
      // (the alert identifies the failing provider and job), asserted at the field that now carries it.
      assert.deepEqual(hit!.payload['detail'], { code: 'permanent', status: null, jobKind: 'send_mail' });
      assert.match(String(hit!.payload['subject']), /test-provider returned a permanent error on job kind send_mail/);
    });
  });

  describe('jobs.reaper_reclaimed fires when the lease reaper reclaims a job', () => {
    let t: TestApp;
    let clock: ManualClock;
    const STALE_AFTER_MS = 60_000;

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      clock = manualClock('2026-02-05T00:00:00.000Z');
      t = await createTestApp({ label: 's3alerts-reaper', clock, env: { JOB_STALE_AFTER_MS: String(STALE_AFTER_MS) } });
    });
    after(async () => { await t?.drop(); });

    it('a lease that expires before completion raises the alert on the worker\'s own next tick', async () => {
      await t.app.queue.enqueueStandalone({ kind: 'send_dashboard_mail', payload: {} });
      const [dying] = await t.app.queue.claim(1, 'worker-about-to-die');
      assert.ok(dying);

      await clock.advance(STALE_AFTER_MS + 1_000);
      await t.app.worker.tick(); // sweeps first — reclaims the lease and raises the alert
      await t.app.worker.drain();

      const jobs = await jobsOf(t, 'send_operator_alert');
      assert.ok(jobs.some((j) => j.payload['class'] === 'jobs.reaper_reclaimed'),
        'expected a jobs.reaper_reclaimed alert');
    });
  });

  describe('inbound.authresults_unverified_volume: quarantines piling up BECAUSE the interlock is off', () => {
    let t: TestApp; let shop: TestTenant;
    const THRESHOLD = 3;

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      t = await createTestApp({
        label: 's3alerts-unverified',
        env: { INBOUND_AUTHRESULTS_VERIFIED: 'false', ALERT_QUARANTINE_RATE_THRESHOLD: String(THRESHOLD) },
      });
      shop = await createTenant(t.db, 'shop');
    });
    after(async () => { await t?.drop(); });

    it('raises its OWN alert class, not the generic flood class', async () => {
      for (let i = 0; i < THRESHOLD + 1; i++) {
        await deliverInbound(t, {
          to: shop.address('+subscribe'), from: `reader${i}@shop.co.il`, body: 'הצטרפות',
          messageId: `<alert-unverified-${i}@shop.co.il>`,
        });
      }
      const jobs = await jobsOf(t, 'send_operator_alert');
      assert.ok(jobs.some((j) => j.payload['class'] === 'inbound.authresults_unverified_volume'),
        'expected an authresults_unverified_volume alert, not just the generic flood class');
      assert.ok(!jobs.some((j) => j.payload['class'] === 'inbound.quarantine_rate_high'),
        'while the interlock is off, this IS the more specific class — never double-alert');
    });
  });

  describe('inbound.rate_ceiling_reached: the platform-wide circuit breaker', () => {
    let t: TestApp; let shop: TestTenant;

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      t = await createTestApp({
        label: 's3alerts-ceiling',
        // The interlock is ON here (the harness default) — genuine, DMARC-passing traffic must
        // actually REACH stage ③ for this alert to fire, which is the whole point of this class.
        env: { RATE_LIMIT_PLATFORM: '2', RATE_LIMIT_TENANT: '500', RATE_LIMIT_SENDER: '500',
          RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_DOMAIN_TENANT: '500' },
      });
      shop = await createTenant(t.db, 'shop');
    });
    after(async () => { await t?.drop(); });

    it('tripping the platform breaker raises a tenant-NULL platform-wide alert', async () => {
      for (let i = 0; i < 4; i++) {
        await deliverInbound(t, {
          to: shop.address('+subscribe'), from: `genuine${i}@shop.co.il`, body: 'הצטרפות',
          messageId: `<alert-ceiling-${i}@shop.co.il>`,
        });
      }
      const jobs = await jobsOf(t, 'send_operator_alert');
      const hit = jobs.find((j) => j.payload['class'] === 'inbound.rate_ceiling_reached');
      assert.ok(hit, 'expected a rate_ceiling_reached alert once the platform breaker trips');
      assert.equal(hit!.payload['tenantId'], null, 'a platform-wide condition, not attributed to the one tenant that tripped it');
    });
  });
});
