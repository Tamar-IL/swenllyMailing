/**
 * apps/api/src/domain/forms/submit.ts: from what a stranger typed on the web to one question by mail.
 *
 * A SUBMISSION NEVER MAKES ANYONE ACTIVE and changes nothing about anybody. It writes one row of its own and a job. The
 * page's answer is the same, and takes the same time, whether the address is known, unsubscribed, blocked, asked too often or
 * new, because nothing about the address decides anything before the answer goes out. The job looks, and mails or drops. The person's own
 * verified reply (`confirm.ts`) is what joins them, whatever this account does with MAILED sign-ups (single opt-in included).
 */
import { comingBack, leftOut } from '../preferences/service.ts';
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { mintToken } from '../../lib/ids.ts';
import { audit } from '../audit/log.ts';
import { isImportedUnconfirmed } from '../import/batches.ts';
import { cleanName, normaliseEmail } from '../import/normalise.ts';
import { enqueueMail } from '../mail/send.ts';
import { parseFieldValue, type FieldKind } from '../people/values.ts';
import { isPlatformDomainAddress } from '../subscribe/subscribe.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import { closeIfUnwanted } from './health.ts';
import { countedAddress } from './limits.ts';
import type { FormContent } from './model.ts';
import { choiceInput, fieldInput, type FormProblem } from './render.ts';
import type { Typed } from './stamp.ts';

export const NAME_MAX = 100;
/** How many unanswered questions one address may have from one account. After that it is asked nothing until they run out. */
export const MAX_UNANSWERED = 3;
/**
 * For this long a form does not ask somebody who said "I did not ask", nor somebody who LEFT the list, whichever way (the word,
 * one click, the owner's screen), under any spelling of their address. Writing to the sign-up address themselves always works.
 */
export const DECLINE_DAYS = 180;

/** The consent sentence for the mail: without links, which no mail of ours carries. What this returns is what the evidence quotes. */
export const mailedConsent = (c: FormContent): string => c.consent.replace(/https?:\/\/\S*/gi, '').replace(/[ \t]+/g, ' ').trim();

export type ReadSubmission = { ok: true; typed: Typed } | { ok: false; problems: FormProblem[] };

/** The posted fields against the version that was shown. Unknown names are ignored; every value is parsed to its canonical form. */
export function readSubmission(body: URLSearchParams, c: FormContent, kinds: ReadonlyMap<string, FieldKind>): ReadSubmission {
  const problems: FormProblem[] = [];
  const get = (k: string): string => body.get(k) ?? '';
  const email = normaliseEmail(get('email'));
  if (!email.ok) problems.push({ kind: 'email' });
  let name: string | null = null;
  const fields: Record<string, string> = {};
  for (const f of c.fields) {
    if (f.kind === 'name') {
      name = cleanName(get('name'), NAME_MAX + 1);
      if (name !== null && name.length > NAME_MAX) problems.push({ kind: 'too_long', label: f.label });
      if (name === null && f.required) problems.push({ kind: 'missing', label: f.label });
      continue;
    }
    const kind = kinds.get(f.fieldId);
    if (!kind) continue;                                    // deleted since the page was made: not asked, not kept
    const v = parseFieldValue(kind, get(fieldInput(f.fieldId)));
    if (!v.ok) problems.push({ kind: v.problem, label: f.label });
    else if (v.value === null) { if (f.required) problems.push({ kind: 'missing', label: f.label }); }
    else fields[f.fieldId] = v.value;
  }
  if (c.consentTick && get('consent') !== '1') problems.push({ kind: 'consent' });
  if (problems.length > 0 || !email.ok) return { ok: false, problems };
  const groups = (c.choice?.options ?? []).filter((o) => get(choiceInput(o.groupId)) === '1').map((o) => o.groupId);
  return { ok: true, typed: { email: email.email, name, fields, groups } };
}

export async function storeSubmission(
  tx: Tx, queue: Queue, input: { tenant: TenantRow; formId: string; version: number; typed: Typed; ip: string; at: Date; ttlDays: number; overAddress: boolean },
): Promise<string> {
  const { tenant, typed, at } = input;
  const r = await tx.query<{ id: string }>(
    `INSERT INTO signup_form_submissions (tenant_id, form_id, form_version, is_test, email, display_name, field_values, ip, confirm_token, submitted_at, expires_at)
     VALUES ($1,$2,$3,$4,$5::citext,$6,$7::jsonb,$8::inet,$9,$10,$11) RETURNING id`,
    [tenant.id, input.formId, input.version, typed.email === tenant.ownerEmail.toLowerCase(), typed.email, typed.name,
     JSON.stringify({ fields: typed.fields, groups: typed.groups }), input.ip, mintToken(), at, new Date(at.getTime() + input.ttlDays * 86_400_000)]);
  const id = r.rows[0]!.id;
  // The id only: what was typed stays out of the queue.
  await queue.enqueue(tx, { kind: 'process_form_signup', tenantId: tenant.id, payload: { submissionId: id, ...(input.overAddress ? { overAddress: true } : {}) }, idempotencyKey: `form-signup:${id}` });
  return id;
}

export type DropReason = 'suppressed' | 'bounced' | 'platform_domain' | 'declined_before' | 'left' | 'already_invited' | 'too_many_unanswered' | 'over_address' | 'form_closed';

/** Everything recipient-typed goes; the row stays as a number in the owner's counts. */
export const WIPE = `email = NULL, display_name = NULL, field_values = NULL, ip = NULL, confirm_token = NULL`;

/** Refusals look at every spelling of the address (`address_key`, 0403). A refusal is all it is used for. */
async function whyNot(tx: Tx, tenant: TenantRow, s: { id: string; email: string; formStatus: string; at: Date }, platformMailDomain: string): Promise<DropReason | null> {
  if (s.formStatus !== 'active') return 'form_closed';
  if (isPlatformDomainAddress(s.email, platformMailDomain)) return 'platform_domain';
  const r = (await tx.query<{ suppressed: boolean; bounced: boolean; left: boolean; declined: boolean; mailed: number }>(
    `SELECT EXISTS (SELECT 1 FROM suppressions WHERE tenant_id = $1 AND address_key = $2 AND permanent) AS suppressed,
            EXISTS (SELECT 1 FROM suppressions WHERE tenant_id = $1 AND address_key = $2 AND reason = 'hard_bounce') AS bounced,
            EXISTS (SELECT 1 FROM subscribers WHERE tenant_id = $1 AND address_key = $2 AND ((status <> 'ACTIVE' AND unsubscribed_at > $4) OR (status = 'UNSUBSCRIBED' AND unsubscribed_at IS NULL AND updated_at > $4)))
              -- Left, asked by mail to come back, and never confirmed: the row was swept, and only this says that they had left.
              OR EXISTS (SELECT 1 FROM suppressions x WHERE x.tenant_id = $1 AND x.address_key = $2 AND x.reason = 'unsubscribe'
                   AND NOT EXISTS (SELECT 1 FROM subscribers p WHERE p.tenant_id = x.tenant_id AND p.email = x.email)) AS left,
            EXISTS (SELECT 1 FROM signup_form_submissions WHERE tenant_id = $1 AND address_key = $2 AND id <> $3 AND state = 'declined') AS declined,
            (SELECT count(*)::int FROM signup_form_submissions WHERE tenant_id = $1 AND address_key = $2 AND id <> $3 AND state = 'mailed') AS mailed`,
    [tenant.id, countedAddress(s.email), s.id, new Date(s.at.getTime() - DECLINE_DAYS * 86_400_000)])).rows[0]!;
  if (r.suppressed) return 'suppressed';
  if (r.bounced) return 'bounced';
  if (r.left) return 'left';
  // Somebody the owner brought from a file gets one mail and no second (`mail/send.ts` would refuse it and raise an alarm).
  if (await isImportedUnconfirmed(tx, tenant.id, s.email)) return 'already_invited';
  if (r.declined) return 'declined_before';
  if (r.mailed >= MAX_UNANSWERED) return 'too_many_unanswered';
  return null;
}

/**
 * For somebody who is ACTIVE under this very address: would a "כן" still add something, a topic or a detail. Only that: WHAT was
 * typed or ticked is not said and stays out of the queue, because a stranger may have done it. `null`: not on the list.
 */
async function whatIsNew(tx: Tx, tenantId: string, row: { email: string; display_name: string | null; field_values: Typed | null; content: FormContent }): Promise<'topics' | 'details' | 'nothing' | null> {
  const p = (await tx.query<{ id: string }>(`SELECT id FROM subscribers WHERE tenant_id = $1 AND email = $2::citext AND status = 'ACTIVE'`, [tenantId, row.email])).rows[0];
  if (!p) return null;
  const out = await leftOut(tx, tenantId, p.id);
  const topics = await tx.query(
    `SELECT 1 FROM groups g WHERE g.tenant_id = $1 AND g.id = ANY($2::uuid[]) AND g.archived_at IS NULL AND g.owner_saved_at IS NOT NULL AND g.rule IS NULL
        AND NOT EXISTS (SELECT 1 FROM group_members m WHERE m.tenant_id = g.tenant_id AND m.group_id = g.id AND m.subscriber_id = $3) LIMIT 1`,
    [tenantId, [...row.content.groupIds, ...(row.field_values?.groups ?? [])].filter((id) => !out.has(id)), p.id]);
  if (topics.rows.length > 0) return 'topics';
  return row.display_name !== null || Object.keys(row.field_values?.fields ?? {}).length > 0 ? 'details' : 'nothing';
}

/** The job. Runs once per submission: the row lock and the state decide. */
export async function processSignup(
  tx: Tx, queue: Queue, input: { tenant: TenantRow; submissionId: string; overAddress?: boolean; at: Date; platformMailDomain: string; ttlDays: number },
): Promise<'mailed' | DropReason | 'gone'> {
  const { tenant, at } = input;
  const row = (await tx.query<{ id: string; email: string; confirm_token: string; form_id: string; submitted_at: Date; is_test: boolean; content: FormContent; display_name: string | null; field_values: Typed | null }>(
    `SELECT s.id, s.email::text AS email, s.confirm_token, s.form_id, s.submitted_at, s.is_test, s.display_name, s.field_values, v.content FROM signup_form_submissions s
       JOIN signup_form_versions v ON v.tenant_id = s.tenant_id AND v.form_id = s.form_id AND v.version = s.form_version
      WHERE s.tenant_id = $1 AND s.id = $2 AND s.state = 'received' FOR UPDATE OF s`, [tenant.id, input.submissionId])).rows[0];
  if (!row) return 'gone';
  // Two requests for one person at the same moment would each see no other: they take turns.
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext('form-signup:' || $1 || ':' || $2))`, [tenant.id, countedAddress(row.email)]);
  const form = (await tx.query<{ status: string }>(`SELECT status::text AS status FROM signup_forms WHERE tenant_id = $1 AND id = $2`, [tenant.id, row.form_id])).rows[0]!;
  const reason = await whyNot(tx, tenant, { id: row.id, email: row.email, formStatus: form.status, at }, input.platformMailDomain)
    ?? (input.overAddress ? 'over_address' : null)
    // Last: only a mail that would really go is a reason to look at how the ones before it were received.
    ?? (!row.is_test && await closeIfUnwanted(tx, queue, tenant, row.form_id, at) ? 'form_closed' : null);
  const base = { tenantId: tenant.id, actorType: 'system' as const, subjectType: 'signup_form', subjectId: row.form_id, at };
  if (reason) {
    await tx.query(`UPDATE signup_form_submissions SET state = 'dropped', decided_at = $3, ${WIPE} WHERE tenant_id = $1 AND id = $2`, [tenant.id, row.id, at]);
    await audit(tx, { ...base, action: 'signup_form.request_dropped', decision: 'dropped', detail: { reason } });
    return reason;
  }
  const consentText = mailedConsent(row.content);
  // On the list already: told so, instead of being asked to join. Under the same limits, because the row is the same row. The
  // owner trying their own form still gets what a new reader gets.
  const known = row.is_test ? null : await whatIsNew(tx, tenant.id, row);
  // Left-out topics among what was ticked are named in the mail, and only what is named can come back.
  const member = known === null ? null : (await tx.query<{ id: string }>(`SELECT id FROM subscribers WHERE tenant_id = $1 AND email = $2::citext`, [tenant.id, row.email])).rows[0]!;
  const offer = member ? await comingBack(tx, tenant, member.id, row.field_values?.groups ?? []) : null;
  await tx.query(`UPDATE signup_form_submissions SET state = 'mailed', mailed_at = $3, mailed_consent = $4, already_member = $5, coming_back = $6::jsonb WHERE tenant_id = $1 AND id = $2`,
    [tenant.id, row.id, at, consentText, known !== null, offer ? JSON.stringify(offer) : null]);
  if (known) await enqueueMail(tx, queue, {
    templateId: 'form_already_member', to: row.email, tenantId: tenant.id, replyTo: { kind: 'confirm', token: row.confirm_token },
    at: row.submitted_at.toISOString(), params: { reason: known, ...(offer ? { comingBack: offer.topics.map((t) => t.name) } : {}) },
  }, { idempotencyKey: `form-confirm:${row.id}` });
  else await enqueueMail(tx, queue, {
    templateId: 'form_confirmation', to: row.email, tenantId: tenant.id, replyTo: { kind: 'confirm', token: row.confirm_token },
    at: row.submitted_at.toISOString(), params: { pendingTtlDays: input.ttlDays, consentText },
  }, { idempotencyKey: `form-confirm:${row.id}` });
  await audit(tx, { ...base, action: 'signup_form.request_mailed', decision: 'accepted', ...(known ? { detail: { alreadyMember: true } } : {}) });
  return 'mailed';
}
