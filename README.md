# Swenlly System 1 — Email-Marketing Platform

**Swenlly** is a filter-proof email-marketing and file-distribution platform for the Israeli
Haredi market, where kosher internet filters (NetFree / Rimon / Netspark) whitelist domains, kill
public links, and strip images — breaking every link-centric ESP (Mailchimp, Brevo, MailerLite).
Swenlly's bet: **email is the one transport that reliably passes the filter**, so the product
automates both directions of it — inbound (people email a per-customer address to *subscribe* or
to *request a file*) and outbound (broadcasts and file delivery that actually land inside the
filter).

This repository is **System 1 only**: the email-marketing platform (`docs/01-prd-email-marketing.md`).
It serves two distinct blocked audiences with different delivery mechanics — **email-only** users
(Google services only → a private Google Drive share, no Google account needed via email-OTP) and
**filtered-internet** users (NetFree etc. → a Zoho WorkDrive public link, the one public-link type
that passes) — from a single platform-owned domain with per-customer inbound addresses. Double
opt-in is the default because Israel's anti-spam law carries ₪1,000-per-message statutory damages.
`docs/02-prd-file-sharing.md` describes a related but separate product (System 2) and is **not**
built here.

Read `docs/00-README.md` first for the product summary and the precedence rules between docs.
This file covers what was actually built: how it runs, how it is tested against provider fakes,
and what is and is not proven.

---

## 1. Architecture, condensed

One deployable (`ROLE=web | worker | both`), TypeScript/Node 22/ESM throughout, PostgreSQL 16 as
the **only** stateful dependency (no Redis, no Kafka, no Docker in the dev/test loop). Full
rationale in `docs/design/10-architecture.md`.

```
 subscriber / requester
        │  email to  cust-<id>+subscribe@ | +confirm-<tok>@ | +file-<tok>@ | +unsub-<tok>@ | cust-<id>@
        ▼
 Mailgun Route ──HTTPS──▶ http/webhooks/inbound
   raw body → HMAC verify → freshness → single-use nonce → store → enqueue → 200 (no side effects
   before the nonce commits)
        ▼ async, retry-safe
 domain/inbound pipeline
   ① tenant resolve  ①.5 pre-auth meter (count+alert, never drops)  ② DMARC auth gate (fail-closed)
   ③ rate gate  ④ intent classify  ⑤ dispatch
        │                    │                              │
   SUBSCRIBE            FILE-REQUEST                   UNSUBSCRIBE
   pending → "כן" → active   token-only file id → Sharing Engine    status → UNSUBSCRIBED
        └─────────────────────┴──────────────────────────────┘
                               ▼
                    OUTBOUND (ports/outbound-mail → Brevo | fake)
                               ▼
                    POSTGRES 16 (RLS FORCED on every tenant-scoped table)
                               │
              ┌────────────────┼─────────────────┐
              ▼                ▼                  ▼
     ports/private-share  ports/public-link  ports/blob-store
     (gdrive | fake)      (zoho | fake)      (fs | s3 | memory)
     email-only lane      filtered lane      canonical bytes

 browser ──▶ Fastify (static React/RTL bundle) ──▶ /api/** ──▶ session cookie ──▶ withTenant(tenantId)
```

Five **provider ports**, each with a real HTTP adapter and a deterministic in-memory fake
(`adapters/fakes/`): `inbound-mail` (Mailgun), `outbound-mail` (Brevo), `private-share` (Google
Drive), `public-link` (Zoho WorkDrive), `blob-store` (fs/s3/memory, the platform's own canonical
copy of every file's bytes). The five provider switches are independent — a live Mailgun run can
still use a fake Drive. See §4 below and `docs/design/10-architecture.md` §3.

Delivery lanes (public link / private share / attachment) sit behind a `DeliveryLane` interface
with a uniform result object and per-tenant + global kill switches — a raw provider URL is never
stored anywhere, so de-whitelisting Zoho (the #1 external risk, PRD §10) is a config change, not a
rewrite. Multi-tenancy is enforced by **forced PostgreSQL row-level security** on every
tenant-scoped table, not by application-layer discipline — a forgotten `SET LOCAL app.tenant_id`
produces zero rows, never another tenant's rows.

## 2. Repository layout

```
swenllyMailing/
├─ package.json              # npm workspaces root; scripts: dev, test, test:unit/db/ac/web, db:*
├─ scripts/                  # db-up/down/reset.sh (no Docker), migrate.ts, seed-dev.ts, boot-check.sh
├─ db/
│  ├─ migrations/0001…0061_*.sql   # forward-only, numbered, checksummed
│  ├─ roles/roles.sql              # swenlly_owner | swenlly_app | swenlly_system
│  └─ policies/rls.sql             # every ENABLE + FORCE + POLICY + GRANT, one file
├─ apps/
│  ├─ api/src/
│  │  ├─ config.ts           # the ONLY reader of process.env — see docs/30-runbook.md
│  │  ├─ composition.ts      # fake-vs-real provider wiring
│  │  ├─ app.ts               # createApp({config, ports, db, clock}) — testable with no network
│  │  ├─ http/                # server, kernel (session/CSRF/tenant), routes, webhooks
│  │  ├─ domain/               # tenant, inbound, subscribe, consent, filerequest, sharing,
│  │  │                        # delivery (lanes), files, broadcast, audit, dashboard, auth, mail
│  │  ├─ ports/ + adapters/    # the five ports; real adapters + fakes/scenarios
│  │  └─ db/                   # pool.ts (withTenant/withSystem), repositories
│  │  └─ test/{unit,integration,acceptance,contract,arch,fixtures,helpers}/
│  └─ web/src/                # React 19 + Vite RTL Hebrew dashboard
└─ docs/
   ├─ 00-README.md 01-prd-… 05-kickoff-brief.md
   ├─ design/                 # architecture, UX flows, advisor memo, decision record, data model
   ├─ review/                 # appsec, code-review, red-team gate reports
   ├─ 30-runbook.md 31-decisions-log.md 32-api.md   ← this pass
   ├─ lessons.md progress.md
   └─ research/                # the Discovery record
```

## 3. Run it locally, from a fresh clone

Verified end-to-end by the technical-writer pass (2026-09-08) on a fresh `git clone` of this
branch, against an isolated scratch PostgreSQL cluster (not the shared dev cluster) — every
command below is the literal command run, not a paraphrase.

```bash
git clone <this-repo> swenlly && cd swenlly
npm install

# 1. Bring up a local PostgreSQL 16 cluster (pg_ctl-managed, NO Docker) and migrate it.
#    Defaults: PGDATA=/var/lib/pgtest, port 55432, socket /tmp/pgsock — override with
#    SWENLLY_PGDATA / SWENLLY_PGPORT / SWENLLY_PGSOCK for a from-scratch or scratch instance.
npm run db:up          # = scripts/db-up.sh (initdb + roles + databases) && npm run db:migrate

# 2. Seed one tenant, one owner login, two active subscribers, one pending, one file.
#    scripts/seed-dev.ts's own default database is "swenlly" (fixed: it used to be "swenlly_dev",
#    which db:up (above) never creates — see docs/lessons.md), matching what db:up creates, so the
#    bare command below needs no override; --database is shown anyway for clarity.
PGHOST=/tmp/pgsock PGPORT=55432 npx tsx scripts/seed-dev.ts --database swenlly
#  → seeded swenlly: tenant shop (<uuid>), owner owner@example.com / swenlly-dev-password

# 3. Run it (ROLE=both by default: web + worker in one process).
#    `dev`/`start` now pass Node 22's own `--env-file-if-exists=.env` (no dotenv dependency,
#    verified working through `tsx` in this pass) — a `.env` file at the repo root, if you make
#    one from `.env.example`, IS loaded; its absence is not an error, and any variable already set
#    in your shell still takes precedence over the file (Node's own documented rule). The two
#    required variables below have no schema default, so either put them in `.env` or export them.
DATABASE_URL="postgres://swenlly_app@/swenlly?host=/tmp/pgsock&port=55432" \
DATABASE_SYSTEM_URL="postgres://swenlly_system@/swenlly?host=/tmp/pgsock&port=55432" \
  npm run dev                # tsx watch --env-file-if-exists=.env apps/api/src/main.ts — http://localhost:3000

# 4. Prove it actually boots and serves the real dashboard (production-mode config rules,
#    security headers, login, CSRF, tenant-scoped read, and the multipart upload path).
#    boot-check.sh runs its own process against a DB you name as its one argument (default,
#    with none given: swenlly_boot_p38) and ASSUMES that DB already exists, migrated, and seeded
#    with the same owner/tenant seed-dev.ts creates — it migrates and seeds nothing itself.
#    Point it at the "swenlly" DB from steps 1-2, which already satisfies that:
npm run web:build
PGHOST=/tmp/pgsock PGPORT=55432 PORT=3999 npm run boot:check -- swenlly
```

`npm run dev` opens on a dashboard that already has data — sign in with the seeded owner
credentials above. The subscribe address printed at `/api/auth/me` and on the Home screen is
`cust-shop+subscribe@mg.swenlly.com` in the default config.

### Test lanes

```bash
npm run test:unit   # 262 tests — pure functions, no DB, no network
npm run test:db     # 139 tests — arch (import boundaries, RLS coverage, route manifest) + a real
                     # Postgres template-DB-per-file (no Docker)
npm run test:ac     # 294 tests — one file per acceptance-criterion id, against the fakes
npm run test:web    # 112 tests — React component tests (RTL-first)
npm test            # all four lanes in sequence — 807 tests, 0 failures on this branch
```

`test:db` and `test:ac` need the local cluster from step 1 (`npm run db:up`) — they run against
`swenlly_test_template`, never the shared `swenlly` database, and each test file creates its own
`CREATE DATABASE ... TEMPLATE swenlly_test_template`. **Never** run `db:reset`/`db:down` against a
cluster other people are using; if you need a from-scratch rebuild, override
`SWENLLY_PGDATA`/`SWENLLY_PGPORT`/`SWENLLY_PGSOCK` to a private location first.

`NODE_ENV=test` makes `config.ts` **reject every live provider outright** — a test run cannot
reach a real Mailgun/Brevo/Google/Zoho even by misconfiguration.

## Deploy

Hosting is Hetzner (founder decision FD-2): one VPS per environment (`staging`, the founder's "test", and `production`), each running the single
image as separate `web` and `worker` containers behind Caddy under docker compose, with PostgreSQL 16 in a container, nightly encrypted
`pg_dump`s and the blob store on Hetzner Object Storage. Start at [`deploy/hetzner/README.md`](deploy/hetzner/README.md): server setup,
DNS, secrets, first boot and the founder's staging checklist. The design and its tradeoffs (single host, RPO 24 h, no HA) are
[`docs/design/16-deploy.md`](docs/design/16-deploy.md) §9; `bash scripts/deploy/check.sh` validates the deploy files without a server.
A `v*` tag publishes `ghcr.io/<owner>/swenlly:<tag>` through CI.

## 4. How the provider fakes work

There are no provider credentials in this environment, and outbound HTTPS is proxied — Mailgun,
Brevo, Google Drive and Zoho WorkDrive cannot be called from here. So the system is provable
end-to-end **in-process**, against deterministic fakes that model each provider's real failure
modes, not just its happy path (`docs/design/10-architecture.md` §3.3).

Every fake is built from a `ProviderScenario` (`apps/api/src/adapters/fakes/scenarios.ts`) plus a
seeded PRNG and an injected `Clock` — no wall-clock, no `Math.random()`, no network, so a passing
test passes every time and a failing one reproduces from the scenario alone. Named scenarios
include:

| Scenario | Forces | Closes |
|---|---|---|
| `dmarcPass` / `dmarcFail` / `dmarcAbsent` / `dmarcHeaderOnly` / `dmarcHeaderInjected` | every shape of the DMARC auth-results field, including an attacker-forged header claiming the platform's own authserv-id | AC-I2, AC-S1, AC-F2/F3 |
| `badSignature` / `staleTimestamp` / `replayedToken` | webhook signature, freshness, and single-use-nonce failures | AC-I3 |
| `unknownLocalPart` | an address that resolves to no tenant | AC-I1 |
| `requestBomb` | 200 messages, one sender, 60 s | AC-I4 |
| `shareCap(n)` / `shareCapSilent(n)` | Google's `sharingRateLimitExceeded`-class quota error after `n` grants on one file ref, and the "does it degrade silently?" unknown | AC-F5 |
| `copySlow(ms)` / `copyFailsOnce` | Drive-copy rotation under latency and one transient failure | AC-F6 (rotation-concurrency) |
| `bounceHard` / `bounceSoft` / `complaint` | Brevo delivery-event webhooks | AC-B5 |
| `attachmentTooLarge(limit)` / `sendBudgetExhausted` | provider payload-size and daily-budget limits | AC-F4 lane choice, pacing |
| `zohoRequiresJsonApiAccept` | a documented Zoho adapter quirk (415 unless `Accept: application/vnd.api+json`) | adapter contract |
| `providerOutage(port)` | `TransientError` for N calls then recovery | retry/backoff |

Adapters map every provider-specific error into one closed vocabulary the domain code actually
sees: `AuthError`, `RateLimitedError`, `ShareQuotaExceededError`, `NotFoundError`,
`PayloadTooLargeError`, `TransientError`, `PermanentError` — the domain layer never sees an HTTP
status code from a real provider.

**Fidelity discipline, honestly stated.** A fake is a *model*, and a wrong model produces green
tests and a broken product. `apps/api/test/fixtures/providers/**` holds hand-built golden request/
response payloads (marked `verified: false` in a manifest) constructed from the documented shapes
in `docs/research/05` — they have **not** been checked against a real Mailgun/Brevo/Google/Zoho
call. A contract test fails the build if anyone flips a fixture to `verified` without an actual
recording. See §6 below for exactly what that means for what's proven.

## 5. Acceptance-criteria status

Every criterion is from `docs/01-prd-email-marketing.md` §7. **closed / fakes** means the fakes
prove the full behavior in this repo's test suite; **closed / amended** means the criterion was
implemented under a documented reading that differs from — and is stricter than, or the only
implementable reading of — its literal PRD text; **live-only** means closing it requires a real
provider call this environment cannot make. Decision references are rows in
`docs/design/13-orchestrator-decisions.md` (see `docs/31-decisions-log.md` for the full index).

| AC | Status | Notes / decision reference |
|---|---|---|
| AC-I1 | closed / fakes | unresolvable local-part dropped, audited |
| AC-I2 | closed / fakes; **payload-shape live-only** | fail-closed on absent/unparseable/foreign-authserv-id; RT-01 amendment (10-architecture §6.2) hardened this after the AI Red Team gate |
| AC-I3 | closed / fakes; **payload-shape live-only** | HMAC + freshness + single-use nonce; RT-08 fix: nonce sweep and signature freshness now share one clock with real margin |
| AC-I4 | closed / fakes | 5 rate-gate scopes incl. per-sending-domain (RT-05 fix) |
| AC-S1 | closed / fakes | born PENDING; DB trigger refuses an ACTIVE insert |
| AC-S2 | closed / **amended** (decision D6) | normalize-then-closed-set Hebrew "כן" matcher; ambiguous replies get one clarification and stay PENDING, never activate |
| AC-S3 | closed / fakes | raw request+confirmation text copied into `consent_records`, printable consent-proof screen |
| AC-S4 | closed / fakes | DB-enforced: composite FK to a generated `is_active` column, not just app logic |
| AC-S5 | closed / fakes | `PENDING_SUBSCRIBER_TTL_DAYS`; **scheduler not wired** — see §6 |
| AC-S6 | closed / fakes | consent mode recorded per tenant; D8: cannot self-serve-downgrade; **support-assisted via CLI (D8)** — `scripts/tenant-settings.ts`, `docs/30-runbook.md` §11 |
| AC-B1 | closed / fakes | composite FK + RLS; forged `tenant_id` in a request body is ignored |
| AC-B2 | **live-only** | needs real DNS + Brevo domain authentication to observe alignment on a received message |
| AC-B3 | closed / **amended** (decision F1) | literal "reply-based unsubscribe" is unimplementable under the locked `Reply-To=owner` sending model; built as a `+unsub-<token>@` mailto button + RFC 8058 `List-Unsubscribe`/one-click + a dashboard "mark unsubscribed" |
| AC-B4 | closed / fakes | filter-safety lint (heavy images, raw external links) |
| AC-B5 | closed / fakes; **event-shape live-only** | hard bounce → suppression; Brevo's real event names/shapes unverified |
| AC-B6 | closed / fakes (decision D4, a new *stricter* criterion, not in the original PRD) | Amendment 40 label/identification/opt-out gate; **wording not counsel-reviewed** (F4) |
| AC-F1 | closed / fakes; **"the Zoho link resolves" half live-only** | both buttons minted, stored (as lane placeholders, never a raw URL), rendered |
| AC-F2 | closed / fakes | file resolved from the token only; 6 body-injection attacks tested |
| AC-F3 | closed / fakes | shares only to the DMARC-verified `From`; 9 redirection channels tested |
| AC-F4 | closed / fakes for attachment + the private-share call; **no-Google-account visitor-sharing half live-only and UNCONFIRMED** (decision F2) | `ATTACHMENT_MAX_BYTES` defaults to 15 MB, not 20 (decision A6) |
| AC-F5 | closed / fakes; **real Google threshold live-only** | reactive rotation on the error *class*, never a hard-coded count |
| AC-F6 | closed / fakes | 20 concurrent grants at cap 10 → exactly 2 copies, 1 intent, 1 provider `copy()` call |
| AC-F7 | closed / fakes | append-only audit log; driven by the decision (`file_requests`), not by one lane's artifact |
| AC-D1 | closed / fakes | subscriber counts, sends, delivery/bounce, file-share ledger, anomalies |
| AC-D2 | closed / fakes | table-driven over the full route manifest; forged tenant ids in path/body/query all rejected as 404 |

## 6. What is not proven yet

**Live-credential items — cannot be closed in this environment; do not claim them closed.**
Per `docs/design/13-orchestrator-decisions.md`: `AC-B2` (real DMARC alignment on a received
message) · `AC-F4`'s no-Google-account half · `AC-F1`'s "the Zoho link resolves" half · `AC-F5`'s
real quota threshold · `AC-B5` event shapes · the payload-shape halves of `AC-I2`/`AC-I3`. The
exact Mailgun multipart field names, Brevo's real attachment-size limit, Google's
`sharingRateLimitExceeded` reason string (and whether it degrades silently before erroring),
`files.copy` behavior on large files, and Zoho's `role_id`→permission mapping are all unverified
— the fakes are a model built from `docs/research/05`, not from observation.

**The three 30-minute live tests the advisor named as gates on the live run** (`docs/design/12-advisor-memo.md`
§6.B), none of which has been run:
1. **Visitor-sharing OTP** on a personal Gmail account vs. a Google Workspace account — decides
   whether AC-F4's no-Google-account path is achievable at all, and which account type the
   central Drive identity must be (open founder question F3).
2. **`files.copy` + `permissions.create`** under the `drive.file` scope *only* — confirms both
   that the CASA/verification question is genuinely closed and that the Sharing Engine's
   auto-duplication mechanic actually works under that scope.
3. **An authenticated Zoho WorkDrive `POST /api/v1/links`** call on the founder's paid plan, with
   the resulting link fetched from a genuinely filtered egress path — confirms the paid-plan
   question and seeds the NetFree-whitelisting canary the advisor recommends running continuously
   in production.

**Not testable in software at all, from `docs/05-kickoff-brief.md`'s P0 spikes:** that a broadcast
lands inside a real kosher filter, and that the Zoho public link passes NetFree.

**Operational gaps still open at the end of this build** (see `docs/30-runbook.md` for detail):
- ~~The four retention purge jobs are implemented but nothing schedules them (decision G4)~~ —
  **stale, corrected here (fix round 6C):** C-2 (critic, `docs/review/25-critic.md`) wired this —
  `jobs/worker.ts`'s own tick schedules `purge_pending_subscribers`, `purge_raw_inbound`,
  `purge_webhook_nonces`, `purge_outbound_sends` (and `purge_jobs`) every `PURGE_INTERVAL_MS`
  (1 hour in production), keyed so concurrent workers enqueue each window once. Directly verified
  this round, not just read from the code: `scripts/boot-check.sh`'s new `ROLE=worker` phase boots
  a real worker and queries the `jobs` table for a `window-*` row that reached `state='done'` —
  see `docs/30-runbook.md` §7.5. AC-S5 and the PRD §9 short-retention invariant are *running*, not
  merely implemented.
- **CI has never executed on an actual GitHub Actions runner, and `docker build` has never run**
  (no daemon in any build environment used so far). Fix round 6C ran `scripts/ci-local.sh` for
  real over a genuine TCP Postgres 16 it stood up itself in this build environment — 1,060/1,060
  tests, `boot-check.sh` (web AND worker phases) green, `scripts/restore-drill.sh` PASSED,
  `actionlint`/`hadolint` clean — which closes the "does the TCP code path even work" question but
  is still not GitHub's own runner or a real `docker build`. Treat the first real Actions run and
  the first real `docker build` as the remaining unverified steps (`docs/design/16-deploy.md` §7).
- **Backup/restore was never exercised end to end — closed this round.** No backup had ever been
  restored before fix round 6C; the critic named it twice (`docs/review/29-critic-final.md` §S-2,
  §(a) item 8). `scripts/restore-drill.sh` now dumps a migrated+seeded database, restores it into
  a scratch Postgres cluster, and proves the gate fails without `db/roles/roles.sql` before it
  succeeds with it — see `docs/30-runbook.md` §7 for the real, observed output, and
  `apps/api/test/integration/restore-isolation.test.ts` (wired into `npm run test:db`, so it runs
  in CI on every push) for the always-on regression proof that the restore path preserves RLS.
- **Six founder questions (F1–F6) are carried as OPEN**, built under a stated default — see
  `docs/31-decisions-log.md`. F5 ("can the buyer even reach the dashboard from behind the same
  filter?") is rated the single highest-value unknown by both the architect and the advisor.
- **Known limits, accepted for the MVP:** Brevo's free tier caps outbound at 300/day, so a 1,000-
  subscriber broadcast is a ~4-day paced operation until a paid tier is chosen (F6); per-file rate
  limiting is keyed on the request token rather than the file id, because the pre-tenant-resolution
  role holds no grant on `file_request_tokens` (decision C3); RT-08's fix makes the *scheduled*
  nonce sweep internally clock-consistent, but an out-of-band caller that sweeps
  `webhook_nonces` without threading a clock through it is not defended against by construction
  (disclosed residual, not exploitable via any code path that exists today); there is no per-
  tenant upload storage quota (appsec finding L-3) — only the global request-body ceiling.

None of the above blocks demonstrating the product against the fakes. All of it must be resolved,
in the order given, before the first real customer's mail leaves this system.
