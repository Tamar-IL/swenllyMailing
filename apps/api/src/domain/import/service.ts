/**
 * domain/import/service.ts — the lifecycle of one import batch (FT-2 Phase 1a).
 *
 *   upload/paste -> [import_parse job] -> staged -> mapping (classify) -> mapped
 *     -> ready (owner attestation recorded HERE, nothing is sent, no subscriber exists)
 *     -> commit (flag + capacity + review digest) -> [import_commit job] -> committed
 *
 * Everything runs inside the tenant transaction the caller owns, EXCEPT the two jobs below, which
 * open their own `withTenant` per chunk. Time is always the injected clock (`deps.clock`) — never
 * SQL `now()` — so a retention cutoff and the timestamp it reads share one source.
 *
 * Refusals that must NOT roll back their own side effects (a re-classification that changed the
 * counts; an operator alert for a trial tenant) are RETURNED as `{ ok: false }`, not thrown.
 */
import { createHash } from 'node:crypto';
import type { Db, Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Config } from '../../config.ts';
import type { Queue } from '../../jobs/queue.ts';
import type { BlobStorePort } from '../../ports/types.ts';
import type { FileScannerPort } from '../../ports/file-scanner.ts';
import { AppError, NotFoundError } from '../../lib/errors.ts';
import { mintToken } from '../../lib/ids.ts';
import { hmacCurrent } from '../../lib/contactHmac.ts';
import { reviewDigest } from '../../lib/reviewDigest.ts';
import { audit } from '../audit/log.ts';
import { raiseAnomaly } from '../audit/anomalies.ts';
import { raiseApprovalWait, raiseOperatorAlert } from '../alerts/alerts.ts';
import { enqueueMail } from '../mail/send.ts';
import { noticeApproved, noticeImportDone } from '../mail/ownerNotices.ts';
import { findTenantById } from '../tenant/resolveAddress.ts';
import { retainUntil } from '../consent/records.ts';
import { loadAccount, lockTrialReview, subscriberHardCeiling } from '../billing/account.ts';
import { SENDING_STATES } from '../billing/lifecycle.ts';
import { tenantDailyCap } from '../delivery/capacity.ts';
import { decodeBytes, normaliseText } from './decode.ts';
import { ImportParseError, parseCsvIsolated } from './parseCsv.ts';
import { parseXlsxIsolated } from './parseXlsx.ts';
import { classifyBatch, mapRow, ownerCounts, type ClassifyDeps, type Mapping } from './classify.ts';
import type { FieldColumn } from './classify.ts';
import { fieldDefs, MAX_FIELDS, writeValues, type FieldDef } from '../people/fields.ts';
import { parseFieldValue } from '../people/values.ts';
import { fieldKey } from '../design/personalize.ts';
import { firstWaveSize, inviteDelayMs, type WaveConfig } from './waves.ts';
import {
  ATTESTATION_TEXT_HE, ATTESTATION_VERSION, attestationRecordText, isConsentBasis, type ConsentBasis,
} from './attestation.ts';

export class ImportError extends AppError {
  readonly status: number;
  constructor(status: number, code: string, message: string = code, detail: Record<string, unknown> = {}) {
    super(code, message, detail);
    this.status = status;
  }
}

export type ImportDeps = {
  queue: Queue; blobStore: BlobStorePort; scanner: FileScannerPort; clock: Clock;
  cfg: Config['imports']; platformMailDomain: string; consentRetentionYears: number;
  pendingTtlDays: number; billingEnabled: boolean; alertWindowSeconds: number;
};

const HOUR = 3_600_000; const DAY = 24 * HOUR;
const addMs = (d: Date, ms: number): Date => new Date(d.getTime() + ms);
const classifyDeps = (d: ImportDeps): ClassifyDeps => ({
  hmac: d.cfg.contactHmac, platformMailDomain: d.platformMailDomain, roleLocalParts: d.cfg.roleLocalParts,
});

export type BatchRow = {
  id: string; source: string; status: string; error_code: string | null; file_sha256: string | null;
  file_bytes: number | null; detected_encoding: string | null; row_count: number;
  counts: Record<string, number>; mapping: (Mapping & { groupName?: string | null; skipGroups?: string[] }) | null; headers: string[] | null;
  consent_basis: string | null; consent_note: string | null; review_digest: string | null;
  created_by_user_id: string | null; owner_ready_at: Date | null; ready_expires_at: Date | null;
  committed_at: Date | null; halted_at: Date | null; halt_reason: string | null;
  invites_scheduled: number; invites_sent: number; bounces: number; complaints: number;
  not_requested: number; declined: number; confirmed: number;
  rows_fingerprint: string | null; ready_reminder_at: Date | null; low_confirm_flagged_at: Date | null;
  staged_expires_at: Date; created_at: Date; rows_purged_at: Date | null; retain_until: Date | null;
  original_filename: string | null; encoding_override: string | null; sheet_count: number | null; last_invite_due_at: Date | null; decode_exact: boolean | null;
  field_issues: Record<string, number>; fields_updated_at: Date | null;
  /** The owner clicked "import" while the account waits for our approval: their click, kept with the digest they saw. */
  commit_asked_at: Date | null; commit_asked_digest: string | null;
  stalled: boolean;
};
const BATCH_COLS = `id, source::text, status::text, error_code::text, file_sha256, file_bytes, detected_encoding,
  row_count, counts, mapping, headers, consent_basis::text, consent_note, review_digest, created_by_user_id,
  owner_ready_at, ready_expires_at, committed_at, halted_at, halt_reason::text, invites_scheduled, invites_sent,
  bounces, complaints, not_requested, declined, confirmed, rows_fingerprint, ready_reminder_at, low_confirm_flagged_at,
  staged_expires_at, created_at, rows_purged_at, retain_until, original_filename, encoding_override, sheet_count, last_invite_due_at, decode_exact,
  field_issues, fields_updated_at, commit_asked_at, commit_asked_digest,
  -- "Working" with nothing left to do the work: the job gave up, or was lost.
  (status::text IN ('uploaded', 'parsing', 'committing') AND NOT EXISTS (
     SELECT 1 FROM jobs j WHERE j.tenant_id = import_batches.tenant_id AND j.state IN ('queued', 'running')
        AND j.kind = CASE WHEN import_batches.status::text = 'committing' THEN 'import_commit' ELSE 'import_parse' END
        AND j.payload ->> 'batchId' = import_batches.id::text)) AS stalled`;

export async function loadBatch(tx: Tx, tenantId: string, id: string, forUpdate = false): Promise<BatchRow | null> {
  const r = await tx.query<BatchRow>(
    `SELECT ${BATCH_COLS} FROM import_batches WHERE tenant_id = $1 AND id = $2${forUpdate ? ' FOR UPDATE' : ''}`, [tenantId, id]);
  return r.rows[0] ?? null;
}

/** The digest the owner's card shows and both owner-commit clicks must echo (R6). */
export function batchDigest(b: Pick<BatchRow, 'id' | 'mapping' | 'counts' | 'rows_fingerprint'>): string {
  return reviewDigest('import_ready', {
    batchId: b.id, mapping: b.mapping, counts: b.counts, rows: b.rows_fingerprint,
    // The owner's unticked file groups ride in `mapping.skipGroups`, which the digest already binds.
    groupAssignment: b.mapping ? { column: b.mapping.group ?? null, single: b.mapping.groupName ?? null } : null,
  });
}

/**
 * Doc 21 7.4 "צפי סיום השליחה": the due time of the last scheduled invite (written from the injected clock when
 * the waves were laid out). Omitted (null) when nothing is left to send, the import is halted, or that time has
 * already passed without every invite going out (the sender cannot say when).
 */
export function estimatedFinishAt(b: Pick<BatchRow, 'status' | 'invites_scheduled' | 'invites_sent' | 'last_invite_due_at'>, now: Date): string | null {
  if (b.status !== 'committing' && b.status !== 'committed') return null;
  if (b.invites_sent >= b.invites_scheduled || !b.last_invite_due_at || b.last_invite_due_at <= now) return null;
  return b.last_invite_due_at.toISOString();
}

/** What the API exposes. R1: no suppressed/previously_invited/platform_blocked, only `not_invitable`. */
export function batchView(b: BatchRow, deps: Pick<ImportDeps, 'cfg' | 'clock'>): Record<string, unknown> {
  return {
    filename: b.original_filename, sheetCount: b.sheet_count, encodingOverride: b.encoding_override,
    id: b.id, source: b.source, status: b.status, stalled: b.stalled, errorCode: b.error_code, rowCount: b.row_count,
    detectedEncoding: b.detected_encoding, headers: b.headers, mapping: b.mapping, counts: b.counts,
    suggestedMapping: b.headers && !b.mapping ? suggestMapping(b.headers) : null,
    reviewDigest: b.mapping ? batchDigest(b) : null,
    consentBasis: b.consent_basis, readyAt: b.owner_ready_at, readyExpiresAt: b.ready_expires_at,
    stagedExpiresAt: b.staged_expires_at, committedAt: b.committed_at,
    haltedAt: b.halted_at, haltReason: b.halt_reason,
    progress: {
      invitesScheduled: b.invites_scheduled, invitesSent: b.invites_sent, confirmed: b.confirmed,
      objections: b.not_requested + b.declined + b.complaints, bounces: b.bounces,
      estimatedFinishAt: estimatedFinishAt(b, deps.clock.now()),
    },
    fieldIssues: b.field_issues, fieldsUpdatedAt: b.fields_updated_at,
    waitingForApprovalSince: b.status === 'ready' ? b.commit_asked_at : null,
    commitEnabled: deps.cfg.commitEnabled, createdAt: b.created_at,
  };
}

const EMAIL_HEADER = /^(e-?mail|email|mail|address|אימייל|דוא"?ל|דואר|מייל|כתובת)/i;
const NAME_HEADER = /^(name|full ?name|שם(?!\s+(?:ה?משפחה|פרטי)))/i;
/** Taken when the file has no full name: a first name is a name to greet by, a last name alone is not. */
const FIRST_NAME_HEADER = /^(first[ _-]?name|given ?name|שם\s+פרטי)/i;
const GROUP_HEADER = /^(group|קבוצה|קטגוריה|tag)/i;
export function suggestMapping(headers: readonly string[], taken: readonly FieldColumn[] = []): Mapping | null {
  const own = new Set(taken.map((f) => f.column));
  const find = (re: RegExp, not: number[] = []) => headers.findIndex((h, i) => re.test(h.trim()) && !not.includes(i) && !own.has(i));
  const email = find(EMAIL_HEADER);
  if (email < 0) return null;
  const full = find(NAME_HEADER, [email]);
  const name = full >= 0 ? full : find(FIRST_NAME_HEADER, [email]);
  const group = find(GROUP_HEADER, [email, name]);
  return { email, name: name >= 0 ? name : null, group: group >= 0 ? group : null };
}

/** As people type a heading: quotes, colons, stars, points and accents apart, it is the same name. */
const looseKey = (s: string): string => fieldKey(s.normalize('NFKD').replace(/[\p{M}\p{P}\p{S}]/gu, ' ')).replace(/ /g, '');
/**
 * The columns whose heading is the name of one of the owner's own fields, or a name it had before. The exact name wins;
 * one that only looks alike counts when it can mean a single field. A field takes one column, the first.
 */
export function suggestFields(headers: readonly string[], defs: readonly FieldDef[]): FieldColumn[] {
  const out: FieldColumn[] = [];
  const pick = (match: (header: string) => FieldDef[]): void => headers.forEach((h, column) => {
    const hit = h.trim() === '' ? [] : match(h);
    if (hit.length !== 1 || out.some((f) => f.column === column || f.fieldId === hit[0]!.id)) return;
    out.push({ fieldId: hit[0]!.id, column });
  });
  // What a field is called today is asked first, exactly and then loosely; what it used to be called only after that.
  for (const names of [(d: FieldDef) => [d.name], (d: FieldDef) => d.aliases]) {
    pick((h) => defs.filter((d) => names(d).some((n) => fieldKey(n) === fieldKey(h))));
    pick((h) => (looseKey(h) === '' ? [] : defs.filter((d) => names(d).some((n) => looseKey(n) === looseKey(h)))));
  }
  return out.sort((a, b) => a.column - b.column);
}

/** The owner's own file name for the review screen: no path, no controls or bidi marks, at most 255 characters. */
export function safeFilename(raw: string | null): string | null {
  if (raw === null) return null;
  return cleanName(raw.split(/[\\/]/).pop() ?? '', 255);
}

// ---------------------------------------------------------------------------------------------
// upload / paste
// ---------------------------------------------------------------------------------------------
export async function createFromBytes(
  tx: Tx, deps: ImportDeps,
  input: { tenantId: string; userId: string; source: 'file_csv' | 'paste_card' | 'chat_paste'; filename: string | null; bytes: Buffer },
  onBlob?: (key: string) => void,
): Promise<BatchRow> {
  const now = deps.clock.now();
  const { cfg } = deps;
  if (input.bytes.length > Math.max(cfg.maxBytesCsv, cfg.maxBytesXlsx)) throw new ImportError(413, 'file_too_large', 'file_too_large', { maxBytes: cfg.maxBytesXlsx });
  // CR-5: the brake and the staged limit are check-then-insert; one lock per tenant makes concurrent uploads count each other.
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`import_upload:${input.tenantId}`]);
  if (input.source === 'file_csv') {
    // A cheap per-tenant brake on repeated large uploads, on the injected clock (AppSec L-2).
    const recent = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM import_batches WHERE tenant_id = $1 AND source::text IN ('file_csv','file_xlsx') AND created_at > $2`, [input.tenantId, addMs(now, -HOUR)]);
    if (Number(recent.rows[0]?.n ?? '0') >= cfg.uploadsPerHour) throw new ImportError(429, 'rate_limited', 'rate_limited', { perHour: cfg.uploadsPerHour });
  }
  const live = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM import_batches WHERE tenant_id = $1 AND status IN ('uploaded','parsing','staged','mapped')`, [input.tenantId]);
  if (Number(live.rows[0]?.n ?? '0') >= cfg.maxStagedPerTenant) {
    throw new ImportError(409, 'too_many_staged', 'too_many_staged', { max: cfg.maxStagedPerTenant });
  }
  let verdict = input.source === 'file_csv' ? deps.scanner.scan(input.bytes, input.filename) : { ok: true as const, kind: 'csv' as const };
  // XLSX is its own flag (AppSec-gated separately) and its own, larger, size cap.
  if (verdict.ok && verdict.kind === 'xlsx' && !cfg.xlsxEnabled) verdict = { ok: false, code: 'unsupported_type' };
  // A refused file (flag off, wrong type) is told why, not "too large"; the overall ceiling was checked above.
  const limitBytes = !verdict.ok ? Infinity : verdict.kind === 'xlsx' ? cfg.maxBytesXlsx : cfg.maxBytesCsv;
  if (input.bytes.length > limitBytes) throw new ImportError(413, 'file_too_large', 'file_too_large', { maxBytes: limitBytes });
  const source = verdict.ok && verdict.kind === 'xlsx' ? 'file_xlsx' : input.source;
  const stagedExpires = addMs(now, cfg.stagedTtlHours * HOUR);
  if (!verdict.ok) {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO import_batches (tenant_id, source, status, error_code, file_bytes, created_by_user_id, created_at, staged_expires_at, original_filename)
       VALUES ($1,$2::import_source,'failed',$3::import_error_code,$4,$5,$6,$7,$8) RETURNING id`,
      [input.tenantId, input.source, verdict.code, input.bytes.length, input.userId, now, stagedExpires, safeFilename(input.filename)]);
    await audit(tx, { tenantId: input.tenantId, action: 'import.parse_failed', decision: 'denied', actorType: 'user',
      actorUserId: input.userId, subjectType: 'import_batch', subjectId: r.rows[0]!.id, detail: { code: verdict.code } });
    return (await loadBatch(tx, input.tenantId, r.rows[0]!.id))!;
  }
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const r = await tx.query<{ id: string }>(
    `INSERT INTO import_batches (tenant_id, source, status, file_sha256, file_bytes, created_by_user_id, created_at, staged_expires_at, original_filename)
     VALUES ($1,$2::import_source,'uploaded',$3,$4,$5,$6,$7,$8) RETURNING id`,
    [input.tenantId, source, sha256, input.bytes.length, input.userId, now, stagedExpires, safeFilename(input.filename)]);
  const id = r.rows[0]!.id;
  // Scoped to tenant and batch: this copy is ours alone and ours alone to delete (AppSec H-1).
  const ref = await deps.blobStore.put(input.bytes, { scope: `${input.tenantId}/${id}` });
  onBlob?.(ref.key);
  try {
    await deps.queue.enqueue(tx, { kind: 'import_parse', tenantId: input.tenantId, payload: { batchId: id, blobKey: ref.key }, idempotencyKey: `import-parse:${id}` });
    await audit(tx, { tenantId: input.tenantId, action: 'import.uploaded', decision: 'accepted', actorType: 'user',
      actorUserId: input.userId, subjectType: 'import_batch', subjectId: id, detail: { source, bytes: input.bytes.length, sha256 } });
  } catch (err) { await discardBlob(deps, ref.key); throw err; }       // the transaction rolls back: the blob must not outlive it
  return (await loadBatch(tx, input.tenantId, id))!;
}

/**
 * Runs an upload so its blob cannot outlive a failed OUTER commit (Critic 71): `createFromBytes` cleans up its own failures,
 * but the transaction commits after it returns, and a commit that fails (deferred constraint, connection lost) would
 * otherwise leave bytes with no batch. The delete is idempotent and best-effort; a process that dies between the write and
 * the commit is the one window left, and it holds only a tenant-scoped, unreferenced copy (no sweep: the port cannot list).
 */
export async function uploadWithBlobCleanup<T>(
  run: (fn: (tx: Tx) => Promise<T>) => Promise<T>, deps: ImportDeps, make: (tx: Tx, onBlob: (key: string) => void) => Promise<T>,
): Promise<T> {
  let key: string | null = null;
  try { return await run((tx) => make(tx, (k) => { key = k; })); }
  catch (err) { await discardBlob(deps, key); throw err; }
}

/**
 * Pasted text -> a two-column CSV (`email,name`). Lines are read as lines: one address per line,
 * or several separated by commas/semicolons/tabs, or "name, address" where the part without an @
 * is the name of the one address on that line.
 */
export function pasteToCsv(text: string): string { return pastePlan(text).csv; }

/**
 * The CSV plus, for each of its data rows, the row number the owner sees: pasted text is numbered as pasted, so a blank
 * line takes a number too (Critic 71) and "row 5" is the fifth thing the owner typed. A line that holds several
 * addresses takes one number per address, in order.
 */
export function pastePlan(text: string): { csv: string; rowNos: number[] } {
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const out: string[] = [];
  const rowNos: number[] = [];
  let n = 0;
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();        // the newline that ends the text is not a line
  for (const line of lines) {
    const parts = line.split(/[,;\t]+/).map((t) => t.trim()).filter((t) => t !== '');
    if (parts.length === 0) { n += 1; continue; }                              // a blank line: counted, not a row
    const addrs = parts.filter((p) => p.includes('@'));
    const others = parts.filter((p) => !p.includes('@'));
    if (addrs.length === 1 && others.length > 0) { out.push(`${q(addrs[0]!)},${q(others.join(' '))}`); rowNos.push(++n); }
    else for (const p of parts) { out.push(`${q(p)},`); rowNos.push(++n); }
  }
  return { csv: `email,name\n${out.join('\n')}\n`, rowNos };
}

// ---------------------------------------------------------------------------------------------
// the parse job
// ---------------------------------------------------------------------------------------------
/** The blob is this batch's own scoped copy (AppSec H-1): deleting it can never touch another tenant's bytes. */
async function discardBlob(deps: ImportDeps, key: string | null): Promise<void> {
  if (key) await deps.blobStore.delete({ key }).catch(() => undefined);
}

class ParseSuperseded extends Error {}
/** A transient failure the job runner should retry: it must get past the catch-all below untouched. */
class ParseRetry extends Error { constructor(readonly original: unknown) { super('parse_retry'); } }

export async function parseBatchJob(db: Db, deps: ImportDeps, p: { tenantId: string; batchId: string; blobKey: string; lastAttempt?: boolean }): Promise<void> {
  // 'parsing' is re-claimable: a worker that died mid-parse must not strand the batch (QA M-3).
  const claimed = await db.withTenant(p.tenantId, async (tx) => {
    const r = await tx.query<{ source: string }>(
      `UPDATE import_batches SET status = 'parsing' WHERE tenant_id = $1 AND id = $2 AND status IN ('uploaded','parsing')
        RETURNING source::text`, [p.tenantId, p.batchId]);
    return r.rows[0] ?? null;
  });
  if (!claimed) return;                                        // already parsed / expired / cancelled
  const fail = async (code: string) => {
    await db.withTenant(p.tenantId, async (tx) => {
      const r = await tx.query(`UPDATE import_batches SET status = 'failed', error_code = $3::import_error_code
                                 WHERE tenant_id = $1 AND id = $2 AND status = 'parsing'`, [p.tenantId, p.batchId, code]);
      if ((r.rowCount ?? 0) > 0) await audit(tx, { tenantId: p.tenantId, action: 'import.parse_failed', decision: 'denied', actorType: 'system',
        subjectType: 'import_batch', subjectId: p.batchId, detail: { code } });
    });
    await discardBlob(deps, p.blobKey);
  };
  // Whatever happens below, the batch ends in a terminal state with a FIXED code; raw error text
  // (which can echo cell values) is never stored or audited.
  let pasteNos: number[] = [];                                  // pasted text: the number the owner sees for each row
  try {
    let bytes: Buffer;
    try { bytes = await deps.blobStore.get({ key: p.blobKey }); }
    catch (err) {
      // Only a true not-found is terminal. Anything else (an outage, a timeout) throws so the job runner retries; the batch stays
      // claimable in `parsing`, and on the last allowed attempt it ends `failed` rather than stranded.
      if (err instanceof NotFoundError) { await fail('blob_missing'); return; }
      if (p.lastAttempt) { await fail('parse_failed'); return; }
      throw new ParseRetry(err);
    }

    let table; let encoding: string | null; let decodeExact: boolean | null = null;
    try {
      const limits = { maxRows: deps.cfg.maxRows, maxColumns: deps.cfg.maxColumns, maxCellChars: deps.cfg.maxCellChars };
      const xlsxLimits = { ...limits, maxTotalChars: deps.cfg.maxTotalChars };
      if (claimed.source === 'file_xlsx') {
        // Same pipeline, same caps, same isolation; the bytes are never decoded as text.
        if (!deps.cfg.xlsxEnabled) { await fail('unsupported_type'); return; }
        encoding = null;
        table = await parseXlsxIsolated(bytes, xlsxLimits, deps.cfg.parseTimeoutMs);
      } else {
        const decoded = decodeBytes(bytes);
        encoding = decoded.encoding;
        decodeExact = claimed.source === 'file_csv' ? decoded.exact : null;
        let text = decoded.text;
        if (claimed.source !== 'file_csv') { const plan = pastePlan(decoded.text); text = plan.csv; pasteNos = plan.rowNos; }
        table = await parseCsvIsolated(text, limits, deps.cfg.parseTimeoutMs);
      }
    } catch (err) {
      const map: Record<string, string> = { too_many_rows: 'too_many_rows', too_many_columns: 'too_many_columns', cell_too_large: 'cell_too_long', empty_file: 'empty_file', malformed_csv: 'parse_failed', parse_timeout: 'parse_timeout',
        xlsx_invalid: 'parse_failed', xlsx_limit: 'file_too_large', macro_file: 'macro_file', encrypted_file: 'encrypted_file', unsupported_type: 'unsupported_type' };
      await fail(err instanceof ImportParseError ? map[err.code] ?? 'parse_failed' : 'parse_failed');
      return;
    }
    if (table.headers.length === 0 || table.headers.every((h) => h === '')) { await fail('no_header'); return; }

    await db.withTenant(p.tenantId, async (tx) => {
      await tx.query(`DELETE FROM import_rows WHERE tenant_id = $1 AND batch_id = $2`, [p.tenantId, p.batchId]);
      // A file's rows keep the spreadsheet's own numbers (blank lines counted); pasted text is numbered as pasted (blank lines counted too).
      const rowNos = claimed.source === 'file_csv' || claimed.source === 'file_xlsx' ? table.rowNumbers : table.rowNumbers.map((ln) => pasteNos[ln - 2] ?? ln);
      for (let i = 0; i < table.rows.length; i += 500) {
        const chunk = table.rows.slice(i, i + 500);
        await tx.query(
          `INSERT INTO import_rows (tenant_id, batch_id, row_no, raw)
           SELECT $1, $2, u.n, u.raw::jsonb FROM unnest($3::int[], $4::text[]) AS u(n, raw)`,
          [p.tenantId, p.batchId, chunk.map((_, j) => rowNos[i + j]!), chunk.map((r) => JSON.stringify(r))]);
      }
      // Guarded: a sweep or cancel that ended the batch mid-parse must not be overwritten (AppSec L-1).
      const done = await tx.query(
        `UPDATE import_batches SET status = 'staged', headers = $3::jsonb, row_count = $4, detected_encoding = $5, sheet_count = $6, decode_exact = $7
          WHERE tenant_id = $1 AND id = $2 AND status = 'parsing'`,
        [p.tenantId, p.batchId, JSON.stringify(table.headers), table.rows.length, encoding, table.sheetCount ?? null, decodeExact]);
      if ((done.rowCount ?? 0) === 0) throw new ParseSuperseded();       // rolls the rows back
      await audit(tx, { tenantId: p.tenantId, action: 'import.parsed', decision: 'accepted', actorType: 'system',
        subjectType: 'import_batch', subjectId: p.batchId, detail: { rows: table.rows.length, encoding, headerless: table.headerless, sheetCount: table.sheetCount ?? null } });
    });
  } catch (err) {
    if (err instanceof ParseRetry) throw err.original;
    if (!(err instanceof ParseSuperseded)) await fail('parse_failed');
  }
  await discardBlob(deps, p.blobKey);
}

// ---------------------------------------------------------------------------------------------
// mapping + classification
// ---------------------------------------------------------------------------------------------
export function validateMapping(raw: unknown, headerCount: number): Mapping {
  const o = (raw ?? {}) as Record<string, unknown>;
  const idx = (v: unknown, required: boolean): number | null => {
    if (v === undefined || v === null) { if (required) throw new ImportError(400, 'invalid_mapping'); return null; }
    if (!Number.isInteger(v) || (v as number) < 0 || (v as number) >= headerCount) throw new ImportError(400, 'invalid_mapping');
    return v as number;
  };
  const email = idx(o['email'], true)!; const name = idx(o['name'], false); const group = idx(o['group'], false);
  const rawFields = o['fields'] ?? [];
  if (!Array.isArray(rawFields) || rawFields.length > MAX_FIELDS) throw new ImportError(400, 'invalid_mapping');
  const fields = rawFields.map((f: unknown): FieldColumn => {
    const x = (f ?? {}) as Record<string, unknown>;
    if (typeof x['fieldId'] !== 'string' || !/^[0-9a-f-]{36}$/i.test(x['fieldId'])) throw new ImportError(400, 'invalid_mapping');
    return { fieldId: x['fieldId'].toLowerCase(), column: idx(x['column'], true)! };
  });
  if (new Set(fields.map((f) => f.fieldId)).size !== fields.length) throw new ImportError(400, 'invalid_mapping');
  const cols = [email, name, group, ...fields.map((f) => f.column)].filter((c): c is number => c !== null);
  if (new Set(cols).size !== cols.length) throw new ImportError(400, 'invalid_mapping');
  let groupName: string | null = null;
  if (o['groupName'] !== undefined && o['groupName'] !== null) {
    if (typeof o['groupName'] !== 'string' || o['groupName'].trim().length < 1 || o['groupName'].trim().length > 40 || group !== null) throw new ImportError(400, 'invalid_mapping');
    groupName = o['groupName'].trim().normalize('NFC');
  }
  return { email, name, group, groupName, ...(fields.length > 0 ? { fields } : {}) };
}

export async function ownerAddressesFor(tx: Tx, tenantId: string, ownerEmail: string): Promise<string[]> {
  const r = await tx.query<{ email: string }>(
    `SELECT u.email::text AS email FROM users u JOIN tenant_members m ON m.user_id = u.id WHERE m.tenant_id = $1`, [tenantId]);
  return [ownerEmail, ...r.rows.map((x) => x.email)].map((e) => e.toLowerCase());
}

export async function saveMapping(
  tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; batchId: string; mapping: unknown; ownerEmail: string },
): Promise<BatchRow> {
  const b = await loadBatch(tx, input.tenantId, input.batchId, true);
  if (!b) throw new ImportError(404, 'not_found');
  if (b.status !== 'staged' && b.status !== 'mapped') throw new ImportError(409, 'wrong_state', 'wrong_state', { status: b.status });
  const mapping = validateMapping(input.mapping, (b.headers ?? []).length);
  const shut = mapping.groupName ? (await closedGroups(tx, input.tenantId, [mapping.groupName])).get(mapping.groupName.toLowerCase()) : undefined;
  if (shut) throw new ImportError(409, shut === 'archived' ? 'import_group_archived' : 'import_group_smart');
  const defs = mapping.fields ? await fieldDefs(tx, input.tenantId) : [];
  const columns = (mapping.fields ?? []).map((f) => {
    const def = defs.find((d) => d.id === f.fieldId);
    if (!def) throw new ImportError(400, 'field_not_found');
    return { ...f, kind: def.kind };
  });
  // A cell that does not read as its field's kind is left out and counted; the owner sees the count before saving the list.
  const issues: Record<string, number> = {};
  const fieldValues = (raw: string[]): string | null => {
    const out: Record<string, string> = {};
    for (const c of columns) {
      const v = parseFieldValue(c.kind, raw[c.column], { serial: b.source === 'file_xlsx' });
      if (!v.ok) issues[c.fieldId] = (issues[c.fieldId] ?? 0) + 1;
      else if (v.value !== null) out[c.fieldId] = v.value;
    }
    return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
  };
  let after = 0;
  for (;;) {
    const page = await tx.query<{ row_no: number; raw: string[] }>(
      `SELECT row_no, raw FROM import_rows WHERE tenant_id = $1 AND batch_id = $2 AND row_no > $3 ORDER BY row_no LIMIT 1000`,
      [input.tenantId, input.batchId, after]);
    if (page.rows.length === 0) break;
    after = page.rows[page.rows.length - 1]!.row_no;
    const mapped = page.rows.map((r) => mapRow(r.raw, mapping));
    await tx.query(
      `UPDATE import_rows r SET email = u.email::citext, display_name = u.name, group_value = u.grp, field_values = u.fields::jsonb
         FROM unnest($3::int[], $4::text[], $5::text[], $6::text[], $7::text[]) AS u(row_no, email, name, grp, fields)
        WHERE r.tenant_id = $1 AND r.batch_id = $2 AND r.row_no = u.row_no`,
      [input.tenantId, input.batchId, page.rows.map((r) => r.row_no), mapped.map((m) => m.email), mapped.map((m) => m.name), mapped.map((m) => m.group), page.rows.map((r) => fieldValues(r.raw))]);
  }
  // M-2 (Critic 71): the excluded set is never trimmed here. An address the owner took out stays out for the life of the
  // batch, even while the mapping points elsewhere and when it comes back (an exclusion may only get stricter, never lapse).
  const counts = ownerCounts(await classifyBatch(tx, classifyDeps(deps), input.tenantId, input.batchId,
    await ownerAddressesFor(tx, input.tenantId, input.ownerEmail)));
  await tx.query(`UPDATE import_batches SET status = 'mapped', mapping = $3::jsonb, counts = $4::jsonb, rows_fingerprint = $5, field_issues = $6::jsonb, fields_updated_at = NULL WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.batchId, JSON.stringify(mapping), JSON.stringify(counts), await rowsFingerprint(tx, input.tenantId, input.batchId), JSON.stringify(issues)]);
  await audit(tx, { tenantId: input.tenantId, action: 'import.mapped', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'import_batch', subjectId: input.batchId, detail: { counts } });
  return (await loadBatch(tx, input.tenantId, input.batchId))!;
}

/** Hash of the sorted addresses that WILL be invited: the digest binds who, not just how many (AppSec L-2). */
async function rowsFingerprint(tx: Tx, tenantId: string, batchId: string): Promise<string> {
  const r = await tx.query<{ h: string }>(
    `SELECT encode(sha256(convert_to(COALESCE(string_agg(email::text, ',' ORDER BY email), ''), 'UTF8')), 'hex') AS h
       FROM import_rows WHERE tenant_id = $1 AND batch_id = $2 AND class = 'new'`, [tenantId, batchId]);
  return r.rows[0]!.h;
}

/** Re-classify and report whether the card the owner saw is still true. Persists the new counts. */
async function recount(tx: Tx, deps: ImportDeps, tenantId: string, b: BatchRow, ownerEmail: string): Promise<BatchRow> {
  const counts = ownerCounts(await classifyBatch(tx, classifyDeps(deps), tenantId, b.id,
    await ownerAddressesFor(tx, tenantId, ownerEmail)));
  await tx.query(`UPDATE import_batches SET counts = $3::jsonb, rows_fingerprint = $4 WHERE tenant_id = $1 AND id = $2`,
    [tenantId, b.id, JSON.stringify(counts), await rowsFingerprint(tx, tenantId, b.id)]);
  return (await loadBatch(tx, tenantId, b.id))!;
}

// ---------------------------------------------------------------------------------------------
// click 1: save the list (the attestation is recorded here)
// ---------------------------------------------------------------------------------------------
export type ReadyResult = { ok: true; batch: BatchRow } | { ok: false; reason: 'review_changed'; batch: BatchRow };

export function validateAttestation(body: { attest?: unknown; consentBasis?: unknown; consentNote?: unknown }): { basis: ConsentBasis; note: string | null } {
  if (body.attest !== true) throw new ImportError(400, 'attestation_required');
  if (!isConsentBasis(body.consentBasis)) throw new ImportError(400, 'invalid_consent_basis');   // includes `verbal`
  let note: string | null = null;
  if (body.consentNote !== undefined && body.consentNote !== null) {
    if (typeof body.consentNote !== 'string') throw new ImportError(400, 'invalid_consent_note');
    note = body.consentNote.trim().normalize('NFC');
    if (note === '') note = null;
    if (note !== null && note.length > 500) throw new ImportError(400, 'invalid_consent_note');
  }
  if (body.consentBasis === 'other' && note === null) throw new ImportError(400, 'consent_note_required');
  return { basis: body.consentBasis, note };
}

export async function markReady(
  tx: Tx, deps: ImportDeps,
  input: { tenantId: string; userId: string; batchId: string; body: Record<string, unknown>; ownerEmail: string },
): Promise<ReadyResult> {
  // Existence first: another tenant's id must be a 404 whatever the body says (AC-D2), never a 400.
  const b0 = await loadBatch(tx, input.tenantId, input.batchId, true);
  if (!b0) throw new ImportError(404, 'not_found');
  const { basis, note } = validateAttestation(input.body);
  if (b0.status !== 'mapped') throw new ImportError(409, 'wrong_state', 'wrong_state', { status: b0.status });
  const b = await recount(tx, deps, input.tenantId, b0, input.ownerEmail);
  if (typeof input.body['reviewDigest'] !== 'string' || input.body['reviewDigest'] !== batchDigest(b)) {
    return { ok: false, reason: 'review_changed', batch: b };
  }
  const now = deps.clock.now();
  await tx.query(
    `UPDATE import_batches SET status = 'ready', consent_basis = $3::import_consent_basis, consent_note = $4,
            attestation_version = $5, attestation_text = $6, review_digest = $7,
            ready_by_user_id = $8, owner_ready_at = $9, ready_expires_at = $10
      WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.batchId, basis, note, ATTESTATION_VERSION, ATTESTATION_TEXT_HE, batchDigest(b),
     input.userId, now, addMs(now, deps.cfg.readyTtlDays * DAY)]);
  // O12: unmapped columns are not kept. What the product needs from a row lives in the typed columns.
  await tx.query(`UPDATE import_rows SET raw = '[]'::jsonb WHERE tenant_id = $1 AND batch_id = $2`, [input.tenantId, input.batchId]);
  await audit(tx, { tenantId: input.tenantId, action: 'import.ready', decision: 'granted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'import_batch', subjectId: input.batchId,
    detail: { basis, attestationVersion: ATTESTATION_VERSION, sha256: b.file_sha256, counts: b.counts } });
  return { ok: true, batch: (await loadBatch(tx, input.tenantId, input.batchId))! };
}

// ---------------------------------------------------------------------------------------------
// capacity (doc 20 section 2.8)
// ---------------------------------------------------------------------------------------------
import type { CapacityRefusal, CapacityGate } from '../setup/commitGate.ts';
import { refusalFor } from '../setup/commitGate.ts';
export type { CapacityRefusal, CapacityGate, CommitStatus } from '../setup/commitGate.ts';
export { refusalFor, commitStatusOf } from '../setup/commitGate.ts';

/**
 * The ONE predicate behind "may this list be committed" (`checkCapacity` for the commit, `commitStatusOf` for the assistant's
 * `get_import_status`, critic 93 M-2): no copy of these rules exists anywhere else. `lock` takes the per-tenant capacity lock
 * (commit path); a read-only caller passes false.
 */
export async function readCapacityGate(tx: Tx, deps: Pick<ImportDeps, 'cfg' | 'billingEnabled'>, tenantId: string, opts: { lock: boolean }): Promise<CapacityGate> {
  if (!deps.cfg.commitEnabled) return { blocked: { reason: 'commit_unavailable', detail: { cause: 'flag_off' } }, room: null };
  if (!deps.billingEnabled) return { blocked: null, room: null };
  const account = await loadAccount(tx, tenantId);
  if (!account) return { blocked: { reason: 'commit_unavailable', detail: { cause: 'no_account' } }, room: null };
  if (!SENDING_STATES.includes(account.state)) return { blocked: { reason: 'commit_unavailable', detail: { cause: 'billing_inactive', state: account.state } }, room: null };
  if (account.plan.isTrial && account.sendsApprovedAt === null) return { blocked: { reason: 'trial_review_pending' }, room: null };
  // Capacity is RESERVED at the decision (QA M-2): a per-tenant lock serialises two commits, and the
  // rows a `committing` batch has not placed yet count as already held.
  if (opts.lock) await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`import_capacity:${tenantId}`]);
  const held = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND status IN ('ACTIVE','PENDING') AND NOT is_test`, [tenantId]);
  const unplaced = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM import_rows r JOIN import_batches b ON b.tenant_id = r.tenant_id AND b.id = r.batch_id
      WHERE r.tenant_id = $1 AND b.status = 'committing' AND r.class = 'new' AND r.subscriber_id IS NULL`, [tenantId]);
  return { blocked: null, room: { current: Number(held.rows[0]?.n ?? '0') + Number(unplaced.rows[0]?.n ?? '0'), ceiling: subscriberHardCeiling(account.plan), planLimit: account.plan.maxActiveSubscribers } };
}

export async function checkCapacity(tx: Tx, deps: ImportDeps, tenantId: string, newRows: number): Promise<CapacityRefusal | null> {
  return refusalFor(await readCapacityGate(tx, deps, tenantId, { lock: true }), newRows);
}

/** The gate as a function of the tenant, for the assistant (which cannot import this file): read in the owner's role, no lock, fresh per call. */
export function makeCommitGate(db: Db, deps: Pick<ImportDeps, 'cfg' | 'billingEnabled'>): (tenantId: string) => Promise<CapacityGate> {
  return (tenantId) => db.withTenant(tenantId, (tx) => readCapacityGate(tx, deps, tenantId, { lock: false }));
}

// ---------------------------------------------------------------------------------------------
// click 2: commit (starts the import_commit job)
// ---------------------------------------------------------------------------------------------
export type CommitStart =
  | { ok: true; batch: BatchRow }
  | { ok: false; reason: 'review_changed'; batch: BatchRow }
  | { ok: false; reason: CapacityRefusal['reason']; detail?: Record<string, unknown> };

export async function startCommit(
  tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; batchId: string; reviewDigest: unknown; ownerEmail: string; holdAlert?: boolean },
): Promise<CommitStart> {
  const b0 = await loadBatch(tx, input.tenantId, input.batchId, true);
  if (!b0) throw new ImportError(404, 'not_found');
  if (!deps.cfg.commitEnabled) return { ok: false, reason: 'commit_unavailable', detail: { cause: 'flag_off' } };
  const now = deps.clock.now();
  if (b0.status !== 'ready' || !b0.ready_expires_at || b0.ready_expires_at <= now) throw new ImportError(409, 'wrong_state', 'wrong_state', { status: b0.status });
  const b = await recount(tx, deps, input.tenantId, b0, input.ownerEmail);
  if (typeof input.reviewDigest !== 'string' || input.reviewDigest !== batchDigest(b)) return { ok: false, reason: 'review_changed', batch: b };
  const newRows = b.counts['new'] ?? 0;
  // The approval takes the same lock, so it cannot slip in between "not approved yet" and the click being kept.
  await lockTrialReview(tx, input.tenantId);
  const refusal = await checkCapacity(tx, deps, input.tenantId, newRows);
  if (refusal) {
    // `holdAlert: false` for a manual add: its refusal is rolled back, so there is no held list for the operator to approve.
    if (refusal.reason === 'trial_review_pending' && input.holdAlert !== false) {
      // The click is kept, with exactly what it was about. `releaseHeldImports` runs this same function with it.
      await tx.query(`UPDATE import_batches SET commit_asked_at = $3, commit_asked_by = $4, commit_asked_digest = $5 WHERE tenant_id = $1 AND id = $2`,
        [input.tenantId, input.batchId, now, input.userId, input.reviewDigest]);
      await audit(tx, { tenantId: input.tenantId, action: 'import.commit_asked', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
        subjectType: 'import_batch', subjectId: input.batchId, at: now, detail: { newRows } });
      await raiseOperatorAlert(tx, deps.queue, { class: 'import.awaiting_trial_approval', tenantId: input.tenantId,
        subject: `trial tenant ${input.tenantId} has a held import awaiting approval (scripts/billing.ts approve-trial)`, detail: { batchId: b.id, newRows }, dedupeScope: `import:${b.id}` },
        now, deps.alertWindowSeconds);
    }
    return { ok: false, ...refusal };
  }
  await tx.query(`UPDATE import_batches SET status = 'committing', committed_at = $3, committed_by_user_id = $4 WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.batchId, now, input.userId]);
  await deps.queue.enqueue(tx, { kind: 'import_commit', tenantId: input.tenantId, payload: { batchId: input.batchId, ownerEmail: input.ownerEmail }, idempotencyKey: `import-commit:${input.batchId}` });
  await audit(tx, { tenantId: input.tenantId, action: 'import.committed', decision: 'granted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'import_batch', subjectId: input.batchId, detail: { newRows, ...(b.commit_asked_at ? { askedAt: b.commit_asked_at.toISOString() } : {}) } });
  return { ok: true, batch: (await loadBatch(tx, input.tenantId, input.batchId))! };
}

/**
 * The account may now invite (we approved the trial, or it took a plan): run every import the owner already clicked, through
 * the same `startCommit`, as the same person and with the digest of what they saw. A list that is no longer what they saw, no
 * longer fits, ran out, or was clicked by somebody who is not an owner any more is NOT sent: the click is forgotten and the
 * owner is asked again. One mail says what happened. `approved`: say so even when nothing was waiting.
 */
export async function releaseHeldImports(db: Db, deps: ImportDeps, p: { tenantId: string; approved: boolean }): Promise<{ started: number; again: number }> {
  return db.withTenant(p.tenantId, async (tx) => {
    const now = deps.clock.now();
    const waiting = await tx.query<{ id: string; digest: string; user_id: string | null; email: string | null }>(
      `SELECT b.id, b.commit_asked_digest AS digest, m.user_id, u.email::text AS email FROM import_batches b
         LEFT JOIN tenant_members m ON m.tenant_id = b.tenant_id AND m.user_id = b.commit_asked_by AND m.role = 'owner'
         LEFT JOIN users u ON u.id = m.user_id
        WHERE b.tenant_id = $1 AND b.status = 'ready' AND b.commit_asked_at IS NOT NULL ORDER BY b.commit_asked_at, b.id`, [p.tenantId]);
    let started = 0; let people = 0; let again = 0;
    for (const w of waiting.rows) {
      const out = w.user_id === null || w.email === null ? null : await startCommit(tx, deps, {
        tenantId: p.tenantId, userId: w.user_id, batchId: w.id, reviewDigest: w.digest, ownerEmail: w.email, holdAlert: false,
      }).catch((err: unknown) => { if (err instanceof ImportError) return null; throw err; });
      if (out?.ok) { started++; people += out.batch.counts['new'] ?? 0; continue; }
      if (out && out.reason === 'trial_review_pending') return { started, again };      // not approved after all: every click stays
      again++;
      await tx.query(`UPDATE import_batches SET commit_asked_at = NULL, commit_asked_by = NULL, commit_asked_digest = NULL WHERE tenant_id = $1 AND id = $2`, [p.tenantId, w.id]);
      await audit(tx, { tenantId: p.tenantId, action: 'import.commit_ask_dropped', decision: 'denied', actorType: 'system', at: now,
        subjectType: 'import_batch', subjectId: w.id, detail: { reason: out ? out.reason : w.user_id === null ? 'not_owner' : 'expired' } });
    }
    const tenant = await findTenantById(tx, p.tenantId);
    if (tenant) await noticeApproved(tx, deps.queue, tenant, { approved: p.approved, people, again }, now);
    return { started, again };
  });
}

// ---------------------------------------------------------------------------------------------
// the commit job: chunks of 500, idempotent
// ---------------------------------------------------------------------------------------------
const CHUNK = 500;
const RESERVED_SUFFIX = ' (מהקובץ)';

export function resolveGroupName(value: string, reserved: readonly string[]): string {
  const v = value.trim().normalize('NFC');
  const isReserved = reserved.some((w) => v.toLowerCase() === w.toLowerCase() || v.split(/\s+/).some((p) => p.toLowerCase() === w.toLowerCase()));
  return isReserved ? `${v.slice(0, 40 - RESERVED_SUFFIX.length)}${RESERVED_SUFFIX}` : v.slice(0, 40);
}

/** The groups holding this name that a file cannot put people in: an archived one stays as it is, and a smart one is filled by its rule. */
async function closedGroups(tx: Tx, tenantId: string, names: readonly string[]): Promise<Map<string, 'archived' | 'smart'>> {
  if (names.length === 0) return new Map();
  const r = await tx.query<{ name: string; archived: boolean; closed: boolean }>(
    `SELECT DISTINCT ON (name) name::text AS name, archived_at IS NOT NULL AS archived, archived_at IS NOT NULL OR rule IS NOT NULL AS closed FROM groups
      WHERE tenant_id = $1 AND name = ANY($2::text[]::citext[]) ORDER BY name, ${GROUP_RANK}`, [tenantId, names]);
  return new Map(r.rows.filter((x) => x.closed).map((x) => [x.name.toLowerCase(), x.archived ? 'archived' : 'smart']));
}
const GROUP_RANK = `CASE WHEN name_origin <> 'import_value' AND owner_saved_at IS NOT NULL THEN 0 WHEN name_origin = 'import_value' THEN 1 ELSE 2 END, created_at, id`;

/** `null` = the group is closed to a file (`closedGroups`): the person joins the list without it. */
async function ensureGroup(tx: Tx, tenantId: string, name: string, origin: 'import_value' | 'owner_typed', now: Date): Promise<string | null> {
  // One group per name as far as an import is concerned, and the SAME one every time (critic 93 M-4): rank the groups holding the
  // name, owner-saved visible first (the owner confirmed it), then the hidden import-value group, then an unsaved assistant
  // proposal last (a proposal is not a commitment; the owner's save of it is refused while a twin exists). The order is a pure
  // function of the rows, so two imports can never pick different groups for one value.
  const held = await tx.query<{ id: string; closed: boolean }>(
    `SELECT id, archived_at IS NOT NULL OR rule IS NOT NULL AS closed FROM groups WHERE tenant_id = $1 AND name = $2 ORDER BY ${GROUP_RANK} LIMIT 1`, [tenantId, name]);
  if (held.rows[0]) return held.rows[0].closed ? null : held.rows[0].id;
  // The unique indexes are per visibility class (migration 0347); a concurrent insert of the same origin lands on the matching one.
  const target = origin === 'import_value' ? `WHERE name_origin = 'import_value'` : `WHERE name_origin <> 'import_value'`;
  const r = await tx.query<{ id: string }>(
    `INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at, created_at) VALUES ($1,$2,$3::group_name_origin,$4,$4)
     ON CONFLICT (tenant_id, name) ${target} DO UPDATE SET name = groups.name RETURNING id`, [tenantId, name, origin, now]);
  return r.rows[0]!.id;
}

async function waveConfig(tx: Tx, deps: Pick<ImportDeps, 'cfg' | 'billingEnabled'>, tenantId: string): Promise<WaveConfig> {
  const budget = await tenantDailyCap(tx, tenantId, deps);
  return { firstWaveMax: deps.cfg.firstWaveMax, firstWavePct: deps.cfg.firstWavePct, holdHours: deps.cfg.waveHoldHours, graceMs: deps.cfg.inviteGraceMinutes * 60_000,
    perDayCap: Math.min(deps.cfg.invitesPerTenantPerDay, budget ?? Infinity) };                 // never above the business's daily limit
}
const isFirstImport = async (tx: Tx, tenantId: string, batchId: string): Promise<boolean> => (await tx.query(
  `SELECT 1 FROM import_batches WHERE tenant_id = $1 AND id <> $2 AND committed_at IS NOT NULL AND source::text <> 'manual_one' AND status IN ('committing','committed','halted') LIMIT 1`,
  [tenantId, batchId])).rows.length === 0;

/** What the owner is told about the pace, from the same numbers the invitations are laid out with. */
export type InvitePlan = {
  /** Before the import: how many leave at once, how many later, and how many hours later that starts. */
  plan: { first: number; later: number; laterAfterHours: number } | null;
  /** After it: how many were not asked yet, and when the next of them leaves (null: overdue, or the import was stopped). */
  notInvited: number; nextInviteAt: Date | null;
};
async function invitePlan(tx: Tx, deps: ImportDeps, tenantId: string, b: BatchRow): Promise<InvitePlan> {
  if (b.status === 'mapped' || b.status === 'ready') {
    const total = b.counts['new'] ?? 0;
    const first = await isFirstImport(tx, tenantId, b.id);
    const wave = await waveConfig(tx, deps, tenantId);
    const now = first ? firstWaveSize(total, wave) : Math.min(total, wave.perDayCap);
    return { plan: { first: now, later: total - now, laterAfterHours: first ? wave.holdHours : 24 }, notInvited: 0, nextInviteAt: null };
  }
  if (b.status !== 'committing' && b.status !== 'committed' && b.status !== 'halted') return { plan: null, notInvited: 0, nextInviteAt: null };
  const r = (await tx.query<{ n: string; at: Date | null }>(
    `SELECT count(*)::text AS n, min(invite_due_at) FILTER (WHERE invite_due_at > $3) AS at FROM subscribers
      WHERE tenant_id = $1 AND import_batch_id = $2 AND status = 'PENDING' AND invite_due_at IS NOT NULL`, [tenantId, b.id, deps.clock.now()])).rows[0]!;
  return { plan: null, notInvited: Number(r.n), nextInviteAt: b.status === 'halted' ? null : r.at };
}
export const batchViewPlanned = async (tx: Tx, deps: ImportDeps, tenantId: string, b: BatchRow): Promise<Record<string, unknown>> =>
  ({ ...batchView(b, deps), invites: await invitePlan(tx, deps, tenantId, b) });

export async function commitBatchJob(db: Db, deps: ImportDeps, p: { tenantId: string; batchId: string; ownerEmail: string }): Promise<void> {
  const meta = await db.withTenant(p.tenantId, async (tx) => {
    const b = await loadBatch(tx, p.tenantId, p.batchId);
    if (!b || b.status !== 'committing') return null;
    const total = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM import_rows WHERE tenant_id = $1 AND batch_id = $2 AND class = 'new'`, [p.tenantId, p.batchId]);
    return { b, firstImport: await isFirstImport(tx, p.tenantId, p.batchId), total: Number(total.rows[0]?.n ?? '0') };
  });
  if (!meta) return;
  for (;;) {
    const done = await db.withTenant(p.tenantId, (tx) => commitChunk(tx, deps, p, meta.b, meta.firstImport, meta.total));
    if (done === 0) break;
  }
  await db.withTenant(p.tenantId, async (tx) => {
    const now = deps.clock.now();
    const u = await tx.query<{ last: Date | null }>(
      `UPDATE import_batches SET status = 'committed', retain_until = COALESCE(last_invite_due_at, $3) + interval '24 hours'
        WHERE tenant_id = $1 AND id = $2 AND status = 'committing' RETURNING last_invite_due_at AS last`, [p.tenantId, p.batchId, now]);
    if (u.rowCount === 0) return;                               // halted mid-commit: leave it halted
    await audit(tx, { tenantId: p.tenantId, action: 'import.invite_scheduled', decision: 'accepted', actorType: 'system',
      subjectType: 'import_batch', subjectId: p.batchId, detail: { total: meta.total } });
    const tenant = await findTenantById(tx, p.tenantId);
    if (tenant && meta.b.source !== 'manual_one' && !meta.b.commit_asked_at) await noticeImportDone(tx, deps.queue, tenant, p.batchId, meta.total, now);
  });
}

/** A row's values as writes. A field deleted since the columns were mapped is simply no longer there to write to. */
const rowValues = (defs: readonly FieldDef[], subscriberId: string, values: Record<string, string> | null) =>
  Object.entries(values ?? {}).flatMap(([fieldId, value]) => { const d = defs.find((x) => x.id === fieldId); return d ? [{ subscriberId, fieldId, kind: d.kind, value }] : []; });

/**
 * People in the file who are ALREADY on the list: put the file's names and fields on them. A separate click from the
 * import itself, bound to what the owner saw. It changes details only: no status, no consent, no invitation, no group.
 * A value in the file replaces the one on record; an empty cell clears nothing; a name is only filled in where there is none.
 */
export async function updateExisting(
  tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; batchId: string; reviewDigest: string },
): Promise<{ ok: true; people: number } | { ok: false }> {
  const b = await loadBatch(tx, input.tenantId, input.batchId, true);
  if (!b) throw new ImportError(404, 'not_found');
  if (b.status !== 'mapped') throw new ImportError(409, 'wrong_state', 'wrong_state', { status: b.status });
  if (input.reviewDigest !== batchDigest(b)) return { ok: false };
  const now = deps.clock.now();
  const defs = await fieldDefs(tx, input.tenantId);
  const rows = (await tx.query<{ sid: string; name: string | null; values: Record<string, string> | null }>(
    `SELECT s.id AS sid, r.display_name AS name, r.field_values AS values FROM import_rows r JOIN subscribers s ON s.tenant_id = r.tenant_id AND s.email = r.email
      WHERE r.tenant_id = $1 AND r.batch_id = $2 AND r.class = 'already_on_list' AND NOT s.is_test AND (r.display_name IS NOT NULL OR r.field_values IS NOT NULL)`,
    [input.tenantId, input.batchId])).rows;
  if (rows.length === 0) throw new ImportError(409, 'nothing_to_update');
  await writeValues(tx, input.tenantId, rows.flatMap((r) => rowValues(defs, r.sid, r.values)), now);
  const named = rows.filter((r) => r.name !== null);
  await tx.query(`UPDATE subscribers s SET display_name = x.name FROM unnest($2::uuid[], $3::text[]) AS x(id, name) WHERE s.tenant_id = $1 AND s.id = x.id AND s.display_name IS NULL`,
    [input.tenantId, named.map((r) => r.sid), named.map((r) => r.name)]);
  await tx.query(`UPDATE import_batches SET fields_updated_at = $3 WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.batchId, now]);
  await audit(tx, { tenantId: input.tenantId, action: 'import.fields_updated', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'import_batch', subjectId: input.batchId, at: now, detail: { people: rows.length } });
  return { ok: true, people: rows.length };
}

async function commitChunk(
  tx: Tx, deps: ImportDeps, p: { tenantId: string; batchId: string; ownerEmail: string }, b: BatchRow, firstImport: boolean, total: number,
): Promise<number> {
  const now = deps.clock.now();
  const rows = await tx.query<{ row_no: number; email: string; display_name: string | null; group_value: string | null; field_values: Record<string, string> | null }>(
    `SELECT row_no, email::text AS email, display_name, group_value, field_values FROM import_rows
      WHERE tenant_id = $1 AND batch_id = $2 AND class = 'new' AND subscriber_id IS NULL ORDER BY row_no LIMIT ${CHUNK} FOR UPDATE`,
    [p.tenantId, p.batchId]);
  if (rows.rows.length === 0) return 0;
  const state = await tx.query<{ status: string }>(`SELECT status::text AS status FROM import_batches WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [p.tenantId, p.batchId]);
  if (state.rows[0]?.status !== 'committing') return 0;        // halted: stop creating subscribers
  let ordinal = Number((await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM import_rows WHERE tenant_id = $1 AND batch_id = $2 AND class = 'new' AND row_no < $3`,
    [p.tenantId, p.batchId, rows.rows[0]!.row_no])).rows[0]?.n ?? '0');
  const mapping = b.mapping;
  const wave = await waveConfig(tx, deps, p.tenantId);
  const attestedBy = (await tx.query<{ email: string }>(`SELECT email::text AS email FROM users WHERE id = $1`, [b.created_by_user_id]))
    .rows[0]?.email ?? p.ownerEmail;
  const readyBy = (await tx.query<{ rb: string; ra: string }>(`SELECT ready_by_user_id AS rb, attestation_version::text AS ra FROM import_batches WHERE tenant_id = $1 AND id = $2`, [p.tenantId, p.batchId])).rows[0]!;
  const basis = b.consent_basis as ConsentBasis;
  const recordText = attestationRecordText(basis, b.consent_note, p.ownerEmail || attestedBy, p.batchId, b.file_sha256);
  const groupCache = new Map<string, string | null>();
  const defs = rows.rows.some((r) => r.field_values !== null) ? await fieldDefs(tx, p.tenantId) : [];
  let scheduled = 0; let lastDue: Date | null = null;

  for (const r of rows.rows) {
    const delay = inviteDelayMs(ordinal++, total, firstImport, wave);
    const due = addMs(now, delay);
    const confirmToken = mintToken();
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, source, confirm_token, unsubscribe_token, pending_expires_at, display_name, import_batch_id, invite_due_at)
       VALUES ($1,$2::citext,'double_opt_in','import',$3,$4,$5,$6,$7,$8) ON CONFLICT (tenant_id, email) DO NOTHING RETURNING id`,
      [p.tenantId, r.email, confirmToken, mintToken(), addMs(due, deps.pendingTtlDays * DAY), r.display_name, p.batchId, due]);
    const sid = ins.rows[0]?.id;
    if (!sid) {                                                // someone subscribed them since classification
      await tx.query(`UPDATE import_rows SET class = 'already_on_list' WHERE tenant_id = $1 AND batch_id = $2 AND row_no = $3`, [p.tenantId, p.batchId, r.row_no]);
      continue;
    }
    await tx.query(
      `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at, request_from_address, request_dmarc,
          request_raw_text, retain_until, trust_basis, request_kind, import_batch_id, attested_by_user_id, consent_basis, attestation_version)
       VALUES ($1,$2,$3::citext,'pending','double_opt_in',$4,$5::citext,'absent',$6,$7,'dmarc_verified','owner_attestation',$8,$9,$10::import_consent_basis,$11)`,
      [p.tenantId, sid, r.email, now, p.ownerEmail || attestedBy, recordText, retainUntil(now, deps.consentRetentionYears),
       p.batchId, readyBy.rb, basis, Number(readyBy.ra)]);
    await writeValues(tx, p.tenantId, rowValues(defs, sid, r.field_values), now);
    const h = hmacCurrent(deps.cfg.contactHmac, r.email);
    // The tombstone (contact_attempts) is written when the invite is actually SENT, not here: an address
    // a halted batch never mailed must stay re-importable.
    const skipped = r.group_value !== null && (mapping?.skipGroups ?? []).includes(r.group_value);
    const groupName = mapping?.groupName ? mapping.groupName : r.group_value && !skipped ? resolveGroupName(r.group_value, deps.cfg.groupReservedWords) : null;
    if (groupName) {
      let gid = groupCache.get(groupName);
      if (gid === undefined) { gid = await ensureGroup(tx, p.tenantId, groupName, mapping?.groupName ? 'owner_typed' : 'import_value', now); groupCache.set(groupName, gid); }
      if (gid !== null) await tx.query(`INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, source_ref, added_at) VALUES ($1,$2,$3,'import',$4,$5) ON CONFLICT DO NOTHING`,
        [p.tenantId, gid, sid, p.batchId, now]);
    }
    await enqueueMail(tx, deps.queue, {
      templateId: 'import_invite', to: r.email, tenantId: p.tenantId, replyTo: { kind: 'confirm', token: confirmToken },
      at: now.toISOString(), params: { pendingTtlDays: deps.pendingTtlDays }, auditSubscriberId: sid, importBatchId: p.batchId,
    }, { idempotencyKey: `import-invite:${p.tenantId}:${h.hmac.toString('hex')}`, delayMs: delay });
    await tx.query(`UPDATE import_rows SET subscriber_id = $4 WHERE tenant_id = $1 AND batch_id = $2 AND row_no = $3`, [p.tenantId, p.batchId, r.row_no, sid]);
    scheduled++; if (lastDue === null || due > lastDue) lastDue = due;
  }
  await tx.query(
    `UPDATE import_batches SET invites_scheduled = invites_scheduled + $3, last_invite_due_at = GREATEST(COALESCE(last_invite_due_at, $4), $4)
      WHERE tenant_id = $1 AND id = $2`, [p.tenantId, p.batchId, scheduled, lastDue ?? now]);
  return rows.rows.length;
}

/**
 * Run the stopped step again. Both jobs carry on from where they were (the commit skips whoever is already in). A parse
 * needs the uploaded copy named by the old job; without it the batch ends `failed` and the file is uploaded again.
 */
export async function retryStalled(tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; batchId: string; ownerEmail: string }): Promise<BatchRow> {
  const b = await loadBatch(tx, input.tenantId, input.batchId, true);
  if (!b) throw new ImportError(404, 'not_found');
  if (!b.stalled) throw new ImportError(409, 'wrong_state', 'wrong_state', { status: b.status });
  const kind = b.status === 'committing' ? 'import_commit' : 'import_parse';
  const old = (await tx.query<{ payload: { blobKey?: string; ownerEmail?: string } }>(
    `SELECT payload FROM jobs WHERE tenant_id = $1 AND kind = $2 AND payload ->> 'batchId' = $3 ORDER BY created_at DESC LIMIT 1`,
    [input.tenantId, kind, input.batchId])).rows[0]?.payload;
  if (kind === 'import_parse' && !old?.blobKey) {
    await tx.query(`UPDATE import_batches SET status = 'failed', error_code = 'blob_missing' WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.batchId]);
  } else {
    await deps.queue.enqueue(tx, { kind, tenantId: input.tenantId, idempotencyKey: kind === 'import_commit' ? `import-commit:${input.batchId}` : `import-parse:${input.batchId}`,
      payload: kind === 'import_commit' ? { batchId: input.batchId, ownerEmail: old?.ownerEmail ?? input.ownerEmail } : { batchId: input.batchId, blobKey: old!.blobKey } });
  }
  await audit(tx, { tenantId: input.tenantId, action: 'import.retried', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'import_batch', subjectId: input.batchId, detail: { step: kind } });
  return (await loadBatch(tx, input.tenantId, input.batchId))!;
}

// ---------------------------------------------------------------------------------------------
// cancel / rows / retention
// ---------------------------------------------------------------------------------------------
export async function cancelBatch(tx: Tx, deps: ImportDeps, tenantId: string, userId: string, batchId: string): Promise<BatchRow> {
  const b = await loadBatch(tx, tenantId, batchId, true);
  if (!b) throw new ImportError(404, 'not_found');
  if (!['uploaded', 'failed', 'staged', 'mapped', 'ready'].includes(b.status)) throw new ImportError(409, 'wrong_state', 'wrong_state', { status: b.status });
  await tx.query(`DELETE FROM import_rows WHERE tenant_id = $1 AND batch_id = $2`, [tenantId, batchId]);
  await tx.query(`UPDATE import_batches SET status = 'cancelled', rows_purged_at = $3, original_filename = NULL, excluded_emails = '{}' WHERE tenant_id = $1 AND id = $2`, [tenantId, batchId, deps.clock.now()]);
  await audit(tx, { tenantId, action: 'import.cancelled', decision: 'accepted', actorType: 'user', actorUserId: userId, subjectType: 'import_batch', subjectId: batchId });
  return (await loadBatch(tx, tenantId, batchId))!;
}

export type RowView = { rowNo: number; email: string | null; name: string | null; group: string | null; class: string; excluded: boolean; duplicateOfRow: number | null };
export type RowsPage = { rows: RowView[]; page: number; pageSize: number; total: number };

const SHOWN = `CASE WHEN class IN ('suppressed','previously_invited','platform_blocked') THEN 'not_invitable' WHEN class = 'owner_excluded' THEN 'new' ELSE class::text END`;
/** 50 rows a page and at most ~50k rows: no real page is past this, and an unclamped OFFSET overflows (AppSec 68). */
const MAX_PAGE = 10_000;
const likeEscape = (q: string): string => q.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * R1: the rows API. The three non-invitable classes are ONE class and never named. No raw cells.
 * Filters: `new` is the tab "ייובאו" (rows to import AND rows the owner took out, flagged `excluded`, so they can be
 * put back); `not_imported` is every other class together (the tab "לא ייובאו", "all" chip); any other value is
 * that one shown class. `q` searches the address and the name (this batch only, wildcards escaped, <= 100 chars).
 */
export async function listRows(
  tx: Tx, tenantId: string, batchId: string, cls: string | null, page: number, pageSize = 50, q: string | null = null,
): Promise<RowsPage> {
  const term = q === null ? '' : q.trim().normalize('NFC');
  if (term.length > 100) throw new ImportError(400, 'invalid_query');
  const where = `tenant_id = $1 AND batch_id = $2
      AND ($3::text IS NULL OR ($3::text = 'not_imported' AND class NOT IN ('new','owner_excluded')) OR ($3::text <> 'not_imported' AND ${SHOWN} = $3::text))
      AND ($4::text = '' OR email::text ILIKE '%' || $4 || '%' ESCAPE '\\' OR display_name ILIKE '%' || $4 || '%' ESCAPE '\\')`;
  const args = [tenantId, batchId, cls, likeEscape(term)];
  const total = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM import_rows WHERE ${where}`, args);
  const r = await tx.query<{ row_no: number; email: string | null; display_name: string | null; group_value: string | null; shown: string; cls: string; dup_of_row: number | null }>(
    `SELECT row_no, email::text AS email, display_name, group_value, ${SHOWN} AS shown, class::text AS cls, dup_of_row FROM import_rows
      WHERE ${where} ORDER BY row_no LIMIT $5 OFFSET $6`, [...args, pageSize, (Math.min(Math.max(1, page), MAX_PAGE) - 1) * pageSize]);
  return {
    rows: r.rows.map((x) => ({ rowNo: x.row_no, email: x.email, name: x.display_name, group: x.group_value, class: x.shown,
      excluded: x.cls === 'owner_excluded', duplicateOfRow: x.shown === 'duplicate_in_file' ? x.dup_of_row : null })),
    page: Math.min(Math.max(1, page), MAX_PAGE), pageSize, total: Number(total.rows[0]?.n ?? '0'),
  };
}

/** Doc 21 7.2: "first 3 rows" under each column, app UI data for the owner only (never sent anywhere else). */
export async function sampleCells(tx: Tx, tenantId: string, batchId: string, n = 3): Promise<string[][]> {
  const r = await tx.query<{ raw: string[] }>(
    `SELECT raw FROM import_rows WHERE tenant_id = $1 AND batch_id = $2 ORDER BY row_no LIMIT $3`, [tenantId, batchId, n]);
  return r.rows.map((x) => x.raw.map((c) => (c.length > 80 ? `${c.slice(0, 80)}…` : c)));
}

/** The batch view the owner's own screens read: adds the mapping-step sample while the rows are still staged. */
export async function batchViewFull(tx: Tx, deps: ImportDeps, tenantId: string, b: BatchRow): Promise<Record<string, unknown>> {
  const sample = b.status === 'staged' || b.status === 'mapped' ? await sampleCells(tx, tenantId, b.id) : [];
  const view = await batchViewPlanned(tx, deps, tenantId, b);
  if (!b.headers || b.mapping || b.status !== 'staged') return { ...view, sample };
  const suggestedFields = suggestFields(b.headers, await fieldDefs(tx, tenantId));
  return { ...view, suggestedMapping: suggestMapping(b.headers, suggestedFields), suggestedFields, sample };
}

/** GET /api/imports: the owner's open lists, newest first (Subscribers banner: "a list is waiting"). */
export async function listOpenBatches(tx: Tx, deps: ImportDeps, tenantId: string): Promise<Record<string, unknown>[]> {
  const r = await tx.query<BatchRow>(
    `SELECT ${BATCH_COLS} FROM import_batches WHERE tenant_id = $1 AND source::text <> 'manual_one'
        AND status IN ('uploaded','parsing','staged','mapped','ready','committing') ORDER BY created_at DESC, id LIMIT 20`, [tenantId]);
  return r.rows.map((b) => batchView(b, deps));
}

// ---------------------------------------------------------------------------------------------
// review controls (doc 21 7.3): exclude a row, untick a file group, fix the encoding
// ---------------------------------------------------------------------------------------------
export async function setRowExcluded(
  tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; batchId: string; rowNo: unknown; excluded: unknown; ownerEmail: string },
): Promise<BatchRow> {
  const b = await loadBatch(tx, input.tenantId, input.batchId, true);
  if (!b) throw new ImportError(404, 'not_found');
  if (!Number.isInteger(input.rowNo) || (input.rowNo as number) < 1 || typeof input.excluded !== 'boolean') throw new ImportError(400, 'invalid_request');
  if (b.status !== 'mapped') throw new ImportError(409, 'wrong_state', 'wrong_state', { status: b.status });
  const row = await tx.query<{ class: string; email: string | null }>(`SELECT class::text, email::text AS email FROM import_rows WHERE tenant_id = $1 AND batch_id = $2 AND row_no = $3`,
    [input.tenantId, input.batchId, input.rowNo]);
  if (!row.rows[0]) throw new ImportError(404, 'row_not_found');
  // Only a row that would be imported can be taken out (and put back); excluding an already-refused row means nothing.
  if ((row.rows[0].class !== 'new' && row.rows[0].class !== 'owner_excluded') || row.rows[0].email === null) throw new ImportError(409, 'not_excludable', 'not_excludable', { class: neutralClass(row.rows[0].class) });
  // The exclusion is on the ADDRESS: all its rows go out together and come back together (doc 24 CR-4).
  await tx.query(`UPDATE import_batches SET excluded_emails = CASE WHEN $4::boolean THEN (SELECT array_agg(DISTINCT x) FROM unnest(excluded_emails || $3::text) x)
                                                                   ELSE array_remove(excluded_emails, $3::text) END
                   WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.batchId, row.rows[0].email, input.excluded]);
  const after = await recount(tx, deps, input.tenantId, b, input.ownerEmail);     // counts, fingerprint and so the digest follow
  await audit(tx, { tenantId: input.tenantId, action: input.excluded ? 'import.row_excluded' : 'import.row_restored', decision: 'accepted', actorType: 'user',
    actorUserId: input.userId, subjectType: 'import_batch', subjectId: input.batchId,
    // The address is never in the audit row; a keyed hash lets the action be reconstructed against a known address.
    detail: { rowNo: input.rowNo, addressHmac: addressHmacHex(deps, row.rows[0].email), hmacKeyId: deps.cfg.contactHmac.currentKeyId } });
  return after;
}

const addressHmacHex = (deps: ImportDeps, email: string): string => hmacCurrent(deps.cfg.contactHmac, email).hmac.toString('hex');

export type GroupPanelEntry = { value: string; count: number; reserved: boolean; existing: boolean; skipped: boolean; /** People of this file will not be put in it. */ closed: 'archived' | 'smart' | null };

/** The groups panel: the distinct group cells of the rows that WILL be imported, with the owner's unticks. */
export async function groupPanel(tx: Tx, deps: ImportDeps, tenantId: string, batchId: string): Promise<GroupPanelEntry[]> {
  const b = await loadBatch(tx, tenantId, batchId);
  if (!b) throw new ImportError(404, 'not_found');
  if (!b.mapping || b.mapping.group === null || b.mapping.group === undefined) return [];
  const g = await tx.query<{ value: string; n: string }>(
    `SELECT group_value AS value, count(*)::text AS n FROM import_rows
      WHERE tenant_id = $1 AND batch_id = $2 AND class = 'new' AND group_value IS NOT NULL GROUP BY group_value ORDER BY count(*) DESC, group_value LIMIT 200`, [tenantId, batchId]);
  const names = g.rows.map((x) => resolveGroupName(x.value, deps.cfg.groupReservedWords));
  const ex = names.length === 0 ? new Set<string>() : new Set((await tx.query<{ name: string }>(`SELECT name::text AS name FROM groups WHERE tenant_id = $1 AND name = ANY($2::text[]::citext[])`, [tenantId, names])).rows.map((x) => x.name.toLowerCase()));
  const closed = await closedGroups(tx, tenantId, names);
  const skip = new Set(b.mapping.skipGroups ?? []);
  return g.rows.map((x, i) => ({ value: x.value, count: Number(x.n), reserved: names[i] !== x.value.slice(0, 40), existing: ex.has(names[i]!.toLowerCase()), skipped: skip.has(x.value), closed: closed.get(names[i]!.toLowerCase()) ?? null }));
}

export async function setSkippedGroups(
  tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; batchId: string; skip: unknown },
): Promise<BatchRow> {
  const b = await loadBatch(tx, input.tenantId, input.batchId, true);
  if (!b) throw new ImportError(404, 'not_found');
  if (!Array.isArray(input.skip) || input.skip.length > 200 || !input.skip.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 40)) throw new ImportError(400, 'invalid_groups');
  if (b.status !== 'mapped' || !b.mapping) throw new ImportError(409, 'wrong_state', 'wrong_state', { status: b.status });
  const known = new Set((await groupPanel(tx, deps, input.tenantId, input.batchId)).map((x) => x.value));
  const skip = [...new Set(input.skip as string[])].sort();
  if (!skip.every((v) => known.has(v))) throw new ImportError(400, 'invalid_groups');
  const { skipGroups: _old, ...rest } = b.mapping; void _old;
  const mapping = skip.length === 0 ? rest : { ...rest, skipGroups: skip };
  await tx.query(`UPDATE import_batches SET mapping = $3::jsonb WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.batchId, JSON.stringify(mapping)]);
  await audit(tx, { tenantId: input.tenantId, action: 'import.groups_set', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'import_batch', subjectId: input.batchId, detail: { skipped: skip.length } });
  return (await loadBatch(tx, input.tenantId, input.batchId))!;
}

// The file is deleted right after the parse, so the override re-reads the STORED cells: each cell is turned back
// into the bytes it was decoded from (under the detected encoding) and decoded again under the owner's choice.
const CP1255_ENCODE: Map<string, number> = (() => {
  const dec = new TextDecoder('windows-1255'); const m = new Map<string, number>();
  for (let i = 0; i < 256; i++) { const ch = dec.decode(Uint8Array.of(i)); if (ch !== '\uFFFD' && !m.has(ch)) m.set(ch, i); }
  return m;
})();
const cp1255Bytes = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) { const b = CP1255_ENCODE.get(s[i]!); if (b === undefined) throw new ImportError(409, 'encoding_unavailable'); out[i] = b; }
  return out;
};
export const ENCODINGS = ['utf-8', 'windows-1255'] as const;

export function redecode(cell: string, from: string, to: string): string {
  const bytes = from === 'utf-8' ? new TextEncoder().encode(cell) : cp1255Bytes(cell);
  try { return normaliseText(to === 'utf-8' ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : new TextDecoder('windows-1255').decode(bytes)); }
  catch (err) { if (err instanceof ImportError) throw err; throw new ImportError(409, 'encoding_invalid'); }
}

export async function overrideEncoding(
  tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; batchId: string; encoding: unknown },
): Promise<BatchRow> {
  const b = await loadBatch(tx, input.tenantId, input.batchId, true);
  if (!b) throw new ImportError(404, 'not_found');
  if (typeof input.encoding !== 'string' || !(ENCODINGS as readonly string[]).includes(input.encoding)) throw new ImportError(400, 'invalid_encoding');
  const to = input.encoding;
  if (b.status !== 'staged' && b.status !== 'mapped') throw new ImportError(409, 'wrong_state', 'wrong_state', { status: b.status });
  const from = b.detected_encoding;
  if (b.source !== 'file_csv' || (from !== 'utf-8' && from !== 'windows-1255')) throw new ImportError(409, 'encoding_fixed');
  if (from === to) return b;
  // Cells were NFC-normalised / stripped of bidi marks and controls when parsed and the file is gone, so the original bytes
  // are not recoverable. The override is only offered where that normalisation changed nothing (then it is exact).
  if (b.decode_exact !== true) throw new ImportError(409, 'encoding_inexact');
  const headers = (b.headers ?? []).map((h) => redecode(h, from, to).trim());
  let after = 0;
  for (;;) {
    const page = await tx.query<{ row_no: number; raw: string[] }>(
      `SELECT row_no, raw FROM import_rows WHERE tenant_id = $1 AND batch_id = $2 AND row_no > $3 ORDER BY row_no LIMIT 1000`, [input.tenantId, input.batchId, after]);
    if (page.rows.length === 0) break;
    after = page.rows[page.rows.length - 1]!.row_no;
    const fixed = page.rows.map((r) => JSON.stringify(r.raw.map((c) => redecode(c, from, to))));
    await tx.query(`UPDATE import_rows r SET raw = u.raw::jsonb FROM unnest($3::int[], $4::text[]) AS u(row_no, raw) WHERE r.tenant_id = $1 AND r.batch_id = $2 AND r.row_no = u.row_no`,
      [input.tenantId, input.batchId, page.rows.map((r) => r.row_no), fixed]);
  }
  // Everything derived from the old reading is dropped: the owner maps again on the corrected text.
  await tx.query(`UPDATE import_rows SET email = NULL, display_name = NULL, group_value = NULL, field_values = NULL, class = 'unclassified', dup_of_row = NULL WHERE tenant_id = $1 AND batch_id = $2`, [input.tenantId, input.batchId]);
  await tx.query(`UPDATE import_batches SET status = 'staged', headers = $3::jsonb, detected_encoding = $4, encoding_override = $4, mapping = NULL, counts = '{}'::jsonb, rows_fingerprint = NULL, review_digest = NULL, field_issues = '{}'::jsonb, fields_updated_at = NULL
                   WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.batchId, JSON.stringify(headers), to]);
  await audit(tx, { tenantId: input.tenantId, action: 'import.encoding_overridden', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'import_batch', subjectId: input.batchId, detail: { from, to } });
  return (await loadBatch(tx, input.tenantId, input.batchId))!;
}

export async function purgeImportsAllTenants(db: Db, deps: ImportDeps): Promise<{ stagedExpired: number; readyExpired: number; committedPurged: number; deleted: number; tombstones: number }> {
  const tenants = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM tenants WHERE status = 'active' ORDER BY created_at`)).rows.map((r) => r.id));
  const total = { stagedExpired: 0, readyExpired: 0, committedPurged: 0, deleted: 0, tombstones: 0 };
  for (const tenantId of tenants) {
    const now = deps.clock.now();
    const out = await db.withTenant(tenantId, async (tx) => {
      const del = async (ids: string[]) => { if (ids.length) await tx.query(`DELETE FROM import_rows WHERE tenant_id = $1 AND batch_id = ANY($2::uuid[])`, [tenantId, ids]); };
      const staged = (await tx.query<{ id: string }>(
        `UPDATE import_batches SET status = 'expired', rows_purged_at = $2, mapping = NULL, original_filename = NULL, excluded_emails = '{}'
          WHERE tenant_id = $1 AND status IN ('uploaded','parsing','failed','staged','mapped') AND staged_expires_at <= $2 RETURNING id`, [tenantId, now])).rows.map((r) => r.id);
      await del(staged);
      const ready = (await tx.query<{ id: string }>(
        `UPDATE import_batches SET status = 'expired', rows_purged_at = $2, consent_note = NULL, mapping = NULL, original_filename = NULL, excluded_emails = '{}'
          WHERE tenant_id = $1 AND status = 'ready' AND ready_expires_at <= $2 RETURNING id`, [tenantId, now])).rows.map((r) => r.id);
      await del(ready);
      const committed = (await tx.query<{ id: string }>(
        `UPDATE import_batches SET rows_purged_at = $2, excluded_emails = '{}'
          WHERE tenant_id = $1 AND status IN ('committed','halted') AND rows_purged_at IS NULL AND retain_until < $2 RETURNING id`, [tenantId, now])).rows.map((r) => r.id);
      await del(committed);
      const gone = await tx.query(
        `DELETE FROM import_batches WHERE tenant_id = $1 AND status = 'expired' AND rows_purged_at < $2`, [tenantId, addMs(now, -90 * DAY)]);
      // Day-23 notice: a held list that will be deleted in 7 days. Once per batch.
      const reminded = (await tx.query<{ id: string }>(
        `UPDATE import_batches SET ready_reminder_at = $2
          WHERE tenant_id = $1 AND status = 'ready' AND ready_reminder_at IS NULL
            AND ready_expires_at > $2 AND ready_expires_at - interval '7 days' <= $2 RETURNING id`, [tenantId, now])).rows.map((r) => r.id);
      // Low-confirmation flag: 7 days after the last invite was due, fewer than N% have said yes. No halt:
      // it tells the operator the list is weak. Once per batch.
      const flagged = (await tx.query<{ id: string; sent: number; confirmed: number }>(
        `UPDATE import_batches SET low_confirm_flagged_at = $2
          WHERE tenant_id = $1 AND status IN ('committed','halted') AND low_confirm_flagged_at IS NULL
            AND invites_sent > 0 AND last_invite_due_at IS NOT NULL AND last_invite_due_at + interval '7 days' <= $2
            AND confirmed * 100 < $3::int * invites_sent
          RETURNING id, invites_sent AS sent, confirmed`, [tenantId, now, deps.cfg.lowConfirmFlagPct])).rows;
      for (const f of flagged) {
        await raiseOperatorAlert(tx, deps.queue, { class: 'import.low_confirmation', tenantId,
          subject: `import ${f.id}: ${f.confirmed} of ${f.sent} invited people confirmed after 7 days`,
          detail: { batchId: f.id, invitesSent: f.sent, confirmed: f.confirmed, thresholdPct: deps.cfg.lowConfirmFlagPct }, dedupeScope: `import:${f.id}` },
          now, deps.alertWindowSeconds);
        await audit(tx, { tenantId, action: 'import.low_confirmation', decision: 'noop', actorType: 'system', subjectType: 'import_batch', subjectId: f.id,
          detail: { invitesSent: f.sent, confirmed: f.confirmed } });
      }
      const tomb = await tx.query<{ n: number }>(`SELECT purge_expired_contact_attempts($1::timestamptz) AS n`, [now]);
      for (const id of [...staged, ...ready]) await audit(tx, { tenantId, action: 'import.expired', decision: 'accepted', actorType: 'system', subjectType: 'import_batch', subjectId: id });
      return { staged: staged.length, ready, reminded, committed: committed.length, deleted: gone.rowCount ?? 0, tombstones: tomb.rows[0]?.n ?? 0 };
    });
    // The OWNER NOTICE for a held list that aged out. Anomalies are system-class (the app role may
    // not write them), so this is the one step that crosses to the system pool.
    for (const id of out.reminded) {
      await db.withSystem((tx) => raiseAnomaly(tx, { tenantId, kind: 'import.ready_expiring', scopeKey: `batch:${id}`, severity: 'info', detail: { batchId: id } }, now));
    }
    for (const id of out.ready) {
      await db.withSystem((tx) => raiseAnomaly(tx, { tenantId, kind: 'import.ready_expired', scopeKey: `batch:${id}`, severity: 'info', detail: { batchId: id } }, now));
    }
    total.stagedExpired += out.staged; total.readyExpired += out.ready.length; total.committedPurged += out.committed;
    total.deleted += out.deleted; total.tombstones += out.tombstones;
  }
  return total;
}

// ---------------------------------------------------------------------------------------------
// manual add = a one-row import through the SAME gates (flag, capacity, attestation, digest)
// ---------------------------------------------------------------------------------------------
import { normaliseEmail, cleanName } from './normalise.ts';

const neutralClass = (c: string): string => (c === 'suppressed' || c === 'previously_invited' || c === 'platform_blocked' ? 'not_invitable' : c);
export const manualDigest = (email: string, name: string | null, cls: string): string => reviewDigest('import_ready', { email, name, class: cls });

async function createManualBatch(
  tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; ownerEmail: string; email: string; name: string | null },
): Promise<{ batch: BatchRow; cls: string }> {
  const now = deps.clock.now();
  const mapping = { email: 0, name: null, group: null };
  const r = await tx.query<{ id: string }>(
    `INSERT INTO import_batches (tenant_id, source, status, row_count, headers, mapping, created_by_user_id, created_at, staged_expires_at)
     VALUES ($1,'manual_one','mapped',1,'["email"]'::jsonb,$2::jsonb,$3,$4,$5) RETURNING id`,
    [input.tenantId, JSON.stringify(mapping), input.userId, now, addMs(now, deps.cfg.stagedTtlHours * HOUR)]);
  const id = r.rows[0]!.id;
  await tx.query(`INSERT INTO import_rows (tenant_id, batch_id, row_no, raw, email, display_name) VALUES ($1,$2,1,$3::jsonb,$4::citext,$5)`,
    [input.tenantId, id, JSON.stringify([input.email]), input.email, input.name]);
  const raw = await classifyBatch(tx, classifyDeps(deps), input.tenantId, id, await ownerAddressesFor(tx, input.tenantId, input.ownerEmail));
  const cls = Object.keys(raw)[0] ?? 'new';
  await tx.query(`UPDATE import_batches SET counts = $3::jsonb, rows_fingerprint = $4 WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, id, JSON.stringify(ownerCounts(raw)), await rowsFingerprint(tx, input.tenantId, id)]);
  return { batch: (await loadBatch(tx, input.tenantId, id))!, cls };
}

function readManualInput(body: Record<string, unknown>): { email: string; name: string | null } {
  const n = normaliseEmail(typeof body['email'] === 'string' ? body['email'] : '');
  if (!n.ok) throw new ImportError(400, 'invalid_email');
  return { email: n.email, name: typeof body['name'] === 'string' ? cleanName(body['name'], 100) : null };
}

/** AppSec M-3: preview (and a failed add) tell the owner whether an address is invitable: 20 per hour per tenant. */
async function manualQuota(tx: Tx, deps: ImportDeps, tenantId: string): Promise<void> {
  const used = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit_log WHERE tenant_id = $1 AND action = 'import.manual_previewed' AND occurred_at > $2`,
    [tenantId, addMs(deps.clock.now(), -HOUR)]);
  if (Number(used.rows[0]?.n ?? '0') >= deps.cfg.manualPreviewPerHour) throw new ImportError(429, 'rate_limited', 'rate_limited', { perHour: deps.cfg.manualPreviewPerHour });
}
const noteManualProbe = (tx: Tx, tenantId: string, userId: string): Promise<void> =>
  audit(tx, { tenantId, action: 'import.manual_previewed', decision: 'accepted', actorType: 'user', actorUserId: userId, detail: {} });

export type ManualPreview =
  | { commitAvailable: true; email: string; name: string | null; class: string; reviewDigest: string }
  | { commitAvailable: false; unavailable: { reason: CapacityRefusal['reason']; detail?: Record<string, unknown> } };

/**
 * The confirm screen. M-1 (Critic 71): while a manual add cannot be committed (flag off, no account, billing, trial under
 * review, no room) the answer is `commitAvailable: false` with the reason and NOTHING else: no class, no digest, so there
 * is no "save" step to show. The address is not classified either (no probe of the block list for an add that cannot happen).
 * Otherwise it returns the normalised address, its (neutral) class and the digest to echo. Creates nothing.
 * The commit-time refusal in `manualAdd` stays as the backstop for a state that changes between the two calls.
 */
export async function manualPreview(
  tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; ownerEmail: string; body: Record<string, unknown> },
): Promise<ManualPreview> {
  const m = readManualInput(input.body);
  const refusal = await checkCapacity(tx, deps, input.tenantId, 1);
  if (refusal?.reason === 'trial_review_pending') await raiseApprovalWait(tx, deps.queue, input.tenantId, 'manual_add', deps.clock.now(), deps.alertWindowSeconds);
  if (refusal) return { commitAvailable: false, unavailable: { reason: refusal.reason, ...(refusal.detail ? { detail: refusal.detail } : {}) } };
  // The preview is a one-bit oracle for the platform block list: metered per tenant (AppSec M-3) and audited.
  await manualQuota(tx, deps, input.tenantId);
  await noteManualProbe(tx, input.tenantId, input.userId);
  const { batch, cls } = await createManualBatch(tx, deps, { ...input, ...m });
  await tx.query(`DELETE FROM import_batches WHERE tenant_id = $1 AND id = $2`, [input.tenantId, batch.id]);   // rows cascade
  return { commitAvailable: true, email: m.email, name: m.name, class: neutralClass(cls), reviewDigest: manualDigest(m.email, m.name, neutralClass(cls)) };
}

export type ManualResult =
  | { ok: true; batch: BatchRow; committing: boolean }
  | { ok: false; reason: 'review_changed' | 'not_addable' | CapacityRefusal['reason']; class?: string; detail?: Record<string, unknown> };

export async function manualAdd(
  tx: Tx, deps: ImportDeps, input: { tenantId: string; userId: string; ownerEmail: string; body: Record<string, unknown> },
): Promise<ManualResult> {
  validateAttestation(input.body);                              // 400 before anything is written
  const m = readManualInput(input.body);
  await manualQuota(tx, deps, input.tenantId);
  const { batch, cls } = await createManualBatch(tx, deps, { ...input, ...m });
  const drop = async () => { await tx.query(`DELETE FROM import_batches WHERE tenant_id = $1 AND id = $2`, [input.tenantId, batch.id]); };
  if (input.body['reviewDigest'] !== manualDigest(m.email, m.name, neutralClass(cls))) { await drop(); await noteManualProbe(tx, input.tenantId, input.userId); return { ok: false, reason: 'review_changed', class: neutralClass(cls) }; }
  if (cls !== 'new') { await drop(); await noteManualProbe(tx, input.tenantId, input.userId); return { ok: false, reason: 'not_addable', class: neutralClass(cls) }; }
  const ready = await markReady(tx, deps, { tenantId: input.tenantId, userId: input.userId, batchId: batch.id, ownerEmail: input.ownerEmail,
    body: { ...input.body, reviewDigest: batchDigest(batch) } });
  if (!ready.ok) { await drop(); return { ok: false, reason: 'review_changed' }; }
  const started = await startCommit(tx, deps, { tenantId: input.tenantId, userId: input.userId, batchId: batch.id, reviewDigest: batchDigest(ready.batch), ownerEmail: input.ownerEmail, holdAlert: false });
  if (!started.ok) {
    // CR-1: a refused add is rolled back whole. Nothing would ever resume a parked one-row batch, and an attestation for a
    // send that never happens is worse than asking again. The owner is told why and may try again later.
    await drop();
    await audit(tx, { tenantId: input.tenantId, action: 'import.manual_refused', decision: 'denied', actorType: 'user', actorUserId: input.userId,
      subjectType: 'import_batch', subjectId: batch.id, detail: { reason: started.reason, ...('detail' in started && started.detail ? { cause: started.detail['cause'] ?? null } : {}) } });
    if (started.reason === 'review_changed') return { ok: false, reason: 'review_changed' };
    return { ok: false, reason: started.reason, ...(started.detail ? { detail: started.detail } : {}) };
  }
  await audit(tx, { tenantId: input.tenantId, action: 'import.manual_added', decision: 'granted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'import_batch', subjectId: batch.id, detail: {} });
  return { ok: true, batch: started.batch, committing: true };
}
