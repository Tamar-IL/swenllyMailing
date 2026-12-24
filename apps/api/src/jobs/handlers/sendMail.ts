/**
 * apps/api/src/jobs/handlers/sendMail.ts — render and hand one message to the ESP.
 *
 * The handler re-renders from the template id and the recorded instant rather than carrying
 * rendered text through the queue, so `jobs` never becomes a second, unretained copy of a
 * message body (the same rule the logger obeys).
 *
 * A provider failure is re-thrown so the worker can apply the provider's own `retryAfter` or an
 * exponential backoff. `mail.failed` is audited on the way out, so a message that never reached
 * anybody is visible in the trail rather than only in a log line.
 */
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import type { Db, Tx } from '../../db/pool.ts';
import { HeldUntil, ProviderSuspendedError, RateLimitedError, TransientError } from '../../lib/errors.ts';
import type { Clock } from '../../lib/clock.ts';
import type { BlobStorePort, OutboundMailPort } from '../../ports/types.ts';
import { audit } from '../../domain/audit/log.ts';
import { suppressedSql } from '../../domain/broadcast/sendable.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { ALLOWED_TO_IMPORTED_UNCONFIRMED, buildOutbound, type SendMailPayload } from '../../domain/mail/send.ts';
import { isImportedUnconfirmed } from '../../domain/import/batches.ts';
import { heldForRest, kindOfTemplate, readStanding, refusalFor } from '../../domain/mail/mayLeave.ts';
import { assertTemplateRules } from '../../domain/mail/templates.ts';
import type { Queue } from '../queue.ts';
import { byteaArrayLiteral, hmacAll, hmacCurrent, type ContactHmacRing } from '../../lib/contactHmac.ts';
import { bumpAndEvaluate, type HaltContext } from '../../domain/import/batches.ts';
import type { BreakerThresholds } from '../../domain/import/breaker.ts';

/** FT-2: what the send path needs to gate an `import_invite` and to count it (R2). */
export type ImportSendDeps = {
  queue: Queue; commitEnabled: boolean; hmac: ContactHmacRing;
  thresholds: BreakerThresholds; alertWindowSeconds: number;
};

/**
 * The invite job re-checks at send time (doc 20 §2.7): flag still on, batch not halted, the person
 * still PENDING, no suppression, not on the platform block list. Any failure is a SILENT skip with
 * an audit row — never a send, never an error that would retry it.
 */
async function inviteSkipReason(deps: { db: Db; clock: Clock }, imp: ImportSendDeps, payload: SendMailPayload): Promise<string | null> {
  if (!imp.commitEnabled) return 'commit_disabled';
  if (!payload.importBatchId || !payload.auditSubscriberId) return 'missing_batch';
  const reason = await deps.db.withTenant(payload.tenantId, async (tx) => {
    const b = await tx.query<{ status: string }>(
      `SELECT status::text AS status FROM import_batches WHERE tenant_id = $1 AND id = $2`,
      [payload.tenantId, payload.importBatchId]);
    if (!b.rows[0] || !['committing', 'committed'].includes(b.rows[0].status)) return 'batch_not_live';
    const s = await tx.query<{ status: string }>(
      `SELECT status::text AS status FROM subscribers WHERE tenant_id = $1 AND id = $2 AND email = $3::citext`,
      [payload.tenantId, payload.auditSubscriberId, payload.to]);
    if (s.rows[0]?.status !== 'PENDING') return 'not_pending';
    const sup = await tx.query<{ yes: boolean }>(
      `SELECT ${suppressedSql('$1', '$2::citext', '$3')} AS yes`, [payload.tenantId, payload.to, deps.clock.now()]);
    if (sup.rows[0]!.yes) return 'suppressed';
    const blocked = await tx.query<{ blocked: boolean }>(
      `SELECT is_import_blocked($1::bytea[]) AS blocked`,
      [byteaArrayLiteral(hmacAll(imp.hmac, payload.to).map((h) => h.hmac))]);
    return blocked.rows[0]?.blocked ? 'platform_blocked' : null;
  });
  return reason;
}

/** The status that makes a waiting mail wrong to send now, or `null`. */
async function staleReason(tx: Tx, tenantId: string, payload: SendMailPayload): Promise<string | null> {
  const wanted = payload.templateId === 'subscribe_confirmation' || payload.templateId === 'confirm_clarification' ? 'PENDING'
    : payload.templateId === 'welcome' || payload.templateId === 'form_already_member' || payload.templateId.startsWith('preference_') ? 'ACTIVE' : null;
  if (wanted === null) return null;
  const r = await tx.query<{ status: string }>(
    `SELECT status::text AS status FROM subscribers WHERE tenant_id = $1 AND email = $2::citext`, [tenantId, payload.to]);
  const status = r.rows[0]?.status;
  return status === undefined || status === wanted ? null : status;
}

/** AC-S5's clock starts when the confirmation leaves (or is still waiting on us), never earlier. Only ever extends. `sent`: the person has now been asked. */
async function keepPending(deps: { db: Db; clock: Clock; pendingTtlDays?: number }, tenantId: string, payload: SendMailPayload, sent = false): Promise<void> {
  if (payload.templateId !== 'subscribe_confirmation' && payload.templateId !== 'import_invite') return;
  const days = payload.params.pendingTtlDays ?? deps.pendingTtlDays ?? 7;
  await deps.db.withTenant(tenantId, (tx) => tx.query(
    `UPDATE subscribers SET pending_expires_at = GREATEST(pending_expires_at, $3), invite_due_at = CASE WHEN $4 THEN NULL ELSE invite_due_at END
      WHERE tenant_id = $1 AND email = $2::citext AND status = 'PENDING'`,
    [tenantId, payload.to, new Date(deps.clock.epochMs() + days * 86_400_000), sent]));
}

export function sendMailHandler(deps: {
  db: Db; clock: Clock; outboundMail: OutboundMailPort; platformMailDomain: string;
  /**
   * The attachment lane (AC-F4) resolves its blob key here, at send time. Optional so a
   * deployment without a blob store still boots; a payload that asks for an attachment then
   * fails loudly rather than sending a message with the attachment silently missing.
   */
  blobStore?: BlobStorePort;
  /** Refuse to send a message that breaks the §4.0 rules. Off only if a template must ship broken. */
  enforceTemplateRules?: boolean;
  /** `PENDING_SUBSCRIBER_TTL_DAYS`: a pending person's deadline counts from when the confirmation really leaves. */
  pendingTtlDays?: number;
  /** `BILLING_ENABLED` and `BROADCAST_REST_PAUSE`, for `domain/mail/mayLeave.ts`. */
  billingEnabled: boolean; restPause: boolean;
  /** FT-2: required for `import_invite` to be sendable at all; absent, an invite is refused. */
  imports?: ImportSendDeps;
}): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as SendMailPayload;
    if (!payload?.templateId || !payload.to || !payload.tenantId) {
      throw new Error('send_mail: payload must carry templateId, to and tenantId');
    }

    const tenant = await deps.db.withSystem((tx) => findTenantById(tx, payload.tenantId));
    if (!tenant) throw new Error(`send_mail: tenant ${payload.tenantId} no longer exists`);

    const kind = kindOfTemplate(payload.templateId);
    const refused = refusalFor(await readStanding(deps.db, tenant.id, deps.billingEnabled), kind);
    if (refused !== null) {
      await deps.db.withTenant(tenant.id, (tx) => audit(tx, {
        tenantId: tenant.id, action: 'mail.refused_standing', decision: 'denied', actorType: 'system',
        actorEmail: payload.to, detail: { template: payload.templateId, reason: refused },
      }));
      return;
    }
    const rest = heldForRest(kind, deps.restPause, deps.clock.now());
    if (rest !== null) {
      // The person must not be purged while their invitation waits for the week to start.
      await keepPending(deps, tenant.id, payload);
      throw new HeldUntil(rest);
    }

    if (payload.templateId === 'import_invite') {
      const skip = deps.imports ? await inviteSkipReason(deps, deps.imports, payload) : 'not_composed';
      if (skip !== null) {
        await deps.db.withTenant(tenant.id, (tx) => audit(tx, {
          tenantId: tenant.id, action: 'import.invite_skipped', decision: 'noop', actorType: 'system',
          subscriberId: payload.auditSubscriberId ?? null, subjectType: 'import_batch', subjectId: payload.importBatchId ?? null,
          detail: { reason: skip },
        }));
        return;
      }
    }

    // The send-time half of the R7 interlock (see `enqueueMail`): whichever pool enqueued the job,
    // nothing but an invite / welcome / the person's own file mail goes to an imported person who
    // has not confirmed.
    if (!ALLOWED_TO_IMPORTED_UNCONFIRMED.has(payload.templateId)
        && await deps.db.withTenant(tenant.id, (tx) => isImportedUnconfirmed(tx, tenant.id, payload.to))) {
      await deps.db.withTenant(tenant.id, (tx) => audit(tx, {
        tenantId: tenant.id, action: 'mail.refused_imported_pending', decision: 'denied', actorType: 'system',
        subscriberId: payload.auditSubscriberId ?? null, detail: { template: payload.templateId, at: 'send' },
      }));
      return;
    }

    // This mail may have waited hours for the provider's limit. Whoever unsubscribed meanwhile does not get it.
    const stale = await deps.db.withTenant(tenant.id, (tx) => staleReason(tx, tenant.id, payload));
    if (stale !== null) {
      await deps.db.withTenant(tenant.id, (tx) => audit(tx, {
        tenantId: tenant.id, action: 'mail.skipped_stale', decision: 'noop', actorType: 'system',
        actorEmail: payload.to, detail: { template: payload.templateId, status: stale },
      }));
      return;
    }

    const message = buildOutbound(tenant, deps.platformMailDomain, payload, deps.clock);

    if (payload.attachment) {
      if (!deps.blobStore) {
        throw new Error('send_mail: this payload carries an attachment but no blob store is composed');
      }
      // Fetched here rather than carried through `jobs`: the queue holds a key, not a document.
      const content = await deps.blobStore.get({ key: payload.attachment.blobKey });
      message.attachments = [{
        filename: payload.attachment.filename,
        contentType: payload.attachment.contentType,
        content,
      }];
    }

    if (deps.enforceTemplateRules !== false) {
      const problems = assertTemplateRules({ subject: message.subject, textBody: message.textBody });
      if (problems.length > 0) {
        throw new Error(`send_mail: ${payload.templateId} violates the UX §4.0 rules: ${problems.join('; ')}`);
      }
    }

    try {
      const { providerMessageId } = await deps.outboundMail.send(message);
      await keepPending(deps, tenant.id, payload, true);
      await deps.db.withSystem(async (tx) => {
        // Phase 4: system mail lands in the SEND LOG too, and not for symmetry. A hard bounce or
        // a complaint on a confirmation mail arrives at the delivery webhook carrying nothing but
        // an address and a provider message id; without a row here it is unattributable, and the
        // dead mailbox keeps being mailed. AC-B5's "suppresses the address from future sends"
        // means all sends, not only the marketing ones.
        await tx.query(
          `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class,
              template_id, subscriber_id, email, sent_at, import_batch_id)
           VALUES ($1,$2,$3,'system',$4,$5,$6::citext,$7,$8)
           ON CONFLICT (provider, provider_message_id) DO NOTHING`,
          [tenant.id, deps.outboundMail.provider, providerMessageId, payload.templateId,
           // An invite's send-log row carries NO subscriber id: that column is a foreign key with
           // ON DELETE SET NULL, and `outbound_sends` is append-only, so a reference would make the
           // AC-S5 purge of an unconfirmed imported person fail on its own UPDATE. The batch id (R2)
           // plus the address is how its events are attributed; the subscriber is found by address.
           payload.importBatchId ? null : (payload.auditSubscriberId ?? null),
           payload.to, deps.clock.now(), payload.importBatchId ?? null]);
        await audit(tx, {
          tenantId: tenant.id, action: 'mail.sent', decision: 'accepted', actorType: 'system',
          actorEmail: payload.to, subscriberId: payload.auditSubscriberId ?? null,
          // QA-02 (`docs/review/24-qa.md` §2): the L3 "verbatim echo" (`GET
          // /api/activity/messages/:id`) re-renders this exact message from its template id, and
          // used to hardcode `replyTo: { kind: 'bare' }` regardless of what was actually sent.
          // Persisting the REAL `MachineReplyTo` slot here — the same value `buildOutbound` above
          // was given — lets the echo reconstruct the true Reply-To instead of assuming one.
          detail: { template: payload.templateId, providerMessageId, replyTo: payload.replyTo },
        });
      });
    } catch (err) {
      // We are the ones who are late: the person must not be purged while their confirmation waits.
      if (err instanceof RateLimitedError || err instanceof ProviderSuspendedError || err instanceof TransientError) await keepPending(deps, tenant.id, payload);
      await deps.db.withSystem((tx) => audit(tx, {
        tenantId: tenant.id, action: 'mail.failed', decision: 'denied', actorType: 'system',
        actorEmail: payload.to, subscriberId: payload.auditSubscriberId ?? null,
        detail: { template: payload.templateId, error: err instanceof Error ? err.message : String(err) },
      }));
      throw err;
    }
    // After the send is recorded and OUTSIDE the try: a counting failure must NOT fail the job —
    // a retry would mail the person a second time. It is audited instead (an undercount only ever
    // delays a halt by one invite; a second unsolicited mail is the worse failure).
    if (payload.templateId === 'import_invite' && payload.importBatchId && deps.imports) {
      const imp = deps.imports;
      const halt: HaltContext = { queue: imp.queue, thresholds: imp.thresholds, alertWindowSeconds: imp.alertWindowSeconds, at: deps.clock.now() };
      try {
        await deps.db.withTenant(tenant.id, async (tx) => {
          // The tombstone is written for an address that was ACTUALLY mailed, and only then.
          const h = hmacCurrent(imp.hmac, payload.to);
          await tx.query(
            `INSERT INTO contact_attempts (tenant_id, email_hmac, key_id, first_invited_at, source, import_batch_id, retain_until)
             SELECT $1, $2, $3, $4, CASE WHEN b.source::text = 'manual_one' THEN 'manual_one' ELSE 'import' END, b.id, $5
               FROM import_batches b WHERE b.tenant_id = $1 AND b.id = $6
             ON CONFLICT (tenant_id, email_hmac) DO NOTHING`,
            [tenant.id, h.hmac, h.keyId, halt.at, new Date(halt.at.getTime() + 24 * 30 * 86_400_000), payload.importBatchId]);
          await bumpAndEvaluate(tx, halt, tenant.id, payload.importBatchId!, 'invites_sent');
        });
      } catch (err) {
        await deps.db.withTenant(tenant.id, (tx) => audit(tx, {
          tenantId: tenant.id, action: 'import.invite_skipped', decision: 'noop', actorType: 'system',
          subjectType: 'import_batch', subjectId: payload.importBatchId ?? null,
          detail: { reason: 'count_failed', kind: err instanceof Error ? err.name : 'unknown' },     // never the message: it can echo values
        }));
      }
    }
  };
}
