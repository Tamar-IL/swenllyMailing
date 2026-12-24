/**
 * apps/api/src/domain/forms/submit.ts: from what a stranger typed on the web to one question by mail.
 *
 * A SUBMISSION NEVER MAKES ANYONE ACTIVE and changes nothing about anybody. It writes one row of its own and a job. The
 * page's answer is the same, and takes the same time, whether the address is known, unsubscribed, blocked or new, because
 * nothing about the address is looked up before the answer goes out. The job looks, and mails or drops. The person's own
 * verified reply (`confirm.ts`) is what joins them, whatever this account does with MAILED sign-ups (single opt-in included).
 */
import type { Tx } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { mintToken } from '../../lib/ids.ts';
import { audit } from '../audit/log.ts';
import { isImportedUnconfirmed } from '../import/batches.ts';
import { cleanName, normaliseEmail } from '../import/normalise.ts';
import { enqueueMail } from '../mail/send.ts';
import { parseFieldValue, type FieldKind } from '../people/values.ts';
import { hasPermanentSuppression, isPlatformDomainAddress } from '../subscribe/subscribe.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import type { FormContent } from './model.ts';
import { choiceInput, fieldInput, type FormProblem } from './render.ts';
import type { Typed } from './stamp.ts';

export const NAME_MAX = 100;
/** How many unanswered questions one address may have from one account. After that it is asked nothing until they run out. */
export const MAX_UNANSWERED = 3;
/** Somebody who said "I did not ask" (or "remove me") is not asked again through a form for this long. Writing to us themselves still works. */
export const DECLINE_DAYS = 180;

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
  tx: Tx, queue: Queue, input: { tenant: TenantRow; formId: string; version: number; typed: Typed; ip: string; at: Date; ttlDays: number },
): Promise<string> {
  const { tenant, typed, at } = input;
  const r = await tx.query<{ id: string }>(
    `INSERT INTO signup_form_submissions (tenant_id, form_id, form_version, is_test, email, display_name, field_values, ip, confirm_token, submitted_at, expires_at)
     VALUES ($1,$2,$3,$4,$5::citext,$6,$7::jsonb,$8::inet,$9,$10,$11) RETURNING id`,
    [tenant.id, input.formId, input.version, typed.email === tenant.ownerEmail.toLowerCase(), typed.email, typed.name,
     JSON.stringify({ fields: typed.fields, groups: typed.groups }), input.ip, mintToken(), at, new Date(at.getTime() + input.ttlDays * 86_400_000)]);
  const id = r.rows[0]!.id;
  // The id only: what was typed stays out of the queue.
  await queue.enqueue(tx, { kind: 'process_form_signup', tenantId: tenant.id, payload: { submissionId: id }, idempotencyKey: `form-signup:${id}` });
  return id;
}

export type DropReason = 'suppressed' | 'bounced' | 'platform_domain' | 'declined_before' | 'already_invited' | 'too_many_unanswered' | 'form_closed';

/** Everything recipient-typed goes; the row stays as a number in the owner's counts. */
export const WIPE = `email = NULL, display_name = NULL, field_values = NULL, ip = NULL, confirm_token = NULL`;

async function whyNot(tx: Tx, tenant: TenantRow, s: { id: string; email: string; formStatus: string }, platformMailDomain: string): Promise<DropReason | null> {
  if (s.formStatus !== 'active') return 'form_closed';
  if (isPlatformDomainAddress(s.email, platformMailDomain)) return 'platform_domain';
  if (await hasPermanentSuppression(tx, tenant.id, s.email)) return 'suppressed';
  const bounced = await tx.query(`SELECT 1 FROM suppressions WHERE tenant_id = $1 AND email = $2::citext AND reason = 'hard_bounce'`, [tenant.id, s.email]);
  if ((bounced.rowCount ?? 0) > 0) return 'bounced';
  // Somebody the owner brought from a file gets one mail and no second (`mail/send.ts` would refuse it and raise an alarm).
  if (await isImportedUnconfirmed(tx, tenant.id, s.email)) return 'already_invited';
  const other = await tx.query<{ state: string; n: string }>(
    `SELECT state::text AS state, count(*)::text AS n FROM signup_form_submissions
      WHERE tenant_id = $1 AND email = $2::citext AND id <> $3 AND state IN ('declined', 'mailed') GROUP BY state`, [tenant.id, s.email, s.id]);
  const n = (state: string): number => Number(other.rows.find((r) => r.state === state)?.n ?? 0);
  if (n('declined') > 0) return 'declined_before';
  if (n('mailed') >= MAX_UNANSWERED) return 'too_many_unanswered';
  return null;
}

/** The job. Runs once per submission: the row lock and the state decide. */
export async function processSignup(
  tx: Tx, queue: Queue, input: { tenant: TenantRow; submissionId: string; at: Date; platformMailDomain: string; ttlDays: number },
): Promise<'mailed' | DropReason | 'gone'> {
  const { tenant, at } = input;
  const row = (await tx.query<{ id: string; email: string; confirm_token: string; form_id: string; submitted_at: Date }>(
    `SELECT id, email::text AS email, confirm_token, form_id, submitted_at FROM signup_form_submissions
      WHERE tenant_id = $1 AND id = $2 AND state = 'received' FOR UPDATE`, [tenant.id, input.submissionId])).rows[0];
  if (!row) return 'gone';
  // Two requests for one address at the same moment would each see no other: they take turns.
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext('form-signup:' || $1 || ':' || $2))`, [tenant.id, row.email]);
  const form = (await tx.query<{ status: string }>(`SELECT status::text AS status FROM signup_forms WHERE tenant_id = $1 AND id = $2`, [tenant.id, row.form_id])).rows[0]!;
  const reason = await whyNot(tx, tenant, { id: row.id, email: row.email, formStatus: form.status }, input.platformMailDomain);
  const base = { tenantId: tenant.id, actorType: 'system' as const, subjectType: 'signup_form', subjectId: row.form_id, at };
  if (reason) {
    await tx.query(`UPDATE signup_form_submissions SET state = 'dropped', decided_at = $3, ${WIPE} WHERE tenant_id = $1 AND id = $2`, [tenant.id, row.id, at]);
    await audit(tx, { ...base, action: 'signup_form.request_dropped', decision: 'dropped', detail: { reason } });
    return reason;
  }
  await tx.query(`UPDATE signup_form_submissions SET state = 'mailed', mailed_at = $3 WHERE tenant_id = $1 AND id = $2`, [tenant.id, row.id, at]);
  await enqueueMail(tx, queue, {
    templateId: 'form_confirmation', to: row.email, tenantId: tenant.id, replyTo: { kind: 'confirm', token: row.confirm_token },
    at: row.submitted_at.toISOString(), params: { pendingTtlDays: input.ttlDays },
  }, { idempotencyKey: `form-confirm:${row.id}` });
  await audit(tx, { ...base, action: 'signup_form.request_mailed', decision: 'accepted' });
  return 'mailed';
}
