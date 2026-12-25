/**
 * apps/api/src/jobs/handlers/sendOwnerTest.ts — render and send ONE test message to the owner.
 *
 * The payload is `{ testSendId }` and nothing else: no address, no content. The recipient is
 * resolved HERE, at send time, by `resolveTestRecipient` (the owner's login address, or the
 * verified address the row names if it is still verified), so the only mailbox this handler can
 * ever address is the owner's own. It reads no recipient list, no subscriber and no consent record.
 *
 * It renders exactly as a real broadcast would (the same `buildBroadcastMessage`: locked footer,
 * advertising label on a template's subject, lane placeholders resolved at send time), with
 * `בדיקה: ` in front of the subject and a one-line notice at the top of the body. It is NOT
 * metered: no `broadcast_recipients` row, no billing reservation, and the send log row is
 * message class `system`, which the broadcast pacing counter does not read.
 *
 * Failure: a retryable provider error is re-thrown (the queue backs off, bounded by the job's
 * attempts); anything else ends the test as `failed`, audited, with a fixed code and no provider text.
 */
import { lookupForSubscriber } from '../../domain/people/fields.ts';
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import type { Db, Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { BlobStorePort, OutboundMailPort } from '../../ports/types.ts';
import { isProviderError, RateLimitedError } from '../../lib/errors.ts';
import { audit } from '../../domain/audit/log.ts';
import { findTenantById, type TenantRow } from '../../domain/tenant/resolveAddress.ts';
import { broadcastSettings } from '../../domain/tenant/settings.ts';
import { applyAdvertisingLabel, findBroadcast, type ComposeConfig } from '../../domain/broadcast/compose.ts';
import { buildBroadcastMessage } from '../../domain/broadcast/send.ts';
import { resolveBroadcastPlaceholders } from '../../domain/broadcast/placeholders.ts';
import { loadMessagePictures, PictureMissing } from '../../domain/pictures/service.ts';
import { pictureWeight, type EmailDesign } from '../../domain/design/model.ts';
import { laneSettingsFor } from '../../domain/files/deliver.ts';
import type { LaneRegistry } from '../../domain/delivery/lanes.ts';
import { resolveTestRecipient, settleTestSendFailed } from '../../domain/testsend/service.ts';
import {
  NEUTRAL_TEST_BODY, NEUTRAL_TEST_SUBJECT, TEST_NOTICE_HE, TEST_SUBJECT_PREFIX, TEST_UNSUB_NOTE_HE, TEST_UNSUBSCRIBE_TOKEN,
} from '../../domain/testsend/testsendPure.ts';

export type SendOwnerTestDeps = {
  db: Db; clock: Clock; outboundMail: OutboundMailPort; compose: ComposeConfig; lanes: LaneRegistry; blobStore: BlobStorePort;
};

type Row = {
  id: string; source_kind: string; source_id: string | null; verified_address_id: string | null;
  requested_by_user_id: string | null; sent_at: Date | null; failed_at: Date | null; dispatched_at: Date | null;
};

export function sendOwnerTestHandler(deps: SendOwnerTestDeps): JobHandler {
  const attempt = sendOnce(deps);
  return async (job: JobRecord) => {
    try {
      await attempt(job);
    } catch (err) {
      // P2-4c: on the LAST attempt the queue would retire the job to `dead` and the row would stay
      // `queued` for ever. End it as `failed` instead, and let the job complete.
      // A rate limit spends no attempt: the test waits with the rest of the mail.
      if (job.attempts >= job.maxAttempts && job.tenantId && !(err instanceof RateLimitedError)) {
        const id = (job.payload as { testSendId?: unknown })?.testSendId;
        if (typeof id === 'string') { await settleFailed(deps, job.tenantId, id, 'retries_exhausted'); return; }
      }
      throw err;
    }
  };
}

function sendOnce(deps: SendOwnerTestDeps): JobHandler {
  return async (job: JobRecord) => {
    const testSendId = (job.payload as { testSendId?: unknown })?.testSendId;
    if (typeof testSendId !== 'string' || !job.tenantId) throw new Error('send_owner_test: payload must carry testSendId, and the job a tenantId');
    const tenantId = job.tenantId;

    const tenant = await deps.db.withSystem((tx) => findTenantById(tx, tenantId));
    if (!tenant) throw new Error(`send_owner_test: tenant ${tenantId} no longer exists`);
    // A suspended or closed business sends nothing, a test included.
    if (tenant.status !== 'active') { await settleFailed(deps, tenantId, testSendId, 'business_inactive'); return; }

    const plan = await deps.db.withTenant(tenantId, async (tx) => {
      const r = await tx.query<Row>(
        `SELECT id, source_kind::text AS source_kind, source_id, verified_address_id, requested_by_user_id, sent_at, failed_at, dispatched_at
           FROM test_sends WHERE tenant_id = $1 AND id = $2`, [tenantId, testSendId]);
      const row = r.rows[0];
      if (!row || row.sent_at !== null || row.failed_at !== null) return null;       // gone, or already settled: at-least-once safe
      // The single recipient, decided now.
      const to = await resolveTestRecipient(tx, tenantId, row.requested_by_user_id, row.verified_address_id, row.source_kind === 'draft' ? row.source_id : null);
      if (to === null) return { row, to: null, content: null, fields: undefined };
      // A test reads as someone we know nothing about: every field shows its fallback, which is the reading worth checking.
      return { row, to, content: await loadContent(tx, tenant, row), fields: await lookupForSubscriber(tx, tenantId, null) };
    });
    if (!plan) return;
    // CR-6: a previous attempt handed this message to the provider and never recorded the outcome. We cannot know
    // whether it arrived, and a second copy is the one thing a retry must not do: settle it, never resend.
    if (plan.row.dispatched_at !== null) { await settleFailed(deps, tenantId, testSendId, 'send_unconfirmed'); return; }
    if (plan.to === null || plan.content === null) {
      await settleFailed(deps, tenantId, testSendId, plan.to === null ? 'address_not_verified' : 'source_gone');
      return;
    }
    // Asked again here: the draft may have been changed after the click.
    if (plan.content.unfinished) { await settleFailed(deps, tenantId, testSendId, 'draft_unfinished'); return; }

    let { bodyText, bodyHtml } = plan.content;
    let files: Awaited<ReturnType<typeof resolveBroadcastPlaceholders>> | null = null;
    if (plan.row.source_kind === 'draft') {
      // ADV3 at send time, exactly as the broadcast sender does for each batch.
      const lanes = { ...laneSettingsFor(tenant, { attachmentMaxBytes: deps.compose.attachmentMaxBytes }), carriedBytes: pictureWeight(plan.content.design) };
      const resolved = await deps.db.withTenant(tenantId, (tx) => resolveBroadcastPlaceholders(
        tx, tenantId, lanes, { registry: deps.lanes, blobStore: deps.blobStore }, bodyText, bodyHtml));
      bodyText = resolved.bodyText; bodyHtml = resolved.bodyHtml; files = resolved;
    }

    let pictures: Awaited<ReturnType<typeof loadMessagePictures>>;
    try { pictures = await deps.db.withTenant(tenantId, (tx) => loadMessagePictures(tx, deps.blobStore, tenantId, plan.content!.design)); } catch (err) {
      if (!(err instanceof PictureMissing)) throw err;
      await settleFailed(deps, tenantId, testSendId, 'picture_missing'); return;
    }
    const message = buildBroadcastMessage({
      tenant, config: deps.compose,
      broadcast: { id: testSendId, subject: `${TEST_SUBJECT_PREFIX}${plan.content.subject}`, bodyText, design: plan.content.design,
        bodyHtml: bodyHtml === null ? null : `<p dir="rtl">${TEST_NOTICE_HE}<br>${TEST_UNSUB_NOTE_HE}</p>\n${bodyHtml}` },
      notice: `${TEST_NOTICE_HE}\n${TEST_UNSUB_NOTE_HE}`,
      ...(files ? { files: files.files, attachmentByFile: files.attachmentByFile } : {}),
      pictures,
      // The owner sees every block: a test has no group membership to pick by.
      recipient: { id: testSendId, groupIds: null, subscriberId: '', email: plan.to, unsubscribeToken: TEST_UNSUBSCRIBE_TOKEN,
        consentAt: null, consentRecordId: null, sendAttempts: 0, ...(plan.fields ? { fields: plan.fields } : {}) },
    });
    // m-5: a real List-Unsubscribe (mailto or https one-click) on a test mail would invite a mail client to "unsubscribe"
    // from nothing. The visible footer line stays, marked as a sample by its token and by the note above.
    message.headers = (message.headers ?? []).filter((h) => !/^list-unsubscribe(-post)?$/i.test(h.name));
    message.tag = `test:${tenant.slug}`;
    message.meter = { tenantId, mailing: false };

    // CR-6: the provider send and the database write are separate steps. `dispatched_at` is committed BEFORE the
    // provider is called, so a failure after the send (the write below) can never lead to a second send.
    const claimed = await deps.db.withTenant(tenantId, async (tx) => (await tx.query(
      `UPDATE test_sends SET dispatched_at = $3
        WHERE tenant_id = $1 AND id = $2 AND sent_at IS NULL AND failed_at IS NULL AND dispatched_at IS NULL`,
      [tenantId, testSendId, deps.clock.now()])).rowCount ?? 0);
    if (claimed === 0) return;

    let providerMessageId: string;
    try {
      ({ providerMessageId } = await deps.outboundMail.send(message));
    } catch (err) {
      // Nothing was handed over: a retryable refusal re-opens the claim and lets the queue back off.
      if (isProviderError(err) && err.retryable) {
        await deps.db.withTenant(tenantId, (tx) => tx.query(
          `UPDATE test_sends SET dispatched_at = NULL WHERE tenant_id = $1 AND id = $2 AND sent_at IS NULL`, [tenantId, testSendId]));
        throw err;
      }
      await settleFailed(deps, tenantId, testSendId, 'send_failed');
      return;
    }
    // A failure here propagates: the retry finds `dispatched_at` set and settles `send_unconfirmed`.
    await deps.db.withTenant(tenantId, async (tx) => {
      const at = deps.clock.now();
      // Class `system` on purpose: the broadcast pacing counter reads class `broadcast` only, so a
      // test never spends the tenant's daily sending budget, and a delivery event on it resolves.
      await tx.query(
        `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class, template_id, email, sent_at)
         VALUES ($1,$2,$3,'system','test_send',$4::citext,$5) ON CONFLICT (provider, provider_message_id) DO NOTHING`,
        [tenantId, deps.outboundMail.provider, providerMessageId, plan.to, at]);
      // P3-S3: the address the mail actually went to (resolved above, at send time), for the setup screen's "נשלח אל".
      await tx.query(`UPDATE test_sends SET sent_at = $3, sent_to = $4::citext WHERE tenant_id = $1 AND id = $2 AND sent_at IS NULL`, [tenantId, testSendId, at, plan.to]);
      await audit(tx, { tenantId, action: 'testsend.sent', decision: 'accepted', actorType: 'system',
        subjectType: 'test_send', subjectId: testSendId, at, detail: { sourceKind: plan.row.source_kind } });
    });
  };
}

type Content = { subject: string; bodyText: string; bodyHtml: string | null; design: EmailDesign | null; unfinished?: boolean };

async function loadContent(tx: Tx, tenant: TenantRow, row: Row): Promise<Content | null> {
  if (row.source_kind === 'neutral') {
    return { subject: applyAdvertisingLabel(NEUTRAL_TEST_SUBJECT, broadcastSettings(tenant).advertisingLabel), bodyText: NEUTRAL_TEST_BODY, bodyHtml: null, design: null };
  }
  if (row.source_id === null) return null;
  if (row.source_kind === 'draft') {
    const b = await findBroadcast(tx, tenant.id, row.source_id);
    return b ? { subject: b.subject, bodyText: b.bodyText, bodyHtml: b.bodyHtml, design: b.design, unfinished: b.unfinishedCount !== null } : null;
  }
  const t = await tx.query<{ subject: string; body_text: string; design: EmailDesign | null }>(
    `SELECT subject, body_text, design FROM templates WHERE tenant_id = $1 AND id = $2`, [tenant.id, row.source_id]);
  const r = t.rows[0];
  return r ? { subject: applyAdvertisingLabel(r.subject, broadcastSettings(tenant).advertisingLabel), bodyText: r.body_text, bodyHtml: null, design: r.design } : null;
}

/** A fixed code, never the provider's words: a raw error string is not something we store or show. */
async function settleFailed(deps: SendOwnerTestDeps, tenantId: string, id: string, code: string): Promise<void> {
  await deps.db.withTenant(tenantId, (tx) => settleTestSendFailed(tx, tenantId, id, code, deps.clock.now()));
}
