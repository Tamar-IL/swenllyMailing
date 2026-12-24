/**
 * apps/api/src/domain/dashboard/campaigns.ts — the campaigns screen: four tabs, search, filters, sorting, pages.
 *
 * READ-ONLY. The numbers of a row come from the same mapping as the report (`broadcasts.ts#toSummary`), so the list and the
 * report cannot disagree, and what happened after a send comes from the same query as the reports page.
 *
 * THE TABS are a partition: every mailing is in exactly one.
 *   drafts   being written
 *   outbox   scheduled, going out, or paused (paused first: they wait for the owner)
 *   sent     finished
 *   archive  put away by the owner, and those cancelled before anything left. Nothing of the latter was sent, so counting
 *            them under "sent" would be a wrong number.
 * A message of an automation is never here; nor is the old self-test kind of row.
 *
 * PAGES use a keyset on (rank, key, id), where `key` is read back from the database as text: a JavaScript date would drop
 * the microseconds and skip rows written in the same millisecond.
 */
import type { Tx } from '../../db/pool.ts';
import { hasChoosableGroups } from '../broadcast/audience.ts';
import { CampaignError, listFolders, type Folder } from '../broadcast/campaigns.ts';
import { draftSteps, type DraftSteps } from '../broadcast/draftSteps.ts';
import { ADVERTISING_LABEL, type LintFinding } from '../broadcast/filterLint.ts';
import { countSendable } from '../broadcast/materialize.ts';
import { STATS_OF_B, SUMMARY_COLUMNS, toSummary, type BroadcastSummary, type StatsRow } from './broadcasts.ts';
import { resultsOf, type ResultNumbers } from './reports.ts';

export const TABS = ['sent', 'drafts', 'outbox', 'archive'] as const;
export type CampaignTab = typeof TABS[number];
export const SORTS = ['newest', 'oldest', 'name'] as const;
export type CampaignSort = typeof SORTS[number];

export type CampaignFilters = {
  /** Words in the private name or in either subject. */
  q: string | null;
  /** A group id, `all` (the whole list) or `unchosen` (a draft with no choice yet). */
  audience: string | null;
  /** A folder id, or `none`. */
  folder: string | null;
  /** Days in Israel, inclusive, `YYYY-MM-DD`. */
  from: string | null;
  to: string | null;
};

export type CampaignRow = BroadcastSummary & {
  tab: CampaignTab;
  /** The owner's private name; `null` = shown by its subject. Never sent to anyone. */
  internalName: string | null;
  folderId: string | null;
  designed: boolean;
  /** The first words of a plain message, for its thumbnail. `null` for a designed one, which has a real preview. */
  snippet: string | null;
  contentVersion: number;
  editedAt: string;
  cancelledAt: string | null;
  archivedAt: string | null;
  /** The send confirmation is open on this draft. */
  underReview: boolean;
  /** An editor called this draft ready; it waits for an owner. */
  readyAt: string | null;
  returnedAt: string | null;
  audience: { kind: 'all' | 'group' | null; groupId: string | null; groupName: string | null; groupGone: boolean };
  /** Only for a draft. */
  steps: DraftSteps | null;
  /** Only for a mailing that started: what happened within a week of it. There is no opens number, on purpose. */
  results: ResultNumbers | null;
};

export type CampaignCounts = Record<CampaignTab, number>;
export type CampaignPage = {
  rows: CampaignRow[];
  nextCursor: string | null;
  /** Everything in each tab, whatever the filters. */
  counts: CampaignCounts;
  /** What the filters leave in each tab: a search with no hit here can say where it does have some. */
  matching: CampaignCounts;
  paused: number;
  folders: Folder[];
};

const TAB = `CASE
  WHEN b.status = 'draft' THEN 'drafts'
  WHEN b.status IN ('scheduled', 'sending', 'paused') THEN 'outbox'
  WHEN b.archived_at IS NOT NULL OR (b.status = 'cancelled' AND b.started_at IS NULL) THEN 'archive'
  ELSE 'sent' END`;
/** The one date a row is shown, sorted and filtered by. */
const DATE = `CASE
  WHEN b.status = 'draft' THEN coalesce(b.edited_at, b.created_at)
  WHEN b.status IN ('scheduled', 'sending', 'paused') THEN coalesce(b.scheduled_at, b.started_at, b.created_at)
  ELSE coalesce(b.started_at, b.cancelled_at, b.completed_at, b.created_at) END`;
const bare = (col: string): string => `btrim(replace(${col}, '${ADVERTISING_LABEL}', ''))`;
const NAME = `lower(coalesce(b.internal_name, ${bare('b.subject')}))`;
const RANK = `CASE WHEN b.status = 'paused' THEN 0 ELSE 1 END`;
const MAILINGS = `b.tenant_id = $1 AND b.automation_id IS NULL AND NOT b.is_self_test`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isDay = (v: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const bad = (field: string): never => { throw new CampaignError(400, 'filter_invalid', { field }); };

/** `$1` is the tenant; every other value is a parameter. */
function filterSql(f: CampaignFilters, choosable: boolean, params: unknown[]): string {
  const p = (v: unknown): string => `$${params.push(v)}`;
  const out: string[] = [];
  const q = f.q?.normalize('NFC').replace(/\s+/g, ' ').trim() ?? '';
  if (q.length > 200) bad('q');
  if (q !== '') {
    const like = p(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    out.push(`(b.internal_name ILIKE ${like} OR ${bare('b.subject')} ILIKE ${like} OR ${bare('b.subject_b')} ILIKE ${like})`);
  }
  // With no group to choose from, a draft is to everybody without being asked (the send gate's rule), unless its group was deleted.
  const unchosen = `(b.audience_kind IS NULL AND b.status = 'draft' AND (${choosable ? 'true' : 'b.audience_group_gone'}))`;
  if (f.audience === 'all') out.push(`(b.audience_kind = 'all' OR (b.audience_kind IS NULL AND NOT ${unchosen}))`);
  else if (f.audience === 'unchosen') out.push(unchosen);
  else if (f.audience !== null) { if (!UUID.test(f.audience)) bad('audience'); out.push(`b.audience_group_id = ${p(f.audience)}`); }
  if (f.folder === 'none') out.push('b.folder_id IS NULL');
  else if (f.folder !== null) { if (!UUID.test(f.folder)) bad('folder'); out.push(`b.folder_id = ${p(f.folder)}`); }
  for (const [day, op, field] of [[f.from, '>=', 'from'], [f.to, '<=', 'to']] as const) {
    if (day === null) continue;
    if (!isDay(day)) bad(field);
    out.push(`(${DATE} AT TIME ZONE 'Asia/Jerusalem')::date ${op} ${p(day)}::date`);
  }
  return out.length === 0 ? 'true' : out.join(' AND ');
}

type Cursor = { t: string; s: string; r: number; k: string; i: string };
const encode = (c: Cursor): string => Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
function decode(raw: string, tab: CampaignTab, sort: CampaignSort): Cursor {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (c.t === tab && c.s === sort && Number.isInteger(c.r) && typeof c.k === 'string' && !c.k.includes('\0') && typeof c.i === 'string' && UUID.test(c.i)
      && (sort === 'name' || !Number.isNaN(Date.parse(c.k)) || /^\d{4}-\d{2}-\d{2} /.test(c.k))) return c;
  } catch { /* falls through */ }
  return bad('cursor');
}

type Row = StatsRow & {
  tab: CampaignTab; k: string; rank: number; internal_name: string | null; folder_id: string | null; designed: boolean; body_text: string; blank: boolean; unfinished: boolean;
  content_version: number; edited_at: Date; cancelled_at: Date | null; archived_at: Date | null; send_locked_at: Date | null; ready_at: Date | null; returned_at: Date | null;
  audience_kind: 'all' | 'group' | null; audience_group_id: string | null; audience_group_gone: boolean; group_name: string | null; group_usable: boolean; group_smart: boolean;
  says_who: boolean; lint_findings: LintFinding[]; lint_warnings_acknowledged: boolean; next_window_at: Date | null; estimated_completion_at: Date | null; waiting_reason: string | null;
};

export async function listCampaigns(
  tx: Tx, tenantId: string, at: Date,
  opts: { tab: CampaignTab; sort: CampaignSort; filters: CampaignFilters; cursor: string | null; limit: number },
): Promise<CampaignPage> {
  const limit = Math.min(Math.max(opts.limit, 1), 100);
  const params: unknown[] = [tenantId];
  const choosable = await hasChoosableGroups(tx, tenantId);
  const where = filterSql(opts.filters, choosable, params);

  const c = await tx.query<{ tab: CampaignTab; total: string; matching: string; paused: string }>(
    `SELECT ${TAB} AS tab, count(*)::text AS total, count(*) FILTER (WHERE ${where})::text AS matching,
            count(*) FILTER (WHERE b.status = 'paused')::text AS paused
       FROM broadcasts b WHERE ${MAILINGS} GROUP BY 1`, params);
  const tally = (k: 'total' | 'matching'): CampaignCounts => ({ sent: 0, drafts: 0, outbox: 0, archive: 0,
    ...Object.fromEntries(c.rows.map((r) => [r.tab, Number(r[k])])) });

  const key = opts.sort === 'name' ? NAME : DATE;
  const type = opts.sort === 'name' ? 'text' : 'timestamptz';
  const dir = opts.sort === 'newest' ? 'DESC' : 'ASC';
  const p = (v: unknown): string => `$${params.push(v)}`;
  let after = 'true';
  if (opts.cursor !== null) {
    const cur = decode(opts.cursor, opts.tab, opts.sort);
    const [r, k, i] = [p(cur.r), p(cur.k), p(cur.i)];
    after = `(${RANK} > ${r}::int OR (${RANK} = ${r}::int AND (${key}, b.id) ${dir === 'DESC' ? '<' : '>'} (${k}::${type}, ${i}::uuid)))`;
  }
  // The page of ids first, the aggregate only over that page (`STATS_OF_B` explains the cost of the other order).
  const r = await tx.query<Row>(
    `WITH page AS (
       SELECT b.id, ${key} AS sort_key, ${RANK} AS rank, ${TAB} AS tab FROM broadcasts b
        WHERE ${MAILINGS} AND ${TAB} = ${p(opts.tab)} AND ${where} AND ${after}
        ORDER BY 3, 2 ${dir}, 1 ${dir} LIMIT ${p(limit + 1)})
     SELECT ${SUMMARY_COLUMNS}, p.tab, p.rank, p.sort_key::text AS k,
            b.internal_name, b.folder_id, b.design IS NOT NULL AS designed, coalesce(jsonb_array_length(b.unfinished -> 'blocks'), 0) > 0 AS unfinished, left(b.body_text, 600) AS body_text, b.content_version,
            coalesce(b.edited_at, b.created_at) AS edited_at, b.cancelled_at, b.archived_at, b.send_locked_at, b.ready_at, b.returned_at,
            b.audience_kind::text AS audience_kind, b.audience_group_id, b.audience_group_gone,
            g.name::text AS group_name, coalesce(g.owner_saved_at IS NOT NULL AND g.archived_at IS NULL, false) AS group_usable,
            g.rule IS NOT NULL AS group_smart, (SELECT btrim(coalesce(t.settings ->> 'sender_identification', '')) <> '' FROM tenants t WHERE t.id = b.tenant_id) AS says_who, b.lint_findings, b.lint_warnings_acknowledged, b.next_window_at, b.estimated_completion_at, b.waiting_reason,
            btrim(b.body_text, E' \\t\\r\\n') = '' AS blank
       FROM page p
       JOIN broadcasts b ON b.tenant_id = $1 AND b.id = p.id
       ${STATS_OF_B}
       LEFT JOIN groups g ON g.tenant_id = b.tenant_id AND g.id = b.audience_group_id
      ORDER BY p.rank, p.sort_key ${dir}, p.id ${dir}`, params);
  const page = r.rows.slice(0, limit);
  const last = page[page.length - 1];

  // Facts shared by the drafts on this page, each asked once.
  const sendable = new Map<string | null, number>();
  if (opts.tab === 'drafts') {
    for (const g of new Set(page.filter((x) => !x.group_smart).map((x) => x.audience_group_id))) sendable.set(g, await countSendable(tx, tenantId, at, g));
  }
  const results = await resultsOf(tx, tenantId, page.filter((x) => x.started_at !== null).map((x) => x.broadcast_id));

  return {
    rows: page.map((x) => toRow(x, choosable, sendable, results)),
    nextCursor: r.rows.length > limit && last ? encode({ t: opts.tab, s: opts.sort, r: last.rank, k: last.k, i: last.broadcast_id }) : null,
    counts: tally('total'), matching: tally('matching'), paused: c.rows.reduce((n, x) => n + Number(x.paused), 0),
    folders: await listFolders(tx, tenantId),
  };
}

/** A file block's link token is ours, not words of the message. */
const readable = (text: string): string => text.replace(/\{\{\s*swenlly\s*:[^}\n]*(\}\})?/gi, '').replace(/[─═]{5,}/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 400);

/** The draft was checked before the sender details were filled in: nothing in the draft itself needs a hand. */
const isMissingSender = (f: LintFinding): boolean => f.rule === 'L-10' && !((f.detail?.['missing'] ?? []) as string[]).includes('optout_instructions');

function toRow(x: Row, choosable: boolean, sendable: Map<string | null, number>, results: Map<string, ResultNumbers>): CampaignRow {
  const s = toSummary(x);
  const sending = x.status === 'sending';
  return {
    ...s,
    paced: { ...s.paced, waitingOnLimit: sending && x.waiting_reason === 'refused', nextWindowAt: sending ? x.next_window_at?.toISOString() ?? null : null,
      estimatedCompletionAt: sending ? x.estimated_completion_at?.toISOString() ?? null : null },
    tab: x.tab, internalName: x.internal_name, folderId: x.folder_id, designed: x.designed,
    snippet: x.designed ? null : readable(x.body_text),
    contentVersion: x.content_version, editedAt: x.edited_at.toISOString(),
    cancelledAt: x.cancelled_at?.toISOString() ?? null, archivedAt: x.archived_at?.toISOString() ?? null, underReview: x.send_locked_at !== null,
    readyAt: x.ready_at?.toISOString() ?? null, returnedAt: x.returned_at?.toISOString() ?? null,
    audience: { kind: x.audience_kind, groupId: x.audience_group_id, groupName: x.group_name, groupGone: x.audience_group_gone },
    steps: x.status !== 'draft' ? null : draftSteps({
      subject: x.subject, bodyText: x.blank ? '' : '.', unfinished: x.unfinished, lintFindings: (x.lint_findings ?? []).filter((f) => !(x.says_who && isMissingSender(f))), acknowledged: x.lint_warnings_acknowledged,
      audienceKind: x.audience_kind, groupGone: x.audience_group_gone, groupUsable: x.group_usable, hasChoosableGroups: choosable,
      sendable: x.group_smart ? null : sendable.get(x.audience_group_id) ?? null,
    }),
    results: results.get(x.broadcast_id) ?? null,
  };
}
