/**
 * apps/api/src/domain/forms/confirm.ts: the reply to the mail a form request sent.
 *
 * The reply must be what a mailed sign-up's reply must be (`subscribe/confirm.ts`): from that very address, DMARC-verified,
 * and a clear "כן". Only then is a person written, and only with what THAT request said: every request has its own token.
 *
 * The "כן" is about JOINING. What else was typed never reached the person's eyes (the mail does not show it, or a stranger
 * could put words in it), so it only fills what is still empty, and is marked as typed into a form.
 */
import { chooseAgain, leftOut, type ComingBack } from '../preferences/service.ts';
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { Verdict } from '../../ports/types.ts';
import { consentEvidenceText } from '../../i18n/forms.he.ts';
import { formatIsraeliDateTime, readReply } from '../../lib/hebrew.ts';
import { mintToken } from '../../lib/ids.ts';
import { audit } from '../audit/log.ts';
import { retainUntil } from '../consent/records.ts';
import { enqueueMail } from '../mail/send.ts';
import { fieldDefs, writeValues } from '../people/fields.ts';
import { activate, sendWelcome } from '../subscribe/confirm.ts';
import { findSubscriberByEmail, hasPermanentSuppression } from '../subscribe/subscribe.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import { countedAddress, yesFrom } from './limits.ts';
import type { FormContent } from './model.ts';
import { DECLINE_DAYS, WIPE } from './submit.ts';

export type FormConfirmInput = {
  tenant: TenantRow; token: string; fromAddress: string; rawText: string; dmarc: Verdict;
  inboundMessageId: string | null; at: Date; consentRetentionYears: number; pendingTtlDays: number;
  operatorRelease?: { actorUserId: string } | null;
};
export type FormConfirmOutcome =
  | { kind: 'not_a_form' }
  | { kind: 'activated' } | { kind: 'details_saved' } | { kind: 'already_answered' }
  | { kind: 'clarification_queued' } | { kind: 'clarification_suppressed' }
  | { kind: 'declined' } | { kind: 'wrong_sender' } | { kind: 'not_verified' } | { kind: 'expired' } | { kind: 'suppressed' };

type Row = {
  id: string; form_id: string; form_version: number; state: string; is_test: boolean; email: string; display_name: string | null;
  field_values: { fields: Record<string, string>; groups: string[] } | null; ip: string | null; submitted_at: Date; expires_at: Date; clarified_at: Date | null; mailed_at: Date | null; mailed_consent: string | null;
  coming_back: ComingBack | null;
  content: FormContent; form_name: string; form_status: string;
};

export async function handleFormConfirm(tx: Tx, queue: Queue, input: FormConfirmInput): Promise<FormConfirmOutcome> {
  const { tenant, at } = input;
  const row = (await tx.query<Row>(
    `SELECT s.id, s.form_id, s.form_version, s.state::text AS state, s.is_test, s.email::text AS email, s.display_name, s.field_values, host(s.ip) AS ip,
            s.submitted_at, s.expires_at, s.clarified_at, s.mailed_at, s.mailed_consent, s.coming_back, v.content, f.name::text AS form_name, f.status::text AS form_status
       FROM signup_form_submissions s
       JOIN signup_form_versions v ON v.tenant_id = s.tenant_id AND v.form_id = s.form_id AND v.version = s.form_version
       JOIN signup_forms f ON f.tenant_id = s.tenant_id AND f.id = s.form_id
      WHERE s.tenant_id = $1 AND s.confirm_token = $2 FOR UPDATE OF s`, [tenant.id, input.token])).rows[0];
  if (!row) return { kind: 'not_a_form' };

  const from = { tenantId: tenant.id, actorType: 'inbound' as const, actorEmail: input.fromAddress, dmarcResult: input.dmarc,
    subjectType: 'signup_form', subjectId: row.form_id, inboundMessageId: input.inboundMessageId, at };
  const dropped = async (reason: string): Promise<void> => audit(tx, { ...from, action: 'inbound.dropped', decision: 'dropped', detail: { reason } });

  if (row.email.toLowerCase() !== input.fromAddress.trim().toLowerCase()) { await dropped('confirmation_from_a_different_address'); return { kind: 'wrong_sender' }; }
  // Not even an operator's release: the web half proves nothing, so the reply must be the person's own beyond doubt (0402 refuses it too).
  if (input.operatorRelease || input.dmarc !== 'pass') { await dropped('form_confirmation_not_verified'); return { kind: 'not_verified' }; }
  if (row.state !== 'mailed') { await dropped('form_request_already_answered'); return { kind: 'already_answered' }; }
  if (row.expires_at.getTime() <= at.getTime()) { await dropped('form_request_expired'); return { kind: 'expired' }; }

  const reading = readReply(input.rawText);
  if (reading === 'not_requested' || reading === 'unsubscribe') {
    await declineOpen(tx, tenant.id, row.email, at);
    await audit(tx, { ...from, action: 'signup_form.request_declined', decision: 'granted', detail: { reading } });
    return { kind: 'declined' };
  }
  if (reading !== 'affirmative') return clarifyOnce(tx, queue, input, row);
  if (await hasPermanentSuppression(tx, tenant.id, row.email)) {
    await audit(tx, { ...from, action: 'subscribe.suppressed', decision: 'denied', detail: { reason: 'permanent_suppression' } });
    return { kind: 'suppressed' };
  }

  let person = await findSubscriberByEmail(tx, tenant.id, row.email);
  const joining = person?.status !== 'ACTIVE';
  if (joining) {
    const until = new Date(at.getTime() + input.pendingTtlDays * 86_400_000);
    if (!person) {
      await tx.query(
        `INSERT INTO subscribers (tenant_id, email, consent_mode, source, is_test, unsubscribe_token, pending_expires_at)
         VALUES ($1, $2::citext, 'double_opt_in', $3::subscriber_source, $4, $5, $6) ON CONFLICT DO NOTHING`,
        [tenant.id, row.email, row.is_test ? 'self_test' : 'web_form', row.is_test, mintToken(), until]);
    } else {
      await tx.query(`UPDATE subscribers SET status = 'PENDING', consent_mode = 'double_opt_in', pending_expires_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenant.id, person.id, until]);
    }
    person = (await findSubscriberByEmail(tx, tenant.id, row.email))!;
    const consentId = await recordFormConsent(tx, input, row, person.id);
    if (consentId === null) { await dropped('lost_confirm_race'); return { kind: 'already_answered' }; }
    await activate(tx, tenant.id, person);
    await audit(tx, { ...from, action: 'subscribe.confirmed', decision: 'granted', subscriberId: person.id, detail: { mode: 'double_opt_in', via: 'web_form' } });
    await audit(tx, { tenantId: tenant.id, action: 'consent.recorded', decision: 'granted', actorType: 'system', actorEmail: row.email, subscriberId: person.id, subjectType: 'consent_record', subjectId: consentId, at });
  }

  if (row.coming_back && row.form_status !== 'deleted') await chooseAgain(tx, { tenant, subscriberId: person!.id, offer: row.coming_back,
    fromAddress: input.fromAddress.trim(), dmarc: input.dmarc, inboundMessageId: input.inboundMessageId, words: input.rawText, at });
  const waiting = await applyDetails(tx, tenant.id, row, person!.id, at);
  await tx.query(
    `UPDATE signup_form_submissions SET state = 'confirmed', decided_at = $3, subscriber_id = $4, waiting_groups = $5::uuid[], display_name = NULL, field_values = NULL, ip = NULL
      WHERE tenant_id = $1 AND id = $2`, [tenant.id, row.id, at, person!.id, waiting]);
  if (waiting.length > 0) await queue.enqueue(tx, { kind: 'join_form_groups', tenantId: tenant.id, payload: { submissionId: row.id }, delayMs: WAIT_MS });
  // Hashes only, in a job: the counters belong to the platform, not to this account.
  if (joining && !row.is_test) await queue.enqueue(tx, { kind: 'credit_form_yes', tenantId: tenant.id, payload: yesFrom(row.email, row.ip), idempotencyKey: `form-yes:${row.id}` });
  if (joining) await sendWelcome(tx, queue, tenant, person!, at);
  else await audit(tx, { ...from, action: 'signup_form.details_confirmed', decision: 'accepted', subscriberId: person!.id });
  return { kind: joining ? 'activated' : 'details_saved' };
}

async function recordFormConsent(tx: Tx, input: FormConfirmInput, row: Row, subscriberId: string): Promise<string | null> {
  const when = (d: Date): string => { const { date, time } = formatIsraeliDateTime(d); return `${date} ${time}`; };
  const text = consentEvidenceText({ consent: row.content.consent, tick: row.content.consentTick, form: row.form_name, version: row.form_version, sentAt: when(row.submitted_at), ip: row.ip,
    mailedConsent: row.mailed_consent, mailedAt: row.mailed_at ? when(row.mailed_at) : null });
  const r = await tx.query<{ id: string }>(
    `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, request_kind, signup_form_id, signup_form_version,
        requested_at, request_from_address, request_dmarc, request_raw_text,
        confirmed_at, confirmation_inbound_message_id, confirmation_from_address, confirmation_dmarc, confirmation_raw_text, retain_until, trust_basis)
     VALUES ($1,$2,$3::citext,'confirmed','double_opt_in','web_form',$4,$5, $6,$3::citext,'absent',$7, $8,$9,$10::citext,$11::auth_verdict,$12,$13,'dmarc_verified')
     ON CONFLICT (tenant_id, subscriber_id) WHERE state = 'confirmed' AND revoked_at IS NULL DO NOTHING RETURNING id`,
    [input.tenant.id, subscriberId, row.email, row.form_id, row.form_version, row.submitted_at, text,
     input.at, input.inboundMessageId, input.fromAddress.trim(), input.dmarc, input.rawText, retainUntil(input.at, input.consentRetentionYears)]);
  return r.rows[0]?.id ?? null;
}

/**
 * Fills what is empty; what is known stays (see the header). Returns the groups that have to wait.
 * A form that was DELETED since: the person's own "yes" still puts them on the list, but not in its groups, which the owner
 * took away with it. An archived form only stopped asking, so its groups still count. */
async function applyDetails(tx: Tx, tenantId: string, row: Row, subscriberId: string, at: Date): Promise<string[]> {
  if (row.display_name !== null) await tx.query(`UPDATE subscribers SET display_name = $3, name_from_form = true WHERE tenant_id = $1 AND id = $2 AND coalesce(display_name, '') = ''`, [tenantId, subscriberId, row.display_name]);
  const defs = new Map((await fieldDefs(tx, tenantId)).map((d) => [d.id, d.kind]));
  const values = Object.entries(row.field_values?.fields ?? {}).filter(([id]) => defs.has(id));
  if (values.length > 0) await writeValues(tx, tenantId, values.map(([fieldId, value]) => ({ subscriberId, fieldId, kind: defs.get(fieldId)!, value })), at, { fromForm: true });
  if (row.form_status === 'deleted') return [];
  // A topic they left, and that this "כן" did not bring back, is not rejoined by a form either.
  const out = await leftOut(tx, tenantId, subscriberId);
  return joinGroups(tx, tenantId, subscriberId, [...row.content.groupIds, ...(row.field_values?.groups ?? [])].filter((id) => !out.has(id)), row.form_id, at);
}

/**
 * A mailing scheduled to a group stops when the group changes after the owner reviewed it (`broadcast/audience.ts`). A stranger's
 * sign-up must not be able to stop a mailing, so such a group is joined after it has gone out. (A PAUSED one holds nobody back: resuming it asks the owner to look again anyway,
 * and one left paused for good would keep people out for good.)
 */
const WAIT_MS = 15 * 60_000;
async function joinGroups(tx: Tx, tenantId: string, subscriberId: string, ids: readonly string[], formId: string, at: Date): Promise<string[]> {
  if (ids.length === 0) return [];
  // The lock is the one the scheduling of a mailing takes, so "is one waiting?" cannot change under us.
  const open = await tx.query<{ id: string; held: boolean }>(
    `SELECT g.id, EXISTS (SELECT 1 FROM broadcasts b WHERE b.tenant_id = g.tenant_id AND b.audience_group_id = g.id AND b.status IN ('scheduled', 'sending')
        AND b.materialized_at IS NULL AND b.scheduled_membership_version IS NOT NULL) AS held
       FROM groups g WHERE g.tenant_id = $1 AND g.id = ANY($2::uuid[]) AND g.archived_at IS NULL AND g.owner_saved_at IS NOT NULL AND g.rule IS NULL
      ORDER BY g.id FOR UPDATE OF g`, [tenantId, ids]);
  const now = open.rows.filter((g) => !g.held).map((g) => g.id);
  if (now.length > 0) await tx.query(
    `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, source_ref, added_at)
     SELECT $1, g, $3, 'form', $4, $5 FROM unnest($2::uuid[]) g ON CONFLICT DO NOTHING`, [tenantId, now, subscriberId, formId, at]);
  return open.rows.filter((g) => g.held).map((g) => g.id);
}

export async function joinWaitingGroups(tx: Tx, queue: Queue, tenantId: string, submissionId: string, at: Date): Promise<void> {
  const row = (await tx.query<{ form_id: string; subscriber_id: string | null; waiting_groups: string[]; status: string | null }>(
    `SELECT s.form_id, s.subscriber_id, s.waiting_groups, CASE WHEN f.status = 'deleted' THEN NULL ELSE p.status::text END AS status FROM signup_form_submissions s
       JOIN signup_forms f ON f.tenant_id = s.tenant_id AND f.id = s.form_id
       LEFT JOIN subscribers p ON p.tenant_id = s.tenant_id AND p.id = s.subscriber_id
      WHERE s.tenant_id = $1 AND s.id = $2 AND cardinality(s.waiting_groups) > 0 FOR UPDATE OF s`, [tenantId, submissionId])).rows[0];
  if (!row) return;
  // They left in the meantime, or the form was deleted: nothing to join.
  const still = row.subscriber_id && row.status === 'ACTIVE' ? await joinGroups(tx, tenantId, row.subscriber_id, row.waiting_groups, row.form_id, at) : [];
  await tx.query(`UPDATE signup_form_submissions SET waiting_groups = $3::uuid[] WHERE tenant_id = $1 AND id = $2`, [tenantId, submissionId, still]);
  if (still.length > 0) await queue.enqueue(tx, { kind: 'join_form_groups', tenantId, payload: { submissionId }, delayMs: WAIT_MS });
}

/** Every open request for this person ends, whichever way their address was spelled. The address stays on the row until `DECLINE_DAYS`, which is what keeps the next form from asking again. */
export async function declineOpen(tx: Tx, tenantId: string, email: string, at: Date): Promise<number> {
  const r = await tx.query(
    `UPDATE signup_form_submissions SET state = 'declined', decided_at = $3, expires_at = $4, display_name = NULL, field_values = NULL, ip = NULL
      WHERE tenant_id = $1 AND address_key = $2 AND state IN ('received', 'mailed')`,
    [tenantId, countedAddress(email), at, new Date(at.getTime() + DECLINE_DAYS * 86_400_000)]);
  return r.rowCount ?? 0;
}

async function clarifyOnce(tx: Tx, queue: Queue, input: FormConfirmInput, row: Row): Promise<FormConfirmOutcome> {
  if (row.clarified_at) return { kind: 'clarification_suppressed' };
  await tx.query(`UPDATE signup_form_submissions SET clarified_at = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenant.id, row.id, input.at]);
  await enqueueMail(tx, queue, {
    templateId: 'confirm_clarification', to: row.email, tenantId: input.tenant.id, replyTo: { kind: 'confirm', token: input.token },
    at: input.at.toISOString(), params: {},
  }, { idempotencyKey: `clarify-form:${row.id}` });
  await audit(tx, { tenantId: input.tenant.id, action: 'subscribe.clarification_sent', decision: 'accepted', actorType: 'system', actorEmail: row.email,
    subjectType: 'signup_form', subjectId: row.form_id, inboundMessageId: input.inboundMessageId, at: input.at, detail: { reading: readReply(input.rawText) } });
  return { kind: 'clarification_queued' };
}

/** The sweep: nobody answered in time, or the time for remembering an answer is over. What was typed goes; the numbers stay. */
export async function sweepSubmissions(tx: Tx, tenantId: string, at: Date): Promise<number> {
  const r = await tx.query(
    `UPDATE signup_form_submissions SET state = CASE WHEN state IN ('received', 'mailed') THEN 'expired'::signup_state ELSE state END, ${WIPE}
      WHERE tenant_id = $1 AND expires_at <= $2 AND email IS NOT NULL`, [tenantId, at]);
  return r.rowCount ?? 0;
}
