/**
 * apps/api/src/domain/dashboard/files.ts — the file list, the paste-ready block, and AC-F7's
 * "who has received this file" ledger (UX §2.6, §2.7).
 *
 * READ-ONLY, except the owner's own name for a file and whether it is on the list (`changeFile`). Upload, lane selection, token minting and delivery belong to Phases
 * 5–7 and to the engineer building them in a parallel worktree.
 *
 * THE ADV3 RULE, restated because this is exactly the file where it gets broken: **a provider
 * URL is never the contract.** `readFileDetail` returns
 * `publicLink: { url, audience: 'filtered_internet' } | null` — a URL plus the AUDIENCE it
 * serves, never the vendor. The word "Zoho" appears nowhere in this file, nowhere in the API
 * response, and nowhere in the rendered block (UX §3.1 rule 4: the labels describe the person's
 * situation, not the technology). When the lane changes, only the lane changes.
 *
 * AC-F7's ledger is "one row per DECISION, not per attempt" (§2.7), which is why it reads
 * `file_requests` — the decision record — and joins the grant onto it, rather than reading
 * `file_shares` and losing every denial.
 */
import type { Tx } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { audit } from '../audit/log.ts';
import { sanitizeFileName } from '../files/upload.ts';
import { normaliseText } from '../import/decode.ts';
import { getTenantFileUsage } from '../../db/repositories/files.ts';

export type FileSummary = {
  id: string;
  name: string;
  sizeBytes: number;
  contentType: string | null;
  createdAt: string;
  status: 'active' | 'deleted';
  /** §2.6's `נשלח ל-N אנשים` — distinct recipients, not grants, so a re-request counts once. */
  recipientCount: number;
  /** Present only once a lane has produced one. `null` is a legitimate, renderable state. */
  hasPublicLink: boolean;
  /** Taken off the list by the owner; every link and request address still works. */
  hidden: boolean;
  /** Set while an editor's file waits for an owner: it has no link and no address, and who added it (null: no longer in the team). */
  waiting: { addedBy: string | null } | null;
};

type FileRow = {
  id: string; name: string; size_bytes: string; content_type: string | null;
  created_at: Date; status: string; recipient_count: string; has_public_link: boolean; hidden: boolean; waiting: boolean; added_by: string | null;
};

const toSummary = (r: FileRow): FileSummary => ({
  id: r.id,
  name: r.name,
  sizeBytes: Number(r.size_bytes),
  contentType: r.content_type,
  createdAt: r.created_at.toISOString(),
  status: r.status as FileSummary['status'],
  recipientCount: Number(r.recipient_count ?? 0),
  hasPublicLink: r.has_public_link,
  hidden: r.hidden,
  waiting: r.waiting ? { addedBy: r.added_by } : null,
});

/**
 * QA3-01 fix: `recipient_count` used to be `count(DISTINCT recipient_email FROM file_shares)`,
 * which the attachment lane — the default lane for every file at or under `ATTACHMENT_MAX_BYTES`,
 * i.e. most files a real tenant ever sends — never writes a row into, so it silently reported 0
 * recipients for a genuinely successful `sent_attachment` delivery (`docs/review/34-qa-drive.md`
 * §3, red test `QA3-01.file-ledger-attachment-undercount.test.ts`).
 *
 * The fix is the SAME ONE SOURCE `readFileLedgerSummary` below now uses: `v_file_recipients`
 * (migrations `0020`/`0217`), which is driven by granted `file_requests` — every lane produces
 * one — and LEFT JOINs `file_shares`/`file_copies`/`storage_accounts` only for lane/storage
 * detail. That view existed and was fixed twice already but was read by no route in this
 * codebase (`docs/lessons.md`); this is the wiring, not a third rebuild of its logic.
 * `revoked_at IS NULL` keeps the "still has access" meaning the old subquery already had.
 */
const FILE_COLUMNS = `
  f.id, f.name, f.size_bytes::text AS size_bytes, f.content_type, f.created_at,
  f.status::text AS status, (f.archived_at IS NOT NULL) AS hidden,
  (f.waiting_since IS NOT NULL) AS waiting, (SELECT u.display_name FROM users u WHERE u.id = f.created_by) AS added_by,
  (SELECT count(DISTINCT v.recipient_email)::text FROM v_file_recipients v
    WHERE v.tenant_id = f.tenant_id AND v.file_id = f.id AND v.revoked_at IS NULL) AS recipient_count,
  EXISTS (SELECT 1 FROM public_links p
           WHERE p.tenant_id = f.tenant_id AND p.file_id = f.id AND p.state = 'active') AS has_public_link`;

const like = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/**
 * The files on the screen. `hidden` lists the ones the owner took off it: they are still kept and still answer every
 * link and request address that was already sent, which is why this is a flag on the list and never a status.
 */
export async function listFiles(tx: Tx, opts: { limit?: number; offset?: number; q?: string; hidden?: boolean } = {}): Promise<{ files: FileSummary[]; total: number }> {
  const filter = `f.status = 'active' AND (f.archived_at IS NOT NULL) = $1 AND ($2 = '%%' OR f.name ILIKE $2)`;
  const args = [opts.hidden ?? false, like((opts.q ?? '').trim().slice(0, 100))];
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM files f WHERE ${filter}`, args)).rows[0]!.n);
  const r = await tx.query<FileRow>(
    `SELECT ${FILE_COLUMNS} FROM files f
      WHERE ${filter}
      ORDER BY (f.waiting_since IS NOT NULL) DESC, f.created_at DESC, f.id LIMIT $3 OFFSET $4`, [...args, Math.min(Math.max(opts.limit ?? 100, 1), 500), Math.max(opts.offset ?? 0, 0)]);
  return { files: r.rows.map(toSummary), total };
}

/** A new name (the extension stays: it is how the reader's device opens the file), or in and out of the list. `null` = no such file. */
export async function changeFile(
  tx: Tx, input: { tenantId: string; userId: string; id: string; name?: string; hidden?: boolean; at: Date },
): Promise<{ name: string; hidden: boolean } | null> {
  const r = await tx.query<{ name: string; archived_at: Date | null }>(
    `SELECT name, archived_at FROM files WHERE tenant_id = $1 AND id = $2 AND status = 'active' FOR UPDATE`, [input.tenantId, input.id]);
  const f = r.rows[0];
  if (!f) return null;
  const extension = /\.[A-Za-z0-9]{1,8}$/.exec(f.name)?.[0] ?? '';
  const typed = input.name === undefined ? null : normaliseText(input.name).replace(/\s+/g, ' ').trim();
  const bare = typed === null ? null : typed.toLowerCase().endsWith(extension.toLowerCase()) ? typed.slice(0, typed.length - extension.length).trim() : typed;
  if (bare === '') throw new FileChangeError(400, 'file_name_required');
  const name = bare === null ? f.name : `${[...sanitizeFileName(bare)].slice(0, 200 - extension.length).join('')}${extension}`;
  // A plain message holds only the file's id, so its attachment would go out under a name nobody approved.
  if (name !== f.name && (await tx.query(
    `SELECT 1 FROM broadcasts WHERE tenant_id = $1 AND status IN ('scheduled', 'sending', 'paused') AND design IS NULL
        AND (body_text ILIKE $2 OR body_html ILIKE $2) LIMIT 1`, [input.tenantId, `%swenlly%file:${input.id}%`])).rows.length > 0) throw new FileChangeError(409, 'file_name_in_use');
  const hidden = input.hidden ?? f.archived_at !== null;
  if (name === f.name && hidden === (f.archived_at !== null)) return { name, hidden };
  await tx.query(`UPDATE files SET name = $3, archived_at = $4 WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.id, name, hidden ? f.archived_at ?? input.at : null]);
  const record = (action: 'file.renamed' | 'file.hidden' | 'file.restored'): Promise<unknown> =>
    audit(tx, { tenantId: input.tenantId, action, decision: 'accepted', actorType: 'user', actorUserId: input.userId, subjectType: 'file', subjectId: input.id, at: input.at, detail: {} });
  if (name !== f.name) await record('file.renamed');
  if (hidden !== (f.archived_at !== null)) await record(hidden ? 'file.hidden' : 'file.restored');
  return { name, hidden };
}
export class FileChangeError extends AppError {
  readonly status: number;
  constructor(status: 400 | 409, code: 'file_name_required' | 'file_name_in_use') { super(code, code, {}); this.status = status; }
}

/**
 * AppSec L-3's quota, surfaced so the Files screen can show "1.2 GB of 2 GB used" instead of a
 * limit the owner only discovers by hitting it. Additive to `GET /api/files` — see
 * `db/repositories/files.ts`'s `getTenantFileUsage`, the SAME query `uploadFile` checks against,
 * so the number on screen can never disagree with the number the upload gate enforced.
 */
export type FileUsage = { bytesUsed: number; bytesQuota: number; fileCount: number; fileCountLimit: number };

export async function readFileUsage(
  tx: Tx, tenantId: string, limits: { bytesQuota: number; fileCountLimit: number },
): Promise<FileUsage> {
  const usage = await getTenantFileUsage(tx, tenantId);
  return { ...usage, bytesQuota: limits.bytesQuota, fileCountLimit: limits.fileCountLimit };
}

/**
 * The two receiving paths, as data. The UI renders them into the §3.1 block; it never builds a
 * URL or an address itself, because doing so would put the address grammar of architecture §11
 * in two places.
 */
export type ReceivingPaths = {
  /** For recipients with filtered internet. `null` while the lane has not produced one yet. */
  publicLink: { url: string; audience: 'filtered_internet' } | null;
  /** For recipients with email only: the `cust-<slug>+file-<token>@` address, printed as text. */
  requestAddress: { address: string; audience: 'email_only' } | null;
};

export type FileDetail = FileSummary & {
  paths: ReceivingPaths;
  /**
   * §2.6: partial success is rendered as partial. `ready` means BOTH paths exist; anything else
   * is stated as the specific half that is missing, never as a generic failure.
   */
  readiness: 'ready' | 'email_only' | 'link_only' | 'none';
};

export async function readFileDetail(
  tx: Tx, id: string, tenantSlug: string, platformMailDomain: string,
): Promise<FileDetail | null> {
  const r = await tx.query<FileRow>(`SELECT ${FILE_COLUMNS} FROM files f WHERE f.id = $1`, [id]);
  const row = r.rows[0];
  if (!row) return null;

  const link = await tx.query<{ url: string | null }>(
    `SELECT url FROM public_links WHERE file_id = $1 AND state = 'active' LIMIT 1`, [id]);
  const token = await tx.query<{ token: string }>(
    `SELECT token FROM file_request_tokens
      WHERE file_id = $1 AND state = 'active'
        AND (expires_at IS NULL OR expires_at > now())
      ORDER BY created_at DESC LIMIT 1`, [id]);

  const url = link.rows[0]?.url ?? null;
  const tok = token.rows[0]?.token ?? null;
  const paths: ReceivingPaths = {
    publicLink: url ? { url, audience: 'filtered_internet' } : null,
    requestAddress: tok
      ? { address: `cust-${tenantSlug}+file-${tok}@${platformMailDomain}`, audience: 'email_only' }
      : null,
  };

  const readiness: FileDetail['readiness'] =
    paths.publicLink && paths.requestAddress ? 'ready'
      : paths.requestAddress ? 'email_only'
        : paths.publicLink ? 'link_only' : 'none';

  return { ...toSummary(row), paths, readiness };
}

// ---------------------------------------------------------------------------------------------
// AC-F7 — the ledger
// ---------------------------------------------------------------------------------------------

/** The closed decision vocabulary of §2.7. The client owns the Hebrew for each. */
export type FileDecision =
  | 'sent_attachment'
  | 'shared_drive'
  | 'confirm_sent'
  | 'approved_and_sent'
  | 'denied_identity'
  | 'denied_rate'
  | 'denied_expired'
  | 'revoked';

export type FileLedgerRow = {
  id: string;
  at: string;
  fileId: string;
  fileName: string;
  requesterEmail: string;
  /** AC-F7's "DMARC result", in the owner's language on the client: `עבר ✔` / `נכשל ✖`. */
  dmarc: string;
  trustBasis: string;
  /**
   * Release-UI gap list item 3: `file_requests.auth_trust_basis` (migration 0162) — distinct from
   * `trustBasis` above (the REQUESTER's trust class: allowlist/confirmed/etc), this is whether the
   * row's evidence is a genuine DMARC pass or an operator override. Never rendered before this:
   * the ledger's identity column showed `dmarc` alone via `VerificationVerdict`, which for an
   * `operator_release` row whose REAL verdict happens to read `pass` (the fail-closed interlock
   * quarantines regardless of the actual verdict — see migration 0110) renders exactly the
   * laundered-verified badge RT3-02 closed on the certificate but left open here. The client MUST
   * render this — never `dmarc` alone — as the identity column's verified/override badge, the same
   * rule `docs/32-api.md` §8 already states for `ApprovalRow.authTrustBasis`.
   */
  authTrustBasis: 'dmarc_verified' | 'operator_release';
  decision: FileDecision;
  /** §2.7's `הערה` column — e.g. which copy a rotated Drive share came from. */
  note: string | null;
  /** `ביטול גישה` is offered ONLY here (UX §8 concern 7: an attachment cannot be recalled). */
  revocable: boolean;
};

const decisionFor = (
  state: string, lane: string | null, trust: string, denialReason: string | null,
): FileDecision => {
  if (state === 'granted') {
    if (lane === 'attachment') return 'sent_attachment';
    if (trust === 'confirmed') return 'approved_and_sent';
    return 'shared_drive';
  }
  if (state === 'pending_confirmation') return 'confirm_sent';
  const reason = (denialReason ?? '').toLowerCase();
  if (reason.includes('rate')) return 'denied_rate';
  if (reason.includes('expire') || reason.includes('token') || reason.includes('revoked')) return 'denied_expired';
  // A request that reached `file_requests` at all was DMARC-verified (the table's own CHECK), so
  // a bare denial is not an identity failure. Identity failures are quarantined upstream and
  // appear in the inbound log — which is where §2.8 puts them, on purpose.
  return 'denied_identity';
};

/**
 * The ledger, for one file or across all of them (§2.7 is reachable both ways: as a tab on the
 * file and as a global `יומן קבצים`).
 *
 * `revocable` is true only for a live Drive share. UX §8 concern 7 is explicit about why: an
 * attachment genuinely cannot be recalled, and an owner who believes they revoked a file they in
 * fact emailed is a trust failure waiting to happen. The control is absent, not disabled.
 */
export async function readFileLedger(
  tx: Tx, opts: { fileId?: string | null; decision?: 'sent' | 'pending' | 'denied' | null; limit?: number } = {},
): Promise<FileLedgerRow[]> {
  const r = await tx.query<{
    id: string; created_at: Date; resolved_at: Date | null; file_id: string; file_name: string;
    requester_email: string; dmarc_result: string; trust_basis: string; auth_trust_basis: string;
    state: string;
    lane_id: string | null; denial_reason: string | null; share_revoked_at: Date | null;
    share_id: string | null; copy_ordinal: string | null; degraded_from: string | null;
  }>(
    `SELECT r.id, r.created_at, r.resolved_at, r.file_id, f.name AS file_name,
            r.requester_email::text AS requester_email, r.dmarc_result::text AS dmarc_result,
            r.trust_basis::text AS trust_basis, r.auth_trust_basis::text AS auth_trust_basis,
            r.state::text AS state,
            r.lane_id::text AS lane_id, r.denial_reason,
            sh.id AS share_id, sh.revoked_at AS share_revoked_at,
            (SELECT count(*)::text FROM file_copies c
              WHERE c.tenant_id = r.tenant_id AND c.file_id = r.file_id
                AND c.created_at <= coalesce(sh.granted_at, r.created_at)) AS copy_ordinal,
            -- Drive connection tier, architecture §3.4/UX §4.3: the audit row deliver.ts wrote
            -- for THIS decision already carries detail.degradedFrom when the fallback fired --
            -- read it here rather than re-deriving it (CLAUDE.md §3: trace the value that was
            -- written to the place that reads it).
            al.detail->>'degradedFrom' AS degraded_from
       FROM file_requests r
       JOIN files f ON f.tenant_id = r.tenant_id AND f.id = r.file_id
       LEFT JOIN file_shares sh ON sh.tenant_id = r.tenant_id AND sh.file_request_id = r.id
       LEFT JOIN audit_log al ON al.tenant_id = r.tenant_id AND al.subject_type = 'file_request'
                              AND al.subject_id = r.id AND al.action = 'file_share.granted'
      WHERE ($1::uuid IS NULL OR r.file_id = $1::uuid)
        AND ($2::text IS NULL
             OR ($2 = 'sent'    AND r.state = 'granted')
             OR ($2 = 'pending' AND r.state = 'pending_confirmation')
             OR ($2 = 'denied'  AND r.state IN ('denied', 'dropped')))
      ORDER BY coalesce(r.resolved_at, r.created_at) DESC
      LIMIT $3`,
    [opts.fileId ?? null, opts.decision ?? null, Math.min(Math.max(opts.limit ?? 200, 1), 1000)]);

  return r.rows.map((row) => {
    const revoked = row.share_revoked_at !== null;
    const decision: FileDecision = revoked
      ? 'revoked'
      : decisionFor(row.state, row.lane_id, row.trust_basis, row.denial_reason);
    const ordinal = Number(row.copy_ordinal ?? '1');
    return {
      id: row.id,
      at: (row.resolved_at ?? row.created_at).toISOString(),
      fileId: row.file_id,
      fileName: row.file_name,
      requesterEmail: row.requester_email,
      dmarc: row.dmarc_result,
      trustBasis: row.trust_basis,
      authTrustBasis: row.auth_trust_basis as FileLedgerRow['authTrustBasis'],
      decision,
      // AC-F5's rotation, surfaced as the `עותק 2` note §2.7 asks for — and only when it is
      // actually a later copy, so the common case carries no noise. The Drive-fallback note
      // (architecture §3.4/UX §4.3) takes priority: a request that fell back to the central
      // account is a more important fact than which copy ordinal served it.
      note: row.degraded_from === 'customer_drive'
        ? 'drive_fallback'
        : (row.lane_id === 'private_share' && ordinal > 1 ? `copy:${ordinal}` : null),
      revocable: row.state === 'granted' && row.lane_id === 'private_share' && !revoked,
    };
  });
}

/**
 * §2.7's header line: `נשלח ל-31 כתובות. 2 בקשות נדחו.` — the numbers behind that sentence.
 *
 * QA3-01 fix (`docs/review/34-qa-drive.md` §3): `recipients` used to be
 * `count(DISTINCT recipient_email FROM file_shares)`, the same attachment-lane blind spot
 * `FILE_COLUMNS.recipient_count` had — see that constant's comment for the full root cause. Now
 * driven by `v_file_recipients`, the one already-fixed-twice view (`0020`/`0217`) this platform
 * has for exactly this question, so the global file-log (`fileId: null`), the per-file ledger and
 * the Files-list badge all agree with each other and with the row-level ledger below.
 */
export async function readFileLedgerSummary(
  tx: Tx, fileId: string | null,
): Promise<{ recipients: number; denied: number; pending: number }> {
  const r = await tx.query<{ recipients: string; denied: string; pending: string }>(
    `SELECT
       (SELECT count(DISTINCT v.recipient_email)::text FROM v_file_recipients v
         WHERE v.revoked_at IS NULL AND ($1::uuid IS NULL OR v.file_id = $1::uuid)) AS recipients,
       (SELECT count(*)::text FROM file_requests q
         WHERE q.state IN ('denied','dropped') AND ($1::uuid IS NULL OR q.file_id = $1::uuid)) AS denied,
       (SELECT count(*)::text FROM file_requests q
         WHERE q.state = 'pending_confirmation' AND ($1::uuid IS NULL OR q.file_id = $1::uuid)) AS pending`,
    [fileId]);
  const row = r.rows[0];
  return {
    recipients: Number(row?.recipients ?? 0),
    denied: Number(row?.denied ?? 0),
    pending: Number(row?.pending ?? 0),
  };
}
