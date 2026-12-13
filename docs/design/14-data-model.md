# Data Model — Swenlly System 1

**Stage:** Step 3 — Build (data layer). **Owner:** database-engineer. **Date:** 2026-09-07.
**Status:** built and running. 28 tables, 97 indexes, 28 RLS policies, 9 forward-only migrations,
41 data-layer tests green against a real PostgreSQL 16 cluster.

**Binding inputs:** `10-architecture.md` §2/§4/§5/§7.2/§8/§9 · `13-orchestrator-decisions.md`
(A3, A4, A5, A7, D8, D12, ADV3, ADV4) · `01-prd-email-marketing.md` §7 and §9 · `lessons.md`.

**The one sentence this document exists to defend:** in a product where the interesting failure is
a *silently wrong success* — customer A's broadcast reaching customer B's subscribers, a broadcast
reaching an unconfirmed address, a file shared to a spoofed requester — the invariants belong in
the database, where forgetting them is impossible, not in application code, where forgetting them
is a Tuesday.

---

## 1. Where everything lives

```
scripts/db-up.sh · db-down.sh · db-reset.sh   local PostgreSQL 16 cluster, no Docker
scripts/migrate.ts                            numbered .sql runner, advisory-locked, checksummed
db/roles/roles.sql                            the three roles of §5
db/migrations/0001…0009_*.sql                 forward-only DDL
db/policies/rls.sql                           every ENABLE + FORCE + POLICY + GRANT, one file
apps/api/src/db/pool.ts                       withTenant() / withSystem() — the only connections
apps/api/test/arch/rls.test.ts                the RLS coverage gate
apps/api/test/integration/*.test.ts           isolation · invariants · rotation · retention
```

Run it: `npm run db:up` (cluster + roles + databases + schema), `npm run test:db`.
`npm run db:reset` destroys the cluster and rebuilds it from nothing — that is the command CI runs
and the one that proves the scripts are real.

---

## 2. The tables

**TENANT class** — `tenant_id NOT NULL`, RLS forced, one policy for `swenlly_app`, and
**`swenlly_system` holds no GRANT at all**:

| Table | Holds | Notes |
|---|---|---|
| `subscribers` | the list, with its consent state | state machine in §4 |
| `consent_records` | AC-S3 legal proof, on its own retention clock | §6 |
| `suppressions` | bounce / complaint / unsubscribe suppression | A7 encoded as a CHECK |
| `files` | canonical file identity + our own blob key | no provider URL, ever (ADV3) |
| `file_request_tokens` | the opaque token in `+file-<token>@` | revocable without touching the file |
| `requester_allowlist` | A3's allowlist | |
| `file_requests` | one row per inbound request; the A3 confirm loop; `recipient_refused_at` (0250, R18-1) stamps a per-recipient provider refusal and `recipient_refused_account_id` (0252, R19-1) names the refusing account, counted distinct per account for the repeated-refusal signal | DMARC-pass-only by CHECK |
| `public_links` | the filtered-internet lane's link | one active per file |
| `file_copies` | **the `share_map`** (PRD §8) | one ACTIVE per file, by index |
| `file_shares` | one grant per (copy, recipient) | AC-F7 read path |
| `copy_intents` | the AC-F6 idempotency key | `NULLS NOT DISTINCT` |
| `broadcasts` | composer state, lint and labelling gates | AC-B4 / AC-B6 |
| `broadcast_recipients` | the materialised send list | AC-S4 / AC-B1 |
| `delivery_events` | Brevo delivery / bounce / complaint | idempotent on the provider event id |

**DUAL class** — `tenant_id` nullable (the tenant is not known before resolution), RLS forced,
**two** policies: `tenant_isolation` for `swenlly_app` and `system_access` for `swenlly_system`:
`inbound_messages`, `inbound_quarantine`, `anomalies`, `audit_log`, `jobs`, `tenant_members`.

**GLOBAL class** — no tenant data, so no policy to write; isolation is by GRANT:
`tenants` (scoped on `id`, so it carries its own `tenant_self` policy), `storage_accounts`,
`users`, `sessions`, `password_reset_codes`, `webhook_nonces`, `rate_counters`,
`schema_migrations`.

Two things deliberately absent, and both are lessons obeyed rather than oversights:

- **`files` has no `zoho_public_url` and no `drive_file_id`.** `files.id` is the durable identity;
  `(storage_account_id, external_id)` is a resolvable location beneath it (ADV4). Broadcast bodies
  carry lane placeholders, not URLs (ADV3), so de-whitelisting Zoho is a registry change.
- **`storage_accounts` exists from migration 0002**, before a single file row can be written, so
  surviving a suspension is "insert a row and re-provision" rather than a migration (ADV4).

---

## 3. Multi-tenancy: forced RLS, and the two traps in it

`db/policies/rls.sql` applies, on every tenant-scoped table:

```sql
ALTER TABLE x ENABLE ROW LEVEL SECURITY;
ALTER TABLE x FORCE  ROW LEVEL SECURITY;      -- applies to the table owner too
CREATE POLICY tenant_isolation ON x FOR ALL TO swenlly_app
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
```

`app_current_tenant()` is `current_setting('app.tenant_id', true)` — NULL when unset, so the
comparison is NULL, so a forgotten `SET LOCAL` is a **zero-row** result and a **rejected** insert.
`swenlly_owner` gets no policy anywhere: the migration role cannot read tenant rows either, which
is why the isolation tests cannot pass by accident.

**The system role's boundary is a GRANT, not a policy.** `swenlly_system` — the role the webhook
handler and the queue run as, before any tenant is known — has privileges on the DUAL and GLOBAL
tables only. It cannot `SELECT` from `subscribers` or `files`; the attempt is
`42501 permission denied`, proved for all 14 tenant tables in `isolation.test.ts`. A bug in the
pre-resolution path is therefore *structurally* incapable of a cross-tenant read.

### Trap 1 — foreign keys bypass row security

PostgreSQL performs referential-integrity checks with the referenced table's owner rights and
**deliberately bypasses RLS**, so `REFERENCES files(id)` would resolve happily against a row the
policy hides. Every FK between two tenant-scoped tables is therefore **composite on `tenant_id`**
(which is why each parent carries a `UNIQUE (tenant_id, id)`), and
`arch/rls.test.ts` fails the build on any single-column FK between two such tables.

### Trap 2 — views run with owner rights

A view is executed as its **owner** unless created `WITH (security_invoker = true)`. Since
`swenlly_owner` owns the dashboard views, a default view would be a tunnel straight through every
policy. All four views (`v_subscriber_counts`, `v_broadcast_stats`, `v_file_recipients`,
`v_consent_proof`) set it, and the arch test fails on any view that does not.

### The connection API

```ts
await withTenant(tenantId, tx => …)   // swenlly_app;    BEGIN; SET LOCAL app.tenant_id; …; COMMIT
await withSystem(tx => …)             // swenlly_system; no tenant, no reach into tenant tables
```

The pools are not exported. `tenantId` is validated as a UUID and bound through `set_config($1,$2,true)`
— never interpolated. `SET LOCAL` is transaction-scoped, so it cannot leak across a pooled connection.

---

## 4. State machines

### Subscriber consent (AC-S1, AC-S2, AC-S6)

```
                 confirmed consent record exists
     ┌──────────────────────────────────────────────┐
     │                                              ▼
  PENDING ─────────────────────────────────────► ACTIVE
     │  │                                          │  │
     │  └────────────► BOUNCED ◄───────────────────┘  │
     │                   │                            │
     └──────────► UNSUBSCRIBED ◄──────────────────────┘
                     │      ▲
                     └──────┘  re-opt-in restarts at PENDING, never at ACTIVE
```

Enforced by `subscribers_guard_status`, a BEFORE INSERT/UPDATE trigger:

- **A subscriber is born PENDING.** Inserting `status='ACTIVE'` raises. Activation is a
  transition, so it cannot be smuggled past the checks below as an insert.
- **`→ ACTIVE` requires a live confirmed `consent_records` row** for that subscriber. This is
  AC-S1/AC-S2/AC-S4 in one place: "auto-add then confirm later" is not representable.
- **`→ ACTIVE` is refused when a permanent suppression covers the address** (A7): a complaint
  cannot be walked back by re-subscribing.
- **`ACTIVE → PENDING` is illegal.** Timestamps (`activated_at`, `unsubscribed_at`, `bounced_at`,
  `status_changed_at`) are set by the trigger, not by the caller.

`is_active` is a `GENERATED ALWAYS AS (status = 'ACTIVE') STORED` column — it cannot drift from
`status`, and it is what makes AC-S4 a foreign key (§5).

`consent_records.state` is `pending → confirmed → revoked`, with a CHECK that a `confirmed` record
carries its evidence: `confirmed_at`, `request_dmarc = 'pass'`, and under double opt-in a
DMARC-passing confirmation text too. A confirmation is itself a consent record, so it is held to
the same authentication bar as the request (architecture §6.2). One live confirmed record per
subscriber, by partial unique index.

`tenants.consent_mode` (AC-S6) is `double_opt_in | single_opt_in`, and per **D8** the app role
cannot move it — `tenants_guard_consent_mode` raises `42501` for `swenlly_app`, so weakening the
consent mode is support-assisted by construction.

### File copy (AC-F5, AC-F6, A5)

```
copy_intents:  provisioning ──► done          keyed (file_id, from_copy_id, reason) NULLS NOT DISTINCT
                    └────────► failed

file_copies:   provisioning ──► active ──► retired      retired = NO NEW SHARES (A5)
                    └────────► failed                   existing viewers keep working; nothing revoked
```

`file_requests`: `pending_confirmation → granted | denied | dropped`, with `trust_basis` in
`allowlist | subscriber | confirmed | policy_allow | unknown`.

### Broadcast

`draft → scheduled → sending → sent`, plus `paused`, `cancelled`, `failed`. Leaving `draft`
requires `lint_status <> 'unchecked'` (AC-B4) and all three labelling flags (AC-B6); entering
`sending`/`sent` requires `materialized_at`. All three are CHECK constraints.

---

## 5. How each acceptance criterion is enforced at the data layer

| AC | Mechanism | Kind | Test |
|---|---|---|---|
| **AC-S4** — no broadcast to a PENDING/unconfirmed address | `broadcast_recipients (tenant_id, subscriber_id, subscriber_is_active) → subscribers (tenant_id, id, is_active)`, the flag pinned `true` on insert by a trigger, `ON UPDATE CASCADE` back-propagating a later unsubscribe; plus a trigger requiring a live confirmed consent record and no suppression; plus a BEFORE UPDATE trigger refusing `→ sent` when the flag is false | composite FK + generated column + trigger | `invariants` 7–10 |
| **AC-B1** — A's broadcast can never reach B's subscribers | the same FK carries `tenant_id`, so a cross-tenant recipient is an FK violation *even though RI checks bypass RLS*; the recipient's address is overwritten from the subscriber row, so a caller-supplied address is ignored; RLS refuses the row anyway | composite FK + RLS + trigger | `isolation` 6–7 |
| **AC-D2** — a customer sees only their own data | forced RLS on all 20 policy-bearing tables; `swenlly_system` has **no GRANT** on the 14 tenant tables; views are `security_invoker`; no tenant set ⇒ zero rows and rejected inserts | RLS + GRANT | `isolation` 1–5, 8–9 |
| **AC-F6** — one new copy per intent, never overshoot | `file_copies_one_active` partial unique index (`WHERE state='active'`); `copy_intents_key` unique on `(file_id, from_copy_id, reason) NULLS NOT DISTINCT` — the `NULLS NOT DISTINCT` is what extends the key to the *first* copy; `pg_advisory_xact_lock(hashtextextended('swenlly.share:'||file_id,0))` serialising rotation | partial unique index + unique key + advisory lock | `invariants` 12–13, `rotation-concurrency` (20 concurrent grants, cap 10 ⇒ exactly 2 copies, 1 intent, **1** provider `copy()` call, max concurrency 1) |
| **AC-F7** — every share decision audited and queryable as "who has received this file" | `audit_log`, append-only by trigger **and** by the absence of UPDATE/DELETE grants, carrying `actor_email`, `dmarc_result`, `trust_basis`, `file_id`, `tenant_id`, `occurred_at`; `audit_log_by_file` partial index; `v_file_recipients` joins `file_shares → files → file_copies → file_requests` | append-only table + index + view | `invariants` 17, `arch` 9 |

Additional guards that fell out of the same discipline: a `file_requests` row cannot exist unless
`dmarc_result = 'pass'` (AC-I2/AC-F3 fail-closed at the storage layer); an `unknown` requester can
never be in the `granted` state (A3); a `complaint` suppression that is not permanent is
unrepresentable (A7); `file_shares_once` makes a repeat request an idempotent no-op (AC-F5);
a PENDING subscriber row without a purge deadline is unrepresentable (AC-S5).

---

## 6. Retention (A4 / F4), as executable SQL

Two clocks, one short and one long, both in `0009_retention.sql`:

| What | Column | Default | Function | Runs as |
|---|---|---|---|---|
| unconfirmed sign-ups | `subscribers.pending_expires_at` | 7 days | `purge_expired_pending_subscribers()` | `swenlly_app`, per tenant |
| raw inbound content | `inbound_messages.purge_after` | 14 days | `purge_expired_raw_inbound()` | `swenlly_system` |
| consent evidence | `consent_records.retain_until` | **7 years** (F4, a legal answer) | `purge_expired_consent_records()` | `swenlly_app`, per tenant |
| replay nonces | `webhook_nonces.seen_at` | 600 s | `purge_expired_webhook_nonces()` | `swenlly_system` |
| rate windows | `rate_counters.window_start` | 1 day | `purge_old_rate_counters(interval)` | `swenlly_system` |

Three properties worth stating, because they are where this normally goes wrong:

1. **The consent-bearing text is copied, not referenced.** `consent_records.request_raw_text` and
   `confirmation_raw_text` hold their own copies, so the short-TTL purge of `inbound_messages`
   cannot destroy the AC-S3 proof. The two requirements only *looked* contradictory.
2. **Purging raw inbound keeps the row skeleton** — id, provider message id, recipient, verdicts,
   timestamps — and nulls the body. That preserves the
   `(provider, provider_message_id, recipient)` uniqueness, so a very late provider retry still
   cannot replay a subscribe or a file share after the body is gone.
3. **Consent evidence is never purged out from under an ACTIVE subscriber**, whatever the clock
   says: the delete is conditional on the subscriber no longer being ACTIVE. Otherwise a retention
   job would silently disarm the AC-S4 guard.

`purge_after` and `retain_until` are `NOT NULL`: a row cannot escape retention by omission.

---

## 7. Indexes, and why each one exists

Only the non-obvious ones; the rest are FK and PK support.

| Index | Query it serves |
|---|---|
| `subscribers_sendable (tenant_id, email) WHERE status='ACTIVE' AND NOT is_test` | broadcast materialisation, the hot path, with D12's test rows already excluded |
| `subscribers_ttl (pending_expires_at) WHERE status='PENDING'` | the AC-S5 purge sweep |
| `file_copies_one_active (file_id) WHERE state='active'` | **the invariant**, and the fast path's lookup |
| `file_shares_once (copy_id, recipient_email)` | **the invariant**, and the idempotent re-request |
| `file_shares_by_file (tenant_id, file_id, granted_at DESC)` | AC-F7 "who has received this file" |
| `copy_intents_key (file_id, from_copy_id, reason) NULLS NOT DISTINCT` | **the invariant** |
| `jobs_ready (run_after, id) WHERE state='queued'` | `FOR UPDATE SKIP LOCKED` claim |
| `jobs_idempotency (kind, idempotency_key) WHERE …state IN ('queued','running')` | enqueue-once |
| `anomalies_open_key (tenant_id, kind, scope_key) NULLS NOT DISTINCT WHERE acknowledged_at IS NULL` | collapses a request bomb into one dashboard row (AC-I4 + AC-D1) |
| `inbound_messages (provider, provider_message_id, recipient)` | AC-I3 message-level idempotency |
| `delivery_events (provider, provider_event_id)` | AC-B5 webhook-retry idempotency |
| `audit_log_by_file (tenant_id, file_id, occurred_at DESC) WHERE file_id IS NOT NULL` | AC-F7 |
| `rate_counters` PK `(scope_key, window_start)` | the AC-I4 `INSERT … ON CONFLICT … RETURNING count` |

Indexes were derived from the query patterns in architecture §2/§4/§6, not sprinkled: there is no
index on a column nothing filters by. **Caveat for the backend:** these are the paths I could
derive from the design. When the repositories exist, re-check with `EXPLAIN` and tell me what I
missed — particularly on the dashboard timeline (AC-D1), which is the one read path whose shape is
still a UX question rather than a settled query.

---

## 8. Notes and caveats for the engineers who build on this

- **Every write goes through `withTenant()` or `withSystem()`.** There is no third way, and
  `db/pool.ts` does not export a pool. A repository that needs a raw connection is a design smell,
  not a missing feature.
- **Insert consent before you activate.** The order is: PENDING subscriber → consent record
  (`pending`) → confirmation → consent record `confirmed` → `UPDATE subscribers SET status='ACTIVE'`.
  Activating first raises `23514`.
- **Do not set `broadcast_recipients.email` or `subscriber_is_active`.** The trigger overwrites
  both. Pass the `subscriber_id` and let the database decide who that is.
- **Rotation must take the advisory lock inside the same transaction as the swap.** The lock is
  transaction-scoped (`pg_advisory_xact_lock`), so it is released on commit, rollback *or crash* —
  there is no leak path. Set `lock_timeout` on that transaction; the architecture's 15 s is a
  sensible default. The fast path takes no lock.
- **`soft_threshold` is headroom, never a ceiling.** The reactive `ShareQuotaExceededError` branch
  is the real mechanism; the schema is correct with `soft_threshold` NULL everywhere.
- **A retired copy is never revoked** (A5). `file_shares.revoked_at` exists for an explicit revoke
  and must stay NULL during rotation.
- **`tenants` and `storage_accounts` are written by the platform role, not by tenants.**
  `swenlly_app` cannot create a tenant (its own `WITH CHECK` would have to know the new id first),
  and `swenlly_owner` has no policy — so provisioning is `withSystem()`, deliberately.
- **`users`/`sessions` are readable only by `swenlly_system`.** Dashboard identity is resolved
  pre-tenant; if a screen needs a user's display name, get it during session resolution rather
  than granting `swenlly_app` access to a table with no tenant column.

### What I did not verify

- **No `EXPLAIN`-based tuning.** There is no production data and no repository layer yet, so index
  choices are derived from the designed access paths, not measured. First real dataset, re-check.
- **No partitioning, and none needed at MVP volume.** `inbound_messages`, `audit_log` and
  `delivery_events` are the tables that will grow monotonically; when they do, they partition by
  month on `received_at` / `occurred_at`, and the retention functions become `DROP PARTITION`.
  Deliberately not built now.
- **`citext` for email addresses** is right for comparison and wrong for the local-part in RFC
  pedantry (local parts are technically case-sensitive). Every real provider treats them
  case-insensitively; the alternative silently creates two subscribers for `A@x` and `a@x`, which
  is a much worse failure at ₪1,000 a message. Choice made deliberately.
- **`swenlly_owner` is locked out of tenant data by FORCE RLS.** That is intended, and it means any
  future support or backfill script must pick a tenant like everyone else. If a legitimate
  cross-tenant maintenance need appears, it should get its own role and its own reviewed policy —
  not a `BYPASSRLS` flag on an existing one.
- **Row-level encryption of PII is not implemented.** Subscriber addresses and consent text sit in
  plaintext columns behind disk encryption and RLS. Flagged to **appsec-engineer**: Amendment 13's
  security duty is live (registration is not — `lessons.md`, Advisor), and column-level encryption
  of `consent_records.*_raw_text` is the obvious candidate if they want one. It is additive.

## Addendum (R18-4, migration 0251): `storage_accounts` transitions are enforced by a trigger

`storage_accounts_guard_transition` (BEFORE UPDATE, every role) rejects an illegal `status` change and
the replacement of a sticky `last_error_code = 'storage_quota_exceeded'` outside the three entitled
paths (`swenlly.quota_clear` = `probe` | `write` | `operator`). Legal transitions:
`active -> degraded|revoked|retired|suspended`; `degraded -> active|revoked|retired|suspended`;
`suspended -> active|retired|revoked`; `revoked -> retired`; `retired ->` nothing. `last_error_detail`
(text) keeps the newer code a sticky writer would have stored. `swenlly_app`'s column UPDATE grant is
`status, disconnected_at, last_verified_at, last_error_code, last_error_at, last_error_detail`.

