/**
 * apps/api/src/domain/assistant/tools/registry.ts — the 15 tools (doc 20 section 6.5, prompt layer doc 25).
 *
 * Every tool has: a strict zod INPUT schema (the real control; `null` means absent), a strict zod RESULT schema (an
 * allow-list: enums, counts, ids, closed error codes, and OwnerAuthoredText that has been tokenised), and a `run` that talks
 * to the database ONLY through the assistant role's transaction. A write tool validates its arguments against the columns the
 * role may write (WRITE_COLUMNS), so an inferred argument can never reach a column the role cannot write (coordinator item 3).
 * A result that fails its schema is `result_rejected`: it never reaches the model.
 *
 * Capability is the database role, not this file: nothing here can send, schedule, import, delete or confirm.
 */
import { z } from 'zod';
import type { Tx } from '../../../db/pool.ts';
import { renderFooter } from '../../broadcast/footer.ts';
import { designBodyText, designLintHtml } from '../../design/content.ts';
import { checkTogether, UnfinishedRefused } from '../../design/unfinished.ts';
import { isContentBlock, parseDesign, pictureWeight, type EmailDesign, type PictureFacts, type PictureRef } from '../../design/model.ts';
import { PICTURE_LIMITS } from '../../pictures/inspect.ts';
import { lockPictures } from '../../pictures/lock.ts';
import { isPlainDesign, modelDesignSchema, picturesNamed, withoutNewAlts, type BrandLook, stringsOf, toDesignInput, toModelDesign, withStrings, type ModelDesign, hasSplitContact, hiddenText, renderedText } from './designBlocks.ts';
import { DESIGN_TEXT_MAX } from '../../design/content.ts';
import { applyAdvertisingLabel, lintBroadcast } from '../../broadcast/filterLint.ts';
import { checkGroupName, MAX_GROUPS_PER_TENANT } from '../../groups/groupsPure.ts';
import { TEMPLATE_BODY_MAX, TEMPLATE_NAME_MAX, TEMPLATE_SUBJECT_MAX, stripAdvertisingLabel, templateSurroundsConflict, normaliseForLint } from '../../templates/templatesPure.ts';
import { evaluateLimit } from '../../testsend/testsendPure.ts';
import { parseTenantSettings } from '../../tenant/settings.ts';
import { deriveSetupState, isSetupStep, toAssistantSetup } from '../../setup/state.ts';
import type { SetupFacts, SetupMode } from '../../setup/state.ts';
import { seen, stripInvisible, toolOutputHits } from '../egressGuard.ts';
import { newLockedWords } from '../lockedWords.ts';
import { readAs, restoreFields, refuseContacts, tokenise, tokeniseFields } from '../piiTokens.ts';
import { isCutBody } from '../history.ts';
import { normaliseText } from '../../import/decode.ts';
import { commitStatusOf, refusalFor } from '../../setup/commitGate.ts';
import type { CapacityGate, CommitStatus } from '../../setup/commitGate.ts';
import { SHOW_CARD_KINDS, SEND_TEST_SOURCES, TOOL_NAMES } from '../prompt/index.ts';
import type { ToolName } from '../prompt/index.ts';
import type { Clock } from '../../../lib/clock.ts';

/** The columns the assistant role can write, per table (mirrors db/policies/rls.sql; a test pins the two together). */
export const WRITE_COLUMNS = Object.freeze({
  broadcasts: ['subject', 'body_text', 'from_template_id', 'design'],
  templates: ['name', 'subject', 'body_text', 'derived_from_template_id'],
  groups: ['name'],
  test_sends: ['source_kind', 'source_id'],
} as const);

export type ToolEnv = {
  clock: Clock; platformMailDomain: string; linkAllowlist: readonly string[]; attachmentMaxBytes: number; reservedGroupWords: readonly string[];
  /**
   * The commit gate, read by the SAME function the commit calls (`readCapacityGate`, critic 93 M-2), in the owner's role: the
   * assistant role cannot read billing. Injected by app.ts (the assistant may not import the import service). Absent, or throwing, means `commit_status: 'unavailable'` (fails closed, RT91-08).
   */
  commitGate?: (tenantId: string) => Promise<CapacityGate>;
};
/** `setupMode`: the owner's effective setup mode, read by the owner's POST when the turn began (the assistant role cannot read the preference). A turn only runs while the assistant is on, so the absent value means 'assistant'. */
export type ToolCtx = { tx: Tx; tenantId: string; env: ToolEnv; setupMode?: SetupMode | undefined };
export type Effect = 'draft_created' | 'draft_updated' | 'template_created' | 'template_updated' | 'group_created' | 'test_queued';
export type ToolOutcome = { llm: unknown; cards?: { kind: string; id: string | null }[]; effects?: { effect: Effect; refId: string }[] };
export type ToolDef = {
  name: ToolName; tier: 'read' | 'prepare' | 'self_test';
  args: z.ZodType<any>; result: z.ZodType<any>; run: (ctx: ToolCtx, args: any) => Promise<ToolOutcome>;
};

// ---- shared shapes -----------------------------------------------------------------------------------------------
const uuid = z.string().uuid();
const nullable = <T extends z.ZodTypeAny>(t: T) => t.nullable();
const ERR = ['not_found', 'draft_changed', 'draft_not_editable', 'conflict_duplicate', 'reserved_group_name', 'name_required', 'name_invalid',
  'name_too_long', 'too_many_groups', 'rate_limited', 'lint_blocked', 'placeholder_changed', 'contact_detail_in_text', 'invalid_args',
  'template_has_file_block', 'template_has_optout', 'template_has_label', 'template_has_sender_identity', 'subject_required', 'body_required', 'too_long', 'design_invalid'] as const;
/** Every error code a tool can hand the model: the tools' own `ERR` plus the three the runner/loop adds (`runToolWith`, loop.ts, history.ts). The prompt must name exactly these (RT91-08 arch test). */
export const TOOL_ERR_CODES: readonly string[] = ERR;
export const MODEL_ERROR_CODES: readonly string[] = [...new Set([...ERR, 'unknown_tool', 'result_rejected', 'interrupted', 'internal'])];
/** `at` names the block and field of a refused design (`blocks.2.title`): positions and our own field names, never text. */
const failure = z.object({ ok: z.literal(false), error: z.enum(ERR), at: z.string().regex(/^[A-Za-z0-9.]{1,60}$/).optional() }).strict();
const fail = (error: (typeof ERR)[number]) => ({ llm: { ok: false as const, error } });
const lintShape = { block_count: z.number().int().min(0), warn_count: z.number().int().min(0), rule_ids: z.array(z.string().regex(/^L-\d\d$/)).max(20) };
const ownerText = z.string().max(60_000);
const orFail = <S extends z.ZodRawShape>(shape: S) => z.union([z.object({ ok: z.literal(true), ...shape }).strict(), failure]);
const ok = <T extends object>(v: T) => ({ ok: true as const, ...v });

async function tenantContext(ctx: ToolCtx) {
  const r = await ctx.tx.query<{ slug: string; display_name: string; consent_mode: 'double_opt_in' | 'single_opt_in'; settings: Record<string, unknown> }>(
    `SELECT slug, display_name, consent_mode, settings FROM v_assistant_compose_context WHERE tenant_id = $1`, [ctx.tenantId]);
  const t = r.rows[0]; if (!t) throw new Error('tenant not visible');
  return { slug: t.slug, displayName: t.display_name, consentMode: t.consent_mode, settings: parseTenantSettings(t.settings) };
}

/** The owner's own address is not the assistant's to read: a reply button is linted with a stand-in, and the real one is filled at send. */
const LINT_REPLY = (ctx: ToolCtx): string => `reply@${ctx.env.platformMailDomain}`;

/** In-memory lint of what a draft would carry. The row's own lint_status stays `unchecked` until the owner's route re-lints. */
async function lintOf(ctx: ToolCtx, subject: string, body: string, design: EmailDesign | null = null, unfinished = 0) {
  const t = await tenantContext(ctx);
  const labelled = applyAdvertisingLabel(subject, t.settings.commercialLabel);
  const footer = renderFooter({ ownerName: t.displayName, ownerContact: t.settings.senderIdentityLine, tenantSlug: t.slug,
    platformMailDomain: ctx.env.platformMailDomain, unsubscribeToken: 'a'.repeat(26), consentAt: null, consentMode: t.consentMode, extraText: t.settings.unsubscribeIntro });
  const r = lintBroadcast({ subject: labelled, bodyText: body, designed: design !== null, unfinished: unfinished || null, bodyHtml: design ? designLintHtml(design, { brandName: t.displayName, replyAddress: LINT_REPLY(ctx) }) : null, replyAddress: LINT_REPLY(ctx), attachmentBytes: [], advertisingLabelRequired: t.settings.commercialLabel,
    senderIdentification: t.settings.senderIdentityLine, footerText: footer, linkAllowlist: ctx.env.linkAllowlist, attachmentMaxBytes: ctx.env.attachmentMaxBytes });
  return { t, r, summary: { block_count: r.blocking.length, warn_count: r.warnings.length, rule_ids: [...new Set(r.findings.map((f) => f.rule))] } };
}

/** What the model writes carries no hidden or direction-changing characters. LRM, RLM and the joiners stay: ordinary Hebrew uses them. */
const written = (v: unknown): unknown => (typeof v === 'string' ? stripInvisible(seen(v))
  : Array.isArray(v) ? v.map(written) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, written(x)])) : v);
const cleanSubject = (s: string) => stripAdvertisingLabel(normaliseForLint(s).replace(/\s+/g, ' ').trim());
/** No NUL, and no half of a character: neither can be stored. */
const noNul = (s: string) => !/\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
/**
 * A name as the owner screens will show it (QA m-10): the same normalisation the owner's own routes apply (NFC; zero-width, word-joiner,
 * LRM/RLM, bidi embedding / override / isolate characters stripped), then one line. STRIPPED, not rejected: a name the owner sees is then
 * exactly the name stored (no spoofed display order, no look-alike duplicate), and a name that was only such characters is empty and refused
 * as `name_required` by the same checks.
 */
const cleanName = (s: string): string => normaliseText(s).replace(/\s+/g, ' ').trim();

// ---- read tools --------------------------------------------------------------------------------------------------
const stepSchema = z.object({ step: z.enum(['recipients', 'groups', 'template', 'test_email']), status: z.enum(['done', 'in_progress', 'skipped', 'expired', 'not_started']),
  count: z.number().int(), hasOpenBatch: z.boolean(), hasPendingTest: z.boolean() }).strict();
const setupResult = z.object({ steps: z.array(stepSchema).length(4), completedCount: z.number().int(), total: z.number().int(), complete: z.boolean(),
  nextStep: z.enum(['recipients', 'groups', 'template', 'test_email']).nullable() }).strict();

async function setupFactsFor(ctx: ToolCtx): Promise<SetupFacts> {
  const r = await ctx.tx.query<Record<string, any>>(`SELECT * FROM v_assistant_setup_facts WHERE tenant_id = $1`, [ctx.tenantId]);
  const x = r.rows[0]; if (!x) throw new Error('tenant not visible');
  return {
    recipientsDoneCount: x.recipients_done_count, recipientsExpiredCount: x.recipients_expired_count, recipientsStagedExpiresAt: x.recipients_staged_expires_at,
    recipientsReadyExpiresAt: x.recipients_ready_expires_at, groupsDoneCount: x.groups_done_count, groupsPendingCount: x.groups_pending_count,
    templatesDoneCount: x.templates_done_count, templatesPendingCount: x.templates_pending_count, draftsCount: x.drafts_count,
    testDoneCount: x.test_done_count, testPendingCount: x.test_pending_count, recipientsSavedTotal: x.recipients_saved_total,
    recipientsConfirmedTotal: x.recipients_confirmed_total, recipientsExpiredAt: x.recipients_expired_at, templatesLatestName: null,
    activeSubscribersCount: x.active_subscribers_count, recipientsReadyCount: x.recipients_ready_count,
    recipientsOpenBatchId: x.recipients_has_open_batch ? 'open' : null, testPendingId: x.test_pending_present ? 'pending' : null,
    testPendingSent: x.test_pending_sent ?? null, testPendingSentTo: null, testConfirmedTo: null,
  };
}

const getSetupState: ToolDef = {
  name: 'get_setup_state', tier: 'read', args: z.object({}).strict(),
  result: z.object({ ok: z.literal(true), mode: z.enum(['assistant', 'manual']), setup: setupResult, open_import_id: nullable(uuid) }).strict(),
  async run(ctx) {
    const skips = await ctx.tx.query<{ step: string; skipped_at: Date }>(`SELECT step::text AS step, skipped_at FROM setup_step_skips WHERE tenant_id = $1`, [ctx.tenantId]);
    const state = deriveSetupState(await setupFactsFor(ctx), { now: ctx.env.clock.now(),
      skips: skips.rows.flatMap((s) => (isSetupStep(s.step) ? [{ step: s.step, at: s.skipped_at }] : [])) });
    const setup = toAssistantSetup(state);
    return { llm: ok({ mode: ctx.setupMode ?? ('assistant' as const), setup, open_import_id: await openImportId(ctx, setup.steps.some((x) => x.step === 'recipients' && x.hasOpenBatch)) }) };
  },
};

/**
 * Eval F-1: the id the model needs for `get_import_status` / `show_card import_review`. The owner's CURRENT open batch is the most recent one
 * still waiting for review (uploaded, parsing, staged or mapped; the same set as `hasOpenBatch`) whose staging window has not run out.
 * Ready, committing, committed, halted, expired, failed and cancelled batches are never "open". Null when the recipients step shows none, so the
 * id and the flag cannot disagree. An id is allowed in a tool result (AI-3); no row content is read.
 */
async function openImportId(ctx: ToolCtx, recipientsOpen: boolean): Promise<string | null> {
  if (!recipientsOpen) return null;
  const r = await ctx.tx.query<{ id: string }>(
    `SELECT id FROM import_batches WHERE tenant_id = $1 AND status IN ('uploaded','parsing','staged','mapped') AND staged_expires_at > $2
      ORDER BY created_at DESC, id DESC LIMIT 1`, [ctx.tenantId, ctx.env.clock.now()]);
  return r.rows[0]?.id ?? null;
}

const getListSummary: ToolDef = {
  name: 'get_list_summary', tier: 'read', args: z.object({}).strict(),
  result: z.object({ ok: z.literal(true), active: z.number().int(), pending: z.number().int(), unsubscribed: z.number().int(), bounced: z.number().int(), groups: z.number().int() }).strict(),
  async run(ctx) {
    const s = await ctx.tx.query<{ status: string; n: string }>(`SELECT status::text AS status, count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND NOT is_test GROUP BY status`, [ctx.tenantId]);
    const n = (k: string) => Number(s.rows.find((r) => r.status === k)?.n ?? '0');
    const g = await ctx.tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM groups WHERE tenant_id = $1 AND archived_at IS NULL`, [ctx.tenantId]);
    return { llm: ok({ active: n('ACTIVE'), pending: n('PENDING'), unsubscribed: n('UNSUBSCRIBED'), bounced: n('BOUNCED'), groups: Number(g.rows[0]?.n ?? '0') }) };
  },
};

/** Same predicate as the commit (`refusalFor` over `readCapacityGate`); a batch that can no longer be committed is `unavailable`, one already going out is `available`. */
async function commitStatusFor(ctx: ToolCtx, batchStatus: string, newRows: number): Promise<CommitStatus> {
  if (['committing', 'committed'].includes(batchStatus)) return 'available';
  if (['expired', 'failed', 'cancelled', 'halted'].includes(batchStatus)) return 'unavailable';
  try { return ctx.env.commitGate ? commitStatusOf(refusalFor(await ctx.env.commitGate(ctx.tenantId), newRows)) : 'unavailable'; }
  catch { return 'unavailable'; }
}

const getImportStatus: ToolDef = {
  name: 'get_import_status', tier: 'read', args: z.object({ import_id: uuid }).strict(),
  result: orFail({ processing_status: z.enum(['uploaded', 'parsing', 'staged', 'mapped', 'ready', 'committing', 'committed', 'halted', 'expired', 'failed', 'cancelled']),
    recipients_extracted: z.number().int().nullable(), invalid_count: z.number().int(), duplicate_count: z.number().int(), already_on_list_count: z.number().int(),
    not_invitable_count: z.number().int(), role_count: z.number().int(), error_code: z.string().regex(/^[a-z_]{1,40}$/).nullable(),
    commit_status: z.enum(['available', 'held_for_review', 'unavailable']) }),
  async run(ctx, a) {
    const r = await ctx.tx.query<{ status: string; row_count: number | null; counts: Record<string, unknown> | null; error_code: string | null }>(
      `SELECT status::text AS status, row_count, counts, error_code::text AS error_code FROM import_batches WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, a.import_id]);
    const b = r.rows[0]; if (!b) return fail('not_found');
    const c = b.counts ?? {}; const num = (k: string) => (typeof c[k] === 'number' ? (c[k] as number) : 0);
    return { llm: ok({ processing_status: b.status as never, recipients_extracted: b.row_count, invalid_count: num('invalid'), duplicate_count: num('duplicate'),
      already_on_list_count: num('already_on_list') + num('existing'), not_invitable_count: num('not_invitable') + num('suppressed'), role_count: num('role'), error_code: b.error_code,
      commit_status: await commitStatusFor(ctx, b.status, typeof c['new'] === 'number' ? (c['new'] as number) : 0) }) };
  },
};

const listGroups: ToolDef = {
  name: 'list_groups', tier: 'read', args: z.object({}).strict(),
  result: z.object({ ok: z.literal(true), groups: z.array(z.object({ group_id: uuid, member_count: z.number().int(), owner_saved: z.boolean(), name: ownerText.nullable() }).strict()).max(200) }).strict(),
  async run(ctx) {
    const r = await ctx.tx.query<{ id: string; assistant_visible_name: string | null; owner_saved_at: Date | null; n: string }>(
      `SELECT g.id, g.assistant_visible_name, g.owner_saved_at, (SELECT count(*) FROM group_members m WHERE m.group_id = g.id)::text AS n
         FROM groups g WHERE g.tenant_id = $1 AND g.archived_at IS NULL ORDER BY g.created_at, g.id LIMIT 200`, [ctx.tenantId]);
    return { llm: ok({ groups: r.rows.map((g) => ({ group_id: g.id, member_count: Number(g.n), owner_saved: g.owner_saved_at !== null, name: g.assistant_visible_name === null ? null : tokenise(seen(g.assistant_visible_name)).text })) }) };
  },
};

const listTemplates: ToolDef = {
  name: 'list_templates', tier: 'read', args: z.object({}).strict(),
  result: z.object({ ok: z.literal(true), templates: z.array(z.object({ template_id: uuid, name: ownerText, lint_status: z.enum(['unchecked', 'warn', 'pass']), owner_saved: z.boolean() }).strict()).max(200) }).strict(),
  async run(ctx) {
    const r = await ctx.tx.query<{ id: string; name: string; lint_status: 'unchecked' | 'warn' | 'pass'; owner_saved_at: Date | null }>(
      `SELECT id, name, lint_status::text AS lint_status, owner_saved_at FROM templates WHERE tenant_id = $1 ORDER BY created_at, id LIMIT 200`, [ctx.tenantId]);
    return { llm: ok({ templates: r.rows.map((t) => ({ template_id: t.id, name: tokenise(seen(t.name)).text, lint_status: t.lint_status, owner_saved: t.owner_saved_at !== null })) }) };
  },
};

const textResult = { subject: ownerText, body: ownerText, content_version: z.number().int().min(1), lint_status: z.enum(['unchecked', 'warn', 'pass']),
  rule_ids: z.array(z.string().regex(/^L-\d\d$/)).max(14), has_rich_body: z.boolean(), design: modelDesignSchema.nullable() };
const ruleIds = (f: unknown): string[] => (Array.isArray(f) ? [...new Set(f.flatMap((x) => (x && typeof x === 'object' && typeof (x as { rule?: unknown }).rule === 'string' ? [(x as { rule: string }).rule] : [])))] : []);

/**
 * Critic 95 N-2 / 96 N-3 / 97 m-1: `get_draft` / `get_template` hand the model the TOKENISED body, cut by `boundToolOutput`, and every write takes a
 * whole body back. A body whose tokenised form is cut is one the model has NOT seen in full, and a write derived from it would silently drop the tail.
 * The placeholders are numbered across the fields in the order they are passed to `tokeniseFields`, so the order is part of what the model saw.
 * `draftView` / `templateView` are the ONE place that order is written down: the read tools, the write guards and the restore maps all call them,
 * so the guard cannot measure a different body from the one the model was shown (a test whose subject holds contacts pins it).
 */
type View = ReturnType<typeof tokeniseFields>;
const draftView = (row: { subject: string; body_text: string }): View => tokeniseFields({ subject: seen(row.subject), body: seen(row.body_text) });   // ONE map across the fields (review 82 L-2, N16)
const templateView = (row: { name: string; subject: string; body_text: string }): View => tokeniseFields({ name: seen(row.name), subject: seen(row.subject), body: seen(row.body_text) });
const isCutView = (view: View): boolean => isCutBody(view.fields.body ?? '');

/** The words a reader without a name gets, placeholders or values in place. A name never adds a contact, only hides a fallback. */
const asRead = (subject: string, body: string): string => readAs(`${subject}\n${body}`).nameless;
/** Still there whole: `03-1234567` is not shown by `03-12345678`, and bold marks inside a number change nothing. */
const stillShown = (value: string, text: string): boolean => {
  const bare = (x: string): string => readAs(x).typed.replace(/\*\*|__|\^\^|==/g, '');
  const v = bare(value).trim(), t = bare(text);
  for (let i = t.indexOf(v); i >= 0; i = t.indexOf(v, i + 1)) if (!/\d/.test(t[i - 1] ?? '') && !/\d/.test(t[i + v.length] ?? '')) return true;
  return false;
};
const seenTokens = (subject: string, body: string, map: View['map']): Set<string> => { const t = asRead(subject, body); return new Set([...map.keys()].filter((k) => t.includes(k))); };

/** The promise every text the assistant writes keeps: the unsubscribe line, the label and the sender's identity are the app's. */
async function imitatesLocked(ctx: ToolCtx, next: string, before: string, subject: string, subjectBefore: string) {
  const t = await tenantContext(ctx);
  const who = { displayName: t.displayName, senderIdentification: t.settings.senderIdentityLine };
  // The subject is read on its own, so a word there cannot lean on a link in the body.
  return newLockedWords(subject, stripAdvertisingLabel(subjectBefore), who) ?? newLockedWords(next, before, who);
}

/**
 * A designed message, for the model: the blocks tokenised with ONE map (subject first, then reading order), or `null` when it is
 * not the assistant's to rewrite (a block only some people see, or a design too long to be shown whole). The read tools and
 * `design_draft` both call this, so what is written back is measured against exactly what was shown.
 */
function designView(row: { subject: string; design: EmailDesign }): { subject: string; design: ModelDesign; map: View['map'] } | null {
  if (!isPlainDesign(row.design)) return null;
  const model = toModelDesign(row.design);
  const tk = tokeniseFields(Object.fromEntries(Object.entries({ subject: row.subject, ...stringsOf(model) }).map(([k, v]) => [k, seen(v)])));
  const design = withStrings(model, tk.fields);
  if (hasSplitContact(design, tk.fields['subject']!)) return null;
  return isCutBody(JSON.stringify(design)) ? null : { subject: tk.fields['subject']!, design, map: tk.map };
}

const listDrafts: ToolDef = {
  name: 'list_drafts', tier: 'read', args: z.object({}).strict(),
  result: z.object({ ok: z.literal(true), drafts: z.array(z.object({ draft_id: uuid, subject: ownerText, designed: z.boolean() }).strict()).max(10) }).strict(),
  async run(ctx) {
    const r = await ctx.tx.query<{ id: string; subject: string; designed: boolean }>(
      `SELECT id, subject, design IS NOT NULL AS designed FROM broadcasts
        WHERE tenant_id = $1 AND status = 'draft' AND NOT is_self_test AND automation_id IS NULL ORDER BY created_at DESC, id LIMIT 10`, [ctx.tenantId]);
    return { llm: ok({ drafts: r.rows.map((d) => ({ draft_id: d.id, subject: tokenise(seen(d.subject)).text, designed: d.designed })) }) };
  },
};

const getDraft: ToolDef = {
  name: 'get_draft', tier: 'read', args: z.object({ id: uuid }).strict(), result: orFail(textResult),
  async run(ctx, a) {
    const r = await ctx.tx.query<{ subject: string; body_text: string; content_version: number; lint_status: any; lint_findings: unknown; has_body_html: boolean; design: EmailDesign | null }>(
      `SELECT subject, body_text, design, content_version, lint_status::text AS lint_status, lint_findings, has_body_html FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND status = 'draft' AND automation_id IS NULL`, [ctx.tenantId, a.id]);
    const d = r.rows[0]; if (!d) return fail('not_found');
    const facts = { content_version: d.content_version, lint_status: d.lint_status, rule_ids: ruleIds(d.lint_findings) };
    const dv = d.design ? designView({ subject: d.subject, design: d.design }) : null;
    if (dv) return { llm: ok({ subject: dv.subject, body: '', ...facts, has_rich_body: false, design: dv.design }) };
    // Not the assistant's to rewrite, so none of it is shown: the text form carries file names, request addresses and words meant for some people only.
    if (d.design || LANE_TOKEN.test(d.body_text)) return { llm: ok({ subject: tokenise(seen(d.subject)).text, body: '', ...facts, has_rich_body: true, design: null }) };
    const tk = draftView(d);
    return { llm: ok({ subject: tk.fields.subject, body: tk.fields.body, ...facts, has_rich_body: d.has_body_html || d.design !== null, design: null }) };
  },
};

const getTemplate: ToolDef = {
  name: 'get_template', tier: 'read', args: z.object({ id: uuid }).strict(), result: orFail({ name: ownerText, ...textResult }),
  async run(ctx, a) {
    const r = await ctx.tx.query<{ name: string; subject: string; body_text: string; content_version: number; lint_status: any; lint_findings: unknown; design: EmailDesign | null }>(
      `SELECT name, subject, body_text, design, content_version, lint_status::text AS lint_status, lint_findings FROM templates WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, a.id]);
    const t = r.rows[0]; if (!t) return fail('not_found');
    const facts = { content_version: t.content_version, lint_status: t.lint_status, rule_ids: ruleIds(t.lint_findings) };
    const dv = t.design ? designView({ subject: t.subject, design: t.design }) : null;
    if (dv) return { llm: ok({ name: tokenise(seen(t.name)).text, subject: dv.subject, body: '', ...facts, has_rich_body: false, design: dv.design }) };
    if (t.design) return { llm: ok({ name: tokenise(seen(t.name)).text, subject: tokenise(seen(t.subject)).text, body: '', ...facts, has_rich_body: true, design: null }) };
    const tk = templateView(t);
    return { llm: ok({ name: tk.fields.name, subject: tk.fields.subject, body: tk.fields.body, ...facts, has_rich_body: t.design !== null, design: null }) };
  },
};

const getBroadcastReport: ToolDef = {
  name: 'get_broadcast_report', tier: 'read', args: z.object({ id: uuid }).strict(),
  result: orFail({ status: z.string().regex(/^[a-z_]{1,30}$/), recipient_count: z.number().int().nullable(), by_status: z.record(z.string().regex(/^[a-z_]{1,30}$/), z.number().int()) }),
  async run(ctx, a) {
    const b = await ctx.tx.query<{ status: string; recipient_count: number | null }>(`SELECT status::text AS status, recipient_count FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND NOT is_self_test`, [ctx.tenantId, a.id]);
    if (!b.rows[0]) return fail('not_found');
    const c = await ctx.tx.query<{ status: string; n: string }>(`SELECT status::text AS status, count(*)::text AS n FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = $2 GROUP BY status`, [ctx.tenantId, a.id]);
    return { llm: ok({ status: b.rows[0].status, recipient_count: b.rows[0].recipient_count, by_status: Object.fromEntries(c.rows.map((r) => [r.status.toLowerCase(), Number(r.n)])) }) };
  },
};

// ---- prepare tools -----------------------------------------------------------------------------------------------
const draftWritten = { ...{ draft_id: uuid, content_version: z.number().int().min(1) }, ...lintShape };

const createDraft: ToolDef = {
  name: 'create_draft', tier: 'prepare',
  args: z.object({ subject: z.string().max(400).refine(noNul), body: z.string().max(60_000).refine(noNul), from_template_id: nullable(uuid) }).strict(),
  result: orFail(draftWritten),
  async run(ctx, a) {
    const subject = cleanSubject(a.subject); const body: string = a.body;
    if (subject === '') return fail('subject_required'); if (body.trim() === '') return fail('body_required');
    for (const t of [subject, body]) { const c = refuseContacts(t); if (!c.ok) return fail(c.code); }
    if (a.from_template_id) {   // a draft derived from a template the model saw only as an excerpt would be a truncated copy (critic 95 N-2)
      const src = await ctx.tx.query<{ name: string; subject: string; body_text: string; designed: boolean }>(`SELECT name, subject, body_text, design IS NOT NULL AS designed FROM templates WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, a.from_template_id]);
      if (!src.rows[0]) return fail('not_found');
      if (src.rows[0].designed || isCutView(templateView(src.rows[0]))) return fail('draft_not_editable');   // a designed one is copied with design_draft
    }
    const conflict = await imitatesLocked(ctx, body, '', subject, ''); if (conflict) return fail(conflict);
    const lint = await lintOf(ctx, subject, body);
    // D-3: stored exactly as the owner's own composer stores it (the shared pure `applyAdvertisingLabel`), so lint L-09 passes.
    const stored = applyAdvertisingLabel(subject, lint.t.settings.commercialLabel);
    const ins = await ctx.tx.query<{ id: string; content_version: number }>(
      `INSERT INTO broadcasts (tenant_id, subject, body_text, from_template_id) VALUES ($1,$2,$3,$4) RETURNING id, content_version`, [ctx.tenantId, stored, body, a.from_template_id]);
    const d = ins.rows[0]!;
    return { llm: ok({ draft_id: d.id, content_version: d.content_version, ...lint.summary }), cards: [{ kind: 'composer', id: d.id }], effects: [{ effect: 'draft_created', refId: d.id }] };
  },
};

const updateDraft: ToolDef = {
  name: 'update_draft', tier: 'prepare',
  args: z.object({ id: uuid, based_on_version: z.number().int().min(0), subject: z.string().max(400).refine(noNul), body: z.string().max(60_000).refine(noNul) }).strict(),
  result: orFail(draftWritten),
  async run(ctx, a) {
    const cur = await ctx.tx.query<{ subject: string; body_text: string; content_version: number; send_locked_at: Date | null; has_body_html: boolean; designed: boolean; unfinished: number | null }>(
      `SELECT subject, body_text, content_version, send_locked_at, has_body_html, design IS NOT NULL AS designed, unfinished_count AS unfinished FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND status = 'draft' AND automation_id IS NULL AND NOT is_self_test FOR UPDATE`, [ctx.tenantId, a.id]);
    const d = cur.rows[0]; if (!d) return fail('not_found');
    const view = draftView(d);
    // Parts the owner has begun belong to a designed message: plain text beside them would be lost at the owner's next save.
    if (d.send_locked_at || d.has_body_html || d.designed || d.unfinished || LANE_TOKEN.test(d.body_text) || isCutView(view)) return fail('draft_not_editable');
    if (d.content_version !== a.based_on_version) return fail('draft_changed');
    const back = restoreFields({ subject: a.subject as string, body: a.body as string }, view.map);
    if (!back.ok) return fail(back.code);
    const s = cleanSubject(back.fields.subject); const bodyText = back.fields.body;
    if (s === '') return fail('subject_required'); if (bodyText.trim() === '') return fail('body_required');
    const conflict = await imitatesLocked(ctx, bodyText, d.body_text, s, d.subject); if (conflict) return fail(conflict);
    const lint = await lintOf(ctx, s, bodyText);
    const up = await ctx.tx.query<{ content_version: number }>(`UPDATE broadcasts SET subject = $3, body_text = $4 WHERE tenant_id = $1 AND id = $2 RETURNING content_version`, [ctx.tenantId, a.id, applyAdvertisingLabel(s, lint.t.settings.commercialLabel), bodyText]);
    if (!up.rows[0]) return fail('draft_not_editable');
    return { llm: ok({ draft_id: a.id, content_version: up.rows[0].content_version, ...lint.summary }), cards: [{ kind: 'composer', id: a.id }], effects: [{ effect: 'draft_updated', refId: a.id }] };
  },
};

// ---- pictures ---------------------------------------------------------------------------------------------------
type AssistantPicture = { id: string; alt: string; sha256: string; width: number; height: number; bytes: number; type: string };
/** The assistant role may read exactly these columns: no file name, no blob key (db/policies/rls.sql). */
const PICTURE_COLUMNS = `id, alt_text AS alt, sha256, width, height, size_bytes AS bytes, content_type AS type`;
const factsOf = (p: AssistantPicture): PictureFacts => ({ pictureId: p.id, sha256: p.sha256, width: p.width, height: p.height, bytes: p.bytes, kind: p.type === 'image/png' ? 'png' : 'jpeg' });

/** Only pictures that have words: without them the model could not know what it is placing, and a reader would get nothing instead of it. */
const listPictures: ToolDef = {
  name: 'list_pictures', tier: 'read', args: z.object({}).strict(),
  result: z.object({ ok: z.literal(true), pictures: z.array(z.object({ picture_id: uuid, alt: ownerText }).strict()).max(60), more: z.boolean() }).strict(),
  async run(ctx) {
    const r = await ctx.tx.query<AssistantPicture>(
      `SELECT ${PICTURE_COLUMNS} FROM pictures WHERE tenant_id = $1 AND deleted_at IS NULL AND alt_text <> '' ORDER BY created_at DESC, id LIMIT 61`, [ctx.tenantId]);
    return { llm: ok({ pictures: r.rows.slice(0, 60).map((p) => ({ picture_id: p.id, alt: tokenise(seen(p.alt)).text })), more: r.rows.length > 60 }) };
  },
};

/** Held until the draft is stored, as the owner's own save does (`findPictures`): a picture cannot be deleted while it is being placed. */
async function libraryPictures(ctx: ToolCtx, ids: string[]): Promise<Map<string, PictureRef>> {
  if (ids.length === 0) return new Map();
  await lockPictures(ctx.tx, ids, 'shared');
  const r = await ctx.tx.query<AssistantPicture>(
    `SELECT ${PICTURE_COLUMNS} FROM pictures WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL AND alt_text <> '' ORDER BY id`, [ctx.tenantId, ids]);
  return new Map(r.rows.map((p) => [p.id, { ...factsOf(p), alt: seen(p.alt) }]));
}
async function brandOf(ctx: ToolCtx): Promise<BrandLook | null> {
  const r = await ctx.tx.query<{ palette: BrandLook['palette']; accent: string | null; font: BrandLook['font']; masthead: boolean; logo_picture_id: string | null }>(
    `SELECT palette, accent, font, masthead, logo_picture_id FROM brand_styles WHERE tenant_id = $1`, [ctx.tenantId]);
  const b = r.rows[0]; if (!b) return null;
  if (b.logo_picture_id !== null) await lockPictures(ctx.tx, [b.logo_picture_id], 'shared');
  const logo = b.logo_picture_id === null ? undefined
    : (await ctx.tx.query<AssistantPicture>(`SELECT ${PICTURE_COLUMNS} FROM pictures WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, b.logo_picture_id])).rows[0];
  return { palette: b.palette, accent: b.accent, font: b.font, masthead: b.masthead, ...(logo ? { logo: factsOf(logo) } : {}) };
}

/**
 * A new designed draft (`id` null), or the whole design of an existing one, plain or designed. The blocks go through the same
 * `parseDesign` as the owner's editor, so nothing the assistant can write is something the owner could not have built by hand.
 */
const designDraft: ToolDef = {
  name: 'design_draft', tier: 'prepare',
  args: z.object({ id: nullable(uuid), based_on_version: z.number().int().min(0).nullable(), subject: z.string().max(400).refine(noNul), design: modelDesignSchema }).strict(),
  result: orFail(draftWritten),
  async run(ctx, a) {
    let subjectBefore = ''; let current: EmailDesign | null = null; let map: View['map'] = new Map(); let visible = new Set<string>(); let before = ''; let unfinished = 0;
    if (a.id !== null) {
      const cur = await ctx.tx.query<{ subject: string; body_text: string; content_version: number; send_locked_at: Date | null; has_body_html: boolean; design: EmailDesign | null; unfinished: number | null }>(
        `SELECT subject, body_text, content_version, send_locked_at, has_body_html, design, unfinished_count AS unfinished FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND status = 'draft' AND automation_id IS NULL AND NOT is_self_test FOR UPDATE`, [ctx.tenantId, a.id]);
      const d = cur.rows[0]; if (!d) return fail('not_found');
      // A plain draft with a file block is turned into a design by the owner's own button, which keeps the file.
      if (d.send_locked_at || d.has_body_html || (d.design === null && LANE_TOKEN.test(d.body_text))) return fail('draft_not_editable');
      if (d.content_version !== a.based_on_version) return fail('draft_changed');
      const text = d.design ? null : draftView(d);
      const shown = d.design ? designView({ subject: d.subject, design: d.design }) : isCutView(text!) ? null : text;
      if (shown === null) return fail('draft_not_editable');
      subjectBefore = d.subject; current = d.design; map = shown.map; unfinished = d.unfinished ?? 0;
      visible = 'design' in shown ? seenTokens(shown.subject, renderedText(shown.design), map) : new Set(map.keys());
      before = d.design ? `${renderedText(toModelDesign(d.design))}\n${hiddenText(toModelDesign(d.design))}` : d.body_text;
    }
    const model = withoutNewAlts(a.design as ModelDesign, current);
    const library = await libraryPictures(ctx, picturesNamed(model));
    before += `\n${[...library.values()].map((p) => p.alt).join('\n')}`;   // the owner's own words, not the assistant's
    const back = restoreFields({ subject: a.subject as string, ...stringsOf(model) } as Record<string, string>, map,
      { optional: new Set([...map.keys()].filter((k) => !visible.has(k))) });
    if (!back.ok) return fail(back.code);
    // Read as the reader will read it, placeholders in place: nothing cut across blocks, and nothing that was visible put where it is not.
    if (hasSplitContact(model, a.subject as string)) return fail('contact_detail_in_text');
    const subject = cleanSubject(back.fields['subject']!); if (subject === '') return fail('subject_required');
    const input = toDesignInput(withStrings(model, back.fields), current, library, current === null ? await brandOf(ctx) : null); if (input === null) return fail('placeholder_changed');
    const parsed = parseDesign(input);
    if (!parsed.ok) return { llm: { ok: false as const, error: 'design_invalid' as const, at: parsed.error.path } };
    if (!parsed.design.blocks.some(isContentBlock)) return fail('body_required');
    // The parts the owner has begun stay beside the new design: together they must still be a message the editor can open.
    try { checkTogether(parsed.design, unfinished); } catch (err) { if (err instanceof UnfinishedRefused) return fail('too_long'); throw err; }
    if (pictureWeight(parsed.design) > PICTURE_LIMITS.messageBytes) return { llm: { ok: false as const, error: 'design_invalid' as const, at: 'pictures' } };
    // The same promise as every other text the assistant writes: the locked parts are the app's (footer, label, identity).
    const t = await tenantContext(ctx);
    const body = designBodyText(parsed.design, { brandName: t.displayName, replyAddress: '' });
    if ([...body].length > DESIGN_TEXT_MAX) return fail('too_long');
    const words = toModelDesign(parsed.design);
    // Measured on what will be STORED: the parser drops empty prices and collapses spaces, and either can take a phone number with it.
    const read = asRead(subject, renderedText(words));
    if ([...visible].some((k) => !stillShown(map.get(k)!, read))) return fail('placeholder_changed');
    const conflict = await imitatesLocked(ctx, `${renderedText(words)}\n${hiddenText(words)}`, before, subject, subjectBefore); if (conflict) return fail(conflict);
    const lint = await lintOf(ctx, subject, body, parsed.design, unfinished);
    const stored = applyAdvertisingLabel(subject, t.settings.commercialLabel);
    const w = a.id === null
      ? await ctx.tx.query<{ id: string; content_version: number }>(`INSERT INTO broadcasts (tenant_id, subject, body_text, design) VALUES ($1,$2,$3,$4::jsonb) RETURNING id, content_version`, [ctx.tenantId, stored, body, JSON.stringify(parsed.design)])
      : await ctx.tx.query<{ id: string; content_version: number }>(`UPDATE broadcasts SET subject = $3, body_text = $4, design = $5::jsonb WHERE tenant_id = $1 AND id = $2 RETURNING id, content_version`, [ctx.tenantId, a.id, stored, body, JSON.stringify(parsed.design)]);
    const row = w.rows[0]; if (!row) return fail('draft_not_editable');
    return { llm: ok({ draft_id: row.id, content_version: row.content_version, ...lint.summary }), cards: [{ kind: 'composer', id: row.id }], effects: [{ effect: a.id === null ? 'draft_created' : 'draft_updated', refId: row.id }] };
  },
};
const LANE_TOKEN = /\{\{\s*swenlly\s*:/i;

async function templateChecks(ctx: ToolCtx, name: string, subject: string, body: string) {
  if (name === '') return 'name_required' as const; if ([...name].length > TEMPLATE_NAME_MAX) return 'name_too_long' as const;
  if (subject === '') return 'subject_required' as const; if (body.trim() === '') return 'body_required' as const;
  if ([...subject].length > TEMPLATE_SUBJECT_MAX || body.length > TEMPLATE_BODY_MAX) return 'too_long' as const;
  const lint = await lintOf(ctx, subject, body);
  const conflict = templateSurroundsConflict({ subject: normaliseForLint(subject), bodyText: normaliseForLint(body) }, { displayName: lint.t.displayName, senderIdentification: lint.t.settings.senderIdentityLine });
  if (conflict) return conflict;
  if (!lint.r.sendable) return 'lint_blocked' as const;
  return lint.summary;
}
const templateWritten = { template_id: uuid, content_version: z.number().int().min(1), ...lintShape };

const saveTemplate: ToolDef = {
  name: 'save_template', tier: 'prepare',
  args: z.object({ name: z.string().max(400).refine(noNul), subject: z.string().max(400).refine(noNul), body: z.string().max(60_000).refine(noNul), derived_from_template_id: nullable(uuid) }).strict(),
  result: orFail(templateWritten),
  async run(ctx, a) {
    // F-7: a copy derived from an owner template is shown to the model tokenised (⟦טלפון 1⟧), so its placeholders are put back from the source
    // template's own map before anything is checked or stored, as update_draft / update_template do. A new template (no source) has an empty map, so a
    // literal contact detail or a placeholder-shaped token the model writes is refused by restoreFields.
    let map: ReturnType<typeof tokeniseFields>['map'] = new Map();
    if (a.derived_from_template_id) {
      const src = await ctx.tx.query<{ name: string; subject: string; body_text: string; designed: boolean }>(`SELECT name, subject, body_text, design IS NOT NULL AS designed FROM templates WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, a.derived_from_template_id]);
      if (!src.rows[0]) return fail('not_found');
      const tk = templateView(src.rows[0]);
      if (src.rows[0].designed || isCutView(tk)) return fail('draft_not_editable');
      map = tk.map;
    }
    const back = restoreFields({ name: a.name as string, subject: a.subject as string, body: a.body as string }, map);
    if (!back.ok) return fail(back.code);
    const name = cleanName(back.fields.name); const subject = cleanSubject(back.fields.subject); const body = back.fields.body;
    const chk = await templateChecks(ctx, name, subject, body); if (typeof chk === 'string') return fail(chk as (typeof ERR)[number]);
    const at = ctx.env.clock.now();
    await ctx.tx.query('SAVEPOINT assistant_template');
    try {
      const r = await ctx.tx.query<{ id: string; content_version: number }>(
        `INSERT INTO templates (tenant_id, name, subject, body_text, derived_from_template_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6) RETURNING id, content_version`,
        [ctx.tenantId, name, subject, body, a.derived_from_template_id, at]);
      await ctx.tx.query('RELEASE SAVEPOINT assistant_template');
      const t = r.rows[0]!;
      return { llm: ok({ template_id: t.id, content_version: t.content_version, ...chk }), effects: [{ effect: 'template_created', refId: t.id }], cards: [] };
    } catch (err) {
      await ctx.tx.query('ROLLBACK TO SAVEPOINT assistant_template');
      if ((err as { code?: string }).code === '23505') return fail('conflict_duplicate');
      throw err;
    }
  },
};

const updateTemplate: ToolDef = {
  name: 'update_template', tier: 'prepare',
  args: z.object({ id: uuid, based_on_version: z.number().int().min(0), name: z.string().max(400).refine(noNul), subject: z.string().max(400).refine(noNul), body: z.string().max(60_000).refine(noNul) }).strict(),
  result: orFail(templateWritten),
  async run(ctx, a) {
    const cur = await ctx.tx.query<{ name: string; subject: string; body_text: string; content_version: number; created_by_actor: string; owner_saved_at: Date | null }>(
      `SELECT name, subject, body_text, content_version, created_by_actor::text AS created_by_actor, owner_saved_at FROM templates WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [ctx.tenantId, a.id]);
    const t = cur.rows[0]; if (!t) return fail('not_found');
    const view = templateView(t);
    if (t.created_by_actor !== 'assistant' || t.owner_saved_at || isCutView(view)) return fail('draft_not_editable');
    if (t.content_version !== a.based_on_version) return fail('draft_changed');
    const back = restoreFields({ name: a.name as string, subject: a.subject as string, body: a.body as string }, view.map);
    if (!back.ok) return fail(back.code);
    const name = cleanName(back.fields.name); const subject = cleanSubject(back.fields.subject); const body = back.fields.body;
    const chk = await templateChecks(ctx, name, subject, body); if (typeof chk === 'string') return fail(chk as (typeof ERR)[number]);
    const up = await ctx.tx.query<{ content_version: number }>(`UPDATE templates SET name = $3, subject = $4, body_text = $5, updated_at = $6 WHERE tenant_id = $1 AND id = $2 RETURNING content_version`,
      [ctx.tenantId, a.id, name, subject, body, ctx.env.clock.now()]);
    if (!up.rows[0]) return fail('draft_not_editable');
    return { llm: ok({ template_id: a.id, content_version: up.rows[0].content_version, ...chk }), effects: [{ effect: 'template_updated', refId: a.id }] };
  },
};

const createGroup: ToolDef = {
  name: 'create_group', tier: 'prepare', args: z.object({ name: z.string().max(400).refine(noNul) }).strict(),
  result: orFail({ group_id: uuid }),
  async run(ctx, a) {
    const v = checkGroupName(a.name, ctx.env.reservedGroupWords);
    if (!v.ok) return fail(v.code as (typeof ERR)[number]);
    const c = refuseContacts(v.name); if (!c.ok) return fail(c.code);
    const n = await ctx.tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM groups WHERE tenant_id = $1 AND archived_at IS NULL`, [ctx.tenantId]);
    if (Number(n.rows[0]?.n ?? '0') >= MAX_GROUPS_PER_TENANT) return fail('too_many_groups');
    // RT91-04 / review 82 L-1: uniqueness is per visibility class (migration 0347), so a name held by a HIDDEN (import-value) group does not
    // block this insert: a hidden collision and a free name both create the group under the requested name, with the same answer.
    // Only a clash with a group the assistant may see is a duplicate.
    await ctx.tx.query('SAVEPOINT assistant_group');
    try {
      const r = await ctx.tx.query<{ id: string }>(`INSERT INTO groups (tenant_id, name) VALUES ($1,$2) RETURNING id`, [ctx.tenantId, v.name]);
      await ctx.tx.query('RELEASE SAVEPOINT assistant_group');
      return { llm: ok({ group_id: r.rows[0]!.id }), effects: [{ effect: 'group_created', refId: r.rows[0]!.id }] };
    } catch (err) {
      await ctx.tx.query('ROLLBACK TO SAVEPOINT assistant_group');
      if ((err as { code?: string }).code === '23505') return fail('conflict_duplicate');
      throw err;
    }
  },
};

const CARD_TABLE: Record<string, string | null> = { import_review: 'import_batches', group_assign: 'groups', composer: 'broadcasts' };
const showCard: ToolDef = {
  name: 'show_card', tier: 'prepare', args: z.object({ kind: z.enum(SHOW_CARD_KINDS), id: nullable(uuid) }).strict(),
  result: orFail({ shown: z.literal(true) }),
  async run(ctx, a) {
    const table = CARD_TABLE[a.kind as string];
    if (table && a.id) {
      // The id must be visible to this tenant (RLS). `group_assign` may carry null.
      const r = await ctx.tx.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, a.id]);
      if (r.rowCount === 0) return fail('not_found');
    } else if ((a.kind === 'import_review' || a.kind === 'composer') && !a.id) return fail('invalid_args');
    else if (!table && a.id) return fail('invalid_args');
    return { llm: ok({ shown: true as const }), cards: [{ kind: a.kind, id: a.id ?? null }] };
  },
};

const sendTestToOwner: ToolDef = {
  name: 'send_test_to_owner', tier: 'self_test', args: z.object({ source: z.enum(SEND_TEST_SOURCES), id: nullable(uuid) }).strict(),
  result: orFail({ queued: z.boolean() }),
  async run(ctx, a) {
    if ((a.source === 'neutral') !== (a.id === null)) return fail('invalid_args');
    const now = ctx.env.clock.now();
    if (a.source !== 'neutral') {
      const r = await ctx.tx.query(a.source === 'draft' ? `SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND status = 'draft'` : `SELECT 1 FROM templates WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, a.id]);
      if (r.rowCount === 0) return fail('not_found');
      // Unfinished parts would be missing from the test and nothing would say so: the owner finishes them in the editor first.
      if (a.source === 'draft' && (await ctx.tx.query(`SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND id = $2 AND unfinished_count IS NOT NULL`, [ctx.tenantId, a.id])).rowCount) return fail('draft_not_editable');
    }
    const u = await ctx.tx.query<{ requested_at: Date }>(`SELECT requested_at FROM test_sends WHERE tenant_id = $1 AND requested_at >= $2 ORDER BY requested_at`, [ctx.tenantId, new Date(now.getTime() - 24 * 3_600_000)]);
    if (evaluateLimit({ requestedAt: u.rows.map((r) => r.requested_at) }, now).limited) return fail('rate_limited');
    const ts = await ctx.tx.query<{ id: string }>(`INSERT INTO test_sends (tenant_id, source_kind, source_id, requested_at) VALUES ($1,$2,$3,$4) RETURNING id`, [ctx.tenantId, a.source, a.id, now]);
    const id = ts.rows[0]!.id;
    await ctx.tx.query(`INSERT INTO jobs (kind, tenant_id, payload, idempotency_key, run_after, max_attempts) VALUES ('send_owner_test',$1,$2::jsonb,$3,$4,5)`, [ctx.tenantId, JSON.stringify({ testSendId: id }), `owner-test:${id}`, now]);
    return { llm: ok({ queued: true }), effects: [{ effect: 'test_queued', refId: id }], cards: [] };
  },
};

export const TOOL_REGISTRY: Readonly<Record<ToolName, ToolDef>> = Object.freeze({
  get_setup_state: getSetupState, get_list_summary: getListSummary, get_import_status: getImportStatus, list_groups: listGroups, list_templates: listTemplates,
  list_pictures: listPictures, list_drafts: listDrafts, get_draft: getDraft, get_template: getTemplate, get_broadcast_report: getBroadcastReport,
  create_draft: createDraft, update_draft: updateDraft, design_draft: designDraft, save_template: saveTemplate, update_template: updateTemplate,
  create_group: createGroup, show_card: showCard, send_test_to_owner: sendTestToOwner,
});

export type ToolRun = { ok: true; outcome: ToolOutcome } | { ok: false; code: 'invalid_args' | 'unknown_tool' | 'result_rejected' };

/**
 * The one entry point: validate the model's arguments, run, then validate the result before the model may see it.
 *
 * Two checks on the result (review 82 M-3). The allow-list schema fixes its SHAPE (enums, counts, ids, closed codes), but a free-text
 * field (`z.string()`) passes any string, so every string and key of the result is also walked with the egress tripwire's own rule
 * (`toolOutputHits`: a server UUID is exempt only under an id key, anything else that looks like a contact detail is a hit). A hit is
 * `result_rejected`, and the caller rolls the tool's writes back (`runInSavepoint`). Without it a tool that forgot to tokenise a field
 * leaked to the model and then, being stored, blocked the conversation on every later request.
 *
 * This is the ONE walk of a tool's output (the loop does not repeat it, review 85 m4). `runToolWith` takes the registry as a
 * parameter and is exported for tests only (the doc 20 section 7 buggy-tool negative control); production calls `runTool`, which
 * is fixed to the frozen `TOOL_REGISTRY`.
 */
export const runTool = (ctx: ToolCtx, name: string, rawArgs: string): Promise<ToolRun> =>
  runToolWith(TOOL_REGISTRY, ctx, name, rawArgs);

export async function runToolWith(registry: Readonly<Record<string, ToolDef>>, ctx: ToolCtx, name: string, rawArgs: string): Promise<ToolRun> {
  const def = registry === TOOL_REGISTRY
    ? ((TOOL_NAMES as readonly string[]).includes(name) ? TOOL_REGISTRY[name as ToolName] : undefined)
    : (Object.hasOwn(registry, name) ? registry[name] : undefined);
  if (!def) return { ok: false, code: 'unknown_tool' };
  let json: unknown;
  try { json = rawArgs.trim() === '' ? {} : JSON.parse(rawArgs); } catch { return { ok: false, code: 'invalid_args' }; }
  const parsed = def.args.safeParse(json);
  if (!parsed.success) return { ok: false, code: 'invalid_args' };
  const outcome = await def.run(ctx, written(parsed.data));
  const checked = def.result.safeParse(outcome.llm);
  if (!checked.success) return { ok: false, code: 'result_rejected' };
  if (toolOutputHits(checked.data).length > 0) return { ok: false, code: 'result_rejected' };
  return { ok: true, outcome: { ...outcome, llm: checked.data } };
}
