/**
 * apps/api/src/domain/forms/service.ts: the owner's side of sign-up forms.
 *
 * The owner writes in a working copy; readers see the last PUBLISHED version, which never changes. So a half-written
 * sentence is never public, and every consent record can name the exact words that were on the page.
 */
import type { Tx } from '../../db/pool.ts';
import { copyName } from '../../i18n/forms.he.ts';
import { mintToken } from '../../lib/ids.ts';
import { audit, type AuditAction } from '../audit/log.ts';
import { readBrand } from '../brand/service.ts';
import { GroupError } from '../groups/service.ts';
import { fieldDefs } from '../people/fields.ts';
import { findPictures } from '../pictures/service.ts';
import type { PauseReason } from './health.ts';
import { contentFrom, isDesignId } from './designs.ts';
import { complete, fieldIdsOf, FORM_LIMITS, groupsOf, missingForPublish, parseContent, parseFormName, type FormContent, type FormKind } from './model.ts';

export const MAX_FORMS = 50;
export type FormStatus = 'draft' | 'active' | 'paused' | 'archived';
export type FormCounts = {
  /** Every request, tests and people who were on the list already aside. The rest add up to it. */
  requests: number; confirmed: number; waiting: number; declined: number; expired: number;
  /** Not mailed: blocked, dead or already asked too often. One number, so it says nothing about anybody. */
  notSent: number;
  /** Requests by people who were on the list already. Not among `requests`: the form did not bring them. */
  existing: number;
};
export type FormSummary = {
  id: string; name: string; status: FormStatus; token: string; version: number | null; unpublishedChanges: boolean;
  createdAt: string; updatedAt: string; lastRequestAt: string | null; counts: FormCounts;
  /** Something readers are asked for, or a group they join, no longer exists (or cannot be joined). */
  attention: ('group_gone' | 'field_gone')[];
  /** It closed itself (`health.ts`), and why. */
  pausedReason: PauseReason | null;
  /** Of the working copy: what the owner is making. */
  kind: FormKind;
};
export type FormView = FormSummary & { content: FormContent; rev: number; missing: string[] };

type Row = {
  id: string; name: string; status: FormStatus; token: string; version: number | null; draft: FormContent; draft_rev: number; published_rev: number | null;
  created_at: Date; updated_at: Date; paused_reason: PauseReason | null; content: FormContent | null; last_at: Date | null;
  requests: string; confirmed: string; waiting: string; declined: string; expired: string; dropped: string; existing: string;
};

async function rows(tx: Tx, tenantId: string, id: string | null): Promise<Row[]> {
  return (await tx.query<Row>(
    `SELECT f.id, f.name::text AS name, f.status::text AS status, f.token, f.version, f.draft, f.draft_rev, f.published_rev, f.created_at, f.updated_at, f.paused_reason, v.content,
            max(s.submitted_at) AS last_at, count(s.id) FILTER (WHERE NOT s.already_member)::text AS requests, count(*) FILTER (WHERE s.already_member)::text AS existing,
            count(*) FILTER (WHERE NOT s.already_member AND s.state = 'confirmed')::text AS confirmed, count(*) FILTER (WHERE NOT s.already_member AND s.state IN ('received', 'mailed'))::text AS waiting,
            count(*) FILTER (WHERE NOT s.already_member AND s.state = 'declined')::text AS declined, count(*) FILTER (WHERE NOT s.already_member AND s.state = 'expired')::text AS expired,
            count(*) FILTER (WHERE NOT s.already_member AND s.state = 'dropped')::text AS dropped
       FROM signup_forms f
       LEFT JOIN signup_form_versions v ON v.tenant_id = f.tenant_id AND v.form_id = f.id AND v.version = f.version
       LEFT JOIN signup_form_submissions s ON s.tenant_id = f.tenant_id AND s.form_id = f.id AND NOT s.is_test
      WHERE f.tenant_id = $1 AND f.status <> 'deleted' AND ($2::uuid IS NULL OR f.id = $2::uuid)
      GROUP BY f.id, v.tenant_id, v.form_id, v.version ORDER BY f.created_at DESC, f.id`, [tenantId, id])).rows
    .map((r) => ({ ...r, draft: complete(r.draft), content: r.content ? complete(r.content) : null }));
}

type Usable = { groups: ReadonlySet<string>; fields: ReadonlySet<string> };
/** Groups a form may put people in: chosen by hand, saved, not archived. A smart group chooses its own members. */
async function usable(tx: Tx, tenantId: string): Promise<Usable> {
  const g = await tx.query<{ id: string }>(`SELECT id FROM groups WHERE tenant_id = $1 AND archived_at IS NULL AND owner_saved_at IS NOT NULL AND rule IS NULL`, [tenantId]);
  return { groups: new Set(g.rows.map((r) => r.id)), fields: new Set((await fieldDefs(tx, tenantId)).map((d) => d.id)) };
}

const attentionOf = (c: FormContent | null, u: Usable): FormSummary['attention'] => (c === null ? [] : [
  ...(groupsOf(c).some((g) => !u.groups.has(g)) ? ['group_gone' as const] : []),
  ...(fieldIdsOf(c).some((f) => !u.fields.has(f)) ? ['field_gone' as const] : []),
]);

const toSummary = (r: Row, u: Usable): FormSummary => ({
  id: r.id, name: r.name, status: r.status, token: r.token, version: r.version, unpublishedChanges: r.version !== null && r.published_rev !== r.draft_rev,
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), lastRequestAt: r.last_at?.toISOString() ?? null,
  counts: { requests: Number(r.requests), confirmed: Number(r.confirmed), waiting: Number(r.waiting), declined: Number(r.declined), expired: Number(r.expired), notSent: Number(r.dropped), existing: Number(r.existing) },
  attention: attentionOf(r.content, u), pausedReason: r.paused_reason, kind: r.draft.place.kind,
});

export async function listForms(tx: Tx, tenantId: string): Promise<FormSummary[]> {
  const u = await usable(tx, tenantId);
  return (await rows(tx, tenantId, null)).map((r) => toSummary(r, u));
}

export async function getForm(tx: Tx, tenantId: string, id: string): Promise<FormView | null> {
  const r = (await rows(tx, tenantId, id))[0];
  if (!r) return null;
  const u = await usable(tx, tenantId);
  const s = toSummary(r, u);
  // The editor shows what is wrong with the copy being edited, not with the one that is live.
  return { ...s, attention: attentionOf(r.draft, u), content: r.draft, rev: r.draft_rev, missing: missingForPublish(r.draft) };
}

type Who = { tenantId: string; userId: string; at: Date };
const log = (tx: Tx, w: Who, action: AuditAction, id: string, detail: Record<string, unknown> = {}): Promise<void> =>
  audit(tx, { tenantId: w.tenantId, action, decision: 'accepted', actorType: 'user', actorUserId: w.userId, subjectType: 'signup_form', subjectId: id, at: w.at, detail });

/** `false` = no such form. */
const lock = async (tx: Tx, tenantId: string, id: string): Promise<{ status: FormStatus; name: string; version: number | null; draft: FormContent; draft_rev: number; published_rev: number | null } | null> =>
  (await tx.query<{ status: FormStatus; name: string; version: number | null; draft: FormContent; draft_rev: number; published_rev: number | null }>(
    `SELECT status::text AS status, name::text AS name, version, draft, draft_rev, published_rev FROM signup_forms WHERE tenant_id = $1 AND id = $2 AND status <> 'deleted' FOR UPDATE`, [tenantId, id])).rows.map((r) => ({ ...r, draft: complete(r.draft) }))[0] ?? null;

/** Two tabs giving one name at once take turns, instead of the second meeting the unique index as an error page. */
const namesLock = (tx: Tx, tenantId: string): Promise<unknown> => tx.query(`SELECT pg_advisory_xact_lock(hashtext('signup_forms:' || $1))`, [tenantId]);

async function insertForm(tx: Tx, w: Who, name: string, content: FormContent): Promise<string> {
  await namesLock(tx, w.tenantId);
  const n = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM signup_forms WHERE tenant_id = $1 AND status <> 'deleted'`, [w.tenantId]);
  if (Number(n.rows[0]!.n) >= MAX_FORMS) throw new GroupError(409, 'form_limit', { max: MAX_FORMS });
  const taken = await tx.query(`SELECT 1 FROM signup_forms WHERE tenant_id = $1 AND name = $2::citext AND status <> 'deleted'`, [w.tenantId, name]);
  if ((taken.rowCount ?? 0) > 0) throw new GroupError(409, 'form_name_taken');
  const r = await tx.query<{ id: string }>(
    `INSERT INTO signup_forms (tenant_id, name, token, draft, created_by, created_at, updated_at) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$6) RETURNING id`,
    [w.tenantId, name, mintToken(), JSON.stringify(content), w.userId, w.at]);
  return r.rows[0]!.id;
}

export async function createForm(tx: Tx, w: Who & { business: string }, input: { name: unknown; design: unknown }): Promise<string> {
  const name = parseFormName(input.name);
  if (!isDesignId(input.design)) throw new GroupError(400, 'form_invalid', { field: 'design' });
  const { saved } = await readBrand(tx, w.tenantId);
  const id = await insertForm(tx, w, name, contentFrom(input.design, w.business, saved));
  await log(tx, w, 'signup_form.created', id, { design: input.design });
  return id;
}

/** The working copy of the original, unpublished, under a free name. Its people and numbers stay with the original. */
export async function duplicateForm(tx: Tx, w: Who, id: string): Promise<string | null> {
  await namesLock(tx, w.tenantId);
  const f = await lock(tx, w.tenantId, id);
  if (!f) return null;
  const names = new Set((await tx.query<{ name: string }>(`SELECT lower(name::text) AS name FROM signup_forms WHERE tenant_id = $1 AND status <> 'deleted'`, [w.tenantId])).rows.map((r) => r.name));
  let n = 1;
  const fit = (k: number): string => copyName(f.name.slice(0, FORM_LIMITS.name - 12).trim(), k);
  while (names.has(fit(n).toLowerCase())) n++;
  const copy = await insertForm(tx, w, fit(n), f.draft);
  await log(tx, w, 'signup_form.created', copy, { copyOf: id });
  return copy;
}

export async function renameForm(tx: Tx, w: Who, id: string, raw: unknown): Promise<boolean> {
  await namesLock(tx, w.tenantId);
  const f = await lock(tx, w.tenantId, id);
  if (!f) return false;
  const name = parseFormName(raw);
  if (f.name === name) return true;
  const taken = await tx.query(`SELECT 1 FROM signup_forms WHERE tenant_id = $1 AND name = $2::citext AND status <> 'deleted' AND id <> $3`, [w.tenantId, name, id]);
  if ((taken.rowCount ?? 0) > 0) throw new GroupError(409, 'form_name_taken');
  await tx.query(`UPDATE signup_forms SET name = $3, updated_at = $4 WHERE tenant_id = $1 AND id = $2`, [w.tenantId, id, name, w.at]);
  await log(tx, w, 'signup_form.renamed', id, { name, was: f.name });
  return true;
}

/** `rev` is the copy the screen started from: another tab's newer one is never overwritten. */
export async function saveDraft(tx: Tx, w: Who, id: string, raw: unknown, rev: unknown): Promise<{ rev: number; missing: string[] } | null> {
  const content = parseContent(raw);
  const f = await lock(tx, w.tenantId, id);
  if (!f) return null;
  if (rev !== f.draft_rev) throw new GroupError(409, 'form_changed_elsewhere');
  // The same lock a removal takes (`pictures/service.ts`): the picture is refused here, or it is seen as used there. One the form already had may stay.
  const picture = content.look.picture;
  if (picture !== null && picture !== f.draft.look.picture) {
    const row = (await findPictures(tx, w.tenantId, [picture], true)).get(picture);
    if (!row || row.deletedAt !== null) throw new GroupError(400, 'picture_not_found', { field: 'look.picture' });
  }
  const r = await tx.query<{ draft_rev: number }>(
    `UPDATE signup_forms SET draft = $3::jsonb, draft_rev = draft_rev + 1, updated_at = $4 WHERE tenant_id = $1 AND id = $2 RETURNING draft_rev`, [w.tenantId, id, JSON.stringify(content), w.at]);
  return { rev: r.rows[0]!.draft_rev, missing: missingForPublish(content) };
}

export async function publishForm(tx: Tx, w: Who, id: string, rev: unknown): Promise<boolean> {
  const f = await lock(tx, w.tenantId, id);
  if (!f) return false;
  // What goes out is the copy the owner was looking at.
  if (rev !== f.draft_rev) throw new GroupError(409, 'form_changed_elsewhere');
  if (f.status === 'archived') throw new GroupError(409, 'form_archived');
  const missing = missingForPublish(f.draft);
  if (missing.length > 0) throw new GroupError(409, 'form_incomplete', { missing });
  const gone = attentionOf(f.draft, await usable(tx, w.tenantId));
  if (gone.length > 0) throw new GroupError(409, gone[0]!);
  const status = f.status === 'draft' ? 'active' : f.status;
  if (f.version !== null && f.published_rev === f.draft_rev) return true;
  const version = (f.version ?? 0) + 1;
  await tx.query(`INSERT INTO signup_form_versions (tenant_id, form_id, version, content, created_by, created_at) VALUES ($1,$2,$3,$4::jsonb,$5,$6)`, [w.tenantId, id, version, JSON.stringify(f.draft), w.userId, w.at]);
  await tx.query(`UPDATE signup_forms SET version = $3, published_rev = draft_rev, status = $4::signup_form_status, updated_at = $5 WHERE tenant_id = $1 AND id = $2`, [w.tenantId, id, version, status, w.at]);
  await log(tx, w, 'signup_form.published', id, { version });
  return true;
}

export type StatusChange = 'pause' | 'resume' | 'archive' | 'restore';
export async function changeStatus(tx: Tx, w: Who, id: string, change: unknown): Promise<FormStatus | null> {
  const f = await lock(tx, w.tenantId, id);
  if (!f) return null;
  const to: FormStatus | undefined =
    change === 'pause' && f.status === 'active' ? 'paused'
    : change === 'resume' && f.status === 'paused' ? 'active'
    : change === 'archive' && f.status !== 'archived' ? 'archived'
    // Back from the archive it does not open by itself: the owner opens it.
    : change === 'restore' && f.status === 'archived' ? (f.version === null ? 'draft' : 'paused') : undefined;
  if (!to) throw new GroupError(409, 'form_status_unchanged', { status: f.status });
  await tx.query(`UPDATE signup_forms SET status = $3::signup_form_status, paused_reason = NULL, health_since = CASE WHEN $3 = 'active' THEN $4 ELSE health_since END, updated_at = $4 WHERE tenant_id = $1 AND id = $2`, [w.tenantId, id, to, w.at]);
  await log(tx, w, 'signup_form.status_changed', id, { from: f.status, to });
  return to;
}

/** Hidden for good; the versions stay, because consent records point at them. People who joined stay too, and a "yes" still on its way joins the list, without the form's groups. */
export async function deleteForm(tx: Tx, w: Who, id: string): Promise<boolean> {
  const f = await lock(tx, w.tenantId, id);
  if (!f) return false;
  // An automation that starts from this form would never start again, and nobody would be told.
  const starts = await tx.query<{ id: string; name: string }>(`SELECT id, name::text AS name FROM automations WHERE tenant_id = $1 AND trigger_form_id = $2 ORDER BY name`, [w.tenantId, id]);
  if (starts.rows.length > 0) throw new GroupError(409, 'form_in_use', { automations: starts.rows });
  await tx.query(`UPDATE signup_forms SET status = 'deleted', paused_reason = NULL, updated_at = $3 WHERE tenant_id = $1 AND id = $2`, [w.tenantId, id, w.at]);
  await log(tx, w, 'signup_form.deleted', id, { name: f.name });
  return true;
}

// ---- who signed up -------------------------------------------------------------------------------

export type SignupRow = { id: string; state: 'waiting' | 'confirmed' | 'declined'; email: string; name: string | null; subscriberId: string | null; submittedAt: string; decidedAt: string | null; waitingGroups: number };
export const SIGNUPS_PAGE = 50;

/** People the form brought, newest first (not those who were on the list already). A request that was dropped or ran out has no address any more and is only counted. */
export async function listSignups(tx: Tx, tenantId: string, formId: string, opts: { state: string | null; after: string | null }): Promise<{ rows: SignupRow[]; next: string | null }> {
  const states = opts.state === 'waiting' ? ['received', 'mailed'] : opts.state === 'confirmed' || opts.state === 'declined' ? [opts.state] : ['received', 'mailed', 'confirmed', 'declined'];
  const m = opts.after ? /^(\d+)_([0-9a-f-]{36})$/.exec(opts.after) : null;
  const r = await tx.query<{ id: string; state: string; email: string; name: string | null; subscriber_id: string | null; submitted_at: Date; decided_at: Date | null; waiting: number }>(
    `SELECT s.id, s.state::text AS state, coalesce(p.email, s.email)::text AS email, coalesce(p.display_name, s.display_name) AS name, s.subscriber_id, s.submitted_at, s.decided_at, cardinality(s.waiting_groups) AS waiting
       FROM signup_form_submissions s LEFT JOIN subscribers p ON p.tenant_id = s.tenant_id AND p.id = s.subscriber_id
      WHERE s.tenant_id = $1 AND s.form_id = $2 AND NOT s.is_test AND NOT s.already_member AND s.state::text = ANY($3::text[]) AND (s.email IS NOT NULL OR p.id IS NOT NULL)
        AND ($4::timestamptz IS NULL OR (s.submitted_at, s.id) < ($4::timestamptz, $5::uuid))
      ORDER BY s.submitted_at DESC, s.id DESC LIMIT $6`,
    [tenantId, formId, states, m ? new Date(Number(m[1])) : null, m ? m[2] : null, SIGNUPS_PAGE + 1]);
  const page = r.rows.slice(0, SIGNUPS_PAGE);
  const last = page[page.length - 1];
  return {
    rows: page.map((x) => ({ id: x.id, state: x.state === 'confirmed' || x.state === 'declined' ? x.state : 'waiting', email: x.email, name: x.name, subscriberId: x.subscriber_id,
      submittedAt: x.submitted_at.toISOString(), decidedAt: x.decided_at?.toISOString() ?? null, waitingGroups: x.waiting })),
    next: r.rows.length > SIGNUPS_PAGE && last ? `${last.submitted_at.getTime()}_${last.id}` : null,
  };
}

// ---- the code for the owner's site ---------------------------------------------------------------

/**
 * What stands on the owner's site nobody here can know: it is pasted there by hand and tells us nothing. What is known is which
 * code was last copied HERE, so that is all the screen says.
 */
export type CodeCopy = { mark: string; at: string };
export async function lastCopied(tx: Tx, tenantId: string, id: string): Promise<CodeCopy | null> {
  const r = (await tx.query<{ mark: string | null; at: Date | null }>(`SELECT code_copied_mark AS mark, code_copied_at AS at FROM signup_forms WHERE tenant_id = $1 AND id = $2`, [tenantId, id])).rows[0];
  return r?.mark && r.at ? { mark: r.mark, at: r.at.toISOString() } : null;
}
/** The open forms whose code was copied here, each with what is published now. */
export async function copiedForms(tx: Tx, tenantId: string): Promise<{ id: string; token: string; mark: string; content: FormContent }[]> {
  return (await tx.query<{ id: string; token: string; mark: string; content: FormContent }>(
    `SELECT f.id, f.token, f.code_copied_mark AS mark, v.content FROM signup_forms f
       JOIN signup_form_versions v ON v.tenant_id = f.tenant_id AND v.form_id = f.id AND v.version = f.version
      WHERE f.tenant_id = $1 AND f.status IN ('active', 'paused') AND f.code_copied_mark IS NOT NULL`, [tenantId])).rows.map((r) => ({ ...r, content: complete(r.content) }));
}
export async function rememberCopied(tx: Tx, w: Who, id: string, mark: string): Promise<void> {
  await tx.query(`UPDATE signup_forms SET code_copied_mark = $3, code_copied_at = $4 WHERE tenant_id = $1 AND id = $2`, [w.tenantId, id, mark, w.at]);
}

// ---- the public side -----------------------------------------------------------------------------

/** The only question asked without a tenant: whose form is this? (`swenlly_system` can read these three columns and no others.) */
export async function resolveFormToken(tx: Tx, token: string): Promise<{ id: string; tenantId: string } | null> {
  const r = await tx.query<{ id: string; tenant_id: string }>(`SELECT id, tenant_id FROM signup_forms WHERE token = $1`, [token]);
  return r.rows[0] ? { id: r.rows[0].id, tenantId: r.rows[0].tenant_id } : null;
}

export async function publicForm(tx: Tx, tenantId: string, id: string, version: number | null = null): Promise<{ status: string; version: number; content: FormContent } | null> {
  return (await tx.query<{ status: string; version: number; content: FormContent }>(
    `SELECT f.status::text AS status, v.version, v.content FROM signup_forms f
       JOIN signup_form_versions v ON v.tenant_id = f.tenant_id AND v.form_id = f.id AND v.version = coalesce($3::int, f.version)
      WHERE f.tenant_id = $1 AND f.id = $2 AND f.status IN ('active', 'paused')`, [tenantId, id, version])).rows.map((r) => ({ ...r, content: complete(r.content) }))[0] ?? null;
}
