/**
 * apps/api/src/jobs/handlers/sendDashboardMail.ts — deliver one platform-to-owner message.
 *
 * Same outbox discipline as `sendMail.ts`: the message is enqueued inside the transaction that
 * decided to send it, so "reset code stored but never mailed" is unrepresentable.
 *
 * ONE thing is different and it is worth reading before copying this file. A reset code cannot
 * be re-derived from a template id the way a confirmation mail can — it is a secret that only
 * exists once — so unlike every other job in this system the payload DOES carry live secret
 * material. Three things bound that:
 *
 *   1. `jobs.tenant_id` is NULL for a reset, and `jobs` is policied on `tenant_id`, so the
 *      tenant-bound role (`swenlly_app`) cannot see the row at all. Only `swenlly_system` can.
 *   2. The handler SCRUBS the code out of the payload as soon as the provider has accepted the
 *      message, so the window in which a durable row holds a live code is the send itself.
 *   3. The code expires in ten minutes regardless (`CODE_TTL_MINUTES`), and a new request
 *      retires it, so even an unscrubbed row is worthless shortly after.
 *
 * The alternative — sending inline from the HTTP handler — was rejected because it makes the
 * login form's latency a function of the ESP's, and loses the mail entirely on a transient
 * provider failure, which for a reset code is a support call.
 */
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import { CODE_TTL_MINUTES } from '../../domain/auth/login.ts';
import type { OutboundMailPort } from '../../ports/types.ts';
import { audit } from '../../domain/audit/log.ts';
import { HeldUntil } from '../../lib/errors.ts';
import { heldForRest, kindOfDashboard, readStanding, refusalFor } from '../../domain/mail/mayLeave.ts';
import {
  assertDashboardMailRules, CODE_TEMPLATE_IDS, renderDashboardMail, type SendDashboardMailPayload,
} from '../../domain/mail/dashboardMail.ts';
import { uiLangOfAddress } from '../../domain/auth/uiLang.ts';

export function sendDashboardMailHandler(deps: {
  db: Db; clock: Clock; outboundMail: OutboundMailPort; platformMailDomain: string; appBaseUrl: string; billingEnabled: boolean; restPause: boolean;
}): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as SendDashboardMailPayload;
    if (!payload?.templateId || !payload.to || (CODE_TEMPLATE_IDS.includes(payload.templateId) && !payload.code)) {
      throw new Error('send_dashboard_mail: payload must carry templateId and to, and a code for the code templates');
    }

    const at = Number.isNaN(Date.parse(payload.at)) ? deps.clock.now() : new Date(payload.at);
    // A code that has expired is useless, and arriving late would only confuse. Dropped, with a record.
    if (CODE_TEMPLATE_IDS.includes(payload.templateId) && deps.clock.epochMs() > at.getTime() + CODE_TTL_MINUTES * 60_000) {
      await deps.db.withSystem(async (tx) => {
        await tx.query(`UPDATE jobs SET payload = payload - 'code' WHERE id = $1`, [job.id]);
        await audit(tx, {
          tenantId: payload.tenantId ?? null, action: 'mail.expired_dropped', decision: 'denied', actorType: 'system',
          actorEmail: payload.to, detail: { template: payload.templateId },
        });
      });
      return;
    }

    const kind = kindOfDashboard(payload.templateId);
    if (payload.tenantId) {
      const refused = refusalFor(await readStanding(deps.db, payload.tenantId, deps.billingEnabled), kind);
      if (refused !== null) {
        await deps.db.withSystem(async (tx) => {
          await tx.query(`UPDATE jobs SET payload = payload - 'code' WHERE id = $1`, [job.id]);
          await audit(tx, {
            tenantId: payload.tenantId ?? null, action: 'mail.refused_standing', decision: 'denied', actorType: 'system',
            actorEmail: payload.to, detail: { template: payload.templateId, reason: refused },
          });
        });
        return;
      }
    }
    const rest = heldForRest(kind, deps.restPause, deps.clock.now());
    if (rest !== null) throw new HeldUntil(rest);

    const rendered = renderDashboardMail(payload.templateId, {
      code: payload.code ?? '', at, tenantName: payload.tenantName ?? null,
      site: deps.appBaseUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, ''), broadcastSubject: payload.broadcastSubject, sentCount: payload.sentCount, reason: payload.reason,
      count: payload.count, automation: payload.automation,
      role: payload.role, who: payload.who, until: payload.until ? new Date(payload.until) : undefined,
      automationName: payload.automationName, note: payload.note, peopleCount: payload.peopleCount, people: payload.people, webhookHost: payload.webhookHost, formName: payload.formName,
    }, await uiLangOfAddress(deps.db, payload.to, payload.lang));

    const problems = assertDashboardMailRules(rendered);
    if (problems.length > 0) {
      throw new Error(`send_dashboard_mail: ${payload.templateId} violates the §4.0 rules: ${problems.join('; ')}`);
    }

    try {
      const { providerMessageId } = await deps.outboundMail.send({
        to: payload.to,
        // Not the owner's name: this message is FROM Swenlly, TO the owner (see the module
        // header of domain/mail/dashboardMail.ts).
        fromName: 'Swenlly',
        fromAddress: `no-reply@${deps.platformMailDomain}`,
        // A reply to a code mail is a human writing to support, so it goes nowhere machine-ish.
        replyTo: `support@${deps.platformMailDomain}`,
        subject: rendered.subject,
        textBody: rendered.textBody,
        tag: `dashboard:${payload.templateId}`,
        meter: { tenantId: payload.tenantId ?? null, mailing: false },
      });

      await deps.db.withSystem(async (tx) => {
        // Scrub first, audit second: if the audit write were to fail, the code must already be
        // gone rather than left behind by a rolled-back statement ordering.
        await tx.query(`UPDATE jobs SET payload = payload - 'code' WHERE id = $1`, [job.id]);
        await audit(tx, {
          tenantId: payload.tenantId ?? null, action: 'mail.sent', decision: 'accepted',
          actorType: 'system', actorEmail: payload.to,
          // NEVER the code itself. The trail records that a code was sent, not which one.
          detail: { template: payload.templateId, providerMessageId },
        });
      });
    } catch (err) {
      await deps.db.withSystem((tx) => audit(tx, {
        tenantId: payload.tenantId ?? null, action: 'mail.failed', decision: 'denied',
        actorType: 'system', actorEmail: payload.to,
        detail: { template: payload.templateId, error: err instanceof Error ? err.message : String(err) },
      }));
      throw err;
    }
  };
}
