# Code Review — Step 4 (line-level) — Swenlly System 1

**Reviewer:** code-reviewer. **Scope:** `apps/api/src`, `db/`, `scripts/`, `apps/api/test`.
**Branch:** `claude/swenlly-system-1-build-p27xzp` (all phases merged, 745/745 green per the
integration record). **Method:** read the diff against `docs/design/10-architecture.md`,
`13-orchestrator-decisions.md`, `14-data-model.md`, `docs/lessons.md`; ran the suite against my
own template DB (`swenlly_tmpl_cr`); wrote throwaway probes against the real cluster to chase the
known `DROP DATABASE` hang and a suspected consent-confirmation race.

No new database was left behind and no shared-cluster destructive command was run. The
`swenlly_tmpl_cr` template DB I created is harmless to leave in place for a future reviewer to
reuse (`SWENLLY_TEST_TEMPLATE=swenlly_tmpl_cr npm test`).

---

## Must-fix

### M1 — `createTestDatabase().drop()` silently treats a failed `DROP DATABASE` as success, and this is a real, currently-firing bug, not a hypothetical
**File:** `apps/api/test/helpers/db.ts:96-99`
**Verified: reproduced.**

```ts
const dropped = await withDeadline(
  a.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`).then(() => true, () => true),
  DROP_DEADLINE_MS);
```

`.then(() => true, () => true)` maps **every** outcome — success, timeout, *and any genuine
Postgres error* — to `true`. The comment above it only reasons about the timeout case ("on a
timeout the server has almost certainly executed it anyway"); it does not mention that a hard
query **error** is swallowed identically.

That matters because `DROP DATABASE ... WITH (FORCE)` internally has to terminate every other
backend still connected to the target database, and doing that for a backend under a **different
role** requires the caller to hold `pg_signal_backend` (or be superuser). I checked the role grant
directly:

```
 rolname        | has_signal
----------------+-----------
 swenlly_owner  | f
 swenlly_app    | f
 swenlly_system | f
```

`swenlly_owner` — the role `drop()` runs `DROP DATABASE ... WITH (FORCE)` as — is **not** a member
of `pg_signal_backend`, and the test pool connections it needs to force out belong to
`swenlly_app`/`swenlly_system`, a different role. I reproduced this directly: a tight loop of
`createTestDatabase`-shaped setup/teardown cycles (20 concurrent pooled connections per iteration,
matching `rotation-concurrency.test.ts`'s shape) produced, on one iteration, the query error
`permission denied to terminate process` from the `DROP DATABASE ... WITH (FORCE)` call — exactly
when `db.close()`'s promise had resolved but the server had not yet fully reaped one of the
`swenlly_app` pool's connections before the DROP ran. `drop()` reports this as `dropped = true` (no
stderr line, nothing), and the throwaway database is never actually removed.

**This is not theoretical — it already happened, repeatedly, in this shared cluster.** Before I
started this review the cluster already had ~30 leftover `swenlly_t_*` databases from prior test
runs (visible via `SELECT datname FROM pg_database WHERE datname LIKE 'swenlly_t_%'`), consistent
with exactly this failure mode leaking a database every time it fires.

**Fix:** don't collapse success/timeout/error into one boolean. Distinguish:
- timeout → log and move on (current behavior, reasonable — the DROP probably completed server-side).
- a genuine query error → **log it distinctly** (at minimum), and ideally retry once after a short
  wait, since the error is a transient ordering artifact, not a real failure.

Separately, **grant `swenlly_owner` membership in `pg_signal_backend`** in `db/roles/roles.sql` (or
run the teardown DROP as a role that has it) so `WITH (FORCE)` can actually do its job against
`swenlly_app`/`swenlly_system` connections instead of failing closed on a permission check. This
is likely the single highest-leverage fix available for the "half the runs don't clean up" family
of symptoms, and it is a two-line change (`ALTER ROLE swenlly_owner ... ` + `GRANT
pg_signal_backend TO swenlly_owner`).

### M2 — The genuine multi-minute hang: reproduced, and a plausible mechanism identified with direct kernel-level evidence (root cause not fully closed — as `docs/lessons.md`/decision B6 already say)
**File:** `apps/api/test/helpers/db.ts` (`withDeadline`, `endOrDestroy`), `apps/api/src/db/pool.ts`
**Verified: reproduced. Mechanism: plausible, with first-hand kernel-state evidence.**

I reproduced the *exact* symptom described in the existing comment, independent of M1: a repro
script that opens a 20-connection `pg.Pool` against a throwaway DB (mirroring
`rotation-concurrency.test.ts`), ends the pool, opens a fresh admin client, and issues
`DROP DATABASE ... WITH (FORCE)` in a tight loop hung on one iteration. At the moment of the hang:

```
pg_stat_activity: pid 25949, swenlly_owner, state=idle, wait_event=ClientRead,
  query = DROP DATABASE IF EXISTS "swenlly_repro2_25706_9" WITH (FORCE), duration ≈ 2 minutes
```

— i.e. the **server** had already finished the DROP and gone idle waiting for the client's next
message, exactly as the existing comment reports. Inspecting the Node client process (`/proc/<pid>`)
at that moment:

- The main event-loop thread was blocked in `epoll_pwait` (`wchan: ep_poll`,
  `/proc/<pid>/task/<tid>/stack` showing `ep_poll → do_epoll_wait → __x64_sys_epoll_pwait`), with
  `/proc/<pid>/task/<tid>/syscall` showing **`timeout = 0xffffffff` (i.e. `-1`, block forever)**.
- `/proc/<pid>/fdinfo/<epoll-fd>` showed the client's socket fd **correctly registered** in that
  epoll instance with `events: 19` (`EPOLLIN | EPOLLPRI | EPOLLHUP`, no `EPOLLET`).

So the client's interest registration was correct, the server had genuinely already sent the
response, and the process was blocked indefinitely with a bounded-by-nothing `epoll_pwait`,
consistent with a **lost wakeup at the kernel/epoll layer for this specific socket**, not an
application bug. (Host is a virtualized/sandboxed kernel — `uname -r` reports `6.18.44-fc-v24`,
`hostname vm` — which is exactly the kind of environment where AF_UNIX-socket epoll edge cases
under rapid connect/close churn are plausible; I could not go further without kernel/strace
access I don't have here.) My own unrelated diagnostic syscalls against the process appeared to
coincide with it eventually unsticking — consistent with, though not proof of, the existing
comment's own theory ("an armed timer gives epoll a wake-up it otherwise never gets").

**This does not overturn `db.ts`'s existing mitigation** — the bounded deadline + socket-destroy is
the right shape for a bug like this, and B6's "accepted as bounded" call in
`13-orchestrator-decisions.md` is reasonable. Two things worth doing, not blocking:
1. Add a code comment cross-referencing this finding (kernel-level, not app-level) so a future
   engineer does not re-open the search for an application-side cause.
2. Try reproducing over TCP (`PGHOST=127.0.0.1`) instead of the Unix socket at `/tmp/pgsock` — the
   fixed test DB cluster only listens on Unix socket right now (`postgresql.conf`:
   `listen_addresses = 'localhost'` is commented out), so this is currently untestable without a
   config change, but it would cheaply confirm or rule out "Unix-domain-socket-specific" as part
   of the trigger condition, narrowing the search further than this review had budget for.

### M3 — A losing transaction in a concurrent double-confirm proceeds as if it had won, and can send a second welcome email and write a duplicate consent-granted audit row
**Files:** `apps/api/src/domain/consent/records.ts:89-101` (`confirmRecord`),
`apps/api/src/domain/subscribe/confirm.ts:108-149`
**Plausible — mechanism confirmed by direct reading of the trigger and the domain code; not
reproduced end-to-end under live worker concurrency.**

`confirmRecord` writes:

```sql
UPDATE consent_records SET state='confirmed', ...
 WHERE tenant_id=$1 AND id=$2 AND state='pending'
```

and the caller (`confirm.ts`) never inspects the row count. Two inbound "כן" replies to the same
subscriber, processed concurrently by two different worker processes (the queue is explicitly
designed for N concurrent workers via `FOR UPDATE SKIP LOCKED` — `jobs/queue.ts`'s own header —
so this is a real deployment shape, not a contrived one; two "כן" replies from the same person is
an entirely ordinary user action, e.g. once from a phone client and once from a resend), race like
this:

1. T1 and T2 both call `findLiveConsent` and both see the same `pending` record before either
   commits.
2. T1 commits: `confirmRecord` updates 1 row, `UPDATE subscribers SET status='ACTIVE'` succeeds
   (the `subscribers_guard_status` trigger finds a live confirmed consent record), welcome mail is
   enqueued.
3. T2, which was blocked on the row lock T1 held on the `consent_records` row, wakes up and
   re-evaluates `WHERE ... state='pending'` — now `false` (T1 already flipped it to `confirmed`) —
   so **T2's `confirmRecord` UPDATE affects 0 rows**. Nothing checks this.
4. T2 proceeds to `UPDATE subscribers SET status='ACTIVE' WHERE tenant_id=$1 AND id=$2`. I read
   the trigger source directly (`db/migrations/0005_subscribers_consent.sql:154-156`):
   ```sql
   IF NEW.status = OLD.status THEN
     RETURN NEW;
   END IF;
   ```
   Since the subscriber is *already* `ACTIVE` (T1's doing), this short-circuits **before**
   re-checking that a confirmed consent record actually exists for *this* attempt — it passes
   trivially. T2 therefore believes its own confirmation succeeded.
5. T2 writes its own `subscribe.confirmed` / `consent.recorded` **audit rows** (a second, spurious
   "granted" pair for one real confirmation event — this is the table `AC-S3`/`AC-F7`/the
   dashboard's "did the automation happen" timeline treat as ground truth), and calls
   `enqueueMail(..., { idempotencyKey: 'welcome:${subscriber.id}' })`.
6. That idempotency key only protects against a duplicate **enqueue while T1's welcome job is
   still `queued`/`running`** (`jobs_idempotency` is scoped to those two states — this exact
   caveat is already documented in `docs/lessons.md`'s 2026-09-08 "C2" entry about a *different*
   call site). If T1's welcome job has already completed by the time T2 reaches this line
   (plausible: T2 was sitting on a row lock, i.e. delayed relative to T1), T2's enqueue succeeds
   and **the subscriber receives a second welcome email** for one confirmation.

The `confirm.ts` file's own comment at the `already_active` branch ("Idempotent: a second 'כן'
must not produce a second welcome") states the intended invariant; this race is the case where two
"כן" replies race each other rather than one arriving after the other has already committed, so
the `subscriber.status === 'ACTIVE'` early-return guard never gets a chance to fire for the loser.

**Fix:** check the row count `confirmRecord` returns (already easy — Postgres reports it), and
have `confirm.ts` treat 0-rows-updated the same as "someone else won this race" (return
`already_active`/a no-op outcome, do **not** proceed to the subscribers UPDATE, the audit writes,
or the welcome enqueue). This is a small, local change: make `confirmRecord` return a boolean, and
gate the rest of the success path on it.

**Missing test:** nothing in `apps/api/test/acceptance/AC-S2.confirm.test.ts` exercises two
concurrent confirmations for the same subscriber (grepped for `concurrent`/`Promise.all` — no
hits). This is exactly the shape `AC-F6.rotation-concurrency.test.ts` already knows how to write
for the Sharing Engine (`Promise.all(range(20).map(...))` against a **real** committed-concurrency
database) — the same pattern applies here with two `handleConfirm` calls.

**Same pattern, lower severity, worth a one-line fix while touching this area:**
`apps/api/src/domain/subscribe/unsubscribe.ts:81-109` and
`apps/api/src/domain/dashboard/subscribers.ts:249-267` both guard on
`subscriber.status === 'UNSUBSCRIBED'` before enqueuing `unsubscribe_ack` with a **day-scoped**
idempotency key (`unsub-ack:<id>:<date>`) — the literal shape of pattern the lessons ledger already
flagged as ineffective once the first job of the day has completed. Two racing unsubscribe
triggers (e.g. a `+unsub-<token>@` reply landing at the same moment as an RFC 8058 one-click POST)
can, by the same mechanism as M3, both pass the status guard and both enqueue the ack once each is
past the point where the other's job has already finished. Impact is milder (a duplicate
"you're unsubscribed" mail, not a duplicate marketing touch), but it is the same missing-rowcount
class of bug and worth fixing at the same time.

---

## Suggestions (not blocking)

- **`apps/api/src/adapters/mailgun/inbound.ts`**: `decodeBody(req)` is called once inside
  `verifySignature` and again inside `parse` — the multipart body is parsed twice per request.
  Deliberate per the file's own comment ("kept separate so verifySignature and parse see identical
  bytes"), and at MVP volume this is not a real cost, but a `parse`-result cache keyed off the raw
  buffer would remove the duplication cheaply if it ever becomes visible in profiling. Low
  priority — flag only because a future engineer refactoring this file should know the double-parse
  is intentional, not an oversight, which the comment does already explain, so this is genuinely
  optional.
- **`apps/api/test/helpers/db.ts`**: the note explaining the DROP hang is excellent and should stay,
  but given M1/M2 above, it's worth updating it to note that at least one concrete contributing
  cause (the `pg_signal_backend` gap) *has* now been identified, so a future reader does not
  re-derive "root cause unknown" from scratch when only part of it still is.
- **`apps/api/src/domain/sharing/engine.ts`**: `MAX_ATTEMPTS = 8` bounds the fast-path retry loop
  per `grantShare` call. Under `AC-F6`'s 20-concurrent-grants/cap-10 scenario this is comfortably
  enough headroom (the test passes), but it's worth a one-line comment stating why 8 is enough
  relative to the worst-case number of rotations a single call could need to ride out, so a future
  change to the cap or the concurrency shape doesn't quietly make 8 too small (it would surface as
  a `RateLimitedError('grant_attempts_exhausted')`, which is a safe failure direction, just an
  opaque one to debug).

---

## Areas reviewed and found clean

- **`lib/hebrew.ts` / `domain/subscribe/hebrewConfirm.ts` (the D6 matcher).** Normalization order
  (strip quote/signature → lowercase → strip niqqud → strip bidi/invisible → strip non-word) is
  correct; the Hebrew-letter Unicode range `א-ת` correctly includes the five final-letter
  forms, so words ending ם/ן/ף/ך/ץ normalize correctly. The closed sets are genuinely closed (no
  substring/regex matching), unsubscribe is checked before affirmative as documented, and an
  all-quoted body correctly reduces to `''` → `unreadable`. No bug found.
- **`domain/sharing/engine.ts` / `db/repositories/sharing.ts` — the clock discipline specifically.**
  This is exactly the area the 2026-09-08 "share-pacing" lesson bit the team before. I checked
  every `now()` in `sharing.ts` against every place it's later compared: `granted_at` (compared by
  `countRecentShares` against the pacing window) is correctly written from the injected clock with
  an explicit comment citing the prior bug; the remaining `now()` calls (`activated_at`,
  `retired_at`, `last_share_at`, `copy_intents.updated_at`) are pure audit timestamps never
  compared against an injected-clock-derived window. Clean.
- **`jobs/queue.ts` — the lease + fencing token (E2/G7).** `complete`/`fail` both gate on
  `state='running' AND locked_by=$n`; `reapStale` is one atomic two-statement sweep (dead vs.
  requeued) with `attempts` preserved correctly across a reclaim so a crash-loop still terminates.
  `workerId = hostname():pid` is fine for the documented deployment shape (multiple worker
  *processes*, not concurrent workers sharing an id within one process). No bug found; matches the
  documented design exactly.
- **`domain/inbound/authGate.ts` / `rateGate.ts`.** The fail-closed DMARC gate matches §6.2
  literally — every non-`pass` verdict and any thrown exception fold into quarantine, no
  "unknown → allow" branch exists. The rate gate's scope keys correctly carry `tenant_id` so one
  tenant's breach cannot consume another's budget (the key, not a `WHERE` clause, is what enforces
  AC-I4's isolation, exactly as documented). C3's known limitation (per-file limiting keyed on
  token, not file id) is present and matches the recorded decision.
- **`http/routes/webhooks.inbound.ts` / `db/repositories/inbound.ts`.** Signature → freshness →
  parse → nonce claim → message-dedupe → enqueue all happen in the order and with the fail-closed
  status codes (404/401/200-on-replay) the architecture specifies; steps 5-7 are one transaction, so
  there's no window where the nonce is claimed but the job doesn't exist.
- **`domain/broadcast/send.ts` / `jobs/handlers/sendBroadcast.ts`.** Transaction boundaries are
  correct: `recordSend`/`recordSendFailure` write the recipient status update, the `outbound_sends`
  log row, and (on failure) the audit row all in the one transaction that follows the provider
  call, never before it. The at-least-once/bounded-duplicate-window tradeoff on a crash between
  provider-send and record-write is explicitly named in the file's own header rather than hidden.
  AC-B1's tenant isolation (`broadcast_recipients` FK composite on `tenant_id`, address overwritten
  from the subscriber row rather than trusted from the caller) matches the data-model doc.
- **`AC-I1.tenant-resolution.test.ts`** is a good example of the "assert the drop positively"
  discipline the task brief asked me to watch for — it explicitly checks for an `inbound.dropped`
  audit row and an `inbound_messages.status = 'dropped'` row, not just "nothing else happened",
  which is exactly what defends against a test that would pass equally well if the pipeline never
  ran at all.
- **RLS role separation.** `db/roles/roles.sql` correctly sets `NOBYPASSRLS` on all three roles;
  `config.ts` wires `DATABASE_URL`/`DATABASE_SYSTEM_URL` to distinct roles per §7.2; FKs from
  tenant-scoped tables to GLOBAL-class tables (`users`, `storage_accounts`) are correctly
  single-column (the composite-FK rule only applies *between two tenant-scoped tables*, per the
  data-model doc, and I found no violation of that narrower rule in the migrations).

---

## Verdict

**Approve-with-fixes.** M1 and M2 are test-infrastructure reliability issues, not product bugs —
M1 in particular is a concrete, already-reproducing bug (not hypothetical) that is cheap to fix and
is very likely responsible for a meaningful share of the leftover-database/flaky-teardown symptom
class the team has been fighting; it should be fixed before relying further on `npm run db:reset`
or a CI job that assumes the cluster stays tidy. M3 is a genuine, if narrow-window, product
correctness gap in the consent-confirmation path (a duplicate welcome email and a duplicate
"granted" audit entry under concurrent-worker double-confirmation) and should get the row-count
guard plus a concurrency test before this is called done; it does not violate any hard safety
invariant (no auto-subscribe-before-consent, no cross-tenant leak) but it does undermine the
explicit "a second כן must not produce a second welcome" invariant the code itself states as a
goal. Everything else reviewed — the Hebrew matcher, the Sharing Engine's clock discipline, the
job lease/fencing design, the auth/rate gates, and the inbound webhook transaction boundaries — is
correct, well-documented, and matches the design docs exactly; no further must-fix findings there.
