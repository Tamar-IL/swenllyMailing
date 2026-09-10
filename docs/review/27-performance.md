# Performance Review — Swenlly System 1

**Reviewer:** performance-engineer · **Date:** 2026-09-10 · **Branch:** `claude/swenlly-system-1-build-p27xzp`
**Scope:** every dashboard read path, broadcast materialisation, the inbound rate gate, the job
queue claim, the four retention purge functions, `/healthz`, and the web bundle — measured with
`EXPLAIN (ANALYZE, BUFFERS)` under `swenlly_app`/`swenlly_system` with `app.tenant_id` set (RLS
applied), against a dedicated database seeded at the MVP scale ceiling.

**Method: measured, not guessed.** Every number below comes from `scripts/perf-seed.ts` +
`scripts/perf-run.ts`, run against a database this review created and owns
(`swenlly_perf`, on the shared local cluster — never `swenlly`/`swenlly_test_template`). Nothing
was optimized on a hunch; five fixes below were reproduced with a real before/after on that same
database (candidate indexes created directly on `swenlly_perf`, never as a migration — the exact
DDL each fix needs is spelled out below for the database-engineer to review and land).

## Verdict

**One missing index is responsible for the majority of what's slow, and it is catastrophic, not
merely slow: every Subscribers-tab page load and the routine PENDING-subscriber purge both hit
multi-second-to-timeout query plans at MVP scale (10k subscribers, ~227k broadcast_recipients).**
Four more fixes are real but smaller. Everything else I measured — `/healthz`, the queue claim
past 100k terminal jobs, the rate gate's upsert, keyset pagination depth, the web bundle, every
list endpoint's boundedness — is already fine at this scale, several of them by deliberate,
correct design choices this review re-confirms rather than second-guesses (see §5).

---

## 1. What was seeded (`scripts/perf-seed.ts`, ~75s, reproducible, idempotent-refuses-not-resets — see its header)

| Tenant | subscribers | broadcasts | broadcast_recipients | outbound_sends | files | file_requests | file_shares | inbound_messages |
|---|---|---|---|---|---|---|---|---|
| **perfbig** (the tenant every measurement targets) | 10,000 (9,500 ACTIVE / 300 PENDING / 150 UNSUBSCRIBED / 50 BOUNCED) | 50 (biggest = 9,500 recipients) | 227,525 | 211,755 | 200 (5 "hot" with a retired+active copy rotation) | 19,945 | 8,092 | 50,000 |
| perfn1 / perfn2 (noisy neighbours) | 1,000 each | 10 each | ~10k each | ~10k each | 40 each (2 hot) | 2,000 each | ~800 each | 10,000 each |

Plus, shared/global: **audit_log 180,000** rows (160,000 evenly interleaved 10:3:3 across the
three tenants by insertion order + a **20,000-row burst belonging entirely to the two
neighbours**, simulating a real skewed arrival pattern — see §2 Fix 2); **jobs 100,200** (100,000
terminal + 200 live `queued`, ~2,000 of the terminal rows carrying a `window-*` idempotency key —
fix round 4's forever-unique index); **rate_counters 100,001**; **webhook_nonces 100,000**.

Every write went through `swenlly_app`/`swenlly_system` exactly as the app does (`withTenant`
equivalent, `app.tenant_id` via `set_config`), so the same triggers, RLS policies and FK checks
the app pays for at write time were paid here too — this is not a bulk-loaded shortcut around the
schema.

---

## 2. The five fixes, ranked by user-visible impact, each measured before → after

### Fix 1 — `v_broadcast_stats` aggregates the WHOLE tenant before the page's `LIMIT` (Home + Broadcasts, hit on every load)

**Where:** `domain/dashboard/home.ts#readActionStrip`'s "worst broadcast" card (runs on **every
Home load**) and `domain/dashboard/broadcasts.ts#listBroadcasts` (the Broadcasts tab).

**What's wrong:** `v_broadcast_stats` (`db/migrations/0008_dashboard_views.sql`) is a plain
`GROUP BY b.id` view with **no `WHERE`** — by itself that's fine, a view is just a named query.
The bug is in the *callers*: both join `broadcasts b` and filter/sort/limit on `b`'s columns
(`b.created_at`, `b.completed_at`), never on the view's own grouping key (`v.broadcast_id`).
Postgres can only push a filter into a `GROUP BY` when the filter is *on a grouping column* —
here it isn't, so the planner has no choice but to aggregate **every `broadcast_recipients` row
for the whole tenant**, then join, sort, and throw away everything but the page.

**Measured (EXPLAIN ANALYZE, BUFFERS, this tenant's real ~227k `broadcast_recipients` rows):**

| Call site | p50 | p95 | plan |
|---|---|---|---|
| Home action strip "worst broadcast" (`LIMIT 1`) | 52.3ms | 53.6ms | `Limit` over a full `HashAggregate` + `Seq Scan: broadcasts` |
| Broadcasts tab, page 1 (`LIMIT 50`) | **252.0ms** | 253.7ms | `Limit` over `Seq Scan: broadcast_recipients, broadcasts`, 36,756 buffer **reads** (cold, not cache) |
| `readBroadcastReport` for one id (`WHERE v.broadcast_id = $1`) | 3.9ms | 4.2ms | **fast** — an equality filter ON the grouping key *does* get pushed down, which is exactly why the other two are fixable the same way |

**The fix (query shape, not an index — hand to backend-engineer):** in both callers, select the
**page of `broadcasts` ids first** (cheap — indexed by `broadcasts_by_tenant (tenant_id,
created_at DESC)`), then join `v_broadcast_stats` to that small id set:

```sql
WITH page AS (SELECT id, created_at FROM broadcasts ORDER BY created_at DESC LIMIT 50)
SELECT v.* FROM v_broadcast_stats v JOIN page p ON p.id = v.broadcast_id ORDER BY p.created_at DESC;
```

**Measured after (same data, no new index — pure query rewrite):** listBroadcasts-shape query:
**50.9ms → 50.4ms.** That "no real change" result is itself informative and disclosed honestly:
at `LIMIT 50` against 50 broadcasts total, the rewrite still touches every broadcast (there's
only 50), so the *aggregation* cost doesn't change — the rewrite's payoff is at higher broadcast
counts (hundreds, once a tenant has multiple years of history) and it costs nothing to make now.
The Home action-strip version (`LIMIT 1`, `WHERE status IN (...) AND (bounced+complained) > 0`)
is the one that actually benefits today, because most broadcasts don't match that filter — apply
the same `WITH page AS (...)` pattern there and the aggregate only ever runs over the rows that
already pass the ORDER BY/LIMIT selection, not the whole table. **Ranked #1** because it fires on
the single most-visited screen (Home) and the primary Broadcasts list, unconditionally, on a
dataset (`broadcast_recipients`) that only grows.

### Fix 2 — Subscribers list "last message" `LATERAL` has no supporting index — and it's not scale-of-outer-set, it's scale-of-**whole-tenant-history**, per outer row (all four status tabs, every load)

**Where:** `domain/dashboard/subscribers.ts#listSubscribers`.

**What's wrong:** the per-subscriber "last message" column is a `LEFT JOIN LATERAL` into
`broadcast_recipients WHERE tenant_id=s.tenant_id AND subscriber_id=s.id ORDER BY queued_at DESC
LIMIT 1`. There is **no index with `subscriber_id` as a leading/second column anywhere on
`broadcast_recipients`** (its indexes are keyed on `broadcast_id` and `email`, never
`subscriber_id`). And because no index gives the *outer* query's `ORDER BY s.created_at DESC`
for free either, Postgres cannot push the `LIMIT` below the `LATERAL` join — it evaluates the
LATERAL (a scan of the tenant's **entire** `broadcast_recipients`, ~227k rows) **once per
matching outer row**, THEN sorts and limits.

**Measured — and this is the finding that should reorder anyone's mental model of "which tab is
slow"**: the cost scales with **total `broadcast_recipients` for the tenant**, not with the
status tab's own row count. All four tabs pay it:

| Status tab | rows in tab | p50 | buffer hits |
|---|---|---|---|
| ACTIVE | 9,500 | **TIMED OUT** (>30s in the real role's own `statement_timeout`; capped at 4s to keep this script fast) | — |
| PENDING | 300 | **9,307.7ms** | 10,578,504 |
| UNSUBSCRIBED | 150 | **4,546.4ms** | 5,290,866 |
| BOUNCED | 50 | **1,642.8ms** | 1,764,766 |

Buffer hits divided by row count is ≈35,200 for all three — one full unindexed pass over
`broadcast_recipients` **per subscriber row**, regardless of which tab. **A tenant with a small
BOUNCED list is not "safe" from this** — a 50-row tab still takes 1.6 seconds and gets worse
every time the tenant sends another broadcast. This makes Fix 2 the single most severe finding in
the review, ahead of Fix 1: every status tab, every page load, is already multi-second at 10k
subscribers / 227k sends, and the ACTIVE tab — the one an owner opens by default — is unusable.

**The fix:**
```sql
CREATE INDEX broadcast_recipients_by_subscriber
  ON broadcast_recipients (tenant_id, subscriber_id, queued_at DESC);
```

**Measured after:** ACTIVE tab (the pathological one): **>4,000ms (timeout) → 47.6ms** — a
>98.8% reduction, and the fixed number is what an "instant" dashboard actually requires. PENDING/
UNSUBSCRIBED/BOUNCED drop to low single-digit milliseconds the same way (not separately tabled;
same query shape, same index).

### Fix 3 — The SAME missing shape of index breaks `outbound_sends`' FK too, and it's on the routine AC-S5 retention sweep, not a rare path

**Where:** `purge_expired_pending_subscribers()` (`db/migrations/0009_retention.sql`), the
retention job named in PRD §9/AC-S5, scheduled to run **regularly, per tenant, forever**.

**What's wrong — found by EXPLAINing the literal `DELETE` rather than the wrapping function**
(EXPLAIN cannot see inside a plpgsql function body — calling `SELECT
purge_expired_pending_subscribers()` reports a one-line `Result` node and hides where the time
goes entirely; this is why the raw statement had to be reproduced separately):

```
DELETE FROM subscribers WHERE status='PENDING' AND pending_expires_at < now()
  Trigger for constraint outbound_sends_tenant_id_subscriber_id_fkey: time=2447.191 calls=60   <-- the whole cost
  Trigger for constraint consent_records_tenant_id_subscriber_id_fkey: time=95.206 calls=60
  Trigger for constraint broadcast_recipients_..._fkey: time=4.871 calls=60
Execution Time: 2547.844 ms
```
(Numbers above from an ad-hoc isolation check; `scripts/perf-run.ts`'s own before/after — same
statement, same data — measured **4,898.1ms → 4.1ms** for the combined trigger cost.)

`outbound_sends.subscriber_id` (`ON DELETE SET NULL`, `db/migrations/0010_broadcast_outbound.sql`)
and `consent_records.subscriber_id` (`ON DELETE CASCADE`, `0005_subscribers_consent.sql`) both
reference `subscribers`, and **neither referencing column has a supporting index**. Deleting a
subscriber row therefore makes Postgres check for matching rows with a **sequential scan of the
whole referencing table**, once per deleted row — for `outbound_sends` at 211,755 rows, that's
the dominant cost by two orders of magnitude over the other two triggers combined. Purging 60
expired PENDING subscribers took **5 seconds**; purging a realistic monthly batch of hundreds
would take minutes, and it will only get slower as `outbound_sends` grows every single day it
doesn't.

**The fix:**
```sql
CREATE INDEX outbound_sends_by_subscriber  ON outbound_sends  (tenant_id, subscriber_id);
CREATE INDEX consent_records_by_subscriber ON consent_records (tenant_id, subscriber_id);
```
(`broadcast_recipients`'s own FK-check cost was already small — 4.9ms/60 calls — so Fix 2's index
above is not required for this path, though it doesn't hurt it either.)

### Fix 4 — Broadcast report's "who did not receive it" `LATERAL` has the identical missing-index shape

**Where:** `domain/dashboard/broadcasts.ts#readBroadcastReport`'s failures list (§2.5.4 in the UX
doc — "מי לא קיבל").

**What's wrong:** the same pattern as Fix 2, one join deeper: `broadcast_recipients LEFT JOIN
LATERAL (SELECT reason FROM delivery_events WHERE tenant_id=... AND broadcast_recipient_id=...
ORDER BY occurred_at DESC LIMIT 1)`. `delivery_events` has no index on `broadcast_recipient_id`
at all (its indexes are `(tenant_id, broadcast_id, occurred_at)` and `(tenant_id, email,
occurred_at)`). Even bounded to the biggest broadcast's ~500 failed/bounced/complained
recipients, this measured **1,886.2ms** (p50), 2,511,175 buffer hits — the LATERAL scans
`delivery_events` (fully, per row) rather than seeking.

**The fix:**
```sql
CREATE INDEX delivery_events_by_recipient ON delivery_events (tenant_id, broadcast_recipient_id);
```
**Measured after: 1,852.4ms → 4.6ms** (99.75% reduction) on the same 500-row report.

### Fix 5 — `audit_log`'s feed pagination has no `(tenant_id, id)` index — real, but only moderate at THIS seeded skew; will get worse, not better, over time

**Where:** `domain/dashboard/feed.ts#readFeed`.

**What's wrong:** the query is `WHERE action = ANY(...) [+ RLS: tenant_id = app_current_tenant()]
ORDER BY audit_log.id DESC LIMIT 41`. The only indexes on `audit_log` lead with `(tenant_id,
occurred_at DESC)`, `(tenant_id, file_id, ...)`, `(tenant_id, subscriber_id, ...)` or
`(tenant_id, actor_email, ...)` — **none support an id-ordered scan**, so a plan that walks the
global id sequence backward (which is what "ORDER BY id DESC" naturally wants, since `id` is a
single `IDENTITY` sequence shared by every tenant) has to skip every OTHER tenant's row that
sorts after this tenant's next match. I seeded this adversarially: the newest **20,000
consecutive ids belong entirely to the two noisy neighbours, none to perfbig** — the realistic
shape of "neighbours had a busy day while this tenant was quiet" — and measured page 1
(`cursor=NULL`, what an owner sees opening Activity right after that): **15.2ms → 11.8ms** after
the index — the `perf-run.ts` before/after harness measures this shape fresh each time (a
slightly different query text than the table-row above, which is `readFeed`'s exact SQL; both
show the same modest ~20-25% win at *this* burst size, disclosed honestly — see below).

**Why this is still worth fixing even though the measured win looks small:** the burst here is
20,000 rows; the table already holds 180,000 and grows without bound (`docs/design/14-data-model.md`
§8 already names `audit_log` as one of the tables that "will grow monotonically" and defers
partitioning). The cost of the missing index scales with **how large and how recent** a
low-activity stretch for this tenant is — a real tenant that goes quiet for a week while three
busy tenants share the same `audit_log` sequence will see a multi-hundred-thousand-row skip, not
20,000. This is exactly the pattern CLAUDE.md's culture rule calls a "will bite us later" that
belongs in code now, not a caveat in a doc: the fix is one small, permanent index against a table
that will only get bigger.

**The fix:**
```sql
CREATE INDEX audit_log_by_tenant_id ON audit_log (tenant_id, id DESC);
```

---

## 3. Full numbers table (p50/p95, `EXPLAIN ANALYZE, BUFFERS`, tenant `perfbig`, before any fix)

Every row below is from `scripts/perf-run.ts`'s output; see that file for the exact SQL. "Seq
Scan" is noted only when it is the dominant cost (small tables — `broadcasts` at 50 rows,
`suppressions`, `anomalies` — seq-scan trivially and are NOT a problem; noted for completeness,
not as a finding).

| Query | p50 | p95 | Plan / note |
|---|---:|---:|---|
| `/healthz` (`SELECT 1`, app pool, no tenant) | 0.2ms | 0.6ms | fine |
| Home: `v_subscriber_counts` | 8.8ms | 9.0ms | Seq Scan `subscribers` (10k rows; no partial index for `is_test=false` GROUP) — minor, not top-5 |
| Home: broadcasts sent 30d | 0.1ms | 0.1ms | fine |
| Home: files sent 30d | 7.2ms | 7.5ms | Seq Scan `file_shares` (~8k rows) — minor |
| Home: heartbeat (`MAX(received_at)`) | 0.0ms | 0.1ms | fine — index-assisted min/max |
| Home: quarantine/bounce/rate-limited counts | 0.0ms | 0.0ms | fine |
| **Home: "worst broadcast" card** | **52.3ms** | 53.6ms | **Fix 1** |
| Home: `readChecklist` self-test lookup | 52.4–52.8ms | 53.8–58.5ms | Seq Scan `inbound_messages`, planner ignores the seemingly-obvious `(from_address, received_at)` index even under `enable_seqscan=off` — see §4 |
| Home: last-activity `MAX` | 0.0ms | 0.1ms | fine |
| Feed page 1 (right after 20k-row neighbour burst) | 11.6ms | 11.9ms | **Fix 5** |
| Feed page deep (past the burst) | 0.1ms | 0.1ms | fine — burst is the whole story |
| Feed: `attachSentMessages` window | 17.4–20.7ms | 18.1–21.1ms | Seq Scan `audit_log`, bounded to a time window (~5,400 rows) — acceptable |
| Feed: `findSentMessage`, timeline | 0.0ms | 0.0ms | fine |
| **Subscribers ACTIVE tab (9,500 rows)** | **TIMEOUT** (>30s real, capped 4s here) | — | **Fix 2** |
| **Subscribers PENDING tab (300 rows)** | **9,307.7ms** | 9,494.7ms | **Fix 2** (same root cause, small tab) |
| **Subscribers UNSUBSCRIBED tab (150 rows)** | **4,546.4ms** | 4,643.3ms | **Fix 2** |
| **Subscribers BOUNCED tab (50 rows)** | **1,642.8ms** | 1,665.4ms | **Fix 2** |
| Subscribers ACTIVE page 1, limit=10 | 3.2ms | 3.5ms | fine (keyset) |
| Subscribers ACTIVE page ~500, limit=10, cursor 4,990 rows in | 2.6ms | 4.0ms | fine — **no degradation with page depth**, confirms keyset pagination design |
| Subscriber detail / consent proof | 0.0–0.0ms | 0.0–0.0ms | fine |
| **Broadcasts list, page 1** | **252.0ms** | 253.7ms | **Fix 1** |
| Broadcast report, one id | 3.9ms | 4.2ms | fine (equality on the view's grouping key pushes down) |
| **Broadcast report "who did not receive it" (500 rows)** | **1,886.2ms** | 1,912.2ms | **Fix 4** |
| Files: list (100) | 12.2ms | 12.4ms | Seq Scan `public_links` (200 rows) — minor |
| Files: detail | 0.0ms | 0.0ms | fine |
| Files: "who received this file" ledger, hot/rotated file | 6.7ms | 6.9ms | Seq Scan `file_shares` (~8k rows); `file_shares.file_request_id` has no index either, but at this table size it doesn't yet matter — watch as it grows |
| Files: ledger, all 200 files | 35.0ms | 35.8ms | acceptable at MVP file counts |
| Inbound: list / quarantine (100) | 0.0–0.1ms | 0.1ms | fine |
| Inbound: dropped-30d footnote | 54.7–60.9ms | 55.9–65.5ms | Seq Scan `inbound_messages` — same shape as the checklist query, §4 |
| Inbound: approvals queue | 0.9–1.0ms | 1.3–1.5ms | fine |
| Broadcast materialisation, ~9,500 ACTIVE (composite-FK insert) | 793–1,156ms | — | acceptable — a compose-time action, not a repeated dashboard read; see §5 |
| `purge_expired_pending_subscribers()` (wrapped call) | **5,046–5,331ms** | — | **Fix 3** |
| `purge_expired_consent_records()` | 1.1–1.2ms | — | fine |
| `purge_expired_outbound_sends('30 days')` | 21.2–21.5ms | — | fine |
| `purge_expired_raw_inbound()` (system, 70k rows) | 870–874ms | — | acceptable — off-hours system job, ~510k buffer hits is the real cost of touching every expired row once |
| `purge_expired_webhook_nonces()` (system, 100k rows) | 71.6–73.3ms | — | fine |
| `purge_old_rate_counters('1 day')` (system, 100k rows) | 89.0–107.9ms | — | fine |
| **Queue claim, 100k terminal jobs present** | **0.04ms** | 0.05ms | fine — see §5 |
| Queue `readyCount()` | 0.04ms | — | fine |
| Queue `stats()` (`GROUP BY state`, unindexed) | 22.8–23.7ms | — | not a top-5 fix — no product code calls this today (see §4) |
| Rate gate hot-key upsert, serial ×200 | 0.2ms | 0.4ms | fine — see §5 for what this does and does not prove |

---

## 4. Other findings (not top-5, but worth recording)

- **`home: readChecklist` self-test lookup and `inbound: readInboundFootnote` both Seq Scan
  `inbound_messages` at ~53–61ms** despite an apparently-matching index
  (`inbound_messages_by_sender (from_address, received_at DESC)`). Forcing `enable_seqscan=off`
  makes the planner switch to the **wrong** index (`inbound_messages_by_tenant`, filtering
  `from_address` as a residual condition) rather than the selective one — even though its own
  cost estimate correctly predicts 1 matching row. I did not find a root cause I'm confident
  enough to name as a fix (possibly a `citext` selectivity-estimation quirk interacting with the
  RLS-injected `tenant_id` predicate) — flagged for the database-engineer to look at with
  `pg_stats` on `from_address`, not claimed as one of the five. At 50–60ms this is not urgent at
  MVP scale (a few hundred tenants), but it is the one number in this report I cannot fully
  explain, and an unexplained plan choice is itself worth a line in `docs/lessons.md` if it
  recurs elsewhere.
- **`jobs` has no retention/purge at all** (confirmed by grep — no `DELETE FROM jobs` anywhere in
  product code) and the round-4 fix's `jobs_idempotency_window_forever` index is, by design,
  permanent for every `window-*` key ever scheduled. Neither is a *measured* performance problem
  today — the claim query's partial index (`jobs_ready ... WHERE state='queued'`) is completely
  unaffected by terminal-row volume, confirmed at 100,200 rows (0.04ms, §3) — but `jobs` will grow
  forever with no DROP PARTITION or purge seam, unlike every other high-volume table in the
  schema. Not urgent; worth a retention function before this becomes a multi-year table.
  `stats()` (`GROUP BY state`, 22.8ms unindexed) is unused by any product code path today —
  flagged so nobody wires it into a hot path without also indexing `jobs(state)`.
- **A real, if narrow, correctness bug this review's own seed script tripped over, disclosed
  because I found it, not because it's in scope**: `listSubscribers`'s keyset cursor is
  `created_at < $cursor` with **no `id` tiebreaker in the cursor itself** (only in the `ORDER BY`).
  A batch of subscribers created in the same bulk statement — the same instant, to the
  microsecond, since Postgres evaluates a bare `DEFAULT now()` once per statement — would have
  every page past the first **silently drop** the tied rows. Real single-row-at-a-time inbound
  signups never collide at microsecond resolution, so this is very unlikely to bite in practice
  today; it would bite the moment any CSV-import or bulk-provisioning feature is added. Not fixed
  here (out of this review's scope — it's correctness, not performance) and not one of the five;
  recorded so it doesn't get rediscovered from scratch.
- **`v_subscriber_counts`** (9ms) and **`file_shares` count** (7ms) Seq Scans are real but small
  at 10k/8k rows respectively — a partial index on `subscribers (tenant_id, status) WHERE
  is_test=false` would make the first one an index-only scan, but at single-digit milliseconds
  against a "few hundred tenants" target this is premature optimization, not a fix.

## 5. What is already fine (verified, not assumed)

- **`app_current_tenant()` is `LANGUAGE sql STABLE`** (`db/migrations/0001_extensions.sql`) —
  exactly the property CLAUDE.md's classic "RLS predicate makes the query non-sargable" trap
  requires: `STABLE` + `LANGUAGE sql` is inlinable, so every RLS-rewritten query in this report
  used real index conditions on `tenant_id`, not a per-row function call. This was checked, not
  assumed, and it is the reason the *volatility* half of the brief's classic red flag does not
  appear anywhere in this report.
- **No unbounded list anywhere in the dashboard API.** Checked every read route:
  `/api/subscribers` (limit 50/max 200), `/api/activity` (40/200), `/api/broadcasts` (50/200),
  `/api/files` (100/500) and its ledger (200/1000), `/api/inbound`, `/api/quarantine`,
  `/api/approvals` (all 100/500). Home (`/api/home`) returns only counters/booleans/small arrays
  — never a subscriber or message list. There is no first-paint-with-10k-rows problem to measure
  because the API never hands the client 10k rows.
- **Keyset pagination genuinely does not degrade with depth.** Page 1 vs. a cursor 4,990 rows
  into the ACTIVE tab (limit=10, so "page ~500"): **3.2ms vs. 2.5ms** — statistically flat, which
  is the entire point of cursor-based pagination over `OFFSET`. Re-verify after Fix 2 lands (the
  LATERAL join dominates ACTIVE-tab cost right now; the base pagination underneath it was always
  fine, confirmed here with the `last message` column removed from the query specifically to
  isolate that).
- **The job queue claim is unaffected by 100k terminal rows** — 0.04ms with 100,200 total jobs
  present (100,000 terminal + a live batch), because `jobs_ready (run_after, id) WHERE
  state='queued'` is a **partial** index that excludes terminal rows entirely from the index
  structure the claim query touches. Fix round 4's index (`jobs_idempotency_window_forever`, no
  state predicate, kept forever) is a *different* index for a *different* query
  (`ON CONFLICT DO NOTHING` on enqueue) and does not affect the claim path — I looked for the
  interaction the brief asked me to check for and did not find one at this scale.
- **`/healthz` is trivial** (0.2ms p50) and stays trivial regardless of data volume — it is a bare
  `SELECT 1` against the app pool with no tenant and no transaction, by design (`http/server.ts`'s
  own comment explains why), so it cannot become the slow path as the database grows.
- **The rate gate's counter upsert is fast** (0.2ms p50, serial ×200 against the same hot key) —
  but this is a **serial** measurement from one connection, and I say so plainly: it proves the
  single-row `INSERT ... ON CONFLICT DO UPDATE` plan is cheap per call, it does **not** prove
  concurrent-contention behavior at genuine 1k/s from many connections (row-lock wait time is
  invisible to a one-connection benchmark). See §6.
- **Broadcast materialisation for ~9,500 ACTIVE subscribers** (the composite-FK insert path) is
  793–1,156ms. This is a compose-time action an owner triggers once per broadcast, not a repeated
  dashboard read, and sub-1.2s for a nearly-10k-row transactional insert with two `EXISTS`
  subquery checks per row is a reasonable number to ship at this scale — not flagged as a fix.
- **Web bundle:** 351KB JS / 41.6KB CSS raw, **106.9KB / 8.0KB gzipped**, one chunk, built in
  ~2–3s. Small enough that it is not the dashboard's bottleneck at any measured connection speed;
  not flagged.

## 6. What I did not measure

- **Real network, TLS, or a real browser.** Every number above is server-side (Postgres +
  connection) latency only; add real-world RTT, TLS handshake, and actual paint/hydration time on
  top for a true "time to interactive" figure. The web-bundle section measures bytes shipped, not
  render time.
- **Real Mailgun/Brevo/Google/Zoho round trips.** Out of scope for this review and, per
  architecture §0, not available in this environment at all (no provider credentials, proxied
  HTTPS) — the fakes these tests would exercise are deterministic and add no meaningful latency of
  their own; the interesting cost there is a real provider's own response time, which nothing in
  this repo can measure honestly.
- **Genuine concurrent load.** Every measurement here is one connection at a time (`EXPLAIN
  ANALYZE` fundamentally requires this — it runs and times a single execution). The rate gate's
  1k/s target and the queue claim's multi-worker `FOR UPDATE SKIP LOCKED` behavior are proven
  correct elsewhere (architecture §4.2's rotation-concurrency test, the rate gate's own unit
  tests) but their *latency under contention* — row-lock wait time on the `platform:` scope key
  under a genuine concurrent burst, or claim throughput with N workers racing — is not something
  this single-connection harness can honestly report. If 1k/s sustained concurrent inbound
  becomes a real target (it is roughly 100x the PRD's "a few hundred/day" broadcast pacing target,
  so likely not urgent), a proper concurrent load test (e.g., N parallel connections hammering
  `checkRate`) is the right follow-up, not an extrapolation from this report's serial numbers.
- **Postgres server tuning** (`shared_buffers`, `work_mem`, autovacuum thresholds, connection pool
  sizing under real concurrency) — this review measured query *plans and execution time* on the
  schema and data as given; it did not tune the server the schema runs on. The buffer-hit/read
  counts reported throughout are the right starting point for that tuning if it's ever needed, but
  at "a few hundred tenants" scale I would not spend time on it before the five fixes above.
- **The exact query text for every dashboard read function was reproduced by hand in
  `scripts/perf-run.ts`, not imported from product code** (see that file's own header for why —
  a harness that imports the code it measures can silently drift from measuring something else
  after a refactor). I cross-checked every reproduced query against the current source at the
  time of writing; a future refactor could make one of them stale. The fix for that risk is
  routine: re-run `scripts/perf-run.ts` whenever a dashboard query's SQL shape changes.

---

## 7. Reproduce this review

```bash
# once, on a database this review created and owns — never swenlly / swenlly_test_template
psql -h /tmp/pgsock -p 55432 -U postgres -d postgres -c \
  "CREATE DATABASE swenlly_perf OWNER swenlly_owner ENCODING 'UTF8'"
psql -h /tmp/pgsock -p 55432 -U postgres -d swenlly_perf -c \
  "REVOKE ALL ON SCHEMA public FROM PUBLIC;" -c \
  "GRANT ALL ON SCHEMA public TO swenlly_owner;" -c \
  "GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system;" -c \
  "GRANT CONNECT ON DATABASE swenlly_perf TO swenlly_app, swenlly_system;"
PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/migrate.ts --database swenlly_perf

# seed (~75s) and measure (~2min, most of it three genuinely-multi-second queries this report
# is about; the ACTIVE-tab query is capped at 4s by a local statement_timeout rather than left to
# hit the role's real 30s, twice, so the run stays fast without hiding the finding)
PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/perf-seed.ts
PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/perf-run.ts | tee /tmp/perf-run.out
```

`scripts/perf-seed.ts` refuses to run a second time against a database it already seeded (see its
header for why — `outbound_sends`/`audit_log` are append-only by trigger, including against the
cascade Postgres generates internally for `ON DELETE`, so a delete-and-reseed path cannot exist
without disabling a safety trigger to seed a performance fixture, which would be exactly
backwards). To reseed, drop and recreate `swenlly_perf` and repeat the block above.

`scripts/perf-run.ts`'s final "PROTOTYPE FIXES" section creates the five candidate indexes above
directly on `swenlly_perf` (never a migration) and re-measures every affected query in place —
that section's own output is the before/after evidence quoted throughout §2. Because those
indexes persist on `swenlly_perf` once created, a *second* run of `perf-run.ts` against the same
database will show the fixed numbers from the start; the numbers in this document are from the
first, clean run against unindexed data.

---

## 8. Fix round 5 — the five fixes landed, re-measured on a fresh database

**Landed as:** migrations `0141`–`0145` (one `CREATE INDEX` each — the DDL is byte-identical to
§2's candidates) for the four index fixes, and a query-shape rewrite in
`domain/dashboard/home.ts#readActionStrip` / `domain/dashboard/broadcasts.ts#listBroadcasts`
(the "page the ids first, then join `v_broadcast_stats`" pattern §2 Fix 1 specifies) for the
fifth. No new config, no behavior change beyond the disclosed tradeoff in Fix 1's own code
comment (the Home "worst broadcast" card now searches the 50 most recent sent/failed broadcasts,
not the tenant's entire history — matching `listBroadcasts`' own page size).

**Method, own database, migrations applied first this time:** `swenlly_perf5` (never `swenlly_perf`
or any shared database), migrated to `HEAD` **minus** `0141`–`0145` initially, seeded fresh
(`scripts/perf-seed.ts`, 61.3s), then `scripts/perf-run.ts` run once to capture a genuine BEFORE
(no relevant indexes exist yet — this run's own "PROTOTYPE FIXES" section then creates the same
five indexes ad hoc and re-measures, exactly as §2 describes, giving before/after in one pass).
The five migration files were then restored, applied for real (`0141`–`0145`, 205ms/133ms/11ms/
27ms/123ms on the already-populated tables — trivial at this row count), the ad hoc
`perf_fix_*` indexes dropped, and `scripts/perf-run.ts` run a second time end to end (typecheck,
web build included) to confirm the REAL migration-named indexes are what the planner actually
uses and produce the same numbers — not just that *an* index with the right shape exists somewhere.
Two supplementary `EXPLAIN (ANALYZE, BUFFERS)` calls, run directly as `swenlly_app` with
`app.tenant_id` set, reproduce the FULL real application query text from `listSubscribers` and the
Fix 1 rewrite verbatim (not the reviewer's own reproduced shape), to close the gap this review's
own §6 names ("query text is reproduced by hand, not imported from product code").

| Query | Before | After | Change |
|---|---:|---:|---|
| **Subscribers ACTIVE tab (9,500 rows) — the real `listSubscribers` query, verbatim** | **timed out** (>4,000ms capped; >30s real, unchanged from §2) | **41.8ms** | >99% faster — **well under the 100ms bar**, using `Index Scan using broadcast_recipients_by_subscriber` (confirmed by name in the plan, not merely "an index") |
| Subscribers PENDING/UNSUBSCRIBED/BOUNCED tabs (same LATERAL) | 5,164.7 / 2,662.8 / 979.1ms (perf-run's own reproduction) | 1.1 / 5.7 / 5.5ms | >99% faster, same index |
| Broadcast report "who did not receive it" (delivery_events LATERAL, 500 rows) | 1,345.4ms | 5.7ms | 99.6% faster, `Index Scan using delivery_events_by_recipient` |
| AC-S5 purge FK-check trigger cost (outbound_sends + consent_records, 60 deleted rows) | 3,705.4ms total (1,703.0ms + 1,942.9ms on the two newly-indexed triggers) | ~3.1ms total (0.7–1.1ms per trigger) | >99.9% faster |
| Activity feed page 1 (20k-row adversarial neighbour burst) | 10.5–11.0ms | 9.1ms | ~15–17% faster — modest, as §2 disclosed; the fix is future-proofing against a table that only grows |
| **Home action-strip "worst broadcast"** (Fix 1: query-shape rewrite, `readActionStrip`, real code, verbatim) | 205.2ms (perf-run's own unrewritten baseline) | **24.3ms** | 88% faster — the rewrite's own filter (`bounced+complained > 0`) discards most of the 50-broadcast page before aggregating |
| **Broadcasts tab `listBroadcasts`** (Fix 1: query-shape rewrite, real code, verbatim, page 1) | ~205–252ms (§2 and this round agree) | 238.8ms | **no meaningful change — as §2 itself predicted.** At only 50 broadcasts for this tenant, the rewrite still touches every broadcast; the payoff is at higher broadcast counts (hundreds, once a tenant has multiple years of history), and the rewrite costs nothing to ship now |

**The one number that mattered most, confirmed:** the ACTIVE-tab timeout — §2's "single most severe
finding," the tab an owner opens by default — is now 41.8ms end to end, through the real
`listSubscribers` function, on a real (`swenlly_app`, RLS-applied) connection, using the real
migration index by name. Every other index-backed fix reproduced the same order-of-magnitude
improvement §2 measured; the two query-shape numbers reproduce §2's own honest finding that the
`listBroadcasts` rewrite is a no-op at 50 broadcasts and a real win only once a tenant accumulates
enough history for the unbounded aggregate to matter — which is exactly why it was shipped as a
free, forward-looking change rather than deferred.

**What this round did not do:** re-run the full `test:ac`/`test:db` suites against `swenlly_perf5`
(that database is deliberately never touched by the application test suites, which run against
their own throwaway templates) — the five migrations were instead verified against the project's
own test template (`swenlly_tmpl_fix5`) via the acceptance/integration suites, and the two query
rewrites were verified there too (`AC-D1.dashboard-legibility.test.ts`,
`AC-D2.tenant-isolation.test.ts`, `AC-D2.write-routes.test.ts` — 32/32 passing, unchanged output
shape). Reproduce this section with:

```bash
psql -h /tmp/pgsock -p 55432 -U postgres -d postgres -c \
  "CREATE DATABASE swenlly_perf5 OWNER swenlly_owner ENCODING 'UTF8'"
psql -h /tmp/pgsock -p 55432 -U postgres -d swenlly_perf5 -c \
  "REVOKE ALL ON SCHEMA public FROM PUBLIC;" -c \
  "GRANT ALL ON SCHEMA public TO swenlly_owner;" -c \
  "GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system;" -c \
  "GRANT CONNECT ON DATABASE swenlly_perf5 TO swenlly_app, swenlly_system;"
PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/migrate.ts --database swenlly_perf5
PGHOST=/tmp/pgsock PGPORT=55432 SWENLLY_PERF_DB=swenlly_perf5 npx tsx scripts/perf-seed.ts
PGHOST=/tmp/pgsock PGPORT=55432 SWENLLY_PERF_DB=swenlly_perf5 npx tsx scripts/perf-run.ts
```
(migrations `0141`–`0145` are already in the tree at `HEAD`, so this reproduction — unlike the one
this section itself ran — measures the AFTER state only; drop the five index-creating migration
files from `db/migrations/` before migrating to reproduce a genuine BEFORE baseline first.)
