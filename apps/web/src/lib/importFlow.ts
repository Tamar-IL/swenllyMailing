/**
 * apps/web/src/lib/importFlow.ts — the import screens' logic, kept out of the components so it
 * can be tested without a DOM or a fetch mock (this test lane has neither).
 *
 * Everything here is deterministic: which phase a batch is in, what a mapping choice means, when
 * the permission block may submit, what an API refusal becomes in Hebrew, and the two-click
 * submit (`ready` then `commit`) with every refusal mapped to a designed state. Nothing here
 * hides an error: an unknown code falls through to `errors.generic`, never to silence.
 *
 * Recipient data (addresses, names) passes through these functions only as screen state. No
 * function here, and nothing in the import UI, sends it anywhere but `/api/imports*` and
 * `/api/subscribers/manual*`.
 */
import { api, ApiError, type ConsentBasis, type ImportBatch, type ImportConfig, type ImportMapping } from './api.ts';
import { formatNumber, plural } from './format.ts';
import { people as hp } from '../i18n/index.ts';
import { main as he } from '../i18n/index.ts';
import { interpolate } from '../i18n/interpolate.ts';

/** The doc 21 §7.4 default for IMPORT_INVITE_GRACE_MINUTES, used until the config route serves it. */
export const DEFAULT_INVITE_GRACE_MINUTES = 15;
export const inviteGraceMinutes = (config: Pick<ImportConfig, 'inviteGraceMinutes'> | null): number =>
  config?.inviteGraceMinutes ?? DEFAULT_INVITE_GRACE_MINUTES;

export const DEFAULT_PENDING_TTL_DAYS = 7;

export const fill = (template: string, values: Record<string, string | number>): string =>
  interpolate(template, values).join('');

// ---------------------------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------------------------

export type Phase =
  | 'processing' | 'failed' | 'mapping' | 'review' | 'ready' | 'progress' | 'halted' | 'expired' | 'cancelled';

export function phaseOf(batch: Pick<ImportBatch, 'status'>): Phase {
  switch (batch.status) {
    case 'uploaded': case 'parsing': return 'processing';
    case 'failed': return 'failed';
    case 'staged': return 'mapping';
    case 'mapped': return 'review';
    case 'ready': return 'ready';
    case 'committing': case 'committed': return 'progress';
    case 'halted': return 'halted';
    case 'expired': return 'expired';
    case 'cancelled': return 'cancelled';
  }
}

/** Polling is for the two phases whose whole claim is "right now": reading, and sending. */
export function pollMsFor(phase: Phase, waiting = false): number | undefined {
  if (waiting) return 15_000;                       // our approval may come while the screen is open
  if (phase === 'processing') return 2_000;
  if (phase === 'progress' || phase === 'halted') return 10_000;
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------------------------

/** `field:<id>`: the column goes into one of the owner's own fields. */
export type Role = 'email' | 'name' | 'group' | 'skip' | `field:${string}`;

export function rolesFromMapping(headerCount: number, mapping: ImportMapping | null, suggested: readonly { fieldId: string; column: number }[] = []): Role[] {
  const roles: Role[] = Array.from({ length: headerCount }, () => 'skip');
  for (const f of suggested) if (f.column < headerCount) roles[f.column] = `field:${f.fieldId}`;
  if (!mapping) return roles;
  if (mapping.email < headerCount) roles[mapping.email] = 'email';
  if (mapping.name !== null && mapping.name < headerCount) roles[mapping.name] = 'name';
  if (mapping.group !== null && mapping.group < headerCount) roles[mapping.group] = 'group';
  for (const f of mapping.fields ?? []) if (f.column < headerCount) roles[f.column] = `field:${f.fieldId}`;
  return roles;
}

export type MappingError = 'no_email' | 'two_email' | 'two_name' | 'two_group' | 'two_field' | 'group_name_too_long';
export type MappingResult = { ok: true; mapping: ImportMapping } | { ok: false; error: MappingError };

export function mappingFromRoles(roles: readonly Role[], groupName: string): MappingResult {
  const at = (role: Role): number[] => roles.flatMap((r, i) => (r === role ? [i] : []));
  const email = at('email'); const name = at('name'); const group = at('group');
  if (email.length === 0) return { ok: false, error: 'no_email' };
  if (email.length > 1) return { ok: false, error: 'two_email' };
  if (name.length > 1) return { ok: false, error: 'two_name' };
  if (group.length > 1) return { ok: false, error: 'two_group' };
  const fields = roles.flatMap((r, column) => (r.startsWith('field:') ? [{ fieldId: r.slice(6), column }] : []));
  if (new Set(fields.map((f) => f.fieldId)).size < fields.length) return { ok: false, error: 'two_field' };
  const trimmed = groupName.trim();
  if (trimmed.length > 40) return { ok: false, error: 'group_name_too_long' };
  const mapping: ImportMapping = { email: email[0]!, name: name[0] ?? null, group: group[0] ?? null, ...(fields.length > 0 ? { fields } : {}) };
  // The server refuses a fixed group name alongside a group column, so it is only sent without one.
  if (trimmed !== '' && mapping.group === null) mapping.groupName = trimmed;
  return { ok: true, mapping };
}

export const mappingErrorText = (e: MappingError): string => ({
  no_email: he.imports.noEmail, two_email: he.imports.twoEmail, two_name: he.imports.twoName,
  two_group: he.imports.twoGroup, two_field: hp.importing.twoField, group_name_too_long: he.imports.groupNameTooLong,
}[e]);

// ---------------------------------------------------------------------------------------------
// The permission block (decisions B2/F-A): one tick, one basis from a closed list, note for `other`
// ---------------------------------------------------------------------------------------------

export type Attestation = { attest: boolean; basis: ConsentBasis | ''; note: string };
export const EMPTY_ATTESTATION: Attestation = { attest: false, basis: '', note: '' };
export const NOTE_MAX = 500;

export type AttestationBlocker = 'attest' | 'basis' | 'note' | 'note_too_long';

export function attestationBlocker(a: Attestation): AttestationBlocker | null {
  if (!a.attest) return 'attest';
  if (a.basis === '') return 'basis';
  const note = a.note.trim();
  if (a.basis === 'other' && note === '') return 'note';
  if (note.length > NOTE_MAX) return 'note_too_long';
  return null;
}

export const attestationReason = (a: Attestation): string | null => {
  const blocker = attestationBlocker(a);
  if (blocker === null) return null;
  return blocker === 'note_too_long' ? he.imports.noteTooLong : he.imports.disabledReason;
};

export function attestationBody(a: Attestation): { attest: true; consentBasis: ConsentBasis; consentNote?: string } {
  if (attestationBlocker(a) !== null || a.basis === '') throw new Error('attestation is incomplete');
  const note = a.note.trim();
  return { attest: true, consentBasis: a.basis, ...(note === '' ? {} : { consentNote: note }) };
}

export const importButtonLabel = (n: number, held: boolean): string =>
  (held ? fill(he.imports.saveButton, { n: formatNumber(n) }) : plural(n, he.imports.importButton));

// ---------------------------------------------------------------------------------------------
// Errors -> Hebrew. Every code names what happened; none is dropped.
// ---------------------------------------------------------------------------------------------

export type CopyContext = { maxRows: number; maxBytes: number; xlsxEnabled: boolean; /** A pasted list: no sentence may say "file". */ pasted?: boolean };

const maxMb = (bytes: number): string => formatNumber(Math.max(1, Math.round(bytes / (1024 * 1024))));
const kindsPlural = (xlsx: boolean): string => (xlsx ? he.imports.fileKindsCsvXlsx : he.imports.fileKindsCsv);

/** A batch the server marked `failed`, or an upload it refused: the doc 21 §7.6 sentence. */
export function describeFailureCode(code: string | null, ctx: CopyContext): string {
  const t = importText(ctx.pasted ?? false);
  switch (code) {
    case 'file_too_large': return fill(he.imports.tooLarge, { max: maxMb(ctx.maxBytes) });
    case 'unsupported_type': return fill(he.imports.wrongType, { fileKindsPlural: kindsPlural(ctx.xlsxEnabled) });
    case 'legacy_excel': return he.imports.legacyExcel;
    case 'encrypted_file': return he.imports.encrypted;
    case 'macro_file': return he.imports.scanFailed;
    case 'empty_file': return t.emptyFile;
    case 'too_many_rows': return fill(he.imports.tooManyRows, { maxRows: formatNumber(ctx.maxRows) });
    case 'too_many_columns': return t.tooManyColumns;
    case 'cell_too_long': return t.cellTooLong;
    case 'parse_timeout': return t.parseTimeout;
    case 'no_header': return t.noHeader;
    case 'xlsx_limit': return he.imports.xlsxLimit;
    case 'too_many_staged': return he.imports.tooManyStaged;
    case 'parse_failed': case 'blob_missing': return t.unreadable;
    default: return t.unreadable;
  }
}

/** An upload request that did not return a batch. */
export function describeUploadError(err: unknown, ctx: CopyContext): string {
  if (!(err instanceof ApiError)) return he.errors.generic;
  const t = importText(ctx.pasted ?? false);
  if (err.isOffline) return t.uploadFailed;
  if (err.status === 413) return describeFailureCode('file_too_large', ctx);
  if (err.status === 429) return t.uploadBrake;
  if (err.status === 409 && err.code === 'too_many_staged') return he.imports.tooManyStaged;
  if (err.status === 400) return ctx.pasted ? t.uploadFailed : describeFailureCode('unsupported_type', ctx);
  return t.uploadFailed;
}

/** Any other import call (mapping, delete, ready). */
export function describeImportError(err: unknown): string {
  if (!(err instanceof ApiError)) return he.errors.generic;
  if (err.isOffline) return he.errors.offline;
  if (err.isUnauthorized) return he.errors.sessionExpired;
  if (err.status === 409 && err.code === 'wrong_state') return he.imports.wrongState;
  if (err.status === 400 && (err.code === 'attestation_required' || err.code === 'invalid_consent_basis'
    || err.code === 'consent_note_required' || err.code === 'invalid_consent_note')) return he.imports.attestRequired;
  if (err.status === 400 && err.code === 'invalid_mapping') return he.imports.mappingFailed;
  if (err.code === 'import_group_archived') return he.imports.groupArchived;
  if (err.code === 'import_group_smart') return he.imports.groupSmart;
  if (err.code === 'encoding_fixed') return he.imports.encodingFixed;
  if (err.code === 'encoding_inexact') return he.imports.encodingInexact;
  if (err.code === 'encoding_invalid' || err.code === 'encoding_unavailable' || err.code === 'invalid_encoding') return he.imports.encodingFailed;
  if (err.status === 400 && err.code === 'invalid_query') return he.imports.searchTooLong;
  if (err.status === 400 && err.code === 'invalid_groups') return he.imports.groupsFailed;
  return he.errors.generic;
}

// ---------------------------------------------------------------------------------------------
// The two-click submit: `POST /ready` (records the attestation) then `POST /commit`.
// ---------------------------------------------------------------------------------------------

export type Post = <T>(path: string, body?: unknown) => Promise<T>;
export const defaultPost: Post = (path, body) => api(path, { method: 'POST', body: body ?? {} });

export type HeldCause = 'flag_off' | 'trial' | 'billing' | 'capacity';

export type SubmitOutcome =
  | { kind: 'imported'; batch: ImportBatch }
  /** The list is saved (status `ready`); invitations go out only after approval or room. */
  | { kind: 'saved_held'; batch: ImportBatch; cause: HeldCause; detail: Record<string, unknown> }
  | { kind: 'review_changed'; batch: ImportBatch | null }
  /** Nothing the server accepted is lost; `savedList` says whether `ready` had already succeeded. */
  | { kind: 'failed'; error: unknown; message: string; savedList: boolean };

const batchOf = (err: ApiError): ImportBatch | null => {
  const b = err.detail['batch'];
  return b && typeof b === 'object' ? b as ImportBatch : null;
};

/** A refusal from `/commit` (or the manual route) as the held state it is. */
export function heldCauseOf(err: ApiError): HeldCause | null {
  if (err.status !== 409) return null;
  if (err.code === 'trial_review_pending') return 'trial';
  if (err.code === 'over_capacity') return 'capacity';
  if (err.code === 'commit_unavailable') return err.detail['cause'] === 'flag_off' || err.detail['cause'] === undefined ? 'flag_off' : 'billing';
  return null;
}

export async function commitReady(post: Post, batch: ImportBatch): Promise<SubmitOutcome> {
  try {
    const committed = await post<ImportBatch>(`/api/imports/${batch.id}/commit`, { reviewDigest: batch.reviewDigest });
    return { kind: 'imported', batch: committed };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 409 && err.code === 'review_changed') return { kind: 'review_changed', batch: batchOf(err) };
      const cause = heldCauseOf(err);
      // Our approval: the server has kept the click, so the batch now waits.
      if (cause) return { kind: 'saved_held', cause, detail: err.detail, batch: cause === 'trial' ? { ...batch, waitingForApprovalSince: new Date().toISOString() } : batch };
    }
    return { kind: 'failed', error: err, savedList: true,
      message: err instanceof ApiError && err.isOffline ? he.imports.submitFailedNetwork : describeImportError(err) };
  }
}

export async function submitReview(
  post: Post, input: { batch: ImportBatch; attestation: Attestation; commitEnabled: boolean },
): Promise<SubmitOutcome> {
  const { batch, attestation, commitEnabled } = input;
  let ready = batch;
  if (batch.status !== 'ready') {
    try {
      ready = await post<ImportBatch>(`/api/imports/${batch.id}/ready`,
        { ...attestationBody(attestation), reviewDigest: batch.reviewDigest });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'review_changed') {
        return { kind: 'review_changed', batch: batchOf(err) };
      }
      return { kind: 'failed', error: err, savedList: false,
        message: err instanceof ApiError && err.isOffline
          ? (commitEnabled ? he.imports.submitFailedNetwork : he.imports.saveFailedNetwork) : describeImportError(err) };
    }
  }
  // Respect the server's flag: with commit off there is nothing to ask for. The list is saved.
  if (!commitEnabled) return { kind: 'saved_held', batch: ready, cause: 'flag_off', detail: {} };
  return commitReady(post, ready);
}

/** The held-state sentence for a cause. Never a legal reason (doc 21 §7.7). */
export function heldText(cause: HeldCause, detail: Record<string, unknown>, newRows: number, pasted = false): string {
  if (cause === 'capacity') {
    const cap = detail['planLimit'] ?? detail['ceiling'];
    return typeof cap === 'number'
      ? fill(importText(pasted).overCapacity, { cap: formatNumber(cap), n: formatNumber(newRows) })
      : he.imports.overCapacityNoNumbers;
  }
  if (cause === 'billing') return he.imports.billingInactive;
  return he.imports.heldBelow;
}

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

/** Display order of the `לא ייובאו` chips; a class with 0 rows is not rendered (visual §13 C8). */
export const NOT_IMPORTED_CLASSES = [
  'invalid_syntax', 'role_address', 'duplicate_in_file', 'already_on_list', 'not_invitable',
  'platform_domain', 'owner_address',
] as const;

/** The first chip is "all" (server filter `not_imported`); the rest follow the counts. */
export const ALL_NOT_IMPORTED = 'not_imported';

export function notImportedChips(counts: Record<string, number>, pasted = false): Array<{ key: string; label: string; count: number }> {
  const chips = NOT_IMPORTED_CLASSES
    .filter((k) => (counts[k] ?? 0) > 0)
    .map((k) => ({ key: k, label: importText(pasted).reasons[k]!.chip, count: counts[k]! }));
  if (chips.length === 0) return [];
  return [{ key: ALL_NOT_IMPORTED, label: he.imports.allChip, count: chips.reduce((n, c) => n + c.count, 0) }, ...chips];
}

export const importedCount = (counts: Record<string, number>): number => counts['new'] ?? 0;
export const excludedCount = (counts: Record<string, number>): number => counts['excluded'] ?? 0;
/** Rows the owner took out are neither imported nor in the refused list: they have their own line. */
export const notImportedCount = (batch: Pick<ImportBatch, 'rowCount' | 'counts'>): number =>
  Math.max(0, batch.rowCount - importedCount(batch.counts) - excludedCount(batch.counts));

/** R1: the reason sentence is a function of the class alone; a merged class has exactly one. */
export const reasonText = (cls: string, duplicateOfRow: number | null = null, pasted = false): string =>
  (cls === 'duplicate_in_file' && duplicateOfRow !== null
    ? fill(pasted ? he.imports.duplicateOfPaste : he.imports.duplicateOf, { k: duplicateOfRow })
    : (importText(pasted).reasons[cls]?.text ?? he.imports.reasons['not_invitable']!.text));

/** The `he.imports` strings for a batch: a pasted one swaps in the wording that never mentions a file. */
type Widen<T> = { [K in keyof T]: T[K] extends string ? string : T[K] extends readonly string[] ? readonly string[] : T[K] };
export const importText = (pasted: boolean): Widen<typeof he.imports> => (pasted
  ? { ...he.imports, ...he.importsPaste, reasons: { ...he.imports.reasons, ...he.importsPaste.reasons } }
  : he.imports);

/** Pasted text is numbered as pasted (blank lines count), and it is not "the file". */
export const isPasted = (source: string): boolean => source === 'paste_card' || source === 'chat_paste';

export const PAGE_SIZE = 50;
export const pageCount = (total: number): number => Math.max(1, Math.ceil(total / PAGE_SIZE));

// ---------------------------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------------------------

export type ProgressNumbers = {
  added: number; notAdded: number; scheduled: number; sent: number; confirmed: number;
  objections: number; bounces: number; waiting: number; percent: number;
};

export function progressNumbers(batch: Pick<ImportBatch, 'rowCount' | 'counts' | 'progress'>): ProgressNumbers {
  const added = importedCount(batch.counts);
  const { invitesScheduled: scheduled, invitesSent: sent, confirmed, objections } = batch.progress;
  const total = Math.max(scheduled, added);
  return {
    added, notAdded: Math.max(0, batch.rowCount - added), scheduled, sent, confirmed, objections,
    bounces: batch.progress.bounces ?? 0,
    waiting: Math.max(0, sent - confirmed - objections),
    percent: total === 0 ? 0 : Math.min(100, Math.floor((sent / total) * 100)),
  };
}

export const haltCopy = (reason: ImportBatch['haltReason'], pasted = false): { title: string; body: string } => {
  if (reason === 'bounce') return { title: he.imports.haltedBounceTitle, body: he.imports.haltedBounceBody };
  if (reason === 'operator') return { title: he.imports.haltedOperatorTitle, body: he.imports.haltedOperatorBody };
  return { title: he.imports.haltedObjectionTitle, body: importText(pasted).haltedObjectionBody };
};

export const ttlLabel = (hours: number): string =>
  (hours % 24 === 0 ? plural(hours / 24, he.imports.ttlDays) : plural(hours, he.imports.ttlHours));

// ---------------------------------------------------------------------------------------------
// Manual one-row add (decision O1): preview, then the same attestation and digest as a file
// ---------------------------------------------------------------------------------------------

/**
 * Why a manual add cannot happen (Critic 71 M-1). A refused one-address add is rolled back whole: nothing is
 * kept, so its copy never borrows the file-import "held" sentences, which promise a saved list.
 */
export type ManualCause = 'flag_off' | 'no_account' | 'billing_inactive' | 'trial' | 'capacity' | 'other';

/** Maps the server's `{reason, detail.cause}` (preview body or 409 on the commit) to the one cause the copy keys on. */
export function manualCauseOf(reason: string, detail: Record<string, unknown> | undefined): ManualCause {
  if (reason === 'trial_review_pending') return 'trial';
  if (reason === 'over_capacity') return 'capacity';
  if (reason === 'commit_unavailable') {
    const cause = detail?.['cause'];
    if (cause === 'flag_off' || cause === undefined) return 'flag_off';
    if (cause === 'no_account') return 'no_account';
    if (cause === 'billing_inactive') return 'billing_inactive';
  }
  return 'other';
}

export type ManualPreviewOutcome =
  | { kind: 'ok'; email: string; name: string | null; digest: string }
  /** `commitAvailable: false`: refused up front, no attestation and no save step. */
  | { kind: 'refused'; cause: ManualCause; detail: Record<string, unknown> }
  /** Any class but `new`: a plain sentence, the merged class stays merged (R1). */
  | { kind: 'not_addable'; email: string; text: string }
  | { kind: 'invalid' }
  | { kind: 'rate_limited'; perHour: number | null }
  | { kind: 'failed'; message: string };

const perHourOf = (err: ApiError): number | null => {
  const n = err.detail['perHour'];
  return typeof n === 'number' ? n : null;
};

export async function previewManual(post: Post, input: { email: string; name: string }): Promise<ManualPreviewOutcome> {
  try {
    const p = await post<
      | { commitAvailable?: true; email: string; name: string | null; class: string; reviewDigest: string }
      | { commitAvailable: false; unavailable: { reason: string; detail?: Record<string, unknown> } }
    >('/api/subscribers/manual/preview', { email: input.email.trim(), ...(input.name.trim() ? { name: input.name.trim() } : {}) });
    if (p.commitAvailable === false) {
      const detail = p.unavailable?.detail ?? {};
      return { kind: 'refused', cause: manualCauseOf(p.unavailable?.reason ?? '', detail), detail };
    }
    if (p.class !== 'new') return { kind: 'not_addable', email: p.email, text: reasonText(p.class) };
    return { kind: 'ok', email: p.email, name: p.name, digest: p.reviewDigest };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 429) return { kind: 'rate_limited', perHour: perHourOf(err) };
      if (err.status === 400 && err.code === 'invalid_email') return { kind: 'invalid' };
    }
    return { kind: 'failed', message: describeImportError(err) };
  }
}

export type ManualAddOutcome =
  | { kind: 'added' }
  /** The 409 backstop: the state changed between preview and commit. Nothing was kept. */
  | { kind: 'refused'; cause: ManualCause; detail: Record<string, unknown> }
  | { kind: 'review_changed' }
  | { kind: 'not_addable'; text: string }
  | { kind: 'rate_limited'; perHour: number | null }
  | { kind: 'failed'; message: string };

export async function addManual(
  post: Post, input: { email: string; name: string | null; digest: string; attestation: Attestation },
): Promise<ManualAddOutcome> {
  try {
    await post('/api/subscribers/manual', {
      email: input.email, ...(input.name ? { name: input.name } : {}),
      ...attestationBody(input.attestation), reviewDigest: input.digest,
    });
    return { kind: 'added' };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 429) return { kind: 'rate_limited', perHour: perHourOf(err) };
      if (err.status === 409) {
        if (err.code === 'review_changed') return { kind: 'review_changed' };
        if (err.code === 'not_addable') {
          const cls = err.detail['class'];
          return { kind: 'not_addable', text: reasonText(typeof cls === 'string' ? cls : 'not_invitable') };
        }
        if (err.code === 'commit_unavailable' || err.code === 'trial_review_pending' || err.code === 'over_capacity') {
          return { kind: 'refused', cause: manualCauseOf(err.code, err.detail), detail: err.detail };
        }
      }
    }
    return { kind: 'failed', message: err instanceof ApiError && err.isOffline ? he.imports.manualFailedNetwork : describeImportError(err) };
  }
}
