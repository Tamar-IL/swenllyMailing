# Deploy — Swenlly System 1

**Stage:** Cross-cutting, written against Critic Round 9 finding **S-2** ("no deploy story;
`PROVIDER_BLOB=s3` throws, so production would run the canonical file bytes on a container's
local disk"). **Owner:** devops-engineer. **Date:** 2026-09-09.

**What this document does NOT do:** it does not relitigate architecture §7 (config/secrets/
environments/boot) or §1 (stack). It states the deploy shape those sections imply, what was
verified about it in this build environment (no Docker daemon, no live providers, one sandboxed
Postgres cluster), and what is not yet true and must not be assumed true. Everything below is
either read directly from code (cited) or produced by a command actually run — see the devops
report for the full transcript.

---

## 1. The shape: one image, two roles, one Postgres

```
                    ┌──────────────────────────┐
   HTTPS  ────────▶ │  container, ROLE=web      │ ───┐
                    └──────────────────────────┘    │
                                                       ├──▶ PostgreSQL 16 (the only
                    ┌──────────────────────────┐    │     stateful dependency)
   (no inbound) ──▶ │  container, ROLE=worker   │ ───┘
                    └──────────────────────────┘
```

- **One Docker image** (`Dockerfile`, repo root), built once per release. `ROLE=web | worker |
  both` (architecture §1, §7.4) is read at boot by `apps/api/src/app.ts`'s `listen()` — the same
  object graph is built regardless of `ROLE`; only what *starts* differs. There is no separate
  worker image or worker-specific build step. `ROLE=both` is fine for a single-instance
  deployment or local smoke; **run `web` and `worker` as separate replica sets once either needs
  to scale independently** — a hot inbound tenant should not compete with dashboard requests for
  the same event loop, and a stuck broadcast send should not hold up `/healthz`.
- **One PostgreSQL 16**, managed (RDS/Cloud SQL/etc. — not specified further here; out of scope
  per architecture §10.3, "hosting... → devops-engineer" is this document, but *which* managed
  provider is a founder/infra decision, not an architectural one). It is genuinely the only
  stateful dependency the app needs at runtime — no Redis, no message broker (architecture §1's
  Postgres-backed job queue).
- **Secrets via environment variables only** (architecture §7.3): nothing provider-credential-
  shaped lives in Postgres for the MVP. Inject via the host's secret manager; `.env` is
  git-ignored and never the source of truth outside a developer's own machine.
- **Migrations run from the same image**, as a one-off command before the new release's
  containers start serving: `node_modules/.bin/tsx scripts/migrate.ts` (or `npm run db:migrate`)
  against `DATABASE_OWNER_URL`. `scripts/migrate.ts` is forward-only, checksummed, and advisory-
  locked (safe to run from multiple release pipelines racing; the second one waits and no-ops).
  **Never run `db:reset` against a real database** — that script is a destructive dev/test
  convenience only.

### Runtime image note: why it ships `tsx`, not compiled JS

`tsconfig.json` sets `noEmit: true` and every source file imports its siblings with an explicit
`.ts` extension (e.g. `from '../db/pool.ts'`) — there is no compiled-JS build step in this repo
at all; `tsc` is a type-checker only. `npm start`/`dev`/every test lane already run the API via
`tsx`. The Dockerfile therefore ships `tsx` in the runtime image and runs
`tsx apps/api/src/main.ts` — the same command every other environment uses, not a shortcut.
Because of this, `tsx` was reclassified from `devDependencies` to `dependencies` in
`package.json` (a one-line, verified-safe change — see the report) so `npm ci --omit=dev` in the
runtime stage keeps it. The dashboard is the one thing that *is* a build artifact: `apps/web`
is `vite build`'t in a separate builder stage and only `apps/web/dist` is copied into the
runtime image, matching `apps/api/src/app.ts`'s `webRoot` resolution.

---

## 2. The blob store gap this document was written to name — CLOSED (S-2)

**Update (deploy-readiness pass, 2026-09-10): `adapters/blob-s3/` now exists.
`PROVIDER_BLOB=s3` is a real, working adapter, not a refusal-to-boot placeholder.** The rest of
this section is left intact below because the REASONING for why `fs` is unsafe in production is
unchanged and still worth reading before choosing a `PROVIDER_BLOB` value — only the "it is
unbuilt" conclusion at the end has changed. What is new:

- **In-house SigV4 signing** (`adapters/blob-s3/sigv4.ts`) — no AWS SDK dependency, by design
  (architecture §1's "keep the dependency surface small"): the SDK's client pulls a large tree
  (credential providers, retry middleware, its own HTTP stack) to sign four HTTP verbs against
  one static credential set. The signer is independently tested against published SigV4 test
  vectors — see that file's header for how those vectors were verified (a third-party mirror of
  the classic fixture turned out to be corrupted; the vectors actually used were cross-derived by
  hand AND against the established `aws4` reference implementation, and only agreeing values kept).
- **Any S3-compatible endpoint**, not just AWS — `BLOB_S3_ENDPOINT` is a full origin;
  `BLOB_S3_FORCE_PATH_STYLE` switches virtual-hosted vs. path-style addressing for self-hosted
  stores (MinIO, etc.).
- **Same key layout as `fs`**: `sha256/<64-hex-digest>`, content-addressed, no tenant segment —
  `BlobRef`/`BlobStorePort` carry no tenant concept at all (`ports/types.ts`), so there is nothing
  to prefix; tenant access is gated by RLS on `files`/`file_copies`, never by the blob key.
- **Fails fast exactly like every other live provider mode**: `PROVIDER_BLOB=s3` without all five
  `BLOB_S3_*` vars refuses to boot with a clear message (`config.ts`'s `LIVE_CREDENTIALS.s3`) —
  never a silent fallback to `fs`, which is the failure this whole section exists to prevent.
- **Tested against a fake S3 server**, not only mocked — `test/helpers/fakeS3Server.ts`
  speaks enough of the S3 REST API to verify a real SigV4 signature and serve PUT/GET/HEAD/DELETE,
  and `test/contract/blob-store.contract.test.ts` runs the SAME port-level behavioral suite
  against `fs`, the in-memory fake, and this fake S3 server — one shared contract, three adapters.
- **Not yet exercised against a real S3 bucket or a real MinIO instance** — no network egress to
  either exists in this build environment. Treat the first real deploy against a live bucket as
  the remaining unverified step, the same caveat §7 already applies to the Dockerfile/CI story.

**`PROVIDER_BLOB=fs` (filesystem) is still not production-durable, and running it in production
would still be the *opposite* of what the architecture built it for** — the reasoning below is
unchanged; only "there is no alternative yet" is no longer true.

Architecture §3.1 is explicit about why a `blob-store` port exists at all: Google Drive and Zoho
WorkDrive are *delivery channels, not the system of record* — the platform keeps its own
canonical copy of every file's bytes specifically so that a Google/Zoho account suspension is a
"re-provision from our own bytes" operation instead of the extinction event named in
architecture §10.2 ("Central-account single point of failure... one Google or Zoho suspension is
a platform-wide outage"). That property depends entirely on the canonical bytes living somewhere
that survives a container being destroyed and recreated. **A container's local disk does not
survive that** (a redeploy, an autoscaler replacing an instance, a crash-restart onto different
underlying storage all lose it) — so `PROVIDER_BLOB=fs` in production silently converts the
architecture's answer to central-account extinction into a second, *more fragile* single point
of failure than the one it was built to route around, and the operator would have no signal that
happened until the day it mattered.

**Before this pass**, `apps/api/src/composition.ts` threw a `ConfigError` —
`PROVIDER_BLOB=s3 is not implemented yet (architecture §3.1, Phase 5)` — rather than silently
falling back to the filesystem adapter, which was the right interim behavior but left production
with only `fs`. It now builds the real adapter instead:

```ts
const blobStore =
  config.providers.blob === 'fs' ? createFsBlobStore(config.blobFsRoot)
  : config.providers.blob === 'memory' ? createFakeBlobStore({ scenario })
  : createS3BlobStore({
      endpoint: config.blobS3.endpoint!, region: config.blobS3.region!, bucket: config.blobS3.bucket!,
      accessKeyId: config.blobS3.accessKeyId!, secretAccessKey: config.blobS3.secretAccessKey!,
      forcePathStyle: config.blobS3.forcePathStyle,
    });
```

(The `!`s are the `LIVE_CREDENTIALS.s3` fail-fast guarantee made visible, not an unchecked
assumption — `parseConfig` has already refused to boot if any of the five is missing.)

**Consequences for go-live, updated:**

- **`PROVIDER_BLOB=s3` is now the production default this document recommends.** Set the five
  `BLOB_S3_*` vars (`docs/30-runbook.md` §1's new "S3-class blob store" section) against a real
  bucket (AWS or any S3-compatible store) before the first non-founder customer's file is
  uploaded.
- `PROVIDER_BLOB=fs` (pointed at a durable, backed-up, multi-AZ-replicated volume — see §4) is
  still an acceptable **interim/staging** choice, never a production default, for exactly the
  reasoning above.
- **What is still not verified: a real S3 bucket, or a real self-hosted S3-compatible instance.**
  No network egress to either exists in this build environment — the adapter's request-building
  is proven against a fake S3 server that verifies the SigV4 signature and the port CONTRACT is
  proven identically across `fs`/memory/S3 (`test/contract/blob-store.contract.test.ts`), but "a
  real bucket accepts these exact requests" is, like the Phase-9 provider list in architecture
  §3.4, a live-credential-only fact. Treat the first real deploy against a live bucket as the
  remaining unverified step, the same caveat §7 already applies to the Dockerfile/CI story.

---

## 3. Environments and the config fail-fast contract

`apps/api/src/config.ts` is the **only** reader of `process.env` (lint-enforced), one Zod
schema, validated once at boot — **the process refuses to start** rather than run half-
configured. Two rules from that file matter operationally:

1. **`NODE_ENV=test` rejects every live provider mode** (`mailgun`, `brevo`, `gdrive`, `zoho`,
   `s3`) outright — a test run can never reach a real provider or a real blob backend, by
   construction, not by convention.
2. **`NODE_ENV=production` adds its own extra fail-fast checks**, beyond "is this var present":
   - `SESSION_SECRET` must not still be the `development-...` default.
   - `INBOUND_WEBHOOK_PATH_SECRET` and `DELIVERY_WEBHOOK_PATH_SECRET` must not still be the
     `dev-inbound-hook` / `dev-delivery-hook` defaults — each must be a real random value (the
     32-byte unguessable-path control from architecture §6.1 step 7 only works if the value is
     actually secret).
   - `PROVIDER_SCENARIO` is rejected outright (a test affordance would otherwise be a remote
     failure-injection knob in production).
   - **`MAILGUN_INBOUND_AUTHSERV_ID` must be present in the *raw* environment**, not merely
     resolvable from its schema default (`mx.mailgun.org`). This is the RT-01 amendment
     (architecture §6.2): the config schema default exists for dev/test convenience, and without
     this explicit-in-production check the whole point of the authserv-id comparison — an
     operator confirming the value they are trusting — could never actually be exercised. An
     operator must type this value into the production environment even though it happens to
     match the schema default; **do not treat "it already has a default" as "nothing to set
     here."**

   These are all enforced today, in this build, and CI's `boot-check.sh` step exercises every one
   of them (`NODE_ENV=production` boot with deliberately-non-default secrets — see §7).

**A fifth production interlock, `INBOUND_AUTHRESULTS_VERIFIED`, is in `config.ts` (fix round 2) and
defaults to `false` — under which the auth gate grants no `pass` at all and every inbound message
quarantines as `authresults_unverified`.** It is flipped only after the live capture in
`docs/30-runbook.md`. Per
`docs/design/13-orchestrator-decisions.md` Round 9 (finding C-1) and the RT-01 amendment in
architecture §6.2, whether Mailgun's inbound payload actually lets the auth gate tell its own
computed DMARC result apart from a sender-forged one is a fact **only a live payload can
settle** (RFC 8601 §5 implies a receiver strips a prior `Authentication-Results` header bearing
its own id; this is unverified for Mailgun specifically). The fix makes that unverified
assumption a **fail-closed interlock in code, off by default**: until an operator has captured a
real Mailgun payload containing a sender-injected `Authentication-Results` header claiming the
platform's own authserv-id and confirmed Mailgun strips or ranks it below the provider's own
computed result, the auth gate **cannot grant `pass` at all** — every inbound message
quarantines. **This means: do not flip `PROVIDER_INBOUND=mailgun` into production and expect
subscribe/file-request/unsubscribe to work until `INBOUND_AUTHRESULTS_VERIFIED` has been
deliberately turned on by an operator who has done that live capture.** This is not a
configuration nicety — it is the load-bearing control the whole inbound pipeline's trust
boundary rests on (architecture §6.2, §0 point 3: "the interesting failure is not a crash — it
is a silently wrong success"). Confirm the exact env var name and the operator procedure against
the runbook once the fix round lands; this document names the interlock so it is not lost
between now and then.

| Env | Providers | Notes |
|---|---|---|
| `test` | all fake, always (schema-enforced) | ephemeral DB per test file, from a migrated template |
| `development` | fake by default, any one switchable to live | local `pg_ctl` cluster |
| `staging` | live, separate Mailgun domain / Brevo sender / Drive folder / Zoho team folder | where Phase 9's contract tests run against real providers |
| `production` | live | managed Postgres, PITR backups; `PROVIDER_BLOB=s3` (§2 — the adapter now exists; `fs` is interim/staging only) |

---

## 4. Backups

Two things need a backup story; nothing else in this architecture holds state that outlives a
container:

1. **PostgreSQL.** Standard managed-Postgres continuous backup / point-in-time recovery. This is
   where everything durable actually lives today: tenants, subscribers, consent records
   (`consent_records` — the legal proof of opt-in, retained per `CONSENT_EVIDENCE_RETENTION_YEARS`,
   default 7 years), the audit log, `file_copies`/`file_shares` (the Sharing Engine's source of
   truth — architecture §4.1 is explicit that the Drive folder is never enumerated to answer a
   question, so a lost `file_copies` row is a lost answer even if the Drive file itself still
   exists), and `jobs` (queued work — a restore mid-broadcast will re-run whatever was
   `queued`/`running`; handlers are written idempotent for exactly this reason, architecture §1).
2. **The blob volume**, *only while `PROVIDER_BLOB=fs` is in use* (§2). `BLOB_FS_ROOT` (default
   `.tmp/blobs`, config `blobFsRoot`) is where `adapters/blob-fs/blobStore.ts` writes
   content-addressed files at `sha256/<64-hex-digest>` — verified by reading that adapter
   directly. In any deployment still on `fs`, mount this at a durable, snapshotted volume (not
   ephemeral container storage) and back it up on the same cadence as Postgres, because
   `files.blob_key`/`files.sha256` rows in Postgres are meaningless pointers without the bytes
   they point at, and vice versa — **the two backups are only useful together, and a restore
   that brings one back without the other is a silent data-loss bug**, not a successful restore.
   Once the S3 adapter ships, this whole point becomes "rely on the object store's own
   durability/versioning" and the fs-specific backup requirement goes away.

Nothing else needs backing up: fakes/scenarios are test-only, sessions are ephemeral and
revocable (architecture §7.1), and provider credentials live only in the secret manager.

---

## 5. Background work: the worker, the four purge jobs, and the reaper

`ROLE=worker` (or `both`) starts `jobs/worker.ts`'s loop, which claims batches from the Postgres-
backed `jobs` table (`FOR UPDATE SKIP LOCKED`) and runs whichever handler matches
`job.kind`. Every handler below is registered in `apps/api/src/app.ts`'s `handlers` map and
therefore *runs* correctly when a matching job is queued — verified by reading `app.ts` directly.

**The stale-job reaper is not a separate job.** It runs at the top of every worker tick
(`jobs/worker.ts`'s own header comment: *"a reaper that is itself a queued job cannot reclaim
itself, and the one job you most need after a crash is the one you would have lost"*) and
reclaims any `running` job whose lease (`locked_at`) is older than `JOB_STALE_AFTER_MS` (default
900 000 ms = 15 minutes, deliberately matching `BROADCAST_STALE_SENDING_MINUTES` — the two
windows describe the same worst case, per `config.ts`'s own comment). **This means: at least one
`ROLE=worker`/`both` process must be running, ticking, for stuck jobs from a crashed worker to
ever be reclaimed** — a deployment that scales `worker` replicas to zero during a quiet period
leaves any lease from the last crash stuck until a worker restarts.

The purge jobs (`jobs/handlers/purge.ts`), each a thin wrapper around a SQL definition of
"expired" in `db/migrations/0009_retention.sql` (or, for the fifth, `0122_jobs_retention.sql`):

| Job kind | Sweeps | Window (config) |
|---|---|---|
| `purge_pending_subscribers` | PENDING subscriber rows past their double-opt-in TTL | `PENDING_SUBSCRIBER_TTL_DAYS`, default 7 |
| `purge_raw_inbound` | raw inbound message bodies (not consent evidence) | `RAW_INBOUND_TTL_DAYS`, default 14 |
| `purge_webhook_nonces` | the replay-protection nonce table | `WEBHOOK_NONCE_RETENTION_SECONDS`, default 1500 |
| `purge_outbound_sends` | the AC-S4 send log, tenant-scoped | `OUTBOUND_SENDS_TTL_DAYS`, default 400 |
| `purge_jobs` | terminal (`done`/`dead`) rows in `jobs` itself — the fix-round-4 gap (`docs/progress.md`) | `JOBS_TTL_DAYS`, default 30 |

**Scheduling (closed in fix rounds 2 and 4):** the worker's `tick()` enqueues all five purge kinds
once per `PURGE_INTERVAL_MS` window (default 1 h), beside the stale-job reaper and for the same
reason — a scheduler that is itself a queued job cannot recover from the crash it exists to
survive. Once-per-window is a database property: migration `0100` adds a unique index over
`window-*` idempotency keys with **no state predicate**, so a completed run cannot be re-enqueued
in the same window and concurrent workers enqueue once. A `ROLE=worker` (or `both`) process must
therefore be running for retention to happen; a `web`-only deployment does **not** purge.

**`purge_jobs` and the `window-*` guarantee, together (migration 0122):** `purge_jobs` is itself
one of the five kinds whose OWN scheduling row is `window-*`-keyed, and it deletes rows from the
very table that carries every OTHER kind's `window-*` rows too — including its own. Deleting the
wrong one would silently re-open a window migration 0100 closed. The SQL function reinterprets
each `window-<n>` row's implied time using the CURRENT `PURGE_INTERVAL_MS` rather than trusting
`completed_at` alone: if an operator later RAISES `PURGE_INTERVAL_MS`, the same `n` reinterpreted
under the larger interval reads as more recent, which is exactly the direction that keeps the row
alive until the point the scheduler could have recomputed `n` again has safely passed. Lowering
the interval needs no such protection — a finer window index only ever races forward past old
values, never back into them. See the migration's header for the full argument.

**Tenant onboarding (closed in fix round 2):** `scripts/create-tenant.ts` (operator CLI) and
`domain/tenant/provision.ts#provisionTenant` create the tenant, its `storage_accounts` linkage and
owner user, validate the slug against the reserved-word and collision rules (migrations `0060`,
fix round 3a), and call the inbound port's `ensureRoute` so `cust-<slug>+…@` exists at the
provider. `seed-dev.ts` uses the same path. Self-serve signup is not built; the CLI is the MVP
onboarding surface.

---

## 6. `TRUST_PROXY` — the one topology fact this process cannot verify about itself

`config.ts`'s `TRUST_PROXY` (env `TRUST_PROXY`, default **`false`**) controls whether Fastify
reads `X-Forwarded-For`/`X-Forwarded-Proto` as the client's real address (`http/server.ts`,
`trustProxy: config.trustProxy`). Both the config schema's own comment and
`apps/api/src/http/ipGate.ts`'s header comment are explicit about why this is opt-in rather than
the previous hard-coded `true`:

> Correct **only** when every hop between the internet and this process is a proxy **we control**
> that **overwrites** `X-Forwarded-For` rather than appending-and-forwarding whatever the client
> sent. If `TRUST_PROXY=true` and this process is ever reachable through any path that does
> *not* satisfy that — a misconfigured LB, a debug port, a second ingress someone added later —
> a client can set `X-Forwarded-For` itself and mint a fresh rate-limit bucket on every request
> against `ipGate.ts`'s per-IP login/reset throttle.

**What this means for the deploy topology, stated as a checklist rather than a claim:**

- Set `TRUST_PROXY=true` **only** once you have verified — not assumed — that every network path
  reaching this process is fronted by a load balancer/CDN that overwrites (not appends-to)
  `X-Forwarded-For`. Most managed LBs (an ALB, a CDN edge in "origin" mode) do this correctly by
  default; a raw TCP passthrough or a proxy in "transparent" mode typically does not.
- **The per-IP gate is defence-in-depth, not the load-bearing control either way** —
  `ipGate.ts`'s own comment names the actual authoritative controls: the per-account lockout
  (`users.locked_until`, DB-resident) and the per-reset-code attempt burn (`MAX_CODE_ATTEMPTS`).
  Both are IP-independent. Getting `TRUST_PROXY` wrong degrades a secondary control, not the
  primary one — worth knowing before treating this as a launch blocker on its own, though it
  should still be verified once, deliberately, and recorded in the runbook rather than left as
  an assumption.
- This is also **not** the control that matters for the inbound-mail trust boundary
  (`readAuthResults`/the DMARC gate, architecture §6.2) — that boundary is about the *mail*
  provider's payload, not the *HTTP* client's address, and is unaffected by `TRUST_PROXY` either
  way.

---

## 7. What CI proves before any of this ships (and what it does not)

`.github/workflows/ci.yml` runs, on every push and PR, against a real **Postgres 16 service
container reached over TCP** (`POSTGRES_HOST_AUTH_METHOD=trust`, so the app/system/owner roles —
which architecture §5 requires to carry no password of their own — connect the same way over TCP
in CI as they do over the trust-auth unix socket in local dev/test): apply
`db/roles/roles.sql`, create + migrate a CI-only template (`swenlly_tmpl_ci`), then
`typecheck` → `test:unit` → `test:db` → `test:ac` → `test:web` → `web build` →
`scripts/boot-check.sh` against a freshly seeded database, `NODE_ENV=production`. The boot-check
log and a count of any leaked `swenlly_t_*` throwaway test databases are uploaded as artifacts
on every run, pass or fail, so a hung teardown (see the DROP DATABASE note in
`apps/api/test/helpers/db.ts`) is visible even when the exit code alone would not show it.

**`scripts/ci-local.sh` mirrors that workflow step for step**, so a CI failure is reproducible on
a laptop with the identical commands against the identical *kind* of database — a real TCP
Postgres, not the pg_ctl/unix-socket cluster the inner dev/test loop uses. It was run for real,
twice, in this build environment, then a THIRD time in fix round 6C — this time genuinely over
TCP (the long-standing caveat below, "no TCP-reachable Postgres 16 exists in this build
environment", no longer holds — see the update in place of it):

- **Against the environment's own reachable path** (the shared cluster's unix socket, since —
  see below — no TCP Postgres was reachable here) — **807/807 tests passed across all four
  lanes** (`test:unit` 262, `test:db` 139, `test:ac` 294, `test:web` 112), `typecheck` clean,
  `web build` succeeded, and `boot-check.sh` passed all 22 of its assertions (security headers,
  the RTL dashboard, the JSON-404 API boundary, session login with the seeded owner, the
  multipart upload path, CSRF enforcement) against a real `NODE_ENV=production` boot. **Zero**
  leaked `swenlly_t_*` databases after the run.
- **The full Dockerfile runtime composition was proven the same way**, since no Docker daemon is
  available here to actually `docker build`: a scratch directory was assembled with exactly what
  the Dockerfile's `COPY` steps would produce (`npm ci --omit=dev` node_modules, `apps/api/src`
  as source, the `vite build` output for `apps/web/dist`), and `tsx apps/api/src/main.ts` was run
  from it directly against a real seeded database — the same live checks `boot-check.sh` performs
  (login, CSRF, the RTL document, the JSON-404 boundary) all passed against that assembled
  layout, and `ROLE=worker` against the same layout was confirmed to start the worker loop with
  **no** HTTP listener and to shut down cleanly on `SIGTERM`. `hadolint` (installed via its npm
  wrapper, native binary patched executable after an `EACCES` from the npm package's own
  permissions) reports zero findings against the Dockerfile; `actionlint` (the official package
  ships no CLI, only a WASM library — a ~20-line Node wrapper was written to call it) reports
  zero findings against `ci.yml`.

**What was not validated, and precisely why — do not read the above as "CI was proven over
TCP":**

- **UPDATE (fix round 6C) — a real TCP-reachable Postgres 16 WAS stood up in this build
  environment, and `scripts/ci-local.sh` ran against it for real, genuinely over TCP.** The
  earlier claim in this section ("no TCP-reachable Postgres 16 exists... starting any new
  Postgres server... was refused") described THAT session's sandbox, not a structural limit —
  this session, running with the necessary OS privileges, brought up a second, independent
  `postgres` cluster (its own data dir, port 55499, `listen_addresses='127.0.0.1'`) purely to
  exercise this path, and ran `scripts/ci-local.sh` against it end to end:
  `PGHOST=127.0.0.1 PGPORT=55499 bash scripts/ci-local.sh` — **exit 0, real wall time 2m26s**.
  Every lane genuinely dialed TCP, not the unix-socket dev cluster: roles + test-roles applied
  over TCP, `swenlly_tmpl_ci_r6c` + `swenlly_ci_boot_r6c` created and migrated over TCP,
  `typecheck` clean, **`test:unit` 395/395, `test:db` 195/195 (including the new
  `restore-isolation.test.ts`, §7 below), `test:ac` 358/358, `test:web` 112/112** — 1,060/1,060 —
  `web build` succeeded, `boot-check.sh` passed every web-phase AND worker-phase (§8 below)
  assertion, and `scripts/restore-drill.sh` (§7 below) PASSED. **Zero** leaked `swenlly_t_*`
  databases. The scratch TCP cluster was torn down afterward; nothing was left running. This
  closes the specific gap the earlier text disclosed (the TCP code path itself, now dialed for
  real) — it does **not** close N-7 (CI has never executed on an actual GitHub Actions runner):
  this was still a cluster this session built by hand, not GitHub's own `postgres:16` service
  container on GitHub's own infrastructure. That remains the next, and now the only remaining,
  unverified rung of this specific ladder — see the still-open items below.
- **Nothing that needs live provider credentials** (Mailgun, Brevo, Google Drive, Zoho WorkDrive)
  was or could be exercised — this was true before this task and is unchanged by it; see
  architecture §3.4 for the exact list of acceptance criteria that stay unverified until Phase 9.
- **Update (deploy-readiness pass): the S3 blob adapter now exists** (§2) and is exercised end to
  end against a fake S3 server in `test/contract/blob-store.contract.test.ts` (part of the same
  `test:unit`/`test:db` lanes CI already runs). What is still not exercised — no network egress in
  this build environment — is a REAL S3 bucket or a real self-hosted S3-compatible instance;
  `PROVIDER_BLOB=s3` without live credentials is only confirmed to fail fast with a clear error.
- **`docker build` itself was never run** (no daemon) — the composition was validated by
  executing each `RUN` step's underlying command against a scratch copy of the exact files each
  Dockerfile stage would `COPY`, plus `hadolint`, not by producing and running an actual image.
  Treat the first real `docker build` in CI/CD (once a runner with a daemon executes this
  Dockerfile) as the remaining unverified step, and watch it closely the first time.

---

## 8. Container healthchecks — role-aware (Should-fix 2, fix round 5)

**The gap this section closes.** `Dockerfile`'s `HEALTHCHECK` used to be one hardcoded command
for both roles — an HTTP GET against `/healthz`. §1's `listen()` reference above already says
`ROLE=worker` starts no HTTP server; the consequence that fact has for the healthcheck was never
written down, and the healthcheck itself was never exercised against a real `ROLE=worker`
container (this document's own §7 already discloses `docker build` was never run at all in this
environment). Reading `apps/api/src/app.ts`'s `listen()` directly confirms the failure mode is
not a boot race: `http.listen()` is called only when `config.role === 'web' || config.role ===
'both'`, so a `ROLE=worker` container never binds a port, ever, for its entire life — the old
healthcheck would report it `unhealthy` permanently. Any orchestrator that acts on container
health (a restart-on-unhealthy policy, a load-balancer/service-mesh readiness gate, or simply
`docker ps`'s health column) would either loop-restart every worker replica or, worse, teach an
operator to ignore worker health entirely — burying a REAL problem under permanent, expected-red
noise the moment one actually occurs.

**The fix, `scripts/docker-healthcheck.mjs`, branches on `$ROLE`:**

- **`ROLE=web` or `ROLE=both`** — unchanged behaviour: an HTTP GET against
  `http://127.0.0.1:$PORT/healthz`, which itself checks the database (`http/server.ts`'s
  `db.ping()`) — a real liveness+readiness signal, not merely "the process exists".
- **`ROLE=worker`** — there is no port to ask, so the script instead checks the freshness of a
  **worker liveness file** (`WORKER_LIVENESS_FILE_PATH`, default `/tmp/swenlly-worker-alive`):
  `jobs/worker.ts`'s `tick()` writes it, awaited, on every completed pass (claim + run every
  claimed job + the reaper/purge/digest/canary scheduling checks) — a hung or crashed worker
  stops updating it, and the healthcheck script reports `unhealthy` once the file is missing or
  older than 60 s (generous relative to the worker's own idle loop, `WORKER_IDLE_MS`, which
  defaults to a few hundred ms — this threshold exists to catch a genuinely dead loop, not to
  police ordinary tick latency under load).

**Why the liveness file's clock is real wall-clock time, not the injected clock this codebase
uses everywhere else (CLAUDE.md's "One clock" rule):** that rule governs a comparison between a
row's own timestamp and the cutoff that reads it, both INSIDE the same process, where an injected
test clock can and must be shared. This is a different shape of problem — the READER is Docker's
own health-check subprocess, spawned fresh on every `--interval` tick, entirely outside the Node
process and with no way to be handed a test clock at all. The same reasoning already justifies
`domain/delivery/canary.ts`'s own `Date.now()` elapsed-time measurement (a real provider round
trip, timed against real time, on purpose) — an external, real-OS consumer needs real time; there
is no "manual clock" for Docker itself to advance.

**Verified, without a Docker daemon, by running the script directly as a real subprocess** (the
same "make the gate fail once on purpose" standard as everything else in this build — see §7):
`ROLE=worker` with no liveness file exits `1`; with a freshly-touched file exits `0`; with a
file whose mtime was forced to the Unix epoch (deliberately far stale) exits `1` again; `ROLE=web`
with nothing listening on the target port exits `1`; and `ROLE=web`/`both` against a real HTTP
server answering `200` on `/healthz` exits `0`. All five cases matched the intended behaviour on
the first run. `hadolint` reports zero findings against the updated `Dockerfile`.

**UPDATE (fix round 6C, critic item 9, `docs/review/29-critic-final.md` §(a)) — this is no longer
a synthetic-file exercise; `scripts/boot-check.sh` now runs it against a REAL, RUNNING
`ROLE=worker` process, automatically, on every boot-check.** Fix round 5's proof above (five
manually-constructed liveness-file states) confirmed the SCRIPT's own logic; it never proved a
genuine worker process actually produces a fresh file, or that a purge job it schedules ever
reaches `done`, or that the process it inspects shuts down cleanly. The critic named exactly this
gap: *"there is no `ROLE=worker` boot check... I did it by hand today; nothing in the repo does."*
`scripts/boot-check.sh`'s new phase 2 closes it: boots `ROLE=web`, runs every existing check, stops
it, then boots a real `ROLE=worker` process against the same seeded database and runs
`docker-healthcheck.mjs` against it twice — once before the worker has written anything (asserts
`unhealthy`, the induced failure) and once against the file the running worker actually wrote
(asserts `healthy`) — then confirms a purge-window job reaches `state='done'` in the `jobs` table
itself (queried directly) and that the process exits cleanly on `SIGTERM`. See
`docs/30-runbook.md` §7.5 for the real, observed output. This is now permanent regression coverage,
not a one-time manual check: it runs every time `boot-check.sh` runs, which is every
`ci-local.sh`/CI run and every restore drill.

**What remains unverified, disclosed rather than hidden, matching §7's own standard:** the
`HEALTHCHECK` directive's own timing (`--interval`/`--timeout`/`--start-period`/`--retries`) and
Docker's own health-status state machine (`starting` → `healthy`/`unhealthy`, and what an
orchestrator does with each) were not exercised end to end, because no Docker daemon is
available in this build environment (§7) — only the underlying command the directive runs was
proven directly. Treat the first real `docker run` with this image (worker AND web roles) as the
remaining step, and watch `docker inspect --format '{{json .State.Health}}'` on a real worker
container the first time it is deployed.

---

## 9. Hetzner topology (FD-2)

**Decision (founder, `docs/design/13-orchestrator-decisions.md` Round 16, FD-2):** hosting is Hetzner.
Two environments, `staging` (the founder's "test") and `production`, each **one VPS** running this
document's single image as separate `web` and `worker` containers under docker compose, PostgreSQL 16
in a container on the same host, backups and `PROVIDER_BLOB=s3` on Hetzner Object Storage. The
operator's path (server, firewall, DNS, secrets, first boot, the founder's checklist) is
`deploy/hetzner/README.md`; this section records the shape and the tradeoffs. §1's "managed
PostgreSQL" and §3's `production` row ("managed Postgres, PITR backups") are **superseded for this
deployment**: AWS/managed Postgres was weighed and rejected on cost, and what that buys back is the
duty to own backups and patching.

```
internet --80/443--> caddy --> web (ROLE=web)            migrate (one-shot, swenlly_owner)
                                |                                 |
                     worker (ROLE=worker) ------> postgres:16 (volume, `db` network = internal)
                     backup (nightly pg_dump | openssl | Object Storage)
```

**Files** (all under `deploy/hetzner/` unless noted): `docker-compose.yml` + a per-environment overlay
(`docker-compose.{staging,production}.yml`: env file, CPU/memory limits), `Caddyfile`, `env/*.example`
(generated by `scripts/env-example.ts` from `config.ts`), `backup/Dockerfile`, and the host-side scripts in
`scripts/deploy/` (`gen-secrets`, `first-boot`, `release`, `restart`, `status`, `backup`, `restore`, `check`).
CI (`.github/workflows/ci.yml`): `deploy-config` (everything about these files provable without a server) and
`publish-image` (on a `v*` tag, after both other jobs: build, smoke-run, push `ghcr.io/<owner>/swenlly:<tag>`).

### Decisions and why

| Decision | Reason | Cost / alternative |
|---|---|---|
| Both environments run `NODE_ENV=production` | staging proves nothing if the interlocks (§3) are off there | staging needs real provider credentials and a separate Mailgun subdomain / Brevo sender / Drive folder / Zoho folder |
| **Two env files per environment**; `web`/`worker` receive only the one `config.ts` reads | a compromised `web` must not hold the Postgres superuser password, the **schema-owner** password (it can disable RLS, which would make the four-role design of architecture §5 decorative) or the backup-bucket key. `DATABASE_OWNER_URL` is blank in the app file; only `migrate` receives it | two files to fill instead of one; `gen-secrets.sh` does the generating, `preflight_env` the checking |
| Postgres passwords are set by `first-boot.sh`; roles stay password-less in `roles.sql` | the same roles are trust-auth in dev/test (architecture §5). Over a docker network trust would let any container be any role | one more first-boot step; `roles.sql` is unchanged |
| `postgres` is only on an `internal: true` network; only Caddy publishes ports (80, 443/tcp) | no route from the database to the internet or from the internet to `web`; also what makes `TRUST_PROXY=true` correct (§6) | `backup` and the app containers join both networks; the compose model check asserts all of this |
| `first-boot.sh` mirrors `db-up.sh`'s REVOKE/GRANT block (incl. `swenlly_secrets`, R15-6/O-1) | `GRANT ... ON SCHEMA public` is per-database and cannot live in `roles.sql` | a second copy of four statements: `deploy-env.test.ts` fails if they differ (CLAUDE.md §3, "a trust rule applies at every entrance") |
| `pg_dump` custom format, nightly, **encrypted before upload**, 14 kept, as the superuser | consent records and subscriber addresses leave the host; RLS is FORCED so only a BYPASSRLS role can dump (§7.1 step 1 of the runbook) | the passphrase becomes a secret whose loss makes backups unreadable (off-host copy required) |
| Release = pull → pre-release dump → migrate → web → worker → public health check, auto-restore of the previous tag; web and worker stop first, and nothing is restored, when a migration is `stop-first` in `db/release-notes.txt` | migrations are forward-only; the dump is the only way back from a bad one | single host, so **not zero-downtime**: Caddy holds requests up to 15 s while `web` is recreated |
| Compose files come from a git checkout of the **same tag** as the image (`release.sh` refuses a mismatch) | new image under old orchestration (or the reverse) is a class of bug with no signal | one `git checkout` per release |

### Topology consequences, stated plainly

* **Single host per environment, no HA.** The host is a single point of failure for its environment.
* **RPO 24 h, RTO = "however long a rebuild takes".** The newest recoverable state is the last nightly dump;
  there is no WAL archiving / PITR (out of scope; named here so nobody assumes it). A write after the last dump and
  before a disk loss is gone. The canonical file bytes are *not* at risk from this (they live in Object Storage),
  but the `files`/`file_copies` rows that point at them are in the database.
* **What breaks and how to recover** is tabulated in `deploy/hetzner/README.md` ("What breaks, and how to recover"):
  container crash (restart policy + the stale-job reaper, §5), bad release (automatic previous-tag restore), a
  non-backward-compatible migration (`restore.sh --promote` from the pre-release dump), host/disk loss (new server,
  same env files and `BACKUP_PASSPHRASE`, `first-boot.sh`, `restore.sh --promote`), Object Storage outage
  (uploads and file requests fail until it returns; nothing local holds bytes).
* **Restore is rehearsed on the server**, not only on a dev machine: `scripts/deploy/restore.sh <env>` (no `--promote`) restores
  the latest dump into a scratch database and runs the same checks as `scripts/restore-drill.sh`.
  `docs/30-runbook.md` §7.6 gives the compose-topology procedure.
* **Hetzner Object Storage keys are project-wide**, so the blob bucket and the backup bucket are separate buckets but not separate
  credentials; production should be its own Hetzner project. This weakens the runbook §1 least-privilege ask for the blob credential and is
  recorded as an accepted risk, not a finding closed.
* **IPv6 stays off** (no `AAAA`) until Docker preserves the source address for it, otherwise the per-IP throttle (§6) sees one client.
* **Mailgun region** is `MAILGUN_BASE_URL` (US default; EU `https://api.eu.mailgun.net/v3`; any other host is refused at boot).
* **Outbound provider is `PROVIDER_OUTBOUND=brevo|ses` (FD-3, R20).** The example env files keep `brevo` and leave every `SES_*` /
  `AWS_*` value blank; the founder-run steps, the three DKIM `CNAME`s and the `bounce.<mail subdomain>` MX + SPF rows are in
  `docs/30-runbook.md` §2b and the DNS table above. Switching is an env change plus a restart, only between broadcasts with the queue
  drained (R20-8); `BREVO_WEBHOOK_TOKEN` stays set so late Brevo events are still accepted, and `SES_REGION` + `SES_SNS_TOPIC_ARN` stay set
  so SES events still arrive after a fallback. The SES boot check (`GetConfigurationSet` + event destinations) needs outbound HTTPS to
  `email.<region>.amazonaws.com` from the `web`/`worker` containers; that is the only new egress.

### What is and is not verified (same standard as §7)

Verified without a daemon: `docker compose config` + structural assertions for both environments; env examples complete against
`config.ts` and bootable under the production interlocks; the compose-variable and GRANT-mirror drift tests; `backup.sh`
(dump/verify/encrypt/prune/fetch, with failures made to fail on purpose) against a real Postgres; `gen-secrets.sh`; `first-boot.sh` steps 1-8 and
`restore.sh` including `--promote` against a real Postgres through a `docker` shim. **Not verified until the first staging boot:** `docker build`, the
image pull, Caddy (config validity, certificate), Postgres container init, **the Hetzner Object Storage endpoint style and `aws-cli` against it**, the
container health-state machine, and every live provider. The README's final table maps each of these to the step that will prove it.

