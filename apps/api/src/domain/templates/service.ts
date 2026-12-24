/**
 * apps/api/src/domain/templates/service.ts — templates: plain text or designed blocks (FT-2 Phase 2, doc 20 section 4).
 *
 * LINT AT SAVE. The full lint runs with the REAL locked footer rendered exactly as `compose.ts`
 * renders it, and a `block` finding refuses the save (warnings are stored and shown). The template
 * body is checked first for the things a template may never contain (`templatesPure.ts`).
 *
 * "Use template" COPIES: it creates a new draft broadcast from the template's current text and
 * remembers the source id for provenance. A draft never references a live template that could
 * change under it.
 *
 * Owner-saved templates are immutable to the assistant: there is no assistant principal in the
 * API and the database makes the provenance columns write-once for every role (migration 0322).
 */
import { knownFieldKeys } from '../people/fields.ts';
import type { Tx } from '../../db/pool.ts';
import { isUniqueViolation } from '../../db/pgErrors.ts';
import { AppError } from '../../lib/errors.ts';
import { digestMatches, templateSaveDigest } from '../../lib/reviewDigest.ts';
import { NulInTextError, normaliseText } from '../import/decode.ts';
import { audit, auditRefusalThrottled } from '../audit/log.ts';
import type { TenantRow } from '../tenant/resolveAddress.ts';
import { broadcastSettings } from '../tenant/settings.ts';
import { applyAdvertisingLabel, createDraft, footerFor, type BroadcastRow, type ComposeConfig } from '../broadcast/compose.ts';
import { designLintHtml } from '../design/content.ts';
import type { EmailDesign } from '../design/model.ts';
import { prepareDesign, surroundingsOf } from '../design/service.ts';
import { lintBroadcast, type LintFinding, type LintResult } from '../broadcast/filterLint.ts';
import { resolveAudience, type AudienceInput } from '../broadcast/audience.ts';
import {
  TEMPLATE_BODY_MAX, TEMPLATE_NAME_MAX, normaliseForLint, TEMPLATE_SUBJECT_MAX, countFileBlocks, stripAdvertisingLabel,
  templateSurroundsConflict,
} from './templatesPure.ts';

export class TemplateError extends AppError {
  readonly status: number;
  constructor(status: number, code: string, detail: Record<string, unknown> = {}) {
    super(code, code, detail);
    this.status = status;
  }
}

/** Matches `compose.ts`' own preview token: the footer's SHAPE is linted, never a real person's token. */
const LINT_PREVIEW_TOKEN = 'a'.repeat(26);

export type TemplateView = {
  id: string;
  name: string;
  subject: string;
  bodyText: string;
  /** Blocks, for a designed template: `bodyText` is then derived from them. */
  design: EmailDesign | null;
  contentVersion: number;
  lintStatus: 'unchecked' | 'warn' | 'pass';
  lintFindings: LintFinding[];
  /** The chip "טיוטה מהעוזר": an assistant template the owner has not saved. */
  assistantDraft: boolean;
  createdByAssistant: boolean;
  derivedFromTemplateId: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  /** The digest the owner's screen echoes to save an assistant draft (`template_save`). */
  contentDigest: string;
};

type Raw = {
  id: string; name: string; subject: string; body_text: string; design: EmailDesign | null; content_version: number; lint_status: string;
  lint_findings: LintFinding[]; created_by_actor: string; owner_saved_at: Date | null;
  derived_from_template_id: string | null; created_at: Date; updated_at: Date; last_used_at: Date | null;
};

const COLUMNS = `t.id, t.name::text AS name, t.subject, t.body_text, t.design, t.content_version, t.lint_status::text AS lint_status,
  t.lint_findings, t.created_by_actor::text AS created_by_actor, t.owner_saved_at, t.derived_from_template_id,
  t.created_at, t.updated_at,
  (SELECT max(b.created_at) FROM broadcasts b WHERE b.tenant_id = t.tenant_id AND b.from_template_id = t.id) AS last_used_at`;

const toView = (r: Raw): TemplateView => ({
  id: r.id, name: r.name, subject: r.subject, bodyText: r.body_text, design: r.design, contentVersion: r.content_version,
  lintStatus: r.lint_status as TemplateView['lintStatus'], lintFindings: r.lint_findings ?? [],
  assistantDraft: r.owner_saved_at === null, createdByAssistant: r.created_by_actor === 'assistant',
  derivedFromTemplateId: r.derived_from_template_id, createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(), lastUsedAt: r.last_used_at?.toISOString() ?? null,
  contentDigest: templateSaveDigest({ id: r.id, contentVersion: r.content_version, name: r.name, subject: r.subject, bodyText: r.body_text, ...(r.design === null ? {} : { design: r.design }) }),
});

export async function listTemplates(tx: Tx, tenantId: string): Promise<TemplateView[]> {
  const r = await tx.query<Raw>(`SELECT ${COLUMNS} FROM templates t WHERE t.tenant_id = $1 ORDER BY t.updated_at DESC, t.id`, [tenantId]);
  return r.rows.map(toView);
}

export async function getTemplate(tx: Tx, tenantId: string, id: string, opts: { forUpdate?: boolean } = {}): Promise<TemplateView | null> {
  // `FOR UPDATE` cannot ride a query with an aggregate subselect only on the locked table: lock first.
  if (opts.forUpdate) await tx.query(`SELECT 1 FROM templates WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
  const r = await tx.query<Raw>(`SELECT ${COLUMNS} FROM templates t WHERE t.tenant_id = $1 AND t.id = $2`, [tenantId, id]);
  return r.rows[0] ? toView(r.rows[0]) : null;
}

/** The locked footer a template will be surrounded by, for the editor's read-only preview. */
export const footerPreview = (tenant: TenantRow, config: ComposeConfig): string =>
  footerFor(tenant, config, { unsubscribeToken: LINT_PREVIEW_TOKEN, consentAt: null });

function cleanText(v: unknown, field: string, max: number, opts: { trim: boolean }): string {
  if (typeof v !== 'string') throw new TemplateError(400, `${field}_required`);
  let s: string;
  try { s = opts.trim ? normaliseText(v).replace(/\s+/g, ' ').trim() : v; if (!opts.trim && s.includes('\u0000')) throw new NulInTextError(); }
  catch (err) { if (err instanceof NulInTextError) throw new TemplateError(400, `${field}_invalid`); throw err; }
  if (s.trim() === '') throw new TemplateError(400, `${field}_required`);
  if ([...s].length > max) throw new TemplateError(400, `${field}_too_long`, { max });
  return s;
}

type Content = { name: string; subject: string; bodyText: string; design: EmailDesign | null };

/** Validate and lint. Returns the lint to store; throws a refusal otherwise. */
async function checkContent(tx: Tx, tenant: TenantRow, config: ComposeConfig, raw: Content): Promise<LintResult> {
  // L-5: the checks read the invisible-stripped, NFKC form (the stored text stays the owner's own).
  const c: Content = { name: raw.name, subject: normaliseForLint(raw.subject), bodyText: normaliseForLint(raw.bodyText), design: raw.design };
  const settings = broadcastSettings(tenant);
  const hidden = c.design ? [c.design.preheader, ...c.design.blocks.flatMap((b) => (b.type === 'button' ? [String((b as { replySubject?: unknown }).replySubject ?? '')] : []))].join('\n') : '';
  const conflict = templateSurroundsConflict({ ...c, hidden }, { displayName: tenant.displayName, senderIdentification: settings.senderIdentification });
  if (conflict === 'template_has_file_block') {
    throw new TemplateError(400, conflict, { blocks: countFileBlocks(`${c.subject}\n${c.bodyText}`) });
  }
  if (conflict) throw new TemplateError(400, conflict);
  const around = surroundingsOf(tenant, config.platformMailDomain);
  const result = lintBroadcast({
    // The composer applies the advertising label to a draft's subject; lint what a draft would carry.
    subject: applyAdvertisingLabel(c.subject, settings.advertisingLabel), bodyText: c.bodyText,
    designed: c.design !== null, bodyHtml: c.design ? designLintHtml(c.design, around) : null, replyAddress: around.replyAddress,
    attachmentBytes: [], advertisingLabelRequired: settings.advertisingLabel,
    senderIdentification: settings.senderIdentification, footerText: footerPreview(tenant, config),
    linkAllowlist: config.linkAllowlist, attachmentMaxBytes: config.attachmentMaxBytes, fieldKeys: await knownFieldKeys(tx, tenant.id),
  });
  if (!result.sendable) {
    throw new TemplateError(400, 'template_lint_blocked', { blocking: result.blocking, warnings: result.warnings });
  }
  return result;
}

type RawContent = { name: unknown; subject: unknown; bodyText: unknown; design: unknown };
async function readContent(tx: Tx, tenant: TenantRow, config: ComposeConfig, input: RawContent): Promise<Content> {
  const designed = input.design === undefined || input.design === null ? null
    : await prepareDesign(tx, tenant, config.platformMailDomain, input.design, 'template');
  return {
    design: designed?.design ?? null,
    name: cleanText(input.name, 'name', TEMPLATE_NAME_MAX, { trim: true }),
    subject: stripAdvertisingLabel(cleanText(input.subject, 'subject', TEMPLATE_SUBJECT_MAX, { trim: true })),
    bodyText: cleanText(designed?.bodyText ?? input.bodyText, 'bodyText', TEMPLATE_BODY_MAX, { trim: false }),
  };
}

export async function createTemplate(
  tx: Tx, input: { tenant: TenantRow; config: ComposeConfig; userId: string; name: unknown; subject: unknown; bodyText: unknown; design?: unknown; at: Date },
): Promise<{ template: TemplateView; warnings: LintFinding[] }> {
  const c = await readContent(tx, input.tenant, input.config, { ...input, design: input.design });
  let lint: LintResult;
  try { lint = await checkContent(tx, input.tenant, input.config, c); }
  catch (err) { await auditRefusal(tx, input.tenant.id, input.userId, null, err, input.at); throw err; }
  let id: string;
  try {
    await tx.query('SAVEPOINT template_create');
    const r = await tx.query<{ id: string }>(
      `INSERT INTO templates (tenant_id, name, subject, body_text, lint_status, lint_findings, lint_checked_at,
                              created_by_actor, created_by_user_id, owner_saved_at, created_at, updated_at, design)
       VALUES ($1,$2,$3,$4,$5::broadcast_lint_status,$6::jsonb,$7,'user',$8,$7,$7,$7,$9::jsonb) RETURNING id`,
      [input.tenant.id, c.name, c.subject, c.bodyText, lint.status, JSON.stringify(lint.findings), input.at, input.userId, c.design ? JSON.stringify(c.design) : null]);
    id = r.rows[0]!.id;
    await tx.query('RELEASE SAVEPOINT template_create');
  } catch (err) {
    if (isUniqueViolation(err, 'templates_tenant_id_name_key')) {
      await tx.query('ROLLBACK TO SAVEPOINT template_create');
      const existing = await tx.query<{ id: string }>(`SELECT id FROM templates WHERE tenant_id = $1 AND name = $2::citext`, [input.tenant.id, c.name]);
      throw new TemplateError(409, 'template_name_taken', { existingTemplateId: existing.rows[0]?.id ?? null });
    }
    throw err;
  }
  await audit(tx, { tenantId: input.tenant.id, action: 'template.created', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'template', subjectId: id, at: input.at, detail: { warnings: lint.warnings.length } });
  return { template: (await getTemplate(tx, input.tenant.id, id))!, warnings: lint.warnings };
}

/** Edit: the owner sends whole content (name, subject, body); each field defaults to the stored one. */
export async function updateTemplate(
  tx: Tx, input: { tenant: TenantRow; config: ComposeConfig; userId: string; id: string; name?: unknown; subject?: unknown; bodyText?: unknown; design?: unknown; at: Date },
): Promise<{ template: TemplateView; warnings: LintFinding[] } | null> {
  const current = await getTemplate(tx, input.tenant.id, input.id, { forUpdate: true });
  if (!current) return null;
  if (input.name === undefined && input.subject === undefined && input.bodyText === undefined && input.design === undefined) throw new TemplateError(400, 'nothing_to_change');
  if (current.design !== null && input.design === undefined && input.bodyText !== undefined) throw new TemplateError(409, 'template_is_designed');
  const c = await readContent(tx, input.tenant, input.config, {
    name: input.name ?? current.name, subject: input.subject ?? current.subject, bodyText: input.bodyText ?? current.bodyText,
    design: input.design === undefined ? current.design : input.design,
  });
  let lint: LintResult;
  try { lint = await checkContent(tx, input.tenant, input.config, c); }
  catch (err) { await auditRefusal(tx, input.tenant.id, input.userId, input.id, err, input.at); throw err; }
  try {
    await tx.query('SAVEPOINT template_update');
    await tx.query(
      `UPDATE templates SET name = $3, subject = $4, body_text = $5, lint_status = $6::broadcast_lint_status,
              lint_findings = $7::jsonb, lint_checked_at = $8, updated_at = $8, design = $9::jsonb
        WHERE tenant_id = $1 AND id = $2`,
      [input.tenant.id, input.id, c.name, c.subject, c.bodyText, lint.status, JSON.stringify(lint.findings), input.at, c.design ? JSON.stringify(c.design) : null]);
    await tx.query('RELEASE SAVEPOINT template_update');
  } catch (err) {
    if (isUniqueViolation(err, 'templates_tenant_id_name_key')) {
      await tx.query('ROLLBACK TO SAVEPOINT template_update');
      const existing = await tx.query<{ id: string }>(`SELECT id FROM templates WHERE tenant_id = $1 AND name = $2::citext`, [input.tenant.id, c.name]);
      throw new TemplateError(409, 'template_name_taken', { existingTemplateId: existing.rows[0]?.id ?? null });
    }
    throw err;
  }
  await audit(tx, { tenantId: input.tenant.id, action: 'template.updated', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'template', subjectId: input.id, at: input.at, detail: { warnings: lint.warnings.length } });
  return { template: (await getTemplate(tx, input.tenant.id, input.id))!, warnings: lint.warnings };
}

/** Save an assistant draft (doc 20 section 4.1 `template_save`): the owner commits exactly the text they saw. */
export async function saveTemplate(
  tx: Tx, input: { tenant: TenantRow; config: ComposeConfig; userId: string; id: string; contentDigest: string; at: Date },
): Promise<TemplateView | null> {
  const tenantId = input.tenant.id;
  const current = await getTemplate(tx, tenantId, input.id, { forUpdate: true });
  if (!current) return null;
  if (!digestMatches(input.contentDigest, current.contentDigest)) {
    await auditRefusalThrottled(tx, { tenantId: tenantId, action: 'template.refused', decision: 'denied', actorType: 'user',
      actorUserId: input.userId, subjectType: 'template', subjectId: input.id, at: input.at, detail: { reason: 'content_changed' } });
    throw new TemplateError(409, 'content_changed');
  }
  if (current.assistantDraft) {
    // M-3: the owner's save is a commit like any other. The content is checked AGAIN here (an assistant row
    // reached the table without the owner's checks), and only then does `owner_saved_at` move.
    let lint: LintResult;
    try { lint = await checkContent(tx, input.tenant, input.config, { name: current.name, subject: current.subject, bodyText: current.bodyText, design: current.design }); }
    catch (err) { await auditRefusal(tx, tenantId, input.userId, input.id, err, input.at); throw err; }
    await tx.query(
      `UPDATE templates SET owner_saved_at = $3, updated_at = $3, lint_status = $4::broadcast_lint_status,
              lint_findings = $5::jsonb, lint_checked_at = $3
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, input.id, input.at, lint.status, JSON.stringify(lint.findings)]);
    await audit(tx, { tenantId: tenantId, action: 'template.saved', decision: 'accepted', actorType: 'user',
      actorUserId: input.userId, subjectType: 'template', subjectId: input.id, at: input.at, detail: {} });
  }
  return getTemplate(tx, tenantId, input.id);
}

export async function deleteTemplate(
  tx: Tx, input: { tenantId: string; userId: string; id: string; at: Date },
): Promise<boolean> {
  const r = await tx.query(`DELETE FROM templates WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id]);
  if ((r.rowCount ?? 0) === 0) return false;
  await audit(tx, { tenantId: input.tenantId, action: 'template.deleted', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'template', subjectId: input.id, at: input.at, detail: {} });
  return true;
}

/** "Use template": a NEW draft copy. The template is untouched; an unsaved assistant draft cannot be used. */
export async function useTemplate(
  tx: Tx, input: { tenant: TenantRow; userId: string; id: string; audience?: AudienceInput; platformMailDomain: string; at: Date },
): Promise<BroadcastRow | null> {
  const t = await getTemplate(tx, input.tenant.id, input.id);
  if (!t) return null;
  if (t.assistantDraft) throw new TemplateError(409, 'template_not_saved');
  const audience = input.audience
    ? await resolveAudience(tx, input.tenant.id, input.audience.kind, input.audience.groupId)
    : { kind: null, groupId: null };
  const draft = await createDraft(tx, {
    tenant: input.tenant, subject: t.subject, bodyText: t.bodyText, createdBy: input.userId,
    audience, fromTemplateId: t.id, design: t.design, platformMailDomain: input.platformMailDomain,
  });
  await audit(tx, { tenantId: input.tenant.id, action: 'template.used', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'template', subjectId: input.id, broadcastId: draft.id, at: input.at, detail: {} });
  return draft;
}

async function auditRefusal(tx: Tx, tenantId: string, userId: string, id: string | null, err: unknown, at: Date): Promise<void> {
  if (!(err instanceof TemplateError)) return;
  // Written on the caller's transaction: the route returns the refusal AFTER commit, so the row survives.
  await auditRefusalThrottled(tx, { tenantId, action: 'template.refused', decision: 'denied', actorType: 'user', actorUserId: userId,
    subjectType: 'template', subjectId: id, at, detail: { reason: err.code } });
}
