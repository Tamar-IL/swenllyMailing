/**
 * apps/api/src/domain/reports/service.ts — the reports of a period: what went out, what came of it, and how the list moved.
 *
 * Facts only. There is no open or click number: we do not track readers. There is no reply number either, because a reply goes
 * straight to the owner's own mailbox and never passes through us; the screen says both.
 *
 * What keeps this fast on a big list: every number starts from an index that is already narrow. Outcomes are counted from
 * (tenant, mailing, status) alone, without opening the recipients' rows; who left and who asked for a file starts from the
 * few who did, not from everybody who was written to. And a period is read up to a fixed number of mailings and messages.
 */
import { STEP_ORDER_SQL, STEP_PARENTS_SQL } from '../automations/flow.ts';
import type { Tx } from '../../db/pool.ts';
import { HANDED_OVER_STATUSES } from '../broadcast/received.ts';
import { countReasons, type UnsubscribeReason } from '../subscribe/reason.ts';
import { parseTenantSettings } from '../tenant/settings.ts';
import { buckets, dayOf, type Days, type Period } from './period.ts';

/** The most one period reads. Past it the oldest are left out, the report says so, and there is no comparison. */
export const MAX_MAILINGS = 200;
export const MAX_MESSAGES = 2_000_000;
/** Below this many messages one person is several per cent, and "best" or "weakest" would be chance. */
export const MIN_TO_RANK = 50;
const GROUPS_SHOWN = 50;

export type Numbers = { sent: number; delivered: number; bounced: number; complained: number; unsubscribed: number; fileRequests: number };
export type MailingRow = Numbers & { id: string; subject: string; at: string; groupId: string | null };
export type StepRow = Numbers & { id: string; subject: string; automation: string; position: number };
export type Totals = Numbers & { mailings: number };
export type Moved = { joined: number; left: number; bounced: number };
export type GroupRow = Moved & { id: string; name: string; active: number; mailings: number; archived: boolean };
/** Named only when it is a fact: enough messages, and nobody else level with it. */
export type Highlights = { mostRequested: string | null; mostLeft: string | null; mostBounced: string | null; ranked: number; nobodyLeft: number };
export type Report = {
  period: Period; active: number;
  mailings: { rows: MailingRow[]; total: number; capped: boolean; totals: Totals; previous: Totals | null };
  highlights: Highlights;
  growth: { buckets: (Days & Moved)[]; totals: Moved; previous: Moved };
  groups: { rows: GroupRow[]; total: number };
  automations: StepRow[];
  /** Why people left: only those who chose to answer, never who. `asking` = the question is switched on now. */
  reasons: { asking: boolean; counts: { reason: UnsubscribeReason; count: number }[] };
};

/** Midnight in Israel at the start of `$n`, and at the start of the day after it. */
const start = (n: number): string => `(($${n}::date)::timestamp AT TIME ZONE 'Asia/Jerusalem')`;
const end = (n: number): string => `((($${n}::date) + 1)::timestamp AT TIME ZONE 'Asia/Jerusalem')`;
const ZERO: Numbers = { sent: 0, delivered: 0, bounced: 0, complained: 0, unsubscribed: 0, fileRequests: 0 };

const plain = ({ recipients: _r, ...n }: Numbers & { recipients: number }): Numbers => n;

/** People, each once, over all the mailings asked about: whoever left after three mailings left once. */
export type People = Pick<Numbers, 'complained' | 'unsubscribed' | 'fileRequests'>;
type Outcomes = { each: Map<string, Numbers & { recipients: number }>; people: People };

/** Left within a week of getting this mailing. `s` the person, `br` the message to them. The mailing's own page lists by it too. */
export const LEFT_AFTER = `NOT s.is_test AND s.status = 'UNSUBSCRIBED' AND s.unsubscribed_at >= br.sent_at AND s.unsubscribed_at < br.sent_at + interval '7 days'`;

/** The numbers of some mailings. One that reached nobody yet has zeros. */
export async function numbersOf(tx: Tx, tenantId: string, ids: readonly string[]): Promise<Outcomes['each']> { return (await outcomesOf(tx, tenantId, ids)).each; }

async function outcomesOf(tx: Tx, tenantId: string, ids: readonly string[]): Promise<Outcomes> {
  const out: Outcomes['each'] = new Map(ids.map((id) => [id, { ...ZERO, recipients: 0 }]));
  const people: People = { complained: 0, unsubscribed: 0, fileRequests: 0 };
  if (ids.length === 0) return { each: out, people };
  const s = await tx.query<{ id: string; status: string; n: string }>(
    `SELECT broadcast_id AS id, status::text AS status, count(*)::text AS n FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = ANY($2::uuid[]) GROUP BY 1, 2`, [tenantId, ids]);
  for (const r of s.rows) {
    const x = out.get(r.id)!, n = Number(r.n);
    x.recipients += n;
    if ((HANDED_OVER_STATUSES as readonly string[]).includes(r.status)) x.sent += n;
    // Whoever complained had it in front of them.
    if (r.status === 'delivered' || r.status === 'complained') x.delivered += n;
    if (r.status === 'bounced') x.bounced += n;
    if (r.status === 'complained') { x.complained += n; people.complained += n; }
  }
  const first = await tx.query<{ at: Date | null }>(`SELECT min(started_at) AS at FROM broadcasts WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, ids]);
  const since = first.rows[0]!.at;
  // Within a week of getting it, as everywhere else in the product.
  // The line with no mailing is the total: each person once, whichever mailings it was after.
  const u = await tx.query<{ id: string | null; n: string }>(
    `SELECT br.broadcast_id AS id, count(DISTINCT s.id)::text AS n
       FROM subscribers s JOIN broadcast_recipients br ON br.tenant_id = s.tenant_id AND br.subscriber_id = s.id
      WHERE s.tenant_id = $1 AND NOT s.is_test AND s.unsubscribed_at IS NOT NULL AND ($3::timestamptz IS NULL OR s.unsubscribed_at >= $3)
        AND br.broadcast_id = ANY($2::uuid[]) AND ${LEFT_AFTER} GROUP BY GROUPING SETS ((br.broadcast_id), ())`, [tenantId, ids, since]);
  for (const r of u.rows) (r.id === null ? people : out.get(r.id)!).unsubscribed = Number(r.n);
  const f = await tx.query<{ id: string | null; n: string }>(
    `SELECT br.broadcast_id AS id, count(DISTINCT fr.requester_email)::text AS n
       FROM file_requests fr JOIN broadcast_recipients br ON br.tenant_id = fr.tenant_id AND br.email = fr.requester_email
      WHERE fr.tenant_id = $1 AND fr.state = 'granted' AND ($3::timestamptz IS NULL OR fr.created_at >= $3)
        AND br.broadcast_id = ANY($2::uuid[]) AND fr.created_at >= br.sent_at AND fr.created_at < br.sent_at + interval '7 days' GROUP BY GROUPING SETS ((br.broadcast_id), ())`, [tenantId, ids, since]);
  for (const r of f.rows) (r.id === null ? people : out.get(r.id)!).fileRequests = Number(r.n);
  if (people.complained > 1) {
    const c = await tx.query<{ n: string }>(`SELECT count(DISTINCT subscriber_id)::text AS n FROM broadcast_recipients WHERE tenant_id = $1 AND broadcast_id = ANY($2::uuid[]) AND status = 'complained'`, [tenantId, ids]);
    people.complained = Number(c.rows[0]!.n);
  }
  return { each: out, people };
}

const STARTED = `tenant_id = $1 AND NOT is_self_test AND automation_id IS NULL AND started_at >= ${start(2)} AND started_at < ${end(3)}`;
/** How many mailings went out in these days: the reports' own count, for the tile on Home. */
export async function countMailings(tx: Tx, tenantId: string, d: Days): Promise<number> {
  return Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM broadcasts WHERE ${STARTED}`, [tenantId, d.from, d.to])).rows[0]!.n);
}

async function mailingsOf(tx: Tx, tenantId: string, d: Days): Promise<{ rows: MailingRow[]; people: People; total: number; capped: boolean }> {
  const r = await tx.query<{ id: string; subject: string; at: Date; group_id: string | null; before: string; total: string }>(
    `SELECT id, subject, started_at AS at, audience_group_id AS group_id, (sum(recipient_count) OVER (ORDER BY started_at DESC, id DESC) - recipient_count)::text AS before, count(*) OVER ()::text AS total
       FROM broadcasts WHERE ${STARTED}
      ORDER BY started_at DESC, id DESC LIMIT ${MAX_MAILINGS}`, [tenantId, d.from, d.to]);
  // The newest is always there, however big it is.
  const kept = r.rows.filter((x) => Number(x.before) < MAX_MESSAGES);
  const { each: n, people } = await outcomesOf(tx, tenantId, kept.map((x) => x.id));
  const total = Number(r.rows[0]?.total ?? 0);
  return { rows: kept.map((x) => ({ id: x.id, subject: x.subject, at: x.at.toISOString(), groupId: x.group_id, ...plain(n.get(x.id)!) })), people, total, capped: kept.length < total };
}

/** Messages add up; people do not, so those three come counted (`People`). */
const totalsOf = (rows: readonly Numbers[], people: People): Totals => {
  const add = (k: 'sent' | 'delivered' | 'bounced'): number => rows.reduce((n, r) => n + r[k], 0);
  return { mailings: rows.length, sent: add('sent'), delivered: add('delivered'), bounced: add('bounced'), ...people };
};

/** `unsubscribed` already holds whoever complained: a complaint takes them off the list. Adding the two counts them twice. */
export function highlightsOf(rows: readonly MailingRow[]): Highlights {
  const ranked = rows.filter((r) => r.sent >= MIN_TO_RANK);
  const top = (count: (r: MailingRow) => number): string | null => {
    if (ranked.length < 2) return null;
    // Cross-multiplied: two equal shares stay equal, whatever the division would round to.
    const [first, second] = [...ranked].sort((a, b) => count(b) * a.sent - count(a) * b.sent) as [MailingRow, MailingRow];
    return count(first) > 0 && count(first) * second.sent !== count(second) * first.sent ? first.id : null;
  };
  return {
    mostRequested: top((r) => r.fileRequests), mostLeft: top((r) => r.unsubscribed), mostBounced: top((r) => r.bounced),
    ranked: ranked.length, nobodyLeft: ranked.filter((r) => r.unsubscribed === 0).length,
  };
}

/**
 * Who came and went, from `subscriber_moves` (0408): a line for each time somebody became active and each time they stopped. So
 * joined - left - bounced is exactly the change in the number of active people. Somebody who never answered the invitation is
 * not "left", and somebody whose complaint also bounced stopped once.
 */
async function movesByDay(tx: Tx, tenantId: string, d: Days): Promise<Map<string, Moved>> {
  const r = await tx.query<{ kind: keyof Moved; day: string; n: string }>(
    `SELECT kind, to_char(at AT TIME ZONE 'Asia/Jerusalem', 'YYYY-MM-DD') AS day, count(*)::text AS n FROM subscriber_moves
      WHERE tenant_id = $1 AND at >= ${start(2)} AND at < ${end(3)} GROUP BY 1, 2`, [tenantId, d.from, d.to]);
  const out = new Map<string, Moved>();
  for (const x of r.rows) { const m = out.get(x.day) ?? { joined: 0, left: 0, bounced: 0 }; m[x.kind] = Number(x.n); out.set(x.day, m); }
  return out;
}
/** The same moves between two moments, for the daily summary. */
export async function movesBetween(tx: Tx, since: Date, until: Date): Promise<Moved> {
  const r = await tx.query<{ kind: keyof Moved; n: string }>(`SELECT kind, count(*)::text AS n FROM subscriber_moves WHERE tenant_id = app_current_tenant() AND at >= $1 AND at < $2 GROUP BY 1`, [since, until]);
  return { joined: 0, left: 0, bounced: 0, ...Object.fromEntries(r.rows.map((x) => [x.kind, Number(x.n)])) };
}
const total = (days: Map<string, Moved>, within: (day: string) => boolean): Moved => {
  const m: Moved = { joined: 0, left: 0, bounced: 0 };
  for (const [day, x] of days) if (within(day)) { m.joined += x.joined; m.left += x.left; m.bounced += x.bounced; }
  return m;
};

export async function groupsOf(tx: Tx, tenantId: string, d: Days, mailings: readonly { groupId: string | null }[], limit: number | null): Promise<{ rows: GroupRow[]; total: number }> {
  const moved = (kind: keyof Moved): string => `count(*) FILTER (WHERE v.kind = '${kind}')::text`;
  const r = await tx.query<{ id: string; name: string; active: string; joined: string; left: string; bounced: string; total: string; archived: boolean }>(
    `SELECT g.id, g.name::text AS name, g.archived_at IS NOT NULL AS archived, coalesce(m.active, '0') AS active, coalesce(w.joined, '0') AS joined, coalesce(w."left", '0') AS "left", coalesce(w.bounced, '0') AS bounced, count(*) OVER ()::text AS total
       FROM groups g LEFT JOIN (
         SELECT gm.group_id, count(*) FILTER (WHERE s.status = 'ACTIVE')::text AS active
           FROM group_members gm JOIN subscribers s ON s.tenant_id = gm.tenant_id AND s.id = gm.subscriber_id
          WHERE gm.tenant_id = $1 AND NOT s.is_test GROUP BY gm.group_id) m ON m.group_id = g.id
       LEFT JOIN (
         SELECT gm.group_id, ${moved('joined')} AS joined, ${moved('left')} AS "left", ${moved('bounced')} AS bounced
           FROM subscriber_moves v JOIN group_members gm ON gm.tenant_id = v.tenant_id AND gm.subscriber_id = v.subscriber_id
          WHERE v.tenant_id = $1 AND v.at >= ${start(2)} AND v.at < ${end(3)} GROUP BY gm.group_id) w ON w.group_id = g.id
      WHERE g.tenant_id = $1 ORDER BY coalesce(m.active, '0')::bigint DESC, g.name LIMIT $4`, [tenantId, d.from, d.to, limit]);
  return {
    total: Number(r.rows[0]?.total ?? 0),
    rows: r.rows.map((x) => ({ id: x.id, name: x.name, active: Number(x.active), joined: Number(x.joined), left: Number(x.left), bounced: Number(x.bounced), mailings: mailings.filter((m) => m.groupId === x.id).length, archived: x.archived })),
  };
}

/** Messages that go out by themselves have no single date, so their numbers are since they were first switched on. */
async function stepsOf(tx: Tx, tenantId: string, words: boolean): Promise<StepRow[]> {
  const r = await tx.query<{ id: string; subject: string; automation: string; position: number }>(
    // Switched off it is a draft again, and its subject may be one nobody approved: for whoever writes it.
    `SELECT b.id, CASE WHEN $2 OR b.status <> 'draft' THEN b.subject ELSE '' END AS subject, a.name::text AS automation, st.position FROM broadcasts b JOIN automations a ON a.tenant_id = b.tenant_id AND a.id = b.automation_id
       -- The number the automation's own screen shows: its messages, in the order they are sent.
       JOIN (SELECT x.id, row_number() OVER (PARTITION BY x.automation_id ORDER BY ${STEP_ORDER_SQL})::int AS position
               FROM automation_steps x ${STEP_PARENTS_SQL}
              WHERE x.tenant_id = $1 AND x.kind = 'message') st ON st.id = b.id
      WHERE b.tenant_id = $1 AND b.recipient_count > 0 ORDER BY a.name, a.id, st.position LIMIT ${MAX_MAILINGS}`, [tenantId, words]);
  const n = await numbersOf(tx, tenantId, r.rows.map((x) => x.id));
  return r.rows.map((x) => ({ ...x, ...plain(n.get(x.id)!) })).filter((x) => x.sent > 0);
}

/** `stepWords`: may this person read the words of an automation that is switched off? */
export async function readReport(tx: Tx, tenantId: string, period: Period, stepWords: boolean): Promise<Report> {
  const { people, ...now } = await mailingsOf(tx, tenantId, period), before = await mailingsOf(tx, tenantId, period.previous);
  const days = await movesByDay(tx, tenantId, period), daysBefore = await movesByDay(tx, tenantId, period.previous);
  const active = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND status = 'ACTIVE' AND NOT is_test`, [tenantId]);
  const tenant = await tx.query<{ settings: Record<string, unknown> }>(`SELECT settings FROM tenants WHERE id = $1`, [tenantId]);
  return {
    period, active: Number(active.rows[0]!.n),
    mailings: { ...now, totals: totalsOf(now.rows, people), previous: now.capped || before.capped ? null : totalsOf(before.rows, before.people) },
    highlights: highlightsOf(now.rows),
    growth: { buckets: buckets(period).map((b) => ({ ...b, ...total(days, (d) => d >= b.from && d <= b.to) })), totals: total(days, () => true), previous: total(daysBefore, () => true) },
    groups: await groupsOf(tx, tenantId, period, now.rows, GROUPS_SHOWN),
    automations: await stepsOf(tx, tenantId, stepWords),
    reasons: { asking: parseTenantSettings(tenant.rows[0]?.settings).askReason, counts: await countReasons(tx, tenantId, period) },
  };
}

export const REPORT_PARTS = ['mailings', 'growth', 'groups'] as const;
export type ReportPart = (typeof REPORT_PARTS)[number];
/** The same numbers as the screen, as rows for a spreadsheet; every group, not only the ones shown. Each mailing's own, so a person who left after two is in both lines. */
export async function reportRows(tx: Tx, tenantId: string, period: Period, part: ReportPart): Promise<unknown[][]> {
  if (part === 'growth') {
    const days = await movesByDay(tx, tenantId, period);
    return buckets({ ...period, grain: 'day' }).map((b) => { const m = days.get(b.from) ?? { joined: 0, left: 0, bounced: 0 }; return [b.from, m.joined, m.left, m.bounced]; });
  }
  const { rows } = await mailingsOf(tx, tenantId, period);
  if (part === 'mailings') return rows.map((r) => [r.subject, dayOf(new Date(r.at)), r.sent, r.delivered, r.bounced, r.complained, r.unsubscribed, r.fileRequests]);
  return (await groupsOf(tx, tenantId, period, rows, null)).rows.map((g) => [g.name, g.active, g.joined, g.left, g.bounced, g.mailings]);
}
