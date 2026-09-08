# Architecture — Swenlly System 1 (Email-Marketing Platform)

**Stage:** Step 2 — Design gate. **Owner:** software-architect. **Date:** 2026-09-07.
**Status:** Proposed for build. No production code exists yet; this document is what the
backend / frontend / database / platform engineers build against.

**Binding inputs (in precedence order):** `docs/01-prd-email-marketing.md` (wins over research),
`docs/05-kickoff-brief.md` locked decisions, `docs/research/03` (safety controls — may only be
made stricter), `docs/research/06` (integration shape), `docs/research/05` (API facts),
`docs/research/04` (audience model), `docs/lessons.md`.

**What this document does NOT do:** it does not relitigate the locked decisions (platform-owned
domain + Mailgun inbound routes; Brevo outbound from the platform domain with `From` = owner
name and `Reply-To` = owner email; central Google Drive + central Zoho WorkDrive; no
per-customer OAuth; double opt-in by reply **"כן"**; PRD §9 invariants). Where the PRD looks
wrong or under-specified, it is raised in **§12 Concerns for the founder** — never silently
redesigned.

---

## 0. The three constraints that shape everything

1. **There are no provider credentials in the build environment**, and outbound HTTPS is
   proxied. Mailgun, Brevo, Google Drive and Zoho WorkDrive cannot be called. The system must
   therefore be **provable end-to-end in-process**, against deterministic fakes that reproduce
   the real failure modes. This is not a testing convenience — it is the primary architectural
   driver, and it dictates the port/adapter layer in §3.
2. **There is no Docker daemon.** The dev/test loop runs against a **local PostgreSQL 16
   cluster started with `pg_ctl`** and a Node process. No container is allowed to appear in the
   inner loop. (Containers may appear in the deploy story; nothing in `npm test` may need one.)
   Corollary: **no Redis, no Kafka, no S3 in the test loop** — every piece of infrastructure the
   app depends on must be either Postgres, the filesystem, or an in-process fake.
3. **The safety invariants are the product.** A ₪1,000-per-message statutory regime and a
   "share a private file because an email asked" primitive mean the interesting failure is not
   a crash — it is a *silently wrong success*. The architecture therefore prefers mechanisms
   that **fail closed in the database** (RLS, partial unique indexes, insert triggers) over
   mechanisms that fail closed only if an engineer remembers a `WHERE` clause.

### 0.1 Lessons this design is bound by

`docs/lessons.md` is a build input, not a footnote. Every entry is honored here, and a reviewer
should be able to check each one against a section:

| Lesson (date, caught by) | Where it is obeyed |
|---|---|
| Spoofed file-request trusts `From:` (AI Red Team) | §6.2 fail-closed DMARC gate; §4 share-to-verified-From-only; §6.3 rate gate; §12.3 |
| Auto-subscribe before consent (PM / T&S) | §2 subscribe flow; §9 Phase 2 before Phase 4; the AC-S4 insert trigger |
| Full-inbox OAuth → CASA + blast radius (AppSec) | §7.3 no token vault at all; §3.0.2 `drive.file` only |
| White-label page blocked at the domain (Architect) | out of scope here (System 2); §12.8 raises the same trap for the **dashboard** |
| Google's ~350 share cap is not a number (Backend spike) | §4.2 reactive `ShareQuotaExceededError`; `soft_threshold` is headroom, correct at `Infinity` |
| Service accounts have zero Drive quota (Advisor) | §3.0.2 — a real user account, OAuth refresh token |
| "Self-owned account is outside CASA" is an inference (Advisor) | §3.0.2 — the safe property is the **scope**: `drive.file` only |
| A raw Zoho URL in the data model makes de-whitelisting a rewrite (Advisor) | §3.0 `DeliveryLane` + lane placeholders + three lanes + kill switch, with a Phase-5 test that flips it |
| Central-account SPOF would have needed a migration (Advisor) | §3.0.1 `storage_accounts` from migration 0002; provider ids are never durable identity |
| `research/03 §4`'s registration regime no longer exists (Advisor) | §12.10 corrected |

Verified in this environment (facts, not assumptions): Node v22.22.2 · npm 10.9.7 ·
Python 3.11.15 · Go 1.24.7 · PostgreSQL 16.13 server binaries with a startable cluster ·
extensions `pgcrypto`, `citext`, `uuid-ossp` available.

---

## 1. Stack decision

| Layer | Choice | One-line why |
|---|---|---|
| Language / runtime | **TypeScript on Node 22 (LTS), ESM, `strict: true`** | One language across the API, the job worker and the React dashboard; the richest client ecosystem for Mailgun/Brevo/Google/Zoho; verified present at 22.22.2. |
| HTTP framework | **Fastify 5** | Boring, fast, first-class **raw-body access** (required to verify Mailgun's webhook signature before parsing) and a schema-per-route validation story. |
| Datastore | **PostgreSQL 16 — the only stateful dependency** | Transactional multi-tenant integrity, **RLS** (the enforced tenant boundary, §5), **advisory locks** (the Sharing Engine, §4), `FOR UPDATE SKIP LOCKED` (the job queue), partial unique indexes (copy-rotation invariant). Verified running locally. |
| DB access | **`pg` (node-postgres) + `Kysely`** typed query builder; **no ORM** | Every query is visible SQL — important when the tenant boundary and the consent invariants are expressed *as* SQL. Kysely gives types without hiding the statement. |
| Migrations | **Plain, numbered `.sql` files** applied by a ~60-line runner in a transaction with an advisory lock | Reviewable by the database-engineer as SQL; no framework-specific DSL between the design and the DDL. |
| Background work | **Postgres-backed job queue** (`jobs` table, `FOR UPDATE SKIP LOCKED`) | Removes Redis from the test loop; gives **transactional enqueue** (outbox): the state change and the job that acts on it commit together, so a crash can never leave "subscriber activated but welcome never queued". |
| Frontend | **React 19 + Vite + TypeScript**, RTL-first, built to static assets served by the same Fastify process | One deployable; a private authenticated dashboard has no SEO/SSR need. |
| Styling | **Tailwind CSS** with a small RTL-aware token layer | The ui-visual-designer owns the tokens; logical properties (`ms-`/`me-`) keep Hebrew RTL honest. |
| Tests | **`node:test` + `tsx`** (built-in runner) + **Playwright** for a thin dashboard smoke lane | The runner ships with the verified runtime; no extra framework to install or pin. |
| Validation | **Zod** at every trust boundary: env config, HTTP bodies, and **every provider payload** | Provider payloads are attacker-influenced input; they get parsed into internal types, never used raw. |
| Logging | **Pino**, JSON, with a redaction list for email addresses and raw message bodies | Structured audit is a product requirement (AC-F7); logs must not become a second, unretained copy of the PII. |
| Process model | **One deployable, `ROLE=web \| worker \| both`** | Small team; one image, one migration story. `both` in dev/test so `npm test` needs one process. |

### Rejected, and why

- **Go (verified available).** Fine for the pipeline, wrong for the product: the deliverable
  includes a Hebrew RTL dashboard, so Go would mean two languages and two build systems for a
  team of agents. The workload is I/O-bound webhook handling at MVP volume — Go's advantage is
  not the bottleneck.
- **Python 3.11 (verified available).** Best Google-API client story of the three, but the same
  two-language cost as Go, and the async ecosystem is the part of Python that ages worst.
- **Next.js.** Adds an SSR runtime and a second deployment surface for an authenticated
  dashboard that needs neither. Vite + Fastify is strictly less machinery.
- **Prisma / TypeORM.** The tenant boundary and the consent invariants are SQL-level facts
  (RLS policies, triggers, partial unique indexes). An ORM that abstracts the connection makes
  `SET LOCAL app.tenant_id` (§5) awkward and hides the statements a reviewer must read.
- **Redis + BullMQ.** The canonical answer for queues and rate limits, and the wrong one here:
  it puts a second daemon in a loop that has no Docker, and it splits durability across two
  stores so an enqueue can succeed while its transaction rolls back. Postgres does both jobs
  adequately to ~10² jobs/s, which is orders of magnitude past MVP volume. **Revisit if** the
  queue exceeds ~50 jobs/s sustained or the rate gate becomes a hot spot.
- **Microservices / separate inbound-ingest service.** One deployable until a lane genuinely
  needs independent scaling. The module boundaries in §2 are drawn so a later extraction of the
  inbound pipeline is a build-config change, not a rewrite.
- **A hosted auth provider (Auth0/Clerk/Supabase Auth).** §6 — a login flow that depends on a
  third-party domain loading in a browser is exactly the failure mode this whole product exists
  to route around.
- **Testcontainers / docker-compose for the test DB.** No Docker daemon. §7 uses a scripted
  local cluster instead.

---

## 2. Module & boundary map

One deployable, four layers, and a **strict dependency rule**: *arrows point inward only.*

```
  http/  ──▶  domain/  ◀──  adapters/          composition/ wires adapters into domain
    │            │                                (the only file that imports both)
    │            ▼
    └────────▶  db/  ────▶  ports/  ◀───────────  adapters/ implement these
```

- `domain/**` may import `ports/`, `db/`, `lib/`. It may **not** import `adapters/**` or
  `http/**`. Enforced by an ESLint `no-restricted-imports` rule and one architecture test.
- `adapters/**` implement `ports/` and know about HTTP clients and provider quirks. They know
  nothing about the domain.
- `composition.ts` is the **only** place that decides fake-vs-real (§7).

### Module map

| Module | Owns | Key collaborators |
|---|---|---|
| `http/webhooks/inbound` | Mailgun route POST: raw-body capture → **signature verify → replay check → persist → enqueue → 200**. Zero business logic. | `ports/inbound-mail`, `jobs` |
| `http/webhooks/delivery` | Brevo event POST: signature/token verify → normalize → enqueue delivery-event apply. | `ports/outbound-mail` |
| `domain/inbound` | The pipeline: **tenant resolve → auth gate → rate gate → intent classify → dispatch**. Runs in a job, not in the request. | all action modules |
| `domain/subscribe` | Pending row, confirmation send, "כן" matcher, activation, welcome, consent records, TTL purge. | `consent`, `outbound` |
| `domain/filerequest` | Token → file resolve, requester-trust evaluation, lane selection (attach ≤ N MB / private share), reply. | `sharing`, `outbound`, `audit` |
| `domain/sharing` | **The Sharing Engine** (§4): copies, share grants, reactive quota rotation, pacing. | `ports/private-share`, `ports/blob-store` |
| `domain/broadcast` | Composer model, filter-safety lint, recipient materialization, paced send, unsubscribe, suppression. | `ports/outbound-mail` |
| `domain/files` | Upload, canonical blob, Zoho public link, request-token minting, the two buttons. | `ports/public-link`, `ports/blob-store` |
| `domain/tenant` | Tenants, per-tenant settings, inbound-address grammar, sender identity resolution. | — |
| `domain/audit` | `audit_log` writes, anomaly records. Append-only. | — |
| `db/` | Pools (`appPool`, `systemPool`), `withTenant()`, repositories, migrations. | — |
| `jobs/` | Queue, worker loop, handlers, retry/backoff, pacing (`run_after`). | — |
| `web/` | React dashboard (RTL Hebrew). | JSON API only |

### Data flow — inbound (the security-critical path)

```
 subscriber / requester
        │  email to  cust-<id>+subscribe@ | +confirm-<tok>@ | +file-<tok>@ | +unsub-<tok>@ | cust-<id>@
        ▼
 ┌──────────────────────────┐
 │ Mailgun  (MX + Route)    │  computes SPF/DKIM/DMARC, POSTs multipart to our webhook
 └──────────┬───────────────┘
            ▼   HTTPS, unguessable path
 ┌───────────────────────────────────────────────────────────────────────┐
 │ http/webhooks/inbound          (SYNCHRONOUS, no side effects yet)      │
 │  1 raw body captured (cap 30 MB) BEFORE any parse                      │
 │  2 signature verify: HMAC-SHA256(timestamp+token), timingSafeEqual  ───┼─ fail ─▶ 401, log, stop
 │  3 freshness: |now-timestamp| ≤ 300 s                               ───┼─ fail ─▶ 401, log, stop
 │  4 replay: INSERT token INTO webhook_nonces  (PK ⇒ single use)      ───┼─ dup  ─▶ 200, log, stop
 │  5 INSERT inbound_messages (dedupe on provider_message_id)              │
 │  6 enqueue job process_inbound   ── same transaction as 5 ──            │
 │  7 return 200 fast                                                     │
 └──────────┬────────────────────────────────────────────────────────────┘
            ▼   ASYNC — every step below is retry-safe and idempotent
 ┌───────────────────────────────────────────────────────────────────────┐
 │ domain/inbound pipeline                                                │
 │                                                                        │
 │  ① TENANT RESOLVE   local-part → tenant_id + intent-slot               │
 │        unresolvable ─────────────────────────────▶ DROP + audit  (AC-I1)│
 │  ② AUTH GATE        readAuthResults() ⇒ dmarc                          │
 │        != 'pass'  OR absent OR unparseable ──────▶ QUARANTINE + anomaly │
 │                                                    zero side effects    │
 │                                                    (AC-I2, fail-closed) │
 │  ③ RATE GATE        sender · tenant · file · sender×tenant windows      │
 │        over limit ───────────────────────────────▶ DROP + anomaly (AC-I4)│
 │  ④ INTENT CLASSIFY  address-first (deterministic)                       │
 │        +subscribe / +confirm-<tok> / +file-<tok> / +unsub-<tok>          │
 │        bare cust-<id>@ → low-trust keyword fallback                     │
 │  ⑤ DISPATCH                                                             │
 └──────┬──────────────────────┬────────────────────────┬─────────────────┘
        ▼                      ▼                        ▼
 ┌──────────────┐   ┌────────────────────┐   ┌────────────────────────┐
 │ SUBSCRIBE    │   │ FILE-REQUEST       │   │ UNSUBSCRIBE            │
 │ PENDING row  │   │ file := token ONLY │   │ status=UNSUBSCRIBED    │
 │ + consent    │   │ trust: allowlist / │   │ + suppression row      │
 │   (pending)  │   │  prior-subscriber /│   │ (AC-B3, see §12.1)     │
 │ → confirm    │   │  unknown→confirm   │   └────────────────────────┘
 │ "כן" → ACTIVE│   │ ≤N MB → attach     │
 │ → welcome    │   │ else  → SHARING    │
 │ (AC-S1..S6)  │   │        ENGINE §4   │
 └──────┬───────┘   └─────────┬──────────┘
        │                     │
        └──────────┬──────────┘
                   ▼
        ┌────────────────────────────────────────────────────────────┐
        │ OUTBOUND  (ports/outbound-mail → Brevo | fake)              │
        │ From: "<owner name>" <no-reply@platform>                    │
        │ Reply-To: owner email (broadcasts)  /  machine addr (system)│
        │ paced by per-tenant + per-provider send budget              │
        └───────────┬────────────────────────────────────────────────┘
                    ▼
        ┌────────────────────────────────────────────────────────────┐
        │ POSTGRES 16  — the only stateful dependency                 │
        │ tenants · users · sessions · subscribers · consent_records  │
        │ suppressions · files · file_copies(=share_map) · file_shares│
        │ copy_intents · broadcasts · broadcast_recipients            │
        │ inbound_messages · quarantine · webhook_nonces              │
        │ rate_counters · anomalies · audit_log · jobs                │
        │ ── RLS FORCED on every tenant-scoped table (§5) ──          │
        └───────────┬────────────────────────────────────────────────┘
                    │ first-party credentials, platform-owned accounts
      ┌─────────────┴──────────────┬─────────────────────────┐
      ▼                            ▼                         ▼
┌───────────────┐        ┌──────────────────┐      ┌──────────────────┐
│ ports/private │        │ ports/public-link│      │ ports/blob-store │
│  -share       │        │                  │      │                  │
│ gdrive | fake │        │ zoho | fake      │      │ fs | s3 | memory │
│ email-only    │        │ filtered-internet│      │ canonical bytes  │
│ lane          │        │ lane             │      │ (attach, re-up)  │
└───────────────┘        └──────────────────┘      └──────────────────┘
```

### Data flow — dashboard

```
browser ──▶ Fastify (static React bundle)
browser ──▶ /api/* ──▶ session cookie ──▶ resolve user→tenant_id
                          └──▶ withTenant(tenant_id, fn)   ← SET LOCAL app.tenant_id
                                    └──▶ appPool (RLS-bound role) ──▶ Postgres
```

---

## 3. The provider port / adapter layer

This is the load-bearing decision of the whole design. There are **five ports**. Each has one
real HTTP adapter and one deterministic in-memory fake. The fakes are not stubs — they are
**executable models of the providers, including their failure modes**, and they are how QA
closes almost every acceptance criterion without credentials.

### 3.0 Above the ports: the `DeliveryLane` abstraction (Advisor lesson, 2026-09-07)

The #1 external risk is NetFree de-whitelisting the Zoho public link. If a raw Zoho **URL** is
threaded through composer → broadcast → reply → dashboard, that risk becomes a rewrite. It must
be a config change. Therefore:

```ts
// domain/delivery/lane.ts   — the domain's ONLY delivery contract
type Audience = 'filtered-internet' | 'email-only' | 'any';
interface DeliveryLane {
  readonly id: 'public-link' | 'private-share' | 'attachment';
  readonly audience: Audience;
  isEnabled(tenant: TenantSettings): boolean;             // global + per-tenant kill switch
  canCarry(file: FileRecord): boolean;                    // e.g. attachment size limit
  prepare(file: FileRecord): Promise<LaneArtifact>;       // upload / link / nothing
  deliver(file: FileRecord, to: EmailAddress): Promise<DeliveryResult>;
}
type DeliveryResult =
  | { kind: 'link';       renderAs: 'button'; label: string; href: string; laneId: string }
  | { kind: 'mailto';     renderAs: 'button'; label: string; href: string; laneId: string }
  | { kind: 'attachment'; renderAs: 'attachment'; blob: BlobRef; laneId: string };
```

Two rules follow, and they are testable:

- **A raw provider URL is never a durable contract.** Broadcast bodies and dashboard records
  store a **lane placeholder** — `{{swenlly:file:<fileId>:lane:public-link}}` — which is
  resolved to a concrete `DeliveryResult` at render/send time by the lane registry. Swapping the
  filtered-internet lane to a different host, or to attachment-only, changes one registry entry
  and touches zero stored rows.
- **All three lanes exist in the MVP, each with a kill switch** (`LANE_*_ENABLED`, global; plus
  a per-tenant override). Phase 5 ships a test that **flips the public-link kill switch off and
  asserts the whole product still delivers** — Button A degrades to the attachment lane where
  the file fits and to an honest "unavailable" state where it does not, with no 500s and no
  dangling links.

### 3.0.1 Storage accounts are first-class (Advisor lesson, 2026-09-07)

`storage_accounts (id, provider, kind, display_name, credential_ref, status, quota_bytes,
created_at)` exists **in migration 0002**, and every `file_copies` / public-link row carries
`storage_account_id`. Credentials are resolved *per account row*, not from a single global env
var. We do not shard on day one — a single Google account and a single Zoho account is the
locked model — but surviving one suspension becomes "insert a row and re-provision", not a
schema migration. **A raw Drive or Zoho object id is never the durable identity of a file**;
`files.id` is, and `(storage_account_id, external_id)` is a resolvable location beneath it.

### 3.0.2 The central Google identity (Advisor lesson, 2026-09-07 — do not get this wrong)

- **The central Drive identity is a real Google *user* account (Workspace recommended), never a
  bare service account.** Service accounts have had **zero Drive storage quota since
  2023-06-01**, and the documented workarounds (shared drives, domain-wide delegation) are
  Workspace-only. Authentication is an **OAuth refresh token for that user account**.
- **Scope is `https://www.googleapis.com/auth/drive.file` — only.** Never `drive`,
  never `drive.readonly`. `drive.file` is non-sensitive (no verification, no CASA) and is
  sufficient because the platform *creates* every file it later copies and shares. The safe
  property is the **scope**, not the account ownership — do not reason from "it's our own
  account".
- Verify storage ownership and the visitor-sharing toggle on the chosen account type **before**
  Phase 9 locks anything (`research/05 §1` marks visitor sharing UNCONFIRMED for personal
  accounts).

### 3.1 The ports

```ts
// ports/inbound-mail.ts
interface InboundMailPort {
  verifySignature(req: RawRequest): SignatureResult;          // {ok} | {ok:false, reason}
  parse(req: RawRequest): InboundMessage;                     // normalized, provider-agnostic
  ensureRoute(spec: RouteSpec): Promise<RouteHandle>;         // Mailgun Routes provisioning
}
type InboundMessage = {
  providerMessageId: string; recipient: string; from: EmailAddress; subject: string;
  textBody: string; strippedText: string; headers: Header[]; attachments: AttachmentRef[];
  auth: AuthResults; receivedAt: Date; raw: Buffer;
};
type AuthResults = { spf: Verdict; dkim: Verdict; dmarc: Verdict; source: 'field'|'header'|'none'; raw: string|null };
type Verdict = 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'absent' | 'unparseable';

// ports/outbound-mail.ts
interface OutboundMailPort {
  send(msg: OutboundMessage): Promise<{ providerMessageId: string }>;   // throws typed errors
  verifyEventSignature(req: RawRequest): SignatureResult;
  parseEvent(req: RawRequest): DeliveryEvent[];   // delivered|bounce(hard/soft)|complaint|blocked
  senderCapabilities(): { maxAttachmentBytes: number; dailyBudget: number };
}

// ports/private-share.ts   (Drive-class).  ExternalRef = { storageAccountId, externalId }
interface PrivateSharePort {
  upload(input: { blob: BlobRef; name: string; folder: string; account: StorageAccountRef }): Promise<ExternalRef>;
  copy(ref: ExternalRef, name: string): Promise<ExternalRef>;
  addViewer(ref: ExternalRef, email: string): Promise<{ permissionId: string; openUrl: string }>;
  revokeViewer(ref: ExternalRef, permissionId: string): Promise<void>;
  delete(ref: ExternalRef): Promise<void>;
}

// ports/public-link.ts     (Zoho WorkDrive-class)
interface PublicLinkPort {
  upload(input: { blob: BlobRef; name: string; folder: string; account: StorageAccountRef }): Promise<ExternalRef>;
  createPublicLink(ref: ExternalRef, opts: { allowDownload: boolean }): Promise<{ linkId: string; url: string }>;
  revokeLink(linkId: string): Promise<void>;
}

// ports/blob-store.ts      (our canonical copy of the bytes)
interface BlobStorePort {
  put(stream: Readable, meta: { sha256?: string }): Promise<BlobRef>;
  get(ref: BlobRef): Promise<Readable>;
  size(ref: BlobRef): Promise<number>;
  delete(ref: BlobRef): Promise<void>;
}
```

**Why a `blob-store` port exists at all** (it is not in the PRD): the platform must be able to
(a) attach a small file to a reply, (b) re-upload a file if a provider-side `copy` is
unavailable or fails, and (c) re-provision after a provider outage or account suspension —
which `research/06 §7.7` names as a real risk. Keeping our own canonical bytes means Google and
Zoho are **delivery channels, not the system of record**. Dev/test = filesystem; prod =
S3-compatible object store. This is a small cost now and the difference between a bad week and
an extinction event later.

### 3.2 Typed provider errors (the shared vocabulary)

Adapters map provider-specific errors into one closed set; the domain never sees an HTTP status:

`AuthError` · `RateLimitedError{retryAfter}` · `ShareQuotaExceededError` · `NotFoundError` ·
`PayloadTooLargeError{limitBytes}` · `TransientError{retryAfter?}` · `PermanentError{code}`

`ShareQuotaExceededError` is the one the Sharing Engine reacts to (§4). The Google adapter
raises it for the `sharingRateLimitExceeded` **error-class** — matched on reason codes and a
configurable pattern list, **never on a hard-coded share count** (`docs/lessons.md`, 2026-09-07,
backend spike).

### 3.3 The fakes: what they must simulate

Every fake is constructed from a **`ProviderScenario`** object — a plain, serializable
description of provider behavior — and a **seeded PRNG**, so a test that passes passes every
time and a failure reproduces from the scenario alone. No wall-clock, no `Math.random`, no
network. All fakes share an injected `Clock`.

`adapters/fakes/scenarios.ts` ships named scenarios; every one is required:

| Scenario | Port | What it forces | Closes |
|---|---|---|---|
| `dmarcPass` | inbound | normal happy path | AC-S1, AC-F2/F3 |
| `dmarcFail` | inbound | `dmarc=fail` in the structured field | AC-I2 |
| `dmarcAbsent` | inbound | auth field **missing entirely** | AC-I2 (fail-closed) |
| `dmarcHeaderOnly` | inbound | no structured field; a single `Authentication-Results` header from our authserv-id | AC-I2 |
| `dmarcHeaderInjected` | inbound | attacker-supplied `Authentication-Results: ...dmarc=pass` header with a **foreign authserv-id**, plus a real fail | AC-I2 (§6 rule) |
| `badSignature` | inbound | signature bytes flipped | AC-I3 |
| `staleTimestamp` | inbound | timestamp 10 min old | AC-I3 |
| `replayedToken` | inbound | identical (timestamp, token, signature) delivered twice | AC-I3 |
| `unknownLocalPart` | inbound | `cust-999999+subscribe@` | AC-I1 |
| `bodyNamesAnotherFile` | inbound | valid `+file-<tokA>@` whose body says "send me file B" | AC-F2 |
| `requestBomb` | inbound | 200 messages, one sender, 60 s | AC-I4 |
| `shareCap(n)` | private-share | `addViewer` succeeds n times per file ref, then throws `ShareQuotaExceededError` **forever for that ref** | AC-F5 |
| `shareCapSilent(n)` | private-share | accepts past n but records the grant as non-functional (models the "does it degrade silently?" unknown in `research/06 §6`) | risk probe |
| `copySlow(ms)` / `copyFailsOnce` | private-share | rotation under latency and one transient failure | AC-F6 |
| `bounceHard` / `bounceSoft` / `complaint` | outbound | delivery-event webhooks | AC-B5 |
| `attachmentTooLarge(limit)` | outbound | `PayloadTooLargeError` at the provider's real limit | AC-F4 lane choice |
| `sendBudgetExhausted` | outbound | provider daily cap reached mid-broadcast | pacing |
| `zohoRequiresJsonApiAccept` | public-link | 415 unless `Accept: application/vnd.api+json` | adapter contract (`research/05 §2`) |
| `providerOutage(port)` | any | `TransientError` for N calls then recovery | retry/backoff |

**Fidelity discipline.** A fake is a *model*, and a wrong model produces green tests and a
broken product. Two mitigations, both mandatory:

1. **Golden fixtures.** `test/fixtures/providers/**` holds byte-level captured request/response
   payloads. The fakes are built to replay these shapes; the real adapters have contract tests
   that parse the *same* fixtures. Until real credentials exist, fixtures are hand-built from
   the documented shapes in `research/05` and are marked `unverified: true` in a manifest.
2. **Phase 9 (§9) re-records every fixture against live providers and diffs.** Any diff is a
   defect against the fakes, and the fixture manifest flips to `verified`.

### 3.4 Acceptance criteria that **cannot** be closed without live credentials

Named explicitly, per the brief. Everything not on this list is closable with fakes.

| AC | Fakes prove | Only a live run can prove |
|---|---|---|
| **AC-B2** | that we send via the configured domain and record the send | that the *received* message shows SPF/DKIM/DMARC **aligned** — requires real DNS + Brevo domain authentication. **Live-only.** |
| **AC-F4** (second half) | lane selection, the private-share call, the reply | that a recipient with **no Google account** can actually open it via email-OTP visitor sharing — `research/05 §1` marks this **UNCONFIRMED for personal Google accounts**. **Live-only, and it is a go/no-go for the email-only lane.** |
| **AC-F1** (Button A half) | that a link is minted, stored and rendered | that the Zoho URL **resolves to the file** on the founder's paid plan (and the `role_id` mapping in `research/05 §2` is right). **Live-only.** |
| **AC-F5** (real threshold) | our reaction to the quota error, deterministically | *when* Google actually raises it, and whether it degrades silently first. **Live spike.** |
| **AC-B5** | our handling of bounce/complaint events | that Brevo emits the event names/shapes we parse. **Live contract test.** |
| **AC-I2 / AC-I3** (payload shape) | 100% of our behavior | that Mailgun's real payload puts auth-results and signature fields where we read them. **Live contract test.** |

Not acceptance criteria but on the same list, from `docs/05-kickoff-brief.md` P0 spikes: that a
broadcast **lands inside a real filter**, and that the Zoho public link **passes NetFree**.
Neither is testable in software at all.

---

## 4. The Sharing Engine

Against PRD §8 and AC-F5 / AC-F6. This is the one genuinely novel mechanism; everything else is
assembly.

### 4.1 Data model (`share_map` = `file_copies`, the source of truth)

```
files          (id, tenant_id, name, size_bytes, sha256, blob_key,
                request_token UNIQUE, status, created_at)
   -- NOTE: no zoho_public_url column. The public link lives in its own lane-owned row and is
   -- resolved through the lane registry (§3.0); the URL is never the file's identity.

public_links   (id, tenant_id, file_id, storage_account_id, external_id, link_id, url,
                state 'active'|'revoked', created_at)

file_copies    (id, tenant_id, file_id, storage_account_id, provider='gdrive', external_id,
                state 'provisioning'|'active'|'retired'|'failed',
                share_count int NOT NULL DEFAULT 0, created_at, retired_at)
   -- THE invariant, enforced by the database, not by code:
   CREATE UNIQUE INDEX file_copies_one_active ON file_copies (file_id) WHERE state = 'active';

file_shares    (id, tenant_id, file_id, copy_id, recipient_email citext,
                provider_permission_id, granted_at, revoked_at)
   CREATE UNIQUE INDEX file_shares_once ON file_shares (copy_id, recipient_email);
   -- ⇒ a repeated request from the same address is a no-op grant, and the reply is idempotent

copy_intents   (id, tenant_id, file_id, from_copy_id, reason,
                state 'provisioning'|'done'|'failed', new_copy_id, created_at, updated_at)
   CREATE UNIQUE INDEX copy_intents_key ON copy_intents (file_id, from_copy_id, reason);
   -- ⇒ THE idempotency key. A retried job finds the existing intent and reuses its copy.
```

`share_map` is the source of truth; the Drive folder is never enumerated to answer a question.

### 4.2 The algorithm

Two paths. The common path takes **no lock** (it is idempotent by unique index); only rotation
serializes.

```
grantShare(tenant, file, requester):

 FAST PATH  (no advisory lock)
   1. active := SELECT * FROM file_copies WHERE file_id=$1 AND state='active'
        └─ none? → provisionFirstCopy(file)  [same locked routine as rotation]
   2. INSERT INTO file_shares (copy_id, recipient_email, ...) ON CONFLICT DO NOTHING
        └─ conflict ⇒ already granted ⇒ return the existing openUrl.  IDEMPOTENT.
   3. if active.share_count >= soft_threshold  →  goto ROTATE   (pre-emptive, with headroom)
   4. try  privateShare.addViewer(active.external_id, requester)
        ├─ ok                        → UPDATE share_count = share_count + 1; audit; return
        ├─ ShareQuotaExceededError   → DELETE the provisional file_shares row; goto ROTATE  ◀── REACTIVE
        ├─ RateLimitedError          → requeue job with run_after = now + retryAfter
        └─ TransientError            → requeue with exponential backoff (max 6 attempts)

 ROTATE(file, from_copy)                                    -- serialized, idempotent
   BEGIN;
     SELECT pg_advisory_xact_lock(hashtextextended('swenlly.share:' || file_id::text, 0));
     -- (a) someone else already rotated?
     active := SELECT * FROM file_copies WHERE file_id=$1 AND state='active';
     IF active.id <> from_copy.id THEN COMMIT; return grantShare(...)  -- retry fast path
     -- (b) claim/refind the intent
     INSERT INTO copy_intents (file_id, from_copy_id, reason, state)
       VALUES ($1, $2, 'quota', 'provisioning')
       ON CONFLICT (file_id, from_copy_id, reason) DO UPDATE SET updated_at = now()
       RETURNING *;
     IF intent.state = 'done' THEN COMMIT; return grantShare(...)      -- reuse prior copy
     -- (c) provision (network I/O, see the tradeoff below)
     newRef := privateShare.copy(from_copy.external_id, name)          -- or upload from blob
                 -- fallback if copy() unsupported/failed: blobStore.get → privateShare.upload
     -- (d) atomic swap — the partial unique index makes two active copies impossible
     UPDATE file_copies SET state='retired', retired_at=now() WHERE id=from_copy.id;
     INSERT INTO file_copies (file_id, external_id, state, share_count) VALUES (..., 'active', 0);
     UPDATE copy_intents SET state='done', new_copy_id=... WHERE id=intent.id;
   COMMIT;
   return grantShare(...)   -- now hits the fresh copy via the fast path
```

**Concretely, the Postgres mechanics asked for:**

- **The advisory lock.** `pg_advisory_xact_lock(hashtextextended('swenlly.share:'||file_id::text, 0))`
  — a *transaction-scoped* lock (auto-released on COMMIT/ROLLBACK/crash; no leak path, unlike
  session-scoped `pg_advisory_lock`). `file_id` is a UUID that is already tenant-scoped, so the
  key is per-`(tenant, file)` by construction. `hashtextextended` gives the `bigint` the lock API
  wants. A `lock_timeout` of 15 s and a `statement_timeout` of 30 s are set on the rotation
  transaction so a stuck provider call cannot wedge a file forever.
- **Idempotency.** Three independent layers, in decreasing trust:
  1. `copy_intents (file_id, from_copy_id, reason)` unique — a retried job reuses its copy.
  2. `file_copies (file_id) WHERE state='active'` partial unique — the database physically
     refuses a second active copy, even if the code is wrong.
  3. `file_shares (copy_id, recipient_email)` unique — a repeated request never double-grants.
- **The lock/network tradeoff, stated.** Rotation holds an advisory lock across one provider
  round-trip (`copy`). Holding a lock across I/O is normally a smell; the alternative —
  optimistic rotation — permits double-provisioning under exactly the burst the mechanism
  exists to survive. Accepted, bounded by `lock_timeout`, and the blast radius is one file for
  one tenant. The **fast path**, which is >99% of calls, holds no lock at all.
- **Pacing.** A per-copy token bucket (`share_pace_per_minute`, default 30, config) implemented
  as `jobs.run_after` — a burst of queued grants against a *fresh* copy is spread, not blasted,
  so we do not re-trigger the velocity heuristic on the new file (`research/05 §1`).
- **`soft_threshold` is headroom, never a ceiling.** Default 500, per-tenant configurable, and
  the system is correct with it set to `Infinity`: the reactive `ShareQuotaExceededError` branch
  is the real mechanism, the threshold only smooths the boundary. This is
  `docs/lessons.md` 2026-09-07 (backend spike) obeyed literally.
- **"Retire" means *no new shares*, not *revoke*.** Existing viewers on a retired copy keep
  working. Revoking would break every recipient who already received the file and would violate
  the spirit of AC-F5. Flagged in §12.5 for founder confirmation.

### 4.3 How a test forces the quota path (no credentials)

```ts
// test/acceptance/AC-F5.quota-rotation.test.ts
const share = new FakePrivateShare(scenarios.shareCap(3));     // 3 grants per ref, then throw
const app   = await createTestApp({ ports: { privateShare: share } });
const file  = await seedFile(app, tenantA, { sizeBytes: 50 * MB });

for (const addr of ['a@x.com','b@x.com','c@x.com','d@x.com'])
  await deliverInbound(app, fileRequestFrom(addr, file.requestToken));  // DMARC pass
await app.jobs.drainAll();

assert.equal(await countCopies(file), 2);                       // exactly one rotation
assert.equal(await activeCopy(file).share_count, 1);            // d@ landed on the new copy
assert.equal(await retiredCopy(file).share_count, 3);
for (const addr of [...])                                       // AC-F5: nobody sees an error
  assert.match(lastReplyTo(addr).body, /לקובץ|קישור/);
assert.equal(await countRepliesMatching(/quota|error|שגיאה/), 0);
```

```ts
// test/acceptance/AC-F6.rotation-concurrency.test.ts   — needs a REAL Postgres, 20 connections
const share = new FakePrivateShare(scenarios.shareCap(10), { copyLatencyMs: 250 });
await Promise.all(range(20).map(i => grantShare(tenantA, file, `u${i}@x.com`)));

assert.equal(await countCopies(file), 2);                       // never 3, never 1
assert.equal(await countIntents(file), 1);                      // one intent per (file, from_copy)
assert.ok(share.calls('copy').length === 1);                    // the lock actually serialized
assert.ok(share.maxConcurrent('copy') === 1);
assert.ok(await noCopyExceeds(10));                             // never overshot the cap
```

The `shareCap` fake throws **per external ref**, exactly like a per-file quota, so the rotation
is genuinely exercised rather than mocked away. `copyLatencyMs` widens the race window on
purpose; without latency the concurrency test can pass by accident.

---

## 5. Multi-tenancy: PostgreSQL Row-Level Security, forced

**Chosen: RLS, `FORCE ROW LEVEL SECURITY`, on every tenant-scoped table.**
**Rejected: an enforced repository layer as the primary mechanism.**

Rationale: a repository layer fails *open* on the day someone adds a raw query, a reporting
endpoint, a migration script, or a new repository that forgets the scope — and the failure is
silent, producing plausible data from the wrong tenant. RLS fails *closed* on the same day.
Given that the worst outcome in this product is "customer A's broadcast reached customer B's
subscribers", the boundary belongs where forgetting it is impossible. A tenant-aware repository
layer still exists — as a convenience and a second line, **not** as the enforcement.

### Mechanics (build exactly this)

**Three database roles.**

| Role | Rights | Used by |
|---|---|---|
| `swenlly_owner` | owns the schema; runs migrations | migration runner only |
| `swenlly_app` | `NOSUPERUSER`, **no `BYPASSRLS`**; SELECT/INSERT/UPDATE/DELETE on tenant tables | `appPool` — every request and every job, always inside `withTenant()` |
| `swenlly_system` | `NOSUPERUSER`, **no `BYPASSRLS`**; grants **only** on `tenants`, `inbound_messages`, `inbound_quarantine`, `webhook_nonces`, `rate_counters`, `jobs`, `anomalies`, `audit_log` | `systemPool` — the pre-tenant-resolution stage and the queue |

`swenlly_system` *cannot read `subscribers` or `files` at all* — not by policy, by `GRANT`. The
pre-resolution code path is therefore structurally incapable of a cross-tenant read. Once a
tenant is resolved, work continues on `appPool` under `withTenant()`.

**The policy, on every tenant-scoped table:**

```sql
ALTER TABLE subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscribers FORCE  ROW LEVEL SECURITY;   -- applies to the table owner too
CREATE POLICY tenant_isolation ON subscribers
  USING      (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
```

`current_setting(..., true)` returns NULL when unset ⇒ the comparison is NULL ⇒ **no rows, and
no insert**. Forgetting to set the tenant is a zero-row result, never a cross-tenant one.

**The only way to get a connection:**

```ts
await withTenant(tenantId, async (tx) => { ... });
// BEGIN; SET LOCAL app.tenant_id = $1; <fn>; COMMIT;
// SET LOCAL ⇒ scoped to the transaction ⇒ cannot leak across pooled connections.
```
`tenantId` is bound as a **parameter**, never interpolated. `appPool` is not exported; the only
export from `db/pool.ts` is `withTenant` and `withSystem`.

### How AC-B1 and AC-D2 are tested

1. **Schema-introspection test (the highest-value one).** Iterate `information_schema` for every
   table carrying a `tenant_id` column and assert: RLS enabled **and** forced **and** a policy
   exists **and** `swenlly_app` lacks `BYPASSRLS`. *A new table added without RLS fails the
   build.* This is the test that keeps the boundary true in six months.
2. **RLS soak.** Seed tenants A and B with rows in every tenant-scoped table. Under
   `withTenant(A)`, `SELECT count(*)` from each table and assert the count equals A's seeded
   count exactly; attempt an `INSERT` with `tenant_id = B` and assert it is rejected by
   `WITH CHECK`; attempt `SELECT` with no tenant set and assert zero rows.
3. **AC-B1 specifically.** Materialize a broadcast for tenant A while B has subscribers whose
   addresses are known; assert `broadcast_recipients` contains exactly A's active subscribers,
   and that the outbound fake was handed zero addresses belonging to B. Then, adversarially,
   call the materialization with a forged `tenant_id` in the request body and assert it is
   ignored (tenant comes from the session, never from the payload).
4. **AC-D2 specifically.** For every `GET`/`POST` route under `/api/`, drive it with tenant A's
   session against a resource id owned by tenant B and assert **404** (not 403 — do not confirm
   existence). This is a table-driven test over the route manifest, so a new route without the
   check fails.

**Cost accepted:** RLS costs an extra `SET LOCAL` per transaction and makes cross-tenant admin
queries deliberately awkward. That awkwardness is the feature.

---

## 6. Inbound webhook security (AC-I3, AC-I2)

### 6.1 Signature verification

Mailgun route POSTs arrive as `multipart/form-data` carrying `timestamp`, `token`, `signature`.

1. **Capture the raw body first.** A Fastify `preParsing` hook buffers the raw bytes (hard cap
   **30 MB**; over-cap → 413, no parse, no job). Nothing downstream may parse before step 3.
2. **Parse the multipart into memory** with per-field and per-file limits — parsing is required
   to *reach* the signature fields, so it happens before verification, but nothing is trusted
   and nothing is persisted until step 3 passes.
3. **Verify:** `HMAC-SHA256(key = MAILGUN_WEBHOOK_SIGNING_KEY, msg = timestamp + token)`,
   compared to the hex `signature` with **`crypto.timingSafeEqual`** on equal-length buffers.
   Any mismatch, missing field, or malformed hex → **401, no side effects, one log line, one
   `anomalies` row**. Never a 500 (a 500 tells an attacker they moved the needle).
4. **Freshness:** reject if `|now − timestamp| > 300 s`. Bounds the replay window.
5. **Replay protection:** `INSERT INTO webhook_nonces (token, seen_at) VALUES ($1, now())` where
   `token` is the primary key. A unique violation ⇒ replay ⇒ **200 OK with no action** (200 so
   the provider stops retrying; the action is the *absence* of an action). A janitor job deletes
   nonces older than 600 s.
6. **Message-level idempotency**, separate from the nonce: `inbound_messages` is unique on
   `(provider, provider_message_id, recipient)`. Mailgun's own delivery retries therefore cannot
   produce two subscribes or two file shares even with a fresh nonce.
7. **Defense in depth:** the webhook path contains a 32-byte random segment
   (`/hooks/inbound/<random>`), the endpoint has its own IP rate limit, and — where Mailgun
   publishes source ranges — an IP allowlist. See the accepted risk in §10.4.

### 6.2 Reading the auth results, and the exact fail-closed rule

```ts
function readAuthResults(msg: RawInbound): AuthResults {
  // 1. PREFER the provider's structured field (Mailgun 2026: auth results in route POSTs).
  // 2. FALL BACK to an `Authentication-Results` header — but ONLY one whose authserv-id
  //    equals config.inbound.authservId (e.g. "mx.mailgun.org").
  //    Headers with any other authserv-id are attacker-supplied text and are IGNORED.
  //    If two headers claim OUR authserv-id, take the LAST one added (topmost received) and
  //    record `ambiguous: true`.
  // 3. Otherwise → { dmarc: 'absent', source: 'none' }.
}
```

**The gate:**

```
proceed  ⇔  auth.dmarc === 'pass'
            AND organizationalDomain(auth.dmarcFromDomain) === organizationalDomain(msg.from.domain)
otherwise → QUARANTINE
```

**Fail-closed behavior when the field is absent** — spelled out because the brief asks for it,
and because "absent" is the case a naive implementation gets wrong:

- `absent`, `unparseable`, `none`, `neutral`, `softfail`, `fail`, a missing header, an
  unreadable header, a header from an unknown authserv-id, **and any exception thrown inside
  `readAuthResults`** are all treated **identically to `fail`**. There is no "unknown → allow"
  branch and no "SPF passed so it's probably fine" branch. `try/catch` around the whole
  evaluation returns `'unparseable'`; it does not return "pass".
- Quarantine means, precisely: write `inbound_quarantine` (message id, tenant if resolved,
  from, the auth verdict and its raw text, reason), write one `audit_log` row, raise a
  dashboard `anomalies` row, **and dispatch nothing** — no subscribe, no pending row, no
  confirmation email, no file share, no auto-reply. *No mail is sent to the purported sender*,
  because that would make the platform a spoof-amplifier.
- The DMARC gate applies to **every** inbound intent, including `+confirm-` and `+unsub-`. A
  confirmation is a consent record; it must be as authenticated as the request.
- Only DKIM/SPF pass with DMARC absent is still a quarantine. `research/03 §2` is explicit that
  either alone can pass for the *attacker's* domain while `From:` is forged.

> **AMENDMENT (2026-09-08, Trust & Safety, RT-01 — CRITICAL).** The pseudocode above and its
> "PREFER the field, FALL BACK to the header" order both understate what changed. The AI red
> team (`docs/review/22-red-team.md`) demonstrated that `fields['authentication-results']` is
> **not** structurally distinguishable from attacker-written message content: for a fully-parsed
> Mailgun route, the provider posts every MIME header of the incoming message as its own form
> parameter, so a sender's own `authentication-results:` header becomes this field. The field
> path applied no authserv-id check at all (the CRITICAL bug), and even fixed, a bare header
> claiming our own authserv-id is not proof of origin either — `mx.mailgun.org` is Mailgun's own
> public, documented identifier, not a secret we hold.
>
> Since which field name is genuinely provider-computed cannot be settled without a captured
> live payload (§10.1), the rule is now: **only a `Shape B` (an A-R value string) in the field,
> whose own embedded authserv-id equals the configured one exactly, may grant a `pass`.**
> Everything else this function reads — the JSON shape (no authserv-id to check at all),
> `x-mailgun-authentication-results` (dropped: RT-01 forged it identically, and this codebase
> has never confirmed Mailgun uniquely owns that name), and the header path (authserv-id
> matched, but unprovable) — is still read and still reported honestly for a **non-pass**
> verdict (a downgrade can only make the fail-closed gate stricter, never looser), but a `pass`
> from any of them is downgraded to `unparseable`. A field and a header that both carry
> verifiable evidence and **disagree** are treated as worse than either alone: `unparseable`,
> `ambiguous: true`. `ambiguous` is now consumed by `authGate.ts`, which refuses on it — a
> signal no control read was "a comment pretending to be a defence" (RT-01 finding, item 4).
>
> `config.inbound.authservId` (`MAILGUN_INBOUND_AUTHSERV_ID`) also gained an explicit production
> requirement: the schema default (`mx.mailgun.org`) is kept for dev/test convenience, but
> `NODE_ENV=production` with `PROVIDER_INBOUND=mailgun` now fails fast unless the RAW
> environment sets the variable itself — an operator must type the value they are trusting, not
> silently inherit a hardcoded default. See `apps/api/src/adapters/mailgun/authResults.ts`'s own
> header comment for the full reasoning and `apps/api/src/config.ts` for the check.

### 6.3 The rate gate (AC-I4)

Fixed-window counters in Postgres: `rate_counters (scope_key, window_start, count)` with
`INSERT ... ON CONFLICT (scope_key, window_start) DO UPDATE SET count = rate_counters.count + 1
RETURNING count`. Scopes, all configurable per tenant, all evaluated **before** intent
classification so bombing is dropped cheaply: `sender:<sha256(addr)>`, `tenant:<id>`,
`file:<id>`, `sender:<h>|tenant:<id>`, and a global `platform:` circuit breaker. Over limit ⇒
drop + `anomalies` row + audit; **never a bounce or an auto-reply** (same amplifier reasoning).
AC-I4's "without affecting other tenants" is proved by asserting tenant B's counters and
processing are untouched while A is over limit.

---

## 7. Auth, config, secrets, environments

### 7.1 Customer dashboard auth — deliberately boring

**Chosen:** email + password (**argon2id**, `node:crypto` `argon2` via `@node-rs/argon2`),
**server-side sessions in Postgres**, cookie `__Host-swenlly_sid`; `HttpOnly`, `Secure`,
`SameSite=Lax`, 128-bit random id stored **hashed** (SHA-256) in `sessions`. Sliding 14-day
expiry, absolute 90-day cap. Logout and "sign out everywhere" delete rows — instant revocation.
CSRF: `SameSite=Lax` plus a required `X-Swenlly-CSRF` header on every state-changing request
(a header a cross-site form cannot set). Login is rate-limited per IP and per account with
progressive delay; failures are audit-logged.

**Password reset uses a 8-digit one-time CODE emailed to the user and typed into the page — not
a link.** Same for optional email step-up. This is not a stylistic choice: the buyer may be
behind the same filter as their audience, and a reset *link* on `swenlly.com` may simply not
load. Every authentication artifact in this system must survive a browser that cannot follow
arbitrary URLs.

**Rejected:** JWTs (revocation requires a denylist, i.e. the session table you were avoiding);
magic links (a link that may not load); Google/social login (a third-party domain that may not
load, and the audience explicitly avoids Google account creation); Auth0/Clerk/Supabase Auth (a
hard-to-reverse third-party dependency on a domain we do not control, for a login form).

Deferred, noted: TOTP MFA, team seats (PRD §3 non-goal), SSO. One `users` row ↔ one `tenant_id`
for the MVP; the schema carries a `tenant_members` join table from day one so seats do not
require a migration of the session model later.

### 7.2 Config

Single `config.ts`, one Zod schema, **validated at boot; the process refuses to start on a
violation** — including the rule *"if any provider mode is `live`, its credential vars must be
present and non-empty"*. Config is read once into an immutable object and injected; there is no
`process.env` access below `config.ts` (lint-enforced).

```
NODE_ENV                       development | test | production
ROLE                           web | worker | both
APP_BASE_URL                   https://app.swenlly.com
PLATFORM_MAIL_DOMAIN           mg.swenlly.com

DATABASE_URL                   postgres://swenlly_app@localhost:5432/swenlly
DATABASE_SYSTEM_URL            postgres://swenlly_system@localhost:5432/swenlly
DATABASE_OWNER_URL             (migrations only)

PROVIDER_INBOUND               fake | mailgun
PROVIDER_OUTBOUND              fake | brevo
PROVIDER_PRIVATE_SHARE         fake | gdrive
PROVIDER_PUBLIC_LINK           fake | zoho
PROVIDER_BLOB                  memory | fs | s3
PROVIDER_SCENARIO              (test/dev only) a named scenario set, e.g. "dmarcFail,shareCap:3"

MAILGUN_WEBHOOK_SIGNING_KEY / MAILGUN_API_KEY / MAILGUN_INBOUND_AUTHSERV_ID
BREVO_API_KEY / BREVO_WEBHOOK_TOKEN
GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REFRESH_TOKEN
                               # a real USER account, never a service account (§3.0.2);
                               # scope drive.file ONLY
GOOGLE_DRIVE_ROOT_FOLDER_ID
ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET / ZOHO_REFRESH_TOKEN / ZOHO_TEAM_FOLDER_ID
SESSION_SECRET

LANE_PUBLIC_LINK_ENABLED       default true   # the NetFree de-whitelisting kill switch
LANE_PRIVATE_SHARE_ENABLED     default true
LANE_ATTACHMENT_ENABLED        default true

ATTACHMENT_MAX_BYTES           default 15_000_000  (see §12.6 — NOT 20 MB by default)
SHARE_SOFT_THRESHOLD           default 500
SHARE_PACE_PER_MINUTE          default 30
PENDING_SUBSCRIBER_TTL_DAYS    default 7
RAW_INBOUND_TTL_DAYS           default 14
CONSENT_EVIDENCE_RETENTION_YEARS  default 7   (see §12.4 — founder/legal decision)
```

The five provider switches are **independent**, so a live Mailgun run can still use fake Drive.
`PROVIDER_SCENARIO` is rejected by the config schema when `NODE_ENV=production`.

### 7.3 Secrets

MVP secrets are **platform-level, not per-tenant**, and live only in environment variables
injected by the host's secret manager. Nothing provider-credential-shaped is stored in Postgres
for the MVP — which is the direct dividend of the "no per-customer OAuth" lock, and it means
there is no token vault to breach (`research/03 §1`). When the post-MVP own-domain / own-account
tier arrives, per-tenant secrets get a KMS envelope-encrypted `tenant_secrets` table; the
`ports/` shape already allows a per-tenant credential resolver, so that is an additive change.
`.env` is git-ignored; `.env.example` is committed with placeholder values only; a pre-commit
secret scan runs in CI.

### 7.4 Environments and boot

| Env | Providers | Database | Notes |
|---|---|---|---|
| `test` | **all fake, always** (config schema *rejects* a live provider when `NODE_ENV=test`) | ephemeral DB per run, created from a migrated template | must pass with no network at all |
| `development` | fake by default; any one switchable to live | local cluster via `scripts/db-up.sh` | `PROVIDER_SCENARIO` available |
| `staging` | live, but a **separate** Mailgun domain, Brevo sender, Drive folder and Zoho team folder | managed Postgres | where the Phase-9 contract tests run |
| `production` | live | managed Postgres, PITR backups | |

Boot sequence, identical in all four: `main.ts` → `loadConfig()` (fail fast) → `buildPorts(config)`
in `composition.ts` → `createApp({ config, ports, db, clock })` → `ROLE` decides whether to
`listen()`, start the worker loop, or both. **Tests call `createApp` directly with fake ports
and a controllable `Clock`** — there is no HTTP server, no network, and no wall-clock in a unit
or acceptance test.

**Test database without Docker:** `scripts/db-up.sh` starts a cluster (reusing the system
cluster via `pg_ctlcluster`, or `initdb` into `.tmp/pgdata` on a free port when there is none),
creates the roles from §5, migrates a `swenlly_test_template` database once, and each test file
does `CREATE DATABASE ... TEMPLATE swenlly_test_template` — fast, isolated, no container. Most
tests roll back a transaction per case; the concurrency tests (AC-F6) need real committed
concurrency and get a dedicated database with `TRUNCATE` between cases.

---

## 8. Repository layout — follow this verbatim

```
swenllyMailing/
├─ package.json                    # npm workspaces root. scripts: dev test test:ac lint typecheck db:*
├─ tsconfig.base.json
├─ .env.example                    # every var in §7.2, placeholder values only
├─ scripts/
│  ├─ db-up.sh   db-down.sh   db-reset.sh      # local Postgres 16 cluster, NO docker
│  ├─ migrate.ts                                # numbered .sql runner, advisory-locked
│  └─ seed-dev.ts                               # two tenants, subscribers, a file — for the dashboard
├─ db/
│  ├─ migrations/0001_extensions.sql … 00NN_*.sql
│  ├─ roles/roles.sql                           # swenlly_owner | swenlly_app | swenlly_system (§5)
│  └─ policies/rls.sql                          # every ENABLE + FORCE + POLICY, in one reviewable file
├─ apps/
│  ├─ api/
│  │  ├─ src/
│  │  │  ├─ main.ts                 # process entry; ROLE dispatch
│  │  │  ├─ config.ts               # Zod env schema; the ONLY process.env reader
│  │  │  ├─ composition.ts          # fake vs real wiring; the ONLY file importing both layers
│  │  │  ├─ app.ts                  # createApp({config, ports, db, clock})
│  │  │  ├─ http/
│  │  │  │  ├─ server.ts  routes.manifest.ts
│  │  │  │  ├─ middleware/{rawBody,session,csrf,rateLimit,errorHandler}.ts
│  │  │  │  └─ routes/
│  │  │  │     ├─ webhooks.inbound.ts   webhooks.delivery.ts
│  │  │  │     ├─ auth.ts
│  │  │  │     └─ dashboard/{subscribers,broadcasts,files,audit,settings}.ts
│  │  │  ├─ domain/
│  │  │  │  ├─ tenant/     {resolveAddress.ts, senderIdentity.ts, settings.ts}
│  │  │  │  ├─ inbound/    {pipeline.ts, authGate.ts, rateGate.ts, classify.ts, quarantine.ts}
│  │  │  │  ├─ subscribe/  {subscribe.ts, confirm.ts, hebrewConfirm.ts, purge.ts}
│  │  │  │  ├─ consent/    {records.ts, proof.ts}
│  │  │  │  ├─ filerequest/{handle.ts, trust.ts, laneSelect.ts}
│  │  │  │  ├─ sharing/    {engine.ts, rotate.ts, pace.ts, shareMap.ts}     ◀── §4
│  │  │  │  ├─ delivery/   {lane.ts, registry.ts, publicLinkLane.ts, privateShareLane.ts, attachmentLane.ts}
│  │  │  │  ├─ files/      {upload.ts, buttons.ts, tokens.ts, storageAccounts.ts}
│  │  │  │  ├─ broadcast/  {compose.ts, filterLint.ts, materialize.ts, send.ts, unsubscribe.ts}
│  │  │  │  ├─ deliveryevents/ {events.ts, suppression.ts}
│  │  │  │  └─ audit/      {log.ts, anomalies.ts}
│  │  │  ├─ ports/         {inbound-mail,outbound-mail,private-share,public-link,blob-store,types}.ts
│  │  │  ├─ adapters/
│  │  │  │  ├─ mailgun/    brevo/    gdrive/    zoho/    blob-fs/    blob-s3/
│  │  │  │  └─ fakes/      {fakeInbound,fakeOutbound,fakePrivateShare,fakePublicLink,fakeBlob,scenarios}.ts
│  │  │  ├─ db/            {pool.ts (withTenant/withSystem), schema.ts, repositories/*.ts}
│  │  │  ├─ jobs/          {queue.ts, worker.ts, handlers/*.ts}
│  │  │  └─ lib/           {clock.ts, ids.ts, hebrew.ts, emailAddress.ts, errors.ts, logger.ts}
│  │  └─ test/
│  │     ├─ unit/**                              # pure, no DB
│  │     ├─ integration/**                       # real Postgres, fake providers
│  │     ├─ acceptance/AC-<ID>.<slug>.test.ts    # ONE file per acceptance criterion, named by ID
│  │     ├─ contract/<provider>.contract.test.ts # real adapter parsed against golden fixtures
│  │     ├─ arch/{imports,rls,routes}.test.ts    # boundary + RLS-coverage + route-manifest tests
│  │     ├─ fixtures/providers/**                # captured payloads + manifest.json (verified flag)
│  │     └─ helpers/{app,db,clock,inbound,assertAudit}.ts
│  └─ web/
│     ├─ src/{main.tsx, app/, pages/, components/, api/, i18n/he.ts, styles/}
│     ├─ index.html  vite.config.ts  tailwind.config.ts
│     └─ test/**                                 # component tests; Playwright smoke in test/e2e
└─ docs/design/10-architecture.md                # this file
```

Conventions the engineers follow without discussion: file names `camelCase.ts`, types
`PascalCase`, SQL in `db/` and repositories only, every acceptance test named for its AC id,
every new tenant-scoped table added to `db/policies/rls.sql` in the same commit as its migration.

---

## 9. Build sequence

Nine phases. Each is independently runnable (`npm run dev` works at the end of every one) and
independently testable (`npm test` green at the end of every one). Phases 3 and 5 can run in
parallel with 2 and 4 respectively once Phase 1 lands.

| # | Phase | Delivers | Exit criteria (ACs closed) |
|---|---|---|---|
| **0** | **Foundation** | repo layout, config+Zod, migration runner, three DB roles, `withTenant`/`withSystem`, job queue + worker, clock, logger, audit-log skeleton, fake registry + scenarios, test harness (template DB, no Docker) | `npm test` green with zero business logic; the **arch tests** (import boundaries, RLS coverage, route manifest) pass. No ACs, but this is the basis of AC-B1/AC-D2. |
| **1** | **Inbound ingest & gates** | webhook route, raw-body + signature + freshness + nonce, `inbound_messages`, tenant resolve, auth gate, rate gate, quarantine, anomalies | **AC-I1, AC-I2, AC-I3, AC-I4** |
| **2** | **Subscribe & consent** | pending subscriber, confirmation send, Hebrew "כן" matcher, activation, welcome, consent records + proof view API, TTL purge, per-tenant consent mode | **AC-S1, AC-S2, AC-S3, AC-S5, AC-S6** |
| **3** | **Dashboard auth + read API + shell** | users/sessions, login, code-based reset, CSRF, route manifest, RTL React shell, subscribers + consent screens | **AC-D2**; partial AC-D1 |
| **4** | **Broadcast & outbound** | composer API + filter-safety lint, recipient materialization (+ the fail-closed insert trigger), paced send, unsubscribe (mailto + `List-Unsubscribe`), Brevo event webhook, suppression | **AC-B1, AC-B3, AC-B4, AC-B5, AC-S4** (AC-B2 deferred to Phase 9) |
| **5** | **Files, lanes & the two buttons** | blob store, `storage_accounts`, the `DeliveryLane` registry + three lanes + kill switches, lane placeholders in broadcast bodies, upload API, request-token minting, Zoho public link, Button A + Button B, dashboard file screen | **AC-F1** (fake-level; live half in Phase 9) **+ the kill-switch test**: public-link lane disabled ⇒ the product still delivers, no 500s, no dangling links |
| **6** | **File-request action** | token→file resolve, body-injection resistance, requester-trust evaluation, attachment lane, reply, audit | **AC-F2, AC-F3, AC-F7**; AC-F4 attachment half |
| **7** | **Sharing Engine** | `file_copies`/`copy_intents`, fast path, reactive rotation, advisory lock, pacing, rotation + concurrency tests | **AC-F5, AC-F6**; AC-F4 private-share half (fake-level) |
| **8** | **Dashboard legibility** | anomaly surfaces, "did the automation happen" timeline, consent proof export, "who has received this file", delivery/bounce panel | **AC-D1** in full |
| **9** | **Live bring-up & contract tests** | real adapters wired against staging credentials; re-record and diff every golden fixture; run the three P0 spikes from the kickoff brief | **AC-B2**; live halves of **AC-F1, AC-F4**; re-confirm AC-I2/I3/B5 against real payloads; fixture manifest flips to `verified` |

Ordering rationale: the gates (Phase 1) come before anything that can act, so no phase ever
exists in a state where a spoofed message could produce a side effect. Consent (2) precedes
sending (4) so there is never a build in which a broadcast could reach a pending row. The
Sharing Engine (7) comes last among the file phases because it is the only component with a
concurrency contract, and it should be written against a file lane that already works.

---

## 10. Risks accepted, and what was not verified

### 10.1 Not verified (no credentials, no network to the providers)

Everything in §3.4, plus: the exact Mailgun multipart field names and auth-results field shape;
Brevo's real attachment size limit and event payload names; Google's `sharingRateLimitExceeded`
reason string and whether it degrades silently before erroring; `files.copy` behavior on large
files; Zoho's `role_id`→permission mapping and its rate limits; whether Google visitor sharing
is on for the chosen account type. **The fakes are a model built from `docs/research/05`, not
from observation.** A wrong model yields green tests and a broken product — this is the single
largest risk in the plan, and Phase 9 exists solely to retire it.

### 10.2 Accepted architectural tradeoffs

- **Postgres as the queue and the rate limiter.** Ceiling ~10² jobs/s. Fine to well past MVP;
  revisit at sustained >50/s.
- **An advisory lock held across one provider round-trip** during rotation (§4.2). Bounded by
  `lock_timeout`; blast radius is one file.
- **Fixed-window rate limiting** allows a 2× burst at a window boundary. Acceptable for an
  abuse-throttle; a sliding window is a later refinement.
- **One deployable.** A hot inbound tenant shares a process with the dashboard. The module
  boundaries make extraction cheap; doing it now would be premature.
- **Retired Drive copies are never revoked** (§4.2), so a past recipient keeps access
  indefinitely. This trades `research/03 §7`'s revocability preference for not breaking existing
  recipients. §12.5.
- **Shared sending reputation** across tenants is inherent to the locked platform-domain model
  (`research/06 §5.4`). Mitigated by double opt-in, per-tenant send budgets and complaint-driven
  suppression; not eliminated.
- **Central-account single point of failure.** One Google or Zoho suspension is a platform-wide
  outage (`research/06 §7.7`). Two things convert an extinction event into an outage: the
  `blob-store` port (§3.1) keeps our own canonical bytes, and `storage_accounts` (§3.0.1) makes
  "add an account and re-provision" a data operation rather than a migration. We deliberately do
  **not** shard across accounts in the MVP — we stay *shardable*.

### 10.3 Not designed here (deliberately out of scope)

Schema DDL, indexes and constraints beyond the invariant-bearing ones in §4/§5
(→ database-engineer); screens, copy and RTL visual system (→ product-designer,
ui-visual-designer); hosting, CI, backup/PITR, secret injection, DNS (→ platform-engineer,
devops-engineer); the System-2 branded embed page (different repo).

### 10.4 Two security notes worth their own line

- **Mailgun's signature covers `timestamp + token`, not the request body.** An attacker who
  *observes* a valid triple within the 300 s window could POST a different body. Observation
  requires TLS interception, and the nonce store makes each triple single-use, so the practical
  window is "an attacker who can MITM us and beat our own delivery". Accepted, with the
  unguessable path, the IP allowlist and the freshness window as compensating controls, and
  logged here so a future reviewer does not have to rediscover it.
- **`Authentication-Results` is attacker-writable message content.** The §6.2 authserv-id rule
  is the entire defense. It is easy to get wrong and it is the first thing the AI red team
  should attack; `scenarios.dmarcHeaderInjected` exists specifically to keep it honest.

---

## 11. Sender identity (implementing the locked sending model)

Recorded because engineers will otherwise guess. `domain/tenant/senderIdentity.ts` resolves,
per outbound message, from tenant settings:

| Message class | From | Reply-To | Envelope / return-path |
|---|---|---|---|
| **Broadcast** (default) | `"<owner display name>" <broadcast@{platform-domain}>` | **owner's email** (locked) | platform domain, SPF/DKIM aligned |
| **Broadcast** (tenant has own verified domain) | `"<owner name>" <...@{tenant domain}>` | owner's email | tenant domain (their DKIM) |
| **System / transactional** — confirmation, welcome, file delivery, quarantine notice | `"<owner name>" <no-reply@{platform-domain}>` | **`cust-<id>+confirm-<tok>@` / `+file-<tok>@` machine address** | platform domain |

The machine `Reply-To` on system mail is **required** for the automation loop to close (a "כן"
reply must reach us, not the owner). It is an interpretation of the locked decision, not a
change to it — see §12.2. Own-domain sending is a **seam only** in the MVP: the resolver and the
settings column exist; domain onboarding and DKIM provisioning are not built (§12.12).

Inbound address grammar (one canonical form, parsed case-insensitively, `+` and `-` both
accepted as the separator so a client that mangles plus-addressing still routes):

```
cust-<tenantSlug>@                     bare catch-all, low-trust keyword fallback
cust-<tenantSlug>+subscribe@           subscribe intent
cust-<tenantSlug>+confirm-<token>@     double-opt-in confirmation
cust-<tenantSlug>+file-<token>@        file request  (token = 128-bit, base32, unguessable)
cust-<tenantSlug>+unsub-<token>@       unsubscribe
```

Anything else → drop, audit, no reply (AC-I1).

---

## 12. Concerns for the founder

Raised, not silently resolved. Each names the conflict, the reading I would build, and what I
need confirmed. **1, 3 and 8 are the ones I would not start Phase 4/6 without an answer to.**

1. **AC-B3 (reply-based unsubscribe) is not implementable under the locked sending model.**
   The lock sets `Reply-To` = the owner's email on broadcasts. A recipient who replies "הסר"
   therefore replies **to the owner's mailbox, which we do not read** — so the platform cannot
   move them to UNSUBSCRIBED, and AC-B3 cannot pass as written. *Proposed reading:* the footer
   carries a pre-filled `mailto: cust-<id>+unsub-<token>@platform` button (the same filter-safe
   pattern as Button B, no HTTP link involved) **plus** an RFC 8058 `List-Unsubscribe:
   <mailto:…>` header for one-click in Gmail; and the dashboard gives the owner a one-click
   "mark unsubscribed" for replies that land in their own inbox. **Confirm this satisfies AC-B3,
   or relax the `Reply-To` lock for broadcasts.**
2. **Transactional mail needs a machine `Reply-To`.** I read the locked `Reply-To` = owner rule
   as governing **marketing broadcasts**, and system mail (confirmation / file delivery) as
   using a machine address so the "כן" loop closes, with the owner's name still in `From`.
   Confirm.
3. **PRD Flow C dropped `research/03`'s allowlist-or-confirm control, and the precedence rules
   contradict each other about whether it may.** `00-README` rule 1 says the PRD wins; rule 5
   says `03` is authoritative for safety controls and no PRD may relax them. AC-F7 still asks
   the audit log to record "allowlist/confirm status", which suggests the control was meant to
   survive. *Proposed reading (the stricter one, per PRD §9's own "stricter only" clause):*
   implement a per-tenant `unknown_requester_policy` with default **`confirm`** — a requester
   who is an existing confirmed subscriber or on the owner's allowlist gets the file
   immediately; a genuinely unknown address gets a "reply to receive" confirmation first. In
   practice this affects almost nobody, because Button B is pressed by the tenant's own
   subscribers. It closes the one residual hole the "share only to the verified From" property
   does not: a **leaked or forwarded `+file-` token**. **Confirm the default.**
4. **AC-S3 and §9 retention pull in opposite directions.** AC-S3 requires the *raw text* of the
   request and the confirmation to be retrievable as legal proof; §9 requires short retention on
   raw inbound content. *Proposed reading:* the two consent-bearing messages are copied into
   `consent_records` and retained for a legal-proof period; **all other** raw inbound bodies are
   purged on a short TTL. **I need the retention period** (default in config is 7 years) — and
   this is regulated PII under Amendment 13, so it is a legal answer, not an engineering one.
5. **"Retire the old copy" (PRD §8) — does retire mean revoke?** I build retire = *no new shares
   on it*; existing viewers keep working. Revoking would strip access from everyone who already
   received the file and would contradict AC-F5's promise that a requester "always receives a
   working share". Confirm.
6. **AC-F4's "~20 MB attachment" is probably too high for the provider.** ESP APIs commonly cap
   the *whole request* around 10 MB, and base64 inflates payloads ~33%, so a 20 MB file is
   ~27 MB on the wire. `ATTACHMENT_MAX_BYTES` defaults to **15 MB** and the real number must be
   read from `outboundMail.senderCapabilities()` in Phase 9 — the lane threshold is config, not
   a constant. Also unverified: whether kosher filters cap attachment size lower still
   (`research/04` says "filters may cap lower"). **AC-F4's number may need to move.**
7. **Complaint handling is unspecified.** AC-B5 covers hard bounces. *Proposed:* a spam
   complaint moves the subscriber to UNSUBSCRIBED immediately and adds a permanent suppression —
   stricter than the PRD, justified by the shared-reputation risk. Confirm.
8. **Can the *customer* reach the dashboard at all?** The whole product thesis is that the
   audience's browsers cannot open arbitrary domains. Nothing in the PRD addresses whether the
   **buyer** is behind the same filter. If they are, `app.swenlly.com` must itself be
   whitelisted by NetFree/Rimon/Netspark before the dashboard is usable — the same manual,
   per-vendor process `research/08` flags for the embed page, and it is **not on the P0 spike
   list**. If a meaningful share of buyers is filtered, we need an email-only management surface
   (a digest + command-by-email), which is a real scope item nobody has costed. **This is the
   concern I would raise first.**
9. **Login and reset must be link-free** — code-based, per §7.1 — for the same reason. Flagging
   because it constrains the designer's flows.
10. **Israeli data-controller obligations** (PRD §9's own note): the platform is now the primary
    controller. **Correction on file** (`docs/lessons.md`, Advisor 2026-09-07): Amendment 13,
    in force 2025-08-14, **largely abolished general database registration**, replacing it with a
    notification duty above ~100k sensitive-data subjects — so `research/03 §4`'s registration
    regime is **not** a launch blocker at MVP scale. What does remain live is the security and
    retention obligation, which is upstream of concern 4. PRD §9's "flag to advisor before
    launch" still stands; it is a retention-period question, not a registration one.
11. **PRD §11 Q1 (Brevo tier) is still open and it constrains Phase 4.** On the free tier
    (300/day) a single broadcast to 1,000 subscribers takes four days. Paced sending is designed
    in and the dashboard will show it honestly, but the founder should know that "send one
    filter-safe broadcast" (MVP item 3) is a multi-day operation until a paid tier is chosen.
12. **Own-domain sending is locked as a decision but absent from the MVP scope list (§6) and has
    no AC.** I am building the seam (sender-identity resolution + a settings column) and **not**
    building domain onboarding, DNS guidance or DKIM provisioning. Confirm that deferral.
13. **Plus-addressing is a small, unmeasured delivery risk.** `cust-<id>+file-<tok>@` relies on
    `+` surviving every sending client and any filter-side rewriting. The parser accepts `-` as
    an equivalent separator so a fallback grammar needs no data migration, but minted `mailto:`
    links use `+` per the PRD. **Worth 15 minutes in the Phase-9 live run** to send from a real
    filtered device and confirm the `+` address survives.
