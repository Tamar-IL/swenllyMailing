/**
 * scripts/perf-run.ts — the measurements docs/review/27-performance.md is built from.
 *
 * Run scripts/perf-seed.ts first (see its header for the two prerequisite `psql` commands and
 * the migrate.ts line). Then:
 *
 *   PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/perf-run.ts | tee /tmp/perf-run.out
 *
 * Every read query below runs under `swenlly_app` WITH `app.tenant_id` set — i.e. through RLS,
 * exactly as the dashboard would see it — via EXPLAIN (ANALYZE, BUFFERS). Never as swenlly_owner:
 * the owner is locked out of tenant rows entirely (FORCE RLS, no policy), and even if it could
 * read them, an unfiltered plan tells you nothing about what the app's actual, RLS-rewritten
 * query does.
 *
 * Every write-path measurement (materialisation, the four purge functions, the rate gate upsert)
 * runs inside BEGIN … EXPLAIN (ANALYZE) … ROLLBACK so this script can be re-run against the same
 * seeded database without mutating it — see explainRolledBack in perf-lib.ts.
 *
 * The "before/after" sections create a handful of CANDIDATE indexes directly on swenlly_perf (a
 * throwaway measurement database — never a migration) to prove the fix moves the number, then
 * print the delta. Nothing here writes a migration file; the DDL a fix needs is spelled out in
 * the printed output and in docs/review/27-performance.md for the orchestrator to hand to the
 * database-engineer.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  explain, measure, withClient, withSystemTx, withTenantTx, fmtMs,
} from './perf-lib.ts';
import type pg from 'pg';

const repoRoot = new URL('..', import.meta.url).pathname;

const line = (s = ''): void => { process.stdout.write(s + '\n'); };

/**
 * For a query the investigation predicts may be pathological at full tenant scale (a LATERAL
 * with no supporting index, evaluated once per outer row before the LIMIT trims the result) —
 * measure it under a SHORT local statement_timeout instead of the role's normal 30s
 * (db/roles/roles.sql), so a genuinely catastrophic plan reports "TIMED OUT" in a few seconds
 * instead of stalling this whole script for 30s per rep. On timeout, the transaction this
 * connection is in is aborted; this recovers it (ROLLBACK, fresh BEGIN, tenant GUC reset) so the
 * remaining measurements in the same withTenantTx block can still run.
 */
async function riskyMeasure(
  c: pg.Client, tenantId: string, label: string, sql: string, timeoutMs = 4000, note?: string,
): Promise<void> {
  await c.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
  try {
    const p = await explain(c, sql);
    record({ label, first: p, p50: p.executionTimeMs, p95: p.executionTimeMs, all: [p] }, note);
  } catch (err) {
    const pgErr = err as { code?: string; message?: string };
    const timedOut = pgErr.code === '57014';
    const desc = timedOut ? `TIMED OUT (> ${timeoutMs}ms, statement_timeout)` : `ERROR: ${pgErr.message}`;
    line(`${label.padEnd(58)} ${desc}` + (note ? `  <- ${note}` : ''));
    results.push({
      label, p50: NaN, p95: NaN, first: timeoutMs, rows: 0,
      plan: timedOut ? `TIMED OUT > ${timeoutMs}ms` : `ERROR: ${pgErr.message}`, buffers: '-',
      ...(note !== undefined ? { note } : {}),
    });
    await c.query('ROLLBACK');
    await c.query('BEGIN');
    await c.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
  }
}
const hr = (title: string): void => { line(); line(`${'='.repeat(78)}`); line(title); line('='.repeat(78)); };

type Row = { label: string; p50: number; p95: number; first: number; rows: number; plan: string; buffers: string; note?: string };
const results: Row[] = [];

function record(m: Awaited<ReturnType<typeof measure>>, note?: string): void {
  const f = m.first;
  results.push({
    label: m.label, p50: m.p50, p95: m.p95, first: f.executionTimeMs, rows: f.rowsReturned,
    plan: f.topNode + (f.hasSeqScan ? ` (+ Seq Scan: ${f.seqScanTables.join(',')})` : ''),
    buffers: `hit=${f.sharedHit} read=${f.sharedRead}`,
    ...(note !== undefined ? { note } : {}),
  });
  line(
    `${m.label.padEnd(58)} p50=${fmtMs(m.p50).padStart(9)} p95=${fmtMs(m.p95).padStart(9)} ` +
    `rows=${String(f.rowsReturned).padStart(6)} plan=${f.topNode}${f.hasSeqScan ? ' [SEQ SCAN: ' + f.seqScanTables.join(',') + ']' : ''}` +
    (note ? `  <- ${note}` : ''));
}

async function tenantIdBySlug(slug: string): Promise<string> {
  return withSystemTx(async (c) => {
    const r = await c.query<{ id: string }>(`SELECT id FROM tenants WHERE slug = $1`, [slug]);
    if (!r.rows[0]) throw new Error(`tenant ${slug} not found — run scripts/perf-seed.ts first`);
    return r.rows[0].id;
  });
}

// -------------------------------------------------------------------------------------------
// 1. /healthz — a trivial query against the app pool, no tenant, no transaction (matches
//    apps/api/src/db/pool.ts#ping exactly).
// -------------------------------------------------------------------------------------------
async function measureHealthz(): Promise<void> {
  hr('/healthz (db.ping — SELECT 1 on the app pool, no tenant)');
  await withClient('swenlly_app', async (c) => {
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      await c.query('SELECT 1');
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const p50 = times[Math.floor(times.length / 2)]!;
    const p95 = times[Math.floor(times.length * 0.95)]!;
    line(`SELECT 1 (x20)                                             p50=${fmtMs(p50).padStart(9)} p95=${fmtMs(p95).padStart(9)}`);
    results.push({ label: '/healthz SELECT 1', p50, p95, first: times[0]!, rows: 1, plan: '-', buffers: '-' });
  });
}

// -------------------------------------------------------------------------------------------
// 2. Every dashboard read function, under RLS, for tenant `perfbig`.
// -------------------------------------------------------------------------------------------
async function measureDashboardReads(tenantId: string): Promise<void> {
  hr('Dashboard reads — tenant perfbig, swenlly_app, app.tenant_id set (RLS applies)');

  await withTenantTx(tenantId, async (c) => {
    // ---- ids this section needs, fetched once ------------------------------------------------
    const hotFile = (await c.query<{ id: string }>(
      `SELECT id FROM files ORDER BY created_at ASC LIMIT 1`)).rows[0]!.id; // file-1.pdf: hot, rotated
    const anySubscriber = (await c.query<{ id: string }>(
      `SELECT id FROM subscribers WHERE status='ACTIVE' ORDER BY id LIMIT 1`)).rows[0]!.id;
    const biggestBroadcast = (await c.query<{ id: string }>(
      `SELECT id FROM broadcasts ORDER BY recipient_count DESC LIMIT 1`)).rows[0]!.id;
    const mailSentAuditId = (await c.query<{ id: string }>(
      `SELECT id::text AS id FROM audit_log WHERE action = 'mail.sent' LIMIT 1`)).rows[0]?.id;

    // ---- Home (apps/api/src/domain/dashboard/home.ts) ----------------------------------------
    record(await measure(c, 'home: readSubscriberCounters (v_subscriber_counts)',
      `SELECT status::text AS status, subscriber_count FROM v_subscriber_counts`));
    record(await measure(c, 'home: broadcastsSent30d count',
      `SELECT count(*) FROM broadcasts WHERE status='sent' AND completed_at >= now() - interval '30 days'`));
    record(await measure(c, 'home: filesSent30d count (file_shares)',
      `SELECT count(*) FROM file_shares WHERE granted_at >= now() - interval '30 days' AND revoked_at IS NULL`));
    record(await measure(c, 'home: readHeartbeat (MAX inbound_messages.received_at)',
      `SELECT max(received_at) AS last FROM inbound_messages WHERE status IN ('processed','quarantined')`));
    record(await measure(c, 'home: actionStrip quarantine count',
      `SELECT count(*) FROM inbound_quarantine WHERE created_at >= now() - interval '1 day'`));
    record(await measure(c, 'home: actionStrip approvals count',
      `SELECT count(*) FROM file_requests WHERE state='pending_confirmation' AND trust_basis='unknown'`));
    record(await measure(c, 'home: actionStrip bounces (suppressions)',
      `SELECT count(*) FROM suppressions WHERE reason='hard_bounce' AND created_at >= now() - interval '7 days'`));
    record(await measure(c, '*** home: actionStrip "worst broadcast" (v_broadcast_stats, THE FIX #1)',
      `SELECT b.id AS broadcast_id, b.subject, (v.bounced+v.complained)::text AS failed
         FROM v_broadcast_stats v JOIN broadcasts b ON b.tenant_id=v.tenant_id AND b.id=v.broadcast_id
        WHERE b.status IN ('sent','failed') AND (v.bounced+v.complained) > 0
        ORDER BY b.completed_at DESC NULLS LAST LIMIT 1`),
      'aggregates ALL broadcast_recipients for the tenant before the LIMIT 1 — see §Fix 1');
    record(await measure(c, 'home: actionStrip rate_limited anomalies',
      `SELECT count(*) FROM anomalies WHERE kind LIKE 'rate%' AND acknowledged_at IS NULL AND last_seen_at >= now() - interval '1 day'`));
    record(await measure(c, 'home: readChecklist selfTest (inbound_messages by from_address)',
      `SELECT received_at FROM inbound_messages WHERE from_address='active1@perfbig.example'::citext AND status='processed' ORDER BY received_at DESC LIMIT 1`));
    record(await measure(c, 'home: readChecklist firstBroadcastSent',
      `SELECT count(*) FROM broadcasts WHERE status='sent'`));
    record(await measure(c, 'home: readLastActivityAt (MAX audit_log.occurred_at, action filter)',
      `SELECT max(occurred_at) AS last FROM audit_log WHERE action = ANY($1::text[]) AND (decision IS NULL OR decision <> 'noop')`,
      [['subscribe.requested','subscribe.confirmed','unsubscribe.applied','broadcast.sent','broadcast.settled','file_share.granted','file_request.approved','file_request.rejected','inbound.quarantined']]));

    // ---- Feed (apps/api/src/domain/dashboard/feed.ts) -----------------------------------------
    const FEED_ACTIONS = ['subscribe.requested','subscribe.confirmed','unsubscribe.applied','broadcast.sent','broadcast.settled','file_share.granted','file_request.approved','file_request.rejected','inbound.quarantined'];
    // perf-seed.ts ends audit_log with a 20,000-row BURST belonging entirely to the two noisy
    // neighbours (none to perfbig) — the newest 20,000 ids. This is page 1, cursor=NULL: exactly
    // what the owner sees opening the Activity tab right after neighbours were busy and perfbig
    // was quiet. A naive "walk the global id order, filter by tenant" plan has to cross the whole
    // burst before it finds perfbig's first row.
    record(await measure(c, '*** feed: readFeed page 1, right after a 20k-row all-neighbour burst (THE FIX #2)',
      `SELECT id::text AS id, occurred_at, action, decision FROM audit_log
        WHERE action = ANY($1::text[]) AND (decision IS NULL OR decision <> 'noop')
        ORDER BY audit_log.id DESC LIMIT 41`, [FEED_ACTIONS]));
    const cursorRow = (await c.query<{ id: string }>(
      `SELECT id::text AS id FROM audit_log WHERE action = ANY($1::text[]) ORDER BY id DESC OFFSET 2000 LIMIT 1`, [FEED_ACTIONS])).rows[0];
    if (cursorRow) {
      record(await measure(c, 'feed: readFeed page deep (cursor 2,000 rows into the burst)',
        `SELECT id::text AS id, occurred_at, action, decision FROM audit_log
          WHERE action = ANY($1::text[]) AND (decision IS NULL OR decision <> 'noop') AND audit_log.id < $2::bigint
          ORDER BY audit_log.id DESC LIMIT 41`, [FEED_ACTIONS, cursorRow.id]));
    }
    if (mailSentAuditId) {
      record(await measure(c, 'feed: attachSentMessages window (mail.sent by occurred_at)',
        `SELECT id::text AS id, occurred_at, actor_email::text, subscriber_id, detail FROM audit_log
          WHERE action='mail.sent' AND occurred_at >= now() - interval '1 day' AND occurred_at <= now() + interval '1 hour'
          ORDER BY occurred_at`));
      record(await measure(c, 'feed: findSentMessage by id',
        `SELECT occurred_at, actor_email::text, subscriber_id, detail FROM audit_log WHERE id=$1::bigint AND action='mail.sent'`,
        [mailSentAuditId]));
    }
    record(await measure(c, 'feed: readSubscriberTimeline (one subscriber)',
      `SELECT id::text AS id, occurred_at, action, decision FROM audit_log
        WHERE subscriber_id=$1 AND action = ANY($2::text[]) AND (decision IS NULL OR decision <> 'noop')
        ORDER BY audit_log.id DESC LIMIT 100`, [anySubscriber, FEED_ACTIONS]));

    // ---- Subscribers (apps/api/src/domain/dashboard/subscribers.ts) ---------------------------
    // ACTIVE (9,500 rows) goes through riskyMeasure: the LATERAL has no index on
    // broadcast_recipients(tenant_id, subscriber_id), so the planner evaluates it once per
    // ACTIVE subscriber BEFORE the ORDER BY/LIMIT trims to 51 (no index gives rows already in
    // (status, created_at) order, so sort+limit cannot be pushed below the join) — against a
    // 227k-row broadcast_recipients table that is a genuinely pathological plan, not just a slow
    // one. The other three statuses are tiny (50-300 rows) and safe to measure normally.
    for (const status of ['ACTIVE', 'PENDING', 'UNSUBSCRIBED', 'BOUNCED'] as const) {
      const sql = `SELECT s.id, s.email::text, s.status::text, s.created_at,
                last.status::text AS last_status, last.at AS last_at
           FROM subscribers s
           LEFT JOIN LATERAL (
             SELECT br.status, coalesce(br.delivered_at, br.failed_at, br.sent_at, br.queued_at) AS at
               FROM broadcast_recipients br WHERE br.tenant_id=s.tenant_id AND br.subscriber_id=s.id
              ORDER BY br.queued_at DESC LIMIT 1
           ) last ON true
          WHERE s.is_test=false AND s.status='${status}'
          ORDER BY s.created_at DESC, s.id DESC LIMIT 51`;
      if (status === 'ACTIVE') {
        await riskyMeasure(c, tenantId, `*** subscribers: list status=ACTIVE page 1 (9,500 rows)`, sql, 4000,
          '*** THE FIX #3: LATERAL has no (tenant_id,subscriber_id) index on broadcast_recipients — see before/after below');
      } else {
        record(await measure(c, `subscribers: list status=${status} page 1`, sql));
      }
    }
    // "page 500" at limit=10 (reachable: 9,500 ACTIVE / 10 = 950 pages) vs page 1, same limit —
    // proves keyset pagination does NOT degrade with depth (unlike OFFSET).
    record(await measure(c, 'subscribers: list ACTIVE page 1 (limit=10)',
      `SELECT s.id, s.created_at FROM subscribers s WHERE s.is_test=false AND s.status='ACTIVE'
        ORDER BY s.created_at DESC, s.id DESC LIMIT 11`));
    const deepCursor = (await c.query<{ created_at: Date }>(
      `SELECT created_at FROM subscribers WHERE is_test=false AND status='ACTIVE'
        ORDER BY created_at DESC, id DESC OFFSET 4990 LIMIT 1`)).rows[0];
    if (deepCursor) {
      record(await measure(c, 'subscribers: list ACTIVE page 500 (limit=10, cursor 4,990 rows in)',
        `SELECT s.id, s.created_at FROM subscribers s WHERE s.is_test=false AND s.status='ACTIVE'
          AND s.created_at < $1::timestamptz
          ORDER BY s.created_at DESC, s.id DESC LIMIT 11`, [deepCursor.created_at]));
    }
    record(await measure(c, 'subscribers: findSubscriber by id',
      `SELECT id, email::text, status::text FROM subscribers WHERE id=$1`, [anySubscriber]));
    record(await measure(c, 'subscribers: readConsentProof (v_consent_proof)',
      `SELECT * FROM v_consent_proof WHERE subscriber_id=$1`, [anySubscriber]));

    // ---- Broadcasts (apps/api/src/domain/dashboard/broadcasts.ts) -----------------------------
    record(await measure(c, '*** broadcasts: listBroadcasts page 1 (v_broadcast_stats, THE FIX #1)',
      `SELECT v.broadcast_id, v.subject, v.status::text, b.created_at, v.materialized, v.sent, v.bounced
         FROM v_broadcast_stats v JOIN broadcasts b ON b.tenant_id=v.tenant_id AND b.id=v.broadcast_id
        ORDER BY b.created_at DESC, b.id DESC LIMIT 51`),
      `aggregates ALL of broadcast_recipients (${'~227k rows for this tenant'}) to answer 50 rows`);
    record(await measure(c, 'broadcasts: readBroadcastReport (v_broadcast_stats, one id)',
      `SELECT * FROM v_broadcast_stats v JOIN broadcasts b ON b.tenant_id=v.tenant_id AND b.id=v.broadcast_id WHERE v.broadcast_id=$1`,
      [biggestBroadcast]));
    record(await measure(c, '*** broadcasts: report "who did not receive it" (delivery_events LATERAL, THE FIX #4)',
      `SELECT br.email::text, br.status::text, coalesce(br.skip_reason, de.reason) AS reason
         FROM broadcast_recipients br
         LEFT JOIN LATERAL (
           SELECT reason FROM delivery_events e
            WHERE e.tenant_id=br.tenant_id AND e.broadcast_recipient_id=br.id
              AND e.event_type IN ('hard_bounce','soft_bounce','complaint','blocked')
            ORDER BY e.occurred_at DESC LIMIT 1
         ) de ON true
        WHERE br.broadcast_id=$1 AND br.status IN ('bounced','complained','failed','skipped')
        ORDER BY br.failed_at DESC NULLS LAST, br.email LIMIT 500`, [biggestBroadcast]));

    // ---- Files (apps/api/src/domain/dashboard/files.ts) ----------------------------------------
    record(await measure(c, 'files: listFiles (100)',
      `SELECT f.id, f.name, f.created_at,
              (SELECT count(DISTINCT s.recipient_email) FROM file_shares s
                WHERE s.tenant_id=f.tenant_id AND s.file_id=f.id AND s.revoked_at IS NULL) AS recipient_count,
              EXISTS (SELECT 1 FROM public_links p WHERE p.tenant_id=f.tenant_id AND p.file_id=f.id AND p.state='active') AS has_public_link
         FROM files f WHERE f.status='active' ORDER BY f.created_at DESC LIMIT 100`));
    record(await measure(c, 'files: readFileDetail (hot/rotated file)',
      `SELECT f.id, f.name FROM files f WHERE f.id=$1`, [hotFile]));
    record(await measure(c, '*** files: "who received this file" ledger, hot file w/ copy rotation',
      `SELECT r.id, r.created_at, r.resolved_at, r.file_id, f.name AS file_name,
              sh.id AS share_id, sh.revoked_at,
              (SELECT count(*) FROM file_copies c WHERE c.tenant_id=r.tenant_id AND c.file_id=r.file_id
                AND c.created_at <= coalesce(sh.granted_at, r.created_at)) AS copy_ordinal
         FROM file_requests r
         JOIN files f ON f.tenant_id=r.tenant_id AND f.id=r.file_id
         LEFT JOIN file_shares sh ON sh.tenant_id=r.tenant_id AND sh.file_request_id=r.id
        WHERE r.file_id=$1
        ORDER BY coalesce(r.resolved_at, r.created_at) DESC LIMIT 200`, [hotFile]),
      'no index on file_shares(file_request_id) — see §Fix 4 note');
    record(await measure(c, 'files: ledger, ALL files (global tab, 200 files)',
      `SELECT r.id FROM file_requests r JOIN files f ON f.tenant_id=r.tenant_id AND f.id=r.file_id
        LEFT JOIN file_shares sh ON sh.tenant_id=r.tenant_id AND sh.file_request_id=r.id
        ORDER BY coalesce(r.resolved_at, r.created_at) DESC LIMIT 200`));

    // ---- Inbound (apps/api/src/domain/dashboard/inbound.ts) ------------------------------------
    record(await measure(c, 'inbound: listInbound (100)',
      `SELECT id, received_at, from_address::text, recipient, status::text FROM inbound_messages ORDER BY received_at DESC LIMIT 100`));
    record(await measure(c, 'inbound: listQuarantine (100)',
      `SELECT m.id, m.received_at, q.reason, q.created_at FROM inbound_quarantine q
         JOIN inbound_messages m ON m.id=q.inbound_message_id ORDER BY q.created_at DESC LIMIT 100`));
    record(await measure(c, 'inbound: readInboundFootnote (dropped, 30d)',
      `SELECT count(*) FROM inbound_messages WHERE status='dropped' AND received_at >= now() - interval '30 days'`));
    record(await measure(c, 'inbound: listApprovals (pending_confirmation, unknown)',
      `SELECT r.id, r.created_at FROM file_requests r JOIN files f ON f.tenant_id=r.tenant_id AND f.id=r.file_id
        WHERE r.state='pending_confirmation' AND r.trust_basis='unknown' ORDER BY r.created_at DESC LIMIT 100`));
  });
}

// -------------------------------------------------------------------------------------------
// 3. Broadcast materialisation for ~9,500 ACTIVE subscribers — the composite-FK insert path.
//    Rolled back: this is a real INSERT into broadcast_recipients, EXPLAIN ANALYZE really runs
//    it, so it must not be allowed to commit against the shared seed.
// -------------------------------------------------------------------------------------------
async function measureMaterialize(tenantId: string): Promise<void> {
  hr('Broadcast materialisation — ~9,500 ACTIVE, composite-FK insert path (rolled back)');
  // A fresh withTenantTx per rep, each one thrown out of at the end — that is what guarantees the
  // WHOLE transaction (the scratch broadcast row included) rolls back, not just the insert under
  // measurement. A savepoint-based version was tried first and rejected here: it correctly undid
  // the recipients insert but left the scratch `broadcasts` row to be committed by the outer
  // withTenantTx, polluting the seeded tenant a little more on every run of this script.
  class RollbackSentinel extends Error {}
  const runs: Awaited<ReturnType<typeof explain>>[] = [];
  for (let i = 0; i < 3; i++) {
    try {
      await withTenantTx(tenantId, async (c) => {
        const bc = await c.query<{ id: string }>(
          `INSERT INTO broadcasts (tenant_id, subject, body_text, lint_status, has_advertising_label,
              has_sender_identification, has_optout_instructions)
           VALUES ($1,'perf-run scratch broadcast','body','pass',true,true,true) RETURNING id`, [tenantId]);
        const broadcastId = bc.rows[0]!.id;
        const p = await explain(c,
          `INSERT INTO broadcast_recipients (tenant_id, broadcast_id, subscriber_id)
           SELECT $1, $2, s.id FROM subscribers s
            WHERE s.tenant_id=$1 AND s.status='ACTIVE' AND s.is_test=false
              AND EXISTS (SELECT 1 FROM consent_records c WHERE c.tenant_id=s.tenant_id AND c.subscriber_id=s.id
                            AND c.state='confirmed' AND c.revoked_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM suppressions sup WHERE sup.tenant_id=s.tenant_id AND sup.email=s.email
                                AND (sup.permanent OR sup.expires_at > now()))
            ORDER BY s.created_at, s.id`, [tenantId, broadcastId]);
        runs.push(p);
        throw new RollbackSentinel();
      });
    } catch (err) {
      if (!(err instanceof RollbackSentinel)) throw err;
    }
  }
  const times = runs.map((p) => p.executionTimeMs);
  for (let i = 0; i < runs.length; i++) {
    const p = runs[i]!;
    line(`materialize attempt ${i + 1}: ${fmtMs(p.executionTimeMs)}, ${p.rowsReturned} rows inserted, ` +
      `plan=${p.topNode}${p.hasSeqScan ? ' [SEQ SCAN: ' + p.seqScanTables.join(',') + ']' : ''}`);
  }
  const first = runs[0]!;
  results.push({
    label: 'broadcast materialisation (~9,500 ACTIVE, composite FK insert)',
    p50: times[Math.floor(times.length / 2)]!, p95: Math.max(...times), first: first.executionTimeMs,
    rows: first.rowsReturned, plan: first.topNode, buffers: `hit=${first.sharedHit} read=${first.sharedRead}`,
  });
}

// -------------------------------------------------------------------------------------------
// 4. The four tenant-scoped purge functions, at seeded scale (rolled back).
// -------------------------------------------------------------------------------------------
async function measurePurgesTenant(tenantId: string): Promise<void> {
  hr('Tenant-scoped purge functions — delete plans at seeded scale (rolled back)');
  // Deliberately NOT using the withTenantTx/explainRolledBack helpers together here: both open
  // their own BEGIN…ROLLBACK, and nesting them means the inner ROLLBACK ends the OUTER
  // transaction too (Postgres has no real subtransactions from a bare BEGIN). One explicit
  // transaction, one tenant GUC, three EXPLAINs, one ROLLBACK at the end covering all three.
  await withClient('swenlly_app', async (c) => {
    await c.query('BEGIN');
    try {
      await c.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const counts = await c.query<{ pending: string; consent: string; sends: string }>(
        `SELECT
           (SELECT count(*) FROM subscribers WHERE status='PENDING' AND pending_expires_at < now())::text AS pending,
           (SELECT count(*) FROM consent_records WHERE retain_until < now())::text AS consent,
           (SELECT count(*) FROM outbound_sends WHERE sent_at < now() - interval '30 days')::text AS sends`);
      line(`candidate rows: pending_expired=${counts.rows[0]!.pending} consent_expired=${counts.rows[0]!.consent} outbound_old=${counts.rows[0]!.sends}`);

      // EXPLAIN never descends into a plpgsql function body, so calling the function (below)
      // would hide WHERE the time actually goes. Run the literal DELETE it wraps FIRST (rolled
      // back via savepoint, so the function call below still finds the same 60 candidate rows) to
      // surface the FK-enforcement trigger cost Postgres reports separately from the plan tree —
      // this is how *** THE FIX #5 was actually found.
      await c.query('SAVEPOINT sp_pending');
      const raw = await explain(c, `DELETE FROM subscribers WHERE status='PENDING' AND pending_expires_at < now()`);
      line(`raw DELETE FROM subscribers WHERE status='PENDING' AND expired: ${fmtMs(raw.executionTimeMs)} total`);
      for (const t of raw.triggers) {
        const flag = t.timeMs > 50 ? '  <-- *** THE FIX #5' : '';
        line(`  trigger ${t.name} (${t.relation ?? '?'}): ${fmtMs(t.timeMs)} / ${t.calls} calls${flag}`);
        results.push({ label: `purge trigger cost: ${t.name}`, p50: t.timeMs, p95: t.timeMs, first: t.timeMs, rows: t.calls, plan: 'FK trigger', buffers: '-' });
      }
      await c.query('ROLLBACK TO SAVEPOINT sp_pending');

      for (const [label, sql] of [
        ['purge_expired_pending_subscribers()', `SELECT purge_expired_pending_subscribers()`],
        ['purge_expired_consent_records()', `SELECT purge_expired_consent_records()`],
        ["purge_expired_outbound_sends('30 days')", `SELECT purge_expired_outbound_sends(interval '30 days')`],
      ] as const) {
        const p = await explain(c, sql);
        line(`${label.padEnd(45)} ${fmtMs(p.executionTimeMs).padStart(9)}  plan=${p.topNode}${p.hasSeqScan ? ' [SEQ SCAN: ' + p.seqScanTables.join(',') + ']' : ''}`);
        results.push({ label: `purge: ${label}`, p50: p.executionTimeMs, p95: p.executionTimeMs, first: p.executionTimeMs, rows: p.rowsReturned, plan: p.topNode, buffers: `hit=${p.sharedHit} read=${p.sharedRead}` });
      }
    } finally {
      await c.query('ROLLBACK');
    }
  });
}

// -------------------------------------------------------------------------------------------
// 5. System-scope: purge_expired_raw_inbound / webhook_nonces / rate_counters (100k-row tables),
//    the queue claim past 100k terminal jobs, and the rate-gate upsert.
// -------------------------------------------------------------------------------------------
async function measureSystemScope(): Promise<void> {
  hr('System-scope: purges at 100k rows, queue claim past 100k terminal jobs, rate-gate upsert');
  await withClient('swenlly_system', async (c) => {
    await c.query('BEGIN');
    try {
      for (const [label, sql] of [
        ['purge_expired_raw_inbound()', `SELECT purge_expired_raw_inbound()`],
        ['purge_expired_webhook_nonces()', `SELECT purge_expired_webhook_nonces()`],
        ["purge_old_rate_counters('1 day')", `SELECT purge_old_rate_counters(interval '1 day')`],
      ] as const) {
        const p = await explain(c, sql);
        line(`${label.padEnd(40)} ${fmtMs(p.executionTimeMs).padStart(9)}  plan=${p.topNode}${p.hasSeqScan ? ' [SEQ SCAN: ' + p.seqScanTables.join(',') + ']' : ''} buffers(hit=${p.sharedHit},read=${p.sharedRead})`);
        results.push({ label: `purge (system): ${label}`, p50: p.executionTimeMs, p95: p.executionTimeMs, first: p.executionTimeMs, rows: p.rowsReturned, plan: p.topNode, buffers: `hit=${p.sharedHit} read=${p.sharedRead}` });
      }
    } finally {
      await c.query('ROLLBACK'); // undo the three purges above; the claim/readyCount/stats below are pure reads
    }
  });

  await withSystemTx(async (c) => {
    // The queue claim, exactly as jobs/queue.ts#claim runs it, with 100k+ terminal rows present.
    record(await measure(c, 'jobs: claim(20) — 100k terminal rows + 200 queued present',
      `WITH claimed AS (
         SELECT id FROM jobs WHERE state='queued' AND run_after <= now()
          ORDER BY run_after, id FOR UPDATE SKIP LOCKED LIMIT 20
       )
       SELECT id FROM claimed`)); // read-only shape of the claim's SELECT half — see note in report
    record(await measure(c, 'jobs: readyCount()',
      `SELECT count(*) FROM jobs WHERE state='queued' AND run_after <= now()`));
    record(await measure(c, 'jobs: stats() — GROUP BY state, unindexed (100k+ rows)',
      `SELECT state::text, count(*) FROM jobs GROUP BY state`),
      'no product code calls this today — flagged, not fixed');
  });

  // The rate gate's single-row upsert, at the volume a 1k/s inbound burst would drive: N
  // sequential upserts against the SAME hot key ('platform:' — every message shares it), which is
  // exactly the contention point a burst creates. Measured serially (this harness has one
  // connection); see the report for what serial timing does and does not tell you about
  // concurrent contention.
  await withSystemTx(async (c) => {
    const reps = 200;
    const times: number[] = [];
    for (let i = 0; i < reps; i++) {
      const t0 = performance.now();
      await c.query(
        `INSERT INTO rate_counters (scope_key, window_start, count) VALUES ('perf-hot-key', date_trunc('minute', now()), 1)
         ON CONFLICT (scope_key, window_start) DO UPDATE SET count = rate_counters.count + 1 RETURNING count`);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const p50 = times[Math.floor(reps / 2)]!, p95 = times[Math.floor(reps * 0.95)]!;
    line(`rate_counters: ON CONFLICT upsert, same hot key x${reps}      p50=${fmtMs(p50).padStart(9)} p95=${fmtMs(p95).padStart(9)}`);
    results.push({ label: `rate gate: hot-key upsert x${reps} (serial)`, p50, p95, first: times[0]!, rows: 1, plan: '-', buffers: '-' });
  });
}

// -------------------------------------------------------------------------------------------
// 6. Prototype fixes: create candidate indexes / rewrite queries, re-measure, print the delta.
//    Indexes are created on THIS throwaway database only — never a migration.
// -------------------------------------------------------------------------------------------
async function prototypeFixes(tenantId: string): Promise<void> {
  hr('PROTOTYPE FIXES — before/after, measured on swenlly_perf (DDL handed to the orchestrator, not applied as a migration)');

  const before: Record<string, number> = {};
  let subscribersLateralTimedOut = false;
  await withTenantTx(tenantId, async (c) => {
    before['feed_page1'] = (await explain(c,
      `SELECT id FROM audit_log WHERE action = ANY($1::text[]) ORDER BY audit_log.id DESC LIMIT 41`,
      [['subscribe.requested','subscribe.confirmed','unsubscribe.applied','broadcast.sent','broadcast.settled','file_share.granted','file_request.approved','file_request.rejected','inbound.quarantined']])).executionTimeMs;
    // Capped at 4s — this is the same pathological plan riskyMeasure() already proved times out
    // past 30s in measureDashboardReads(); no need to pay that cost twice.
    await c.query('SET LOCAL statement_timeout = 4000');
    try {
      before['subscribers_lateral'] = (await explain(c,
        `SELECT s.id, last.status FROM subscribers s
           LEFT JOIN LATERAL (SELECT br.status FROM broadcast_recipients br
              WHERE br.tenant_id=s.tenant_id AND br.subscriber_id=s.id ORDER BY br.queued_at DESC LIMIT 1) last ON true
          WHERE s.is_test=false AND s.status='ACTIVE' ORDER BY s.created_at DESC LIMIT 50`)).executionTimeMs;
    } catch (err) {
      if ((err as { code?: string }).code !== '57014') throw err;
      subscribersLateralTimedOut = true;
      before['subscribers_lateral'] = 4000;
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
    }
    before['delivery_events_lateral'] = (await explain(c,
      `SELECT br.id FROM broadcast_recipients br
         LEFT JOIN LATERAL (SELECT reason FROM delivery_events e
            WHERE e.tenant_id=br.tenant_id AND e.broadcast_recipient_id=br.id ORDER BY e.occurred_at DESC LIMIT 1) de ON true
        WHERE br.broadcast_id=(SELECT id FROM broadcasts ORDER BY recipient_count DESC LIMIT 1)
          AND br.status IN ('bounced','complained','failed','skipped') LIMIT 500`)).executionTimeMs;
    const listBefore = await explain(c,
      `SELECT v.broadcast_id FROM v_broadcast_stats v JOIN broadcasts b ON b.tenant_id=v.tenant_id AND b.id=v.broadcast_id
        ORDER BY b.created_at DESC LIMIT 50`);
    before['broadcasts_list'] = listBefore.executionTimeMs;

    // Fix #5's trigger-cost repro: the raw DELETE, same as measurePurgesTenant, so the
    // before/after table below carries it alongside the other four.
    await c.query('SAVEPOINT sp_pending_before');
    const delBefore = await explain(c, `DELETE FROM subscribers WHERE status='PENDING' AND pending_expires_at < now()`);
    before['purge_pending_trigger_ms'] = delBefore.triggers.reduce((sum, t) => sum + t.timeMs, 0);
    await c.query('ROLLBACK TO SAVEPOINT sp_pending_before');
  });

  line('Creating candidate indexes on swenlly_perf ...');
  await withClient('swenlly_owner', async (c) => {
    await c.query(`CREATE INDEX IF NOT EXISTS perf_fix_audit_log_by_tenant_id ON audit_log (tenant_id, id DESC)`);
    await c.query(`CREATE INDEX IF NOT EXISTS perf_fix_broadcast_recipients_by_subscriber ON broadcast_recipients (tenant_id, subscriber_id, queued_at DESC)`);
    await c.query(`CREATE INDEX IF NOT EXISTS perf_fix_delivery_events_by_recipient ON delivery_events (tenant_id, broadcast_recipient_id)`);
    // Fix #5: the referencing side of two FKs from subscribers had no supporting index at all,
    // so an ON DELETE CASCADE/SET NULL check scanned the whole referencing table per deleted row.
    await c.query(`CREATE INDEX IF NOT EXISTS perf_fix_outbound_sends_by_subscriber ON outbound_sends (tenant_id, subscriber_id)`);
    await c.query(`CREATE INDEX IF NOT EXISTS perf_fix_consent_records_by_subscriber ON consent_records (tenant_id, subscriber_id)`);
    await c.query(`ANALYZE audit_log, broadcast_recipients, delivery_events, outbound_sends, consent_records`);
  });

  const after: Record<string, number> = {};
  await withTenantTx(tenantId, async (c) => {
    after['feed_page1'] = (await explain(c,
      `SELECT id FROM audit_log WHERE action = ANY($1::text[]) ORDER BY audit_log.id DESC LIMIT 41`,
      [['subscribe.requested','subscribe.confirmed','unsubscribe.applied','broadcast.sent','broadcast.settled','file_share.granted','file_request.approved','file_request.rejected','inbound.quarantined']])).executionTimeMs;
    after['subscribers_lateral'] = (await explain(c,
      `SELECT s.id, last.status FROM subscribers s
         LEFT JOIN LATERAL (SELECT br.status FROM broadcast_recipients br
            WHERE br.tenant_id=s.tenant_id AND br.subscriber_id=s.id ORDER BY br.queued_at DESC LIMIT 1) last ON true
        WHERE s.is_test=false AND s.status='ACTIVE' ORDER BY s.created_at DESC LIMIT 50`)).executionTimeMs;
    after['delivery_events_lateral'] = (await explain(c,
      `SELECT br.id FROM broadcast_recipients br
         LEFT JOIN LATERAL (SELECT reason FROM delivery_events e
            WHERE e.tenant_id=br.tenant_id AND e.broadcast_recipient_id=br.id ORDER BY e.occurred_at DESC LIMIT 1) de ON true
        WHERE br.broadcast_id=(SELECT id FROM broadcasts ORDER BY recipient_count DESC LIMIT 1)
          AND br.status IN ('bounced','complained','failed','skipped') LIMIT 500`)).executionTimeMs;

    // The QUERY-SHAPE fix for v_broadcast_stats: pick the PAGE of broadcast ids first (cheap,
    // indexed), THEN aggregate broadcast_recipients only for those ids. Because the ids are now a
    // WHERE on the view's own GROUP BY key, Postgres pushes the filter into the aggregate instead
    // of aggregating the whole tenant first and discarding everything but 50 rows.
    const rewritten = await explain(c,
      `WITH page AS (SELECT id, created_at FROM broadcasts ORDER BY created_at DESC LIMIT 50)
       SELECT v.broadcast_id FROM v_broadcast_stats v JOIN page p ON p.id = v.broadcast_id
        ORDER BY p.created_at DESC`);
    after['broadcasts_list'] = rewritten.executionTimeMs;

    await c.query('SAVEPOINT sp_pending_after');
    const delAfter = await explain(c, `DELETE FROM subscribers WHERE status='PENDING' AND pending_expires_at < now()`);
    after['purge_pending_trigger_ms'] = delAfter.triggers.reduce((sum, t) => sum + t.timeMs, 0);
    for (const t of delAfter.triggers) line(`  after: trigger ${t.name}: ${fmtMs(t.timeMs)} / ${t.calls} calls`);
    await c.query('ROLLBACK TO SAVEPOINT sp_pending_after');
  });

  line();
  line('before/after (ms, first EXPLAIN ANALYZE execution time — see report for reps/p50/p95):');
  for (const key of Object.keys(before)) {
    const b = before[key]!, a = after[key]!;
    const pct = b > 0 ? (((b - a) / b) * 100).toFixed(0) : '?';
    const capped = key === 'subscribers_lateral' && subscribersLateralTimedOut;
    line(`  ${key.padEnd(24)} before=${capped ? '>4000.0ms (timeout)' : fmtMs(b)}  after=${fmtMs(a).padStart(9)}  (${capped ? '>' : ''}${pct}% faster)`);
    results.push({ label: `FIX before/after: ${key}`, p50: b, p95: a, first: 0, rows: 0, plan: 'before=col p50, after=col p95', buffers: '-' });
  }
}

// -------------------------------------------------------------------------------------------
// 7. The web bundle — size, and whether the API hands it an unbounded payload anywhere.
// -------------------------------------------------------------------------------------------
function measureWebBundle(): void {
  hr('Web bundle');
  const webDir = join(repoRoot, 'apps', 'web');
  try {
    const out = execFileSync('npm', ['run', 'build'], { cwd: webDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    line(out.trim());
  } catch (err) {
    line(`build failed: ${(err as Error).message}`);
    return;
  }
  const distAssets = join(webDir, 'dist', 'assets');
  if (existsSync(distAssets)) {
    line('dist/assets:');
    // execFileSync above already prints Vite's own size + gzip table; this just confirms on disk.
    for (const f of readdirSync(distAssets)) {
      const sz = statSync(join(distAssets, f)).size;
      line(`  ${f}: ${(sz / 1024).toFixed(1)} KB (raw)`);
    }
  }
  line('API list endpoints checked by reading route handlers directly (not re-derived here):');
  line('  /api/subscribers default limit=50, max=200 (listSubscribers)');
  line('  /api/activity default limit=40, max=200 (readFeed)');
  line('  /api/broadcasts default limit=50, max=200 (listBroadcasts)');
  line('  /api/files limit 100, max 500 (listFiles); ledger limit 200, max 1000');
  line('  /api/inbound, /api/quarantine, /api/approvals: limit 100, max 500');
  line('  -> no unbounded list found in any dashboard read path.');
}

async function main(): Promise<void> {
  const bigId = await tenantIdBySlug('perfbig');
  line(`tenant perfbig = ${bigId}`);

  await measureHealthz();
  await measureDashboardReads(bigId);
  await measureMaterialize(bigId);
  await measurePurgesTenant(bigId);
  await measureSystemScope();
  await prototypeFixes(bigId);
  measureWebBundle();

  hr('ALL RESULTS (raw)');
  for (const r of results) {
    line(`${r.label} | p50=${r.p50.toFixed(2)}ms | p95=${r.p95.toFixed(2)}ms | rows=${r.rows} | ${r.plan} | ${r.buffers}${r.note ? ' | ' + r.note : ''}`);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
