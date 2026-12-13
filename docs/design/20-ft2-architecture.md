# FT-2 Architecture: Assistant, Import, Groups, Templates, Setup State

**Status:** Design gate (Phase 0 of `docs/product/43-ft2-build-plan.md`). Revised after design-gate fix round 1 (`docs/review/60`, decisions in `24 §Design-gate fix round 1`). The changelog is at the end (§12).
**Author:** Software Architect · **Date:** 2026-12-13 (fix round 1: 2026-12-13)
**Binding inputs:** `docs/product/42-ft2-assistant-v2-prd.md` (APPROVED v5), `41-ft2-drafting-assistant.md` (INV-AI-1, FT2-AC-1..11), `01-prd §7/§9`, `06-prd-subscription-billing.md`, `design/10`, `design/14`, `design/11`, `docs/lessons.md`.
**Precedence:** this document may only make a PRD §9 / INV-AI-1 / INV-AI-2 control **stricter**. Wherever I believe the PRD is wrong or incomplete, §11 says so explicitly. I have not designed around any of those points silently.

---

## 0. The shape in one paragraph

Everything that touches recipient data is **deterministic application code that ships and passes its gates first, with no AI**: import, groups, templates, test send, setup state (plan Phases 1–3). The assistant (Phases 4–5) is a **thin conversation layer over those same domain functions**. It runs our own Messages-API tool loop under a **separate database login role** that physically cannot read an address column or write any owner-commit table. Every byte bound for the LLM passes through one **gateway** that holds the kill switch, the cost cap, an egress PII guard and the usage ledger. The model never sees recipient data. The protection does not depend on the prompt. It comes from three facts: the assistant role has no grant on the address columns, every tool result must pass a closed allow-list schema, and a recording transport in CI shows no recipient data ever reaches the wire.

### 0.1 Constraints that drive the design

1. **Provable in-process, with no network** (architecture §0.1). The LLM is a port with a fake, like every other provider. AI-2 is a CI test, not a manual check.
2. **Fail closed in the database** (architecture §0.3). INV-AI-1 is enforced by GRANT and RLS on a dedicated role. A prompt or a `WHERE` clause is not the enforcement.
3. **Filtered-internet owners** (`11-ux §1.3`, F5). No streaming transport that NetFree-style proxies may buffer or cut (§6.9).
4. **Tiny dependency surface, pinned exact** (repo precedent: hand-rolled multipart, exact-pinned AWS SDK). Each new package below is justified on supply-chain grounds.

### 0.2 Lessons this design obeys (from `docs/lessons.md`)

| Lesson | Where it is obeyed |
|---|---|
| SDK silently reads the environment (AS-03: `AWS_ENDPOINT_URL*`) | §6.10: the Anthropic client gets `apiKey` and `baseURL` explicitly. A test shows that `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY` in the environment change nothing. |
| A credential required at boot never reached the adapter (R17-1, MAILGUN_API_KEY) | §6.10: a wiring test starts from the env and asserts the outgoing request carries the key. |
| Provider prose leaked into `last_error` and alerts (R16-4) | §6.6: LLM provider errors are mapped to a closed `AssistantErrorCode`. Error *messages* are never logged, stored or forwarded. |
| One-clock rule (5 occurrences) | §2.6, §6.8: TTL/purge/cost-window cutoffs use the injected `Clock` in both the writers and the readers. |
| Merge or new interlock broke env generators / CI DB roles (QA4-05, 2026-12-13) | §9: the new DB role and env vars are added to `db/roles`, `db-up.sh`, CI "Create CI databases", `scripts/env-example.ts`, and compose in the **same** commit. |
| A closed list drifted because a grep missed a writer shape (RT8-05) | Owner-commit tables are enforced by GRANT on a role, not by a list of call sites (§6.4). |

---

## 1. Module layout (follows architecture §2's inward-only rule)

```
apps/api/src/
  ports/llm.ts                         LlmPort + our own narrow request/response types (no SDK types in domain)
  ports/file-scanner.ts                FileScannerPort (structural scan now; AV adapter seam later, §2.3)
  adapters/anthropic/llm.ts            @anthropic-ai/sdk client: explicit apiKey/baseURL, injectable fetch
  adapters/fakes/fakeLlm.ts            scripted responses + request recorder
  adapters/fakes/recordingFetch.ts     wire-level recorder used with the REAL adapter (AI-2, §7)
  adapters/scan-structural/scanner.ts  magic bytes, zip structure, macro and encryption refusal
  domain/import/   {upload.ts, decode.ts, parseCsv.ts, parseXlsx.ts, xlsxWorker.ts, normalise.ts,
                    classify.ts, mapping.ts, commit.ts, invite.ts, capacity.ts, purge.ts}
  domain/subscribe/manualAdd.ts        one-row import (see §11 A)
  domain/groups/   {groups.ts, membership.ts}
  domain/templates/templates.ts
  domain/testsend/testSend.ts
  domain/setup/state.ts                 pure derivation over v_setup_state rows (§5)
  domain/broadcast/composePure.ts       NEW: the pure half of compose.ts (applyAdvertisingLabel, footerFor,
                                        LINT_PREVIEW_TOKEN, ComposeTenant). compose.ts re-exports it (§6.5.1)
  domain/subscribe/importReply.ts       the imported-person reply branch of handleConfirm (§2.9)
  lib/reviewDigest.ts                   canonical JSON + sha256 for every review-bound owner commit (§4.1)
  lib/contactHmac.ts                    keyed HMAC with key ids (tombstones, platform block list)
  domain/assistant/{gateway.ts, piiGate.ts, piiTokens.ts, egressGuard.ts, loop.ts, turns.ts,
                    conversation.ts, cards.ts, principal.ts, controls.ts, cost.ts, errors.ts, log.ts,
                    auditAssistant.ts, prompt/system.he.ts, results/schema.ts, tools/registry.ts, tools/*.ts}
  http/routes/{imports.ts, groups.ts, templates.ts, testSends.ts, setup.ts, assistant.ts}
  jobs/handlers/{importParse.ts, importInvite.ts, sendOwnerTest.ts}
apps/web/src/  pages/{Import*, Groups, Templates, Setup}.tsx · assistant/{Chat, Bubble, cards/*}.tsx
```

`domain/assistant/**` may import `domain/{import/classify,groups,templates,testsend,setup,broadcast/composePure,broadcast/filterLint}` **only through `tools/*.ts`**, and `db/pool.ts` **only as `import type`** (the `Tx` type; the runtime pool reaches it from `withAssistant`, injected by `http/routes/assistant.ts`). It may import no owner-commit function and no module whose transitive closure reaches one (§6.4, an arch test over the transitive closure, not direct imports). It may not import `http/**`.

---

## 2. Import pipeline (G1, plan Phase 1, no AI)

### 2.1 Flow

```
owner upload (session, CSRF) ─▶ size cap at raw-body + multipart ─▶ FileScannerPort (structural)
  ─▶ blob (temp, PROVIDER_BLOB) ─▶ job importParse ─▶ decode ─▶ parse (CSV in-process | XLSX in worker thread)
  ─▶ header row + raw cells → import_rows (staged) ─▶ blob DELETED
owner maps columns (email, name?, group?) ─▶ normalise + classify ─▶ review table
owner ticks attestation + picks consent basis (+ note) + clicks "save list" (owner-commit, digest-bound, §4.1)
  ─▶ batch status `ready` (attestation recorded NOW; nobody is contacted; held ≤ 30 days, §2.6)
owner clicks "send invitations" (owner-commit, digest-bound; refused while IMPORT_COMMIT_ENABLED=false, §2.7.1)
  ─▶ job importCommit (chunked, idempotent) ─▶ subscribers PENDING + consent_records(pending, owner_attestation)
  ─▶ group_members (import-time assignment) ─▶ `import_invite` mails, waved + paced + breaker (§2.7, §2.9)
```

When `IMPORT_COMMIT_ENABLED=true`, the UI may offer save + send as one click; the server still writes `ready` and then `committing` in that order, so both records exist.

Parsing runs in a **job**, not the request. One reason is to keep the web node responsive. The other is to give a parser crash or hang a retry boundary and an audit row.

### 2.2 Limits (config, §8)

| Limit | Default | Why |
|---|---|---|
| File size | CSV 5 MB, XLSX 10 MB | 50k rows of email+name+group fit comfortably. Anything bigger is not a small-business list. |
| Rows | 50,000 data rows | Also bounded by plan capacity at commit (§2.8). |
| Columns | 50 · cell 1,000 chars · header 200 chars | Bounds memory and the review table. |
| XLSX: entries ≤ 1,000 · total inflated ≤ 100 MB · per-entry ratio ≤ 100:1 | | Zip-bomb bounds, counted on **actual inflated bytes**, not the declared sizes (which an attacker controls). |
| Parse wall-clock | 20 s (worker terminated) | Hang/ReDoS bound. |
| Concurrent staged imports per tenant | 3 | Storage and abuse bound. |

### 2.3 File types, scanning, safe parsing

**Accepted:** `.csv`/`.txt` (comma, tab or semicolon delimiter, sniffed from the first 5 lines), `.xlsx`, and **paste-from-Excel** into the import card's textarea (tab-separated; this is app UI, not chat). **Refused with a Hebrew "save as CSV/XLSX" message:** `.xls` (BIFF/OLE), `.xlsm`/`.xlsb`, encrypted OOXML (an OLE `D0CF11E0` magic number with an `.xlsx` name), ODS, anything else. The type is decided by magic bytes and zip contents, never by the extension or `Content-Type`.

**Encoding (a real issue for Hebrew):** Hebrew Excel's "Save as CSV" often writes **Windows-1255**. `decode.ts` handles a UTF-8/UTF-16 BOM, then strict UTF-8 validation, then falls back to `TextDecoder('windows-1255')` (Node 22 ships full ICU). It then applies Unicode NFC and strips bidi/zero-width marks (U+200E/F, U+202A–E, U+2066–9, U+FEFF), which Hebrew spreadsheets put around addresses. A test fixture exists for each encoding.

**CSV library: `csv-parse` (node-csv), pinned exact.** It has zero runtime dependencies, about 10 years of maintenance, streaming, and `max_record_size`/`relax_column_count`/`bom` options. *Rejected:* PapaParse (browser-first, worker abstractions we do not want server-side). Hand-rolling (the multipart precedent existed because signatures needed raw bytes, which does not apply here, and CSV quoting edge cases are where hand-rolled parsers fail).

**XLSX library: none of the big ones. A ~300-line owned reader on `fflate` (unzip, zero deps) + `saxes` (SAX XML, one tiny dep), run in a `worker_thread` with `resourceLimits` (`maxOldGenerationSizeMb: 256`) and the 20 s kill.** It reads `[Content_Types].xml`, `xl/workbook.xml` (first visible sheet; the sheet count is reported), `xl/sharedStrings.xml` and that sheet's `<c>` values. It reads cached `<v>` values only and **never evaluates formulas**. It ignores styles, drawings and external links. It refuses `xl/vbaProject.bin`, macro content types and DTD/`<!ENTITY` (saxes does not resolve external entities; we reject a DOCTYPE outright, so XXE and billion-laughs attacks have nothing to work with).
*Rejected:* **SheetJS `xlsx`**: the npm package is frozen at 0.18.5 with known unpatched advisories (prototype pollution, ReDoS), and fixed builds ship only from the vendor's CDN. That breaks lockfile and `npm audit` provenance, a supply-chain posture we do not accept. **ExcelJS**: a large transitive tree (archiver/unzipper/jszip…), loads the whole workbook, and has slow upstream maintenance.

**Is XLSX worth v1?** Yes, but **built second (Phase 1b) and AppSec-gated separately.** Most owners have Excel. Paste-from-Excel and CSV cover them in 1a. If 1b slips, 1a ships alone and nothing else waits.

**"Malware scan" (PRD §2/§6).** We parse the file and discard it. We never store it past parsing, never serve it back, never open it on an owner's machine. The real threats are therefore **parser exploits and resource exhaustion**, not malware delivery. The controls are: structural scan, the refusals above, worker isolation with memory and time limits, and blob deletion right after parsing (only `sha256`, size and type are kept). A signature-AV daemon (ClamAV) would add an operational dependency and protect no path we have. `FileScannerPort` is the seam if legal or the founder still wants one. **See §11 C.**

**Formula/CSV injection.** Values are stored verbatim (they are data). The review table renders them as React text (escaped). The PRD's "CSV-injection-safe export" applies to **every** CSV the app emits: cells beginning with `= + - @ \t \r` (also after leading whitespace/bidi marks) are prefixed with `'`. One `lib/csvExport.ts` with a unit test per trigger character, used by every export route.

### 2.4 Normalisation and validation (`normalise.ts`, `classify.ts`, pure)

Trim, NFC, mark-strip, then `lib/emailAddress.ts` validation (reuse the existing one; do not fork it), domain lowercased (the column is `citext` anyway). IDN is converted to punycode; a non-ASCII local part is refused. Name: trimmed, ≤ 100 chars, optional.

**Row classification (closed enum, computed at staging AND recomputed inside the commit transaction):**

| Class | Imported? | Notes |
|---|---|---|
| `new` | yes → PENDING | |
| `invalid_syntax`, `role_address`, `platform_domain`, `owner_address` | no | role list: `info admin noreply no-reply postmaster abuse webmaster hostmaster sales support office billing mailer-daemon list-* ` (config). Platform domain: R21-1. The owner's own address is never a subscriber via import (the self-test path covers it). |
| `duplicate_in_file` | first occurrence only | |
| `already_on_list` | no | **any** `subscribers` row in the tenant, whatever its status (PENDING, ACTIVE, UNSUBSCRIBED, BOUNCED) |
| `suppressed` | no | **any** `suppressions` row, permanent or not (stricter than PRD: a reversible dashboard unsubscribe still means "do not invite") |
| `previously_invited` | no | a `contact_attempts` tombstone exists (§2.7). Survives the 7-day PENDING purge. |

Import **never mutates** an existing subscriber row. That differs from inbound subscribe, which may legitimately re-PEND an unsubscribed person who emails us. Only the person's own email can do that.

### 2.5 Column mapping

The owner maps headers to `email` (required), `name`, `group`, `consent_evidence` (all optional). Auto-suggestion uses header keywords (`מייל/אימייל/email/דוא"ל`, `שם/name`, …) and an "≥ 80% of sampled cells are addresses" heuristic. It is a suggestion; the owner confirms. **Unmapped columns are deleted from `import_rows.raw` when the mapping is saved** (data minimisation: we keep only what the owner chose to import).

### 2.6 Review-table storage

- `import_batches`: the summary and audit anchor, **kept** (no PII beyond counts and hash). `id, tenant_id, source enum(file_csv,file_xlsx,paste_card,chat_paste,manual_one), status enum(uploaded,parsing,failed,staged,mapped,committing,committed,expired,cancelled), error_code enum, file_sha256, file_bytes, detected_encoding, sheet_count, row_count, counts jsonb(int-only), mapping jsonb, consent_basis enum, consent_note text, attestation_version, review_digest, created_by_user_id, committed_by_user_id, created_at, staged_expires_at, committed_at`.
- `import_rows`: **PII, short-lived.** `tenant_id, batch_id, row_no, raw jsonb, email citext, display_name, group_value, evidence_text, class enum, subscriber_id`. PK `(tenant_id, batch_id, row_no)`, composite FK to the batch.
- **TTL:** an uncommitted batch expires 72 h after upload (rows deleted, batch → `expired`). Rows of a committed batch are deleted 24 h after commit, once per-row evidence has been copied to `consent_records`. The sweep is added to the one-clock retention job (migration 0140 pattern).
- The review table is a **paged API** (`GET /api/imports/:id/rows?class=&page=`) read by the web card. It never passes through the model (§6.7).

### 2.7 Commit, attestation, consent, invitations

**The click (owner-commit, §6.4):** `POST /api/imports/:id/commit {attest: true, consentBasis, consentNote?, reviewDigest}`. `reviewDigest` = SHA-256 over (batch id, mapping, per-class counts) as rendered on the card. A stale card (the counts changed underneath it) is refused `409 review_changed`, so the owner always commits what they saw. The tick text is versioned (`attestation_version`), and its exact Hebrew sentence is stored. Audit row `import.committed` with actor=user, user id, `file_sha256`, counts, basis, version.

**Consent basis** (closed enum, same as UX §2.2 manual add): `verbal | paper_form | existing_customer | other` (+ required note for `other`). An optional per-row `consent_evidence` column is copied into that row's consent record. See §11 E.

**Data written per `new` row** (job `importCommit`, chunks of 500, each chunk one `withTenant` tx, idempotent by `INSERT … ON CONFLICT (tenant_id,email) DO NOTHING`. If an inbound subscribe races the commit, the inbound row wins and the import row becomes `already_on_list`):
- `subscribers`: `status PENDING, source 'import', import_batch_id, display_name, consent_mode 'double_opt_in'` **always, even on a single-opt-in tenant** (stricter: an owner's attestation is never the subscriber's own act).
- `consent_records`: `state pending, request_kind 'owner_attestation'`, `request_raw_text` = attestation sentence + basis + note + per-row evidence + `import <id> row <n> sha256 <…>`, `request_from_address` = the owner's login address, `request_dmarc 'absent'` (true: there was no email). **Migration 0311** widens `consent_records_confirmed_has_evidence`: an `owner_attestation` record can only reach `confirmed` with `mode='double_opt_in' AND confirmation_raw_text IS NOT NULL AND confirmation_dmarc='pass'`. The subscriber's own DMARC-verified "כן" is the only thing that makes it sendable. `trust_basis` stays `dmarc_verified` only once that is true. **The SENDABLE predicate in `materialize.ts` and trigger 0192 does not change at all**, so AC-S4's proof is untouched.
- `contact_attempts` tombstone: `(tenant_id, email_hmac, first_invited_at, source)`, HMAC-SHA256 keyed by `CONTACT_HMAC_KEY` (minimised: no plaintext address). Kept 24 months. **Why:** AC-S5 purges unconfirmed PENDING rows after 7 days. Without a tombstone, a re-import would re-invite the same people every week, which is spam by confirmation mail.
- `group_members` for the import-time group assignment (§3.2).

**Invitations:** the existing `subscribe_confirm` template and `sendMail` job, with idempotency key `import-invite:<subscriber_id>`. Pacing:
- `IMPORT_INVITES_PER_TENANT_PER_DAY` (default 200, never above the tenant's `daily_send_budget`). `run_after` is spread across days.
- **`pending_expires_at` = that row's scheduled invite time + `PENDING_SUBSCRIBER_TTL_DAYS`.** Otherwise a multi-day paced import would purge rows before their invitation is sent.
- **Per-import circuit breaker:** after ≥ 50 invites, a hard-bounce rate > 5% or any complaint rate > 0.3% halts the rest of that import's invitations (jobs cancelled, batch flagged, owner and operator alerted through `domain/alerts`). This rides the existing 0260 halt machinery. A cold list is the largest deliverability risk to the **shared platform domain** (§10 R1).
- **Legal gate:** `IMPORT_COMMIT_ENABLED` (default `false` when `NODE_ENV=production`, `true` in dev/test) until the Amendment-40 answer (PRD §7). Staging, mapping and review work regardless.

### 2.8 Billing interaction

Invitations are consent mail, so they are **not metered** against monthly sends (consistent with `06 §AC-Q3`). They are **not unbounded** either. At commit, `capacity.ts` refuses (`409 over_capacity`, with the numbers) if `new_count > plan_active_cap × 1.1 − active − pending_from_imports`. It also refuses when the billing state is suspended, closed or in trial-review. Trial accounts are capped at the trial's 500. **See §11 D:** this is stricter than "confirmations are never blocked". The block applies to the owner's *bulk first contact*, never to a person mid-flow.

---

## 3. Groups (G2, Phase 2)

### 3.1 Schema (migration 0320)

```sql
groups(id, tenant_id, name citext CHECK (length(name) BETWEEN 1 AND 60),
       name_origin enum('owner_typed','assistant','import_value'),
       created_at, archived_at,  UNIQUE (tenant_id, name), UNIQUE (tenant_id, id))
group_members(tenant_id, group_id, subscriber_id, source enum('import','manual'), source_ref uuid, added_at,
       PRIMARY KEY (tenant_id, group_id, subscriber_id),
       FOREIGN KEY (tenant_id, group_id)      REFERENCES groups (tenant_id, id) ON DELETE CASCADE,
       FOREIGN KEY (tenant_id, subscriber_id) REFERENCES subscribers (tenant_id, id) ON DELETE CASCADE)
broadcasts.audience_group_id uuid NULL,  FOREIGN KEY (tenant_id, audience_group_id) REFERENCES groups (tenant_id, id)
```

Both tables are TENANT class in `rls.sql`, forced. FKs are composite (data-model Trap 1). A trigger freezes `audience_group_id` once `status <> 'draft'`. A group referenced by a non-draft broadcast can be archived but not deleted (FK `RESTRICT`).

### 3.2 Membership: static and owner-chosen

There are two sources: **import-time assignment** (all rows of this file → group X, or "one group per value of column C", which creates groups with `name_origin='import_value'`) and **manual** (checkboxes on the app's subscriber table). A "rule" is applied **once, at commit**. It is not a live predicate. **Rejected:** dynamic rule-based segments, because they are the segmentation back door `01 §3` and `41 §1` forbid (a saved query that silently widens later). Membership changes are **owner-commit** because they change who receives mail (INV-AI-1, §6.4).

### 3.3 Broadcast-to-group inside `materialize` (AC-B1/AC-S4 unchanged)

`materializeRecipients`, `countSendable` and `countExcluded` take `audienceGroupId: string | null` and add exactly one conjunct:

```sql
AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM group_members gm
      WHERE gm.tenant_id = s.tenant_id AND gm.subscriber_id = s.id AND gm.group_id = $5))
```

**Why this keeps the proofs:** the conjunct can only **narrow** the set. The four conditions (tenant, ACTIVE, SENDABLE consent, not suppressed) and the `broadcast_recipients_guard_insert` trigger are byte-identical. The trigger is what makes AC-B1/AC-S4 true, and it knows nothing about groups. The tests are:
1. a property test that `recipients(group) ⊆ recipients(all)` for random memberships;
2. a cross-tenant test where tenant A's broadcast names tenant B's `group_id` (the composite FK refuses it, and RLS hides it);
3. the existing AC-S4 send-log ⨝ consent-log proof re-run with groups;
4. the billing reservation uses `countSendable(…, group)` so the quota reserves exactly what gets materialised (`06 §5.3`).

The `group_id` comes from the broadcast row the owner saved, never from a request body at send time.

---

## 4. Templates and "send me a test" (G2, Phase 2)

**`templates`** (migration 0321): `id, tenant_id, name, name_origin, subject, body_text, lint_status, lint_findings jsonb, created_by_actor enum(user,assistant), created_at, updated_at`. **Text only:** there is no `body_html` column. The body may contain only the `{{swenlly:file:…}}` placeholder grammar (L-12 governs it). **Lint at save:** `lintBroadcast` runs with the *rendered locked footer* (exactly as `compose.ts` does). Any `block` finding refuses the save. Warnings are stored and shown. A template may not contain an opt-out instruction, the `[פרסומת]` label or sender-identity lines: the save is refused using the existing `containsOptOutInstruction` plus two new checks. The locked footer, unsubscribe line, label and sender are appended **at render time from tenant settings**, so a template cannot override them (FT2-AC-7). "Use template" **copies** it into a new draft broadcast. A draft never references a live template that could change under it.

**Send me a test** (`domain/testsend`): `POST /api/test-sends {source: 'draft'|'template', id}`. The job `sendOwnerTest {tenantId, sourceKind, sourceId}` **carries no address**. The handler resolves recipients **at send time** from the tenant's owner login address plus any `contact_verifications`-verified reply-to address, and nothing else. It renders exactly as a real broadcast would (footer, label, lane placeholders resolved), prefixes the subject `[בדיקה]`, and is not metered. Rate limit: 10 per tenant per day (`rate_counters`). Audit `testsend.queued/sent`. AI-4 holds by construction: no caller, human or assistant, can supply a recipient.

---

## 5. Setup-state model (Phase 3), shared by AI and manual

**Decision: setup progress is *derived* from the real records. Only preferences are stored.** If both paths had a stored "step done" flag, the two could disagree. Derived state cannot, because both paths write the same domain rows through the same domain functions.

| Step | `done` when | `in_progress` when |
|---|---|---|
| `recipients` | a committed import, or any non-test subscriber | a staged or mapped batch not expired |
| `groups` | ≥ 1 group | — |
| `template` | ≥ 1 template | a draft broadcast exists |
| `test_email` | a `testsend.sent` audit row | `testsend.queued` |

Stored (`setup_progress`, migration 0330): `tenant_id PK, last_mode enum('assistant','manual'), skipped_steps step[], dismissed_at`. `GET /api/setup` returns the derived steps + the stored preferences, and both the chat and the manual screens render from it. **No lost progress** follows: an import staged in chat appears on the manual Import screen (it is just an `import_batches` row) and vice versa. Drafts and templates are rows. The conversation holds no state the app needs. New tenant → `last_mode='assistant'` if the assistant is effectively enabled (§6.8), else `manual`.

---

## 6. The assistant (Phases 4–5)

### 6.1 Surface choice

**Claude Messages API with our own manual tool loop** (`while stop_reason === 'tool_use'`). *Rejected:* SDK Tool Runner (its loop owns execution; we need per-call capability checks, result validation, card side-channels, cost checks between iterations and audit), and Managed Agents (Anthropic-hosted sandbox and session history: a second data store outside our RLS and retention control, and a hosted tool surface we would have to prove unusable). **Rejected:** any MCP or server tools (web search/fetch would add an exfiltration and injection channel the product does not need).

### 6.2 Request lifecycle (one owner turn)

```
POST /api/assistant/messages {text}   (owner session + CSRF; app role)
  1. controls.check()            global flag, tenant flag, ASSISTANT_ENABLED → else 404-shaped assistant_unavailable
  2. piiGate(text)               emails/phones → staged import (chat_paste); text → placeholders     (§6.3)
  3. persist owner message       ONLY the gated text
  4. return {turnId}             the turn runs async in this process; client polls                  (§6.9)
turn (withAssistant(): assistant DB role, §6.4)
  loop ≤ 8 LLM calls / ≤ 12 tool calls:
    gateway.call(request)        kill switch · cost cap · egressGuard · LlmPort · ledger · error map (§6.6)
    for each tool_use: validate input (zod strict) → tier check → run → validate result (allow-list, §6.5)
                       → tool_result to model; cards → event stream only (§6.7)
  persist assistant blocks verbatim + events; audit assistant.turn_completed {calls, tools, cost}
```

### 6.3 Server-side PII gate on chat input (`piiGate.ts`, pure, deterministic)

- **Detectors:** RFC-ish addresses (also after mark-stripping, full-width `＠`, spaced `@`, and the common obfuscations `at/dot`, `שטרודל/נקודה`), and phone numbers in Israeli formats (`0[2-9]X…`, `05X-XXXXXXX`, `+972/00972…`, 9–10 digits with any separators) plus a generic `+CC` international form. **The detectors are tuned to over-capture.** A false positive costs the owner a placeholder; a false negative costs INV-AI-2.
- **Line-level diversion:** any *line* containing a hit is removed **whole** (so "משה כהן, moshe@x.co.il" takes the name with it). If ≥ 2 diverted lines are separated only by non-hit lines that look like list rows (contain `,`/`;`/tab or ≤ 40 chars), the whole block is diverted.
- Diverted lines go to `domain/import` as a `chat_paste` batch: the same decode, normalise, classify and review path, staged and **uncommitted**. The gated text gets `[התקבלו 3 כתובות — מוצגות בטבלה לבדיקה]`. The tool loop then shows the review card (§6.7).
- The **raw, pre-gate text is never persisted, logged or sent anywhere** except the staged rows. The chat route is on the logger's body-redaction list, and an arch test asserts the route never logs `body`.
- **The owner's own address or phone typed in chat is also diverted.** This is deliberate and strict, and the card explains how to put it in an email through the editor (§11 I).

### 6.4 The assistant principal and the capability boundary (INV-AI-1, AI-1, FT2-AC-2)

**Decision: a separate Postgres login role `swenlly_assistant`, with its own pool exported only as `withAssistant(tenantId, conversationId, fn)` from `db/pool.ts`.** It has NOSUPERUSER and NOBYPASSRLS. It gets its own `tenant_isolation_assistant` policies, and its grants are **an allow-list of columns**. This is the architecture §5 pattern (`swenlly_system` "cannot read `subscribers` at all, not by policy, by GRANT"). *Rejected:* `SET LOCAL ROLE` inside the app pool (any code in the transaction can `RESET ROLE`), and a branded-type capability only (a compile-time guard; a refactor can route around it).

| Object | `swenlly_assistant` may |
|---|---|
| `subscribers` | `SELECT (id, tenant_id, status, is_test, source, import_batch_id, created_at)`. **No `email`, no `display_name`.** No write. |
| `consent_records, suppressions, contact_attempts, group_members, import_rows, tenants (settings), tenant_members, users, sessions, files*, file_*, storage_accounts*, billing*` | **nothing** |
| `import_batches` | `SELECT (id, tenant_id, source, status, error_code, row_count, counts, created_at, staged_expires_at)`. No `mapping`/headers. No write. |
| `broadcasts` | `SELECT`/`INSERT`/`UPDATE (subject, body_text, ai_assisted, from_template_id)`, with a policy `WITH CHECK (status = 'draft')`. No `status`, `scheduled_at`, `audience_group_id`, `lint_acknowledged*`. |
| `templates` | `SELECT`, `INSERT`, `UPDATE (name, subject, body_text, lint_*)` |
| `groups` | `SELECT (id, tenant_id, name_origin, created_at)` + `name` via a view that nulls `name` when `name_origin='import_value'`. `INSERT (tenant_id, name, name_origin='assistant')`. |
| `jobs` | `INSERT` with policy `WITH CHECK (kind = 'sendOwnerTest')` → AI-4 enforced in the database too |
| `audit_log` | `INSERT` with `actor_type = 'assistant'` (enum value added, migration 0343) |
| `assistant_*` | read/write own tenant |

**Owner-commit operations** are send, schedule, cancel, import commit, manual add, group membership changes, unsubscribe, consent, quarantine release, approvals, settings, reply-to, file upload/share, Drive connect, billing, export and deletes. They are reachable **only** from HTTP routes with a human session and CSRF. The assistant has **no HTTP identity at all**, and `domain/assistant/**` cannot import `http/**`.

`routes.manifest.ts` gains a **required** field `capability: 'read' | 'prepare' | 'owner_commit'` on every `DashboardRoute`, so leaving it out is a type error. A "yes" typed in chat reaches no route: only the browser's click on an app-rendered card calls an `owner_commit` route.

**AI-1 / FT2-AC-2 test (table-driven, cannot rot):** `test/acceptance/AI-1.capability-boundary.test.ts`.
- For every manifest route with `capability: 'owner_commit'`, a row maps it to its domain operation. The test runs that operation inside `withAssistant` and asserts the database refuses it (`42501` or a policy violation), the state is unchanged, and an `assistant.capability_refused` audit row exists.
- An arch test fails the build if an `owner_commit` route has no row.
- **Negative control:** the same table re-run on `withTenant` (the app role) must *succeed*. This proves the test can fail ("shown to fail once with the boundary removed").
- Plus: the tool registry's tiers ⊆ `{read, prepare, self_test}`, and no `tools/*.ts` imports a module on the owner-commit list.

### 6.5 Tool catalogue and allow-list result schemas (AI-3)

`results/schema.ts` exports the **only** leaf types a result may use: `Count` (int ≥ 0), `Bool`, `Id` (UUID, branded), closed `z.enum`s, `ErrorCode` (closed enum), `null`. Every result schema is `z.object(...).strict()`. An **arch test walks every result schema's Zod tree** and fails if any other leaf (any `z.string()` outside `Id`) appears. **Exception, explicit and contained:** `OwnerAuthoredText` (§11 B), allowed only in `get_draft` and `get_template` and run through `egressGuard`.

At runtime, `registry.run` parses each result. On failure it does **not** forward anything: the model gets `{error_code: 'result_rejected'}` with `is_error`, the event is audited, and an operator alert is raised (it is a bug). That is the fail-closed behaviour.

| Tool | Tier | Result to the LLM (beyond `error_code?`) | Card |
|---|---|---|---|
| `get_setup_state` | read | `steps[{step: enum, status: enum}]`, `mode` | — |
| `get_list_summary` | read | `active, pending, unsubscribed, bounced, groups` (Counts) | — |
| `get_import_status(import_id)` | read | PRD object: `file_valid, processing_status, recipients_extracted, invalid_count, duplicate_count` + `already_on_list_count, suppressed_count, role_count` | — |
| `list_groups` | read | `[{group_id, name: OwnerAuthoredText \| null, member_count}]`; `null` when `name_origin='import_value'` (cell values never reach the LLM) | — |
| `list_templates` | read | `[{template_id, lint_status}]` + names (owner/assistant origin only) | — |
| `get_draft(id)` / `get_template(id)` | read | `subject, body: OwnerAuthoredText` (egress-guarded), `lint_status`, `rule_ids: enum[]` | — |
| `get_broadcast_report(id)` | read | delivery counts by status | — |
| `create_draft` / `update_draft` | prepare | `draft_id, lint_status, block_count, warn_count, rule_ids` | `draft_preview` |
| `save_template` | prepare | `template_id, lint_status, …` | `template_preview` |
| `create_group(name)` | prepare | `group_id` | — |
| `show_card(kind, id?)` | prepare | `{shown: true}` | `import_upload`, `import_review`, `group_assign`, `composer`, `manual_setup`, … |
| `send_test_to_owner(source, id)` | self_test | `{queued: Bool}` | `test_sent` |

Tool **inputs** are validated with `zod.strict()` (strings bounded, ids UUID, enums closed) before any execution. Model-authored strings (draft text, group names) are fine to accept: they flow model → app, and the model never had recipient data to echo. The tool definitions sent to the API are `strict: true`. `tool_choice` stays `auto` (forced tool choice returns a 400 on Opus 5.5 anyway).

### 6.6 The LLM gateway (`gateway.ts`, the only `LlmPort` caller; an arch test enforces this)

Per call, in order:
1. **Controls:** env `ASSISTANT_ENABLED`, global runtime flag (`platform_flags.assistant_enabled`, operator script, no redeploy), tenant flag (`tenants.assistant_disabled_at`, operator-set, guarded by a trigger the app role cannot bypass, 0260 pattern).
2. **Cost cap:** ledger sum (injected clock) < tenant daily and monthly caps and the platform daily cap. Each call is bounded by `max_tokens` and the input size, so overshoot is at most one call.
3. **`egressGuard`:** runs the §6.3 detectors over every owner-origin and tool-result text block in the final serialised request. Any hit outside a placeholder → **the request is not sent**, `egress_blocked` is returned, and the event is audited and alerted (P1: a bug upstream).
4. **Send** via `LlmPort`.
5. **Ledger:** `assistant_usage` (tokens incl. cache read/write, `cost_micros` from the config price table, outcome).
6. **Error mapping** to the closed `AssistantErrorCode` (`provider_unavailable, rate_limited, overloaded, timeout, refused, context_too_long, egress_blocked, cost_cap, disabled, result_rejected, internal`). It logs only `{code, http_status, request_id}`. **Provider error messages are never logged or stored** (they may quote the request).

**Provider failure:** the SDK retries twice (`maxRetries: 2`, 30 s timeout). After that, the owner sees a fixed Hebrew message and the manual path card, and a per-process circuit breaker (5 failures in 60 s → 2 min open) stops hammering the provider. `stop_reason: 'refusal'` → fixed message. Server-side refusal fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`) is **on by default** behind `ASSISTANT_REFUSAL_FALLBACK`. The product is fully usable with the assistant off (AI-7, FT2-AC-10/11): a test flips each control and runs the manual setup e2e.

**Model:** `ASSISTANT_MODEL` default `claude-opus-5-5`, `ASSISTANT_EFFORT` default `low`. Note: Opus 5.5 thinking cannot be disabled, effort is the only control, and its default is `medium`, so it is set explicitly. The final class and effort are the **advisor's and the founder's call (F16/F17)**. The eval (Phase 6) measures quality per effort level. Thinking blocks are stored verbatim and passed back unchanged within a conversation. Changing `ASSISTANT_MODEL` starts new conversations (thinking blocks are model-bound).

### 6.7 App-rendered cards never pass through the model

A tool returns `{ llm: <allow-listed result>, cards?: CardRef[] }`. `CardRef = {kind: enum, id?: uuid}`. The `llm` part becomes the `tool_result`. **`cards` are appended to the turn's event stream and persisted as `assistant_messages(role='card')`; they are never placed in the model's messages.** The web app's card registry maps `kind` → a component that fetches **its own data from its own API** (`/api/imports/:id/rows`, `/api/broadcasts/:id`, …) under the owner's session. The model knows "a review table with 214 valid rows is shown" only from the counts in its tool result. On resume, cards re-fetch live data: an expired import shows "expired", and a committed one shows the result. Before emitting, the tool checks the card's `id` is visible to the tenant (RLS on the assistant role).

### 6.8 Conversation persistence, kill switches, cost

- `assistant_conversations(id, tenant_id, user_id, model, prompt_version, status, created_at, last_active_at)`: one active conversation per owner; "start over" archives it.
- `assistant_messages(id, tenant_id, conversation_id, seq, role enum(owner,assistant,tool_result,card,notice), content jsonb, created_at)`. Owner rows hold **gated text only**. Assistant rows hold the verbatim API content blocks (incl. thinking). Tool-result rows hold the validated `llm` object. The Anthropic `messages` array is **rebuilt deterministically** from these rows (stable key order), which is also what makes caching work.
- "No recipient data by construction": every row's content came from the gated owner text, the model, or an allow-listed result. An integration test runs the AI-2 canary flow and then scans all `assistant_*` rows for canaries.
- **Retention:** `ASSISTANT_CONVERSATION_RETENTION_DAYS` (default 180 after last activity) in the one-clock sweep. Owner-typed text is still the owner's personal data (Amendment 13), and the advisor confirms the value.
- **Cost:** caps in config (micro-USD), price table in config (per model: input, output, cache read, cache write). The owner sees a plain-Hebrew "the assistant is resting until tomorrow" message, and the product keeps working.
- **Rate:** ≤ 30 turns/hour/tenant. Owner message ≤ 4,000 chars after the gate.

### 6.9 Transport to the chat UI: polling, not SSE

`POST` returns `{turnId}`. The client polls `GET /api/assistant/turns/:id/events?after=<seq>` every second until `done`. **Why:** filtering proxies (NetFree-class) are known to buffer or cut long-lived responses. Plain short JSON requests are what already works for this audience. The latency cost (≤ 1 s) is invisible next to model latency. A turn left `running` for more than 120 s (a web restart) is marked `failed` by the poller with a retry notice.

### 6.10 Prompt caching without cross-tenant leakage

- Request order is `tools → system → messages`. **Tools and system prompt are frozen, versioned (`prompt_version`), contain zero tenant bytes, no dates and no ids**, and carry a `cache_control` breakpoint. They are byte-identical for every tenant, which is the point.
- Tenant context (display name, derived setup state) is added **after** that prefix, as a mid-conversation `role: "system"` message after the owner's message (the operator channel; supported on Opus 5.5). Conversation history uses top-level auto-caching.
- **Why there is no leak:** a cache hit requires a byte-identical prefix. The shared prefix holds no tenant data. A tenant-specific suffix can only be hit by a request that already contains those exact bytes, i.e. by that conversation.
- **FT2-AC-5 test:** with the recording transport, two tenants' requests share an identical tools+system prefix, and tenant B's canary never appears in A's requests.
- **Client construction** (lesson AS-03): `new Anthropic({ apiKey: config.assistant.apiKey, baseURL: config.assistant.baseUrl, maxRetries, timeout, fetch? })`. A test sets `ANTHROPIC_BASE_URL`/`ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` in `process.env` and asserts the recorded request still goes to the configured host with the configured key. A wiring test (lesson R17-1) boots from env and asserts the `x-api-key` header is present on the wire. `@anthropic-ai/sdk` is pinned exact.

---

## 7. Making AI-2 testable (the canary)

**Two fakes, matching `adapters/fakes`:**

1. **`fakeLlm`** (port level): scripted model turns (`tool_use` sequences, text, errors, refusals), used by domain/loop tests and the eval harness's offline mode.
2. **`recordingFetch`** (wire level): injected as the SDK's `fetch` into the **real** `adapters/anthropic/llm.ts`. It records every HTTP attempt's URL, headers and **raw body bytes**, and replays scripted responses including `429`, `529`, `500`, timeouts and malformed JSON, so **SDK retries are recorded as separate attempts**. Recording below the adapter is the point: it proves the real serialisation, not our model of it. (I have not checked which version of the pinned SDK first accepts the `fetch` client option. The build verifies it, and the fallback is an `undici` `MockAgent` dispatcher.)

**`test/acceptance/AI-2.canary.test.ts`:** seed canary addresses, names and phones (unique random tokens, e.g. `cnry-7f3a…@example.test`, `שםקנרי7f3a`) into:
- a CSV file (UTF-8 and Windows-1255),
- an XLSX file (shared strings and inline strings),
- a malformed file (parse error path),
- an oversized file,
- existing subscribers and suppressions,
- import column values used as group names,
- a chat paste (lines "name, address" and "name \t phone").

Then drive a full scripted conversation through upload, mapping, review card, commit (by the owner route), group assignment, draft, test send, provider errors and retries, `refusal`, and `result_rejected`. Assert **zero canary substrings in every recorded attempt** (body, URL, headers), in `assistant_*` rows, and in the `assistant_usage` and audit rows written by the gateway.

A second variant removes the egress guard and inserts a deliberately buggy tool that returns an address. The result validator must still catch it. Then it removes the validator too, and the test must **fail**: the negative control that proves the test can see a leak.

**Scope note (§11 H):** a recipient's *name* typed in chat **without** an address or phone on the same line cannot be detected deterministically. The chat-canary test is defined over lines that carry an address or phone.

---

## 8. Config additions (`config.ts` conventions: Zod, `bool()`, `LIVE_CREDENTIALS`, refused in test)

```
PROVIDER_LLM                         fake | anthropic            (NODE_ENV=test rejects anthropic)
ASSISTANT_ENABLED                    bool(false)
ANTHROPIC_API_KEY                    required when PROVIDER_LLM=anthropic  (LIVE_CREDENTIALS.anthropic)
ANTHROPIC_BASE_URL                   default https://api.anthropic.com; host allowlist; overrides refused unless NODE_ENV=test
ASSISTANT_MODEL                      default claude-opus-5-5
ASSISTANT_EFFORT                     low | medium | high   default low
ASSISTANT_REFUSAL_FALLBACK           bool(true)
ASSISTANT_MAX_TOKENS                 default 16000
ASSISTANT_PRICE_TABLE_JSON           per-model micro-USD per MTok {in,out,cache_read,cache_write}; required when anthropic
ASSISTANT_TENANT_DAILY_BUDGET_MICROUSD / ..._MONTHLY_... / ASSISTANT_PLATFORM_DAILY_BUDGET_MICROUSD
ASSISTANT_TURNS_PER_HOUR             default 30
ASSISTANT_CONVERSATION_RETENTION_DAYS default 180
DATABASE_ASSISTANT_URL               required when ASSISTANT_ENABLED   (swenlly_assistant login)
IMPORT_COMMIT_ENABLED                bool; default false when NODE_ENV=production
IMPORT_XLSX_ENABLED                  bool(false) until Phase 1b passes AppSec
IMPORT_MAX_BYTES_CSV / _XLSX, IMPORT_MAX_ROWS, IMPORT_STAGED_TTL_HOURS (72), IMPORT_INVITES_PER_TENANT_PER_DAY (200)
IMPORT_BREAKER_BOUNCE_PCT (5), IMPORT_BREAKER_COMPLAINT_PCT (0.3)
CONTACT_HMAC_KEY                     required when IMPORT_COMMIT_ENABLED
```

Cross-field checks: `ASSISTANT_ENABLED && PROVIDER_LLM=fake` on a live deployment → refuse to boot (the billing-fake lesson). The logger redaction list gains `apiKey`, `x-api-key`, `authorization`, `ANTHROPIC_API_KEY`, `CONTACT_HMAC_KEY`, and the chat route's `text`. `scripts/env-example.ts` is regenerated in the same commit.

---

## 9. Migrations (numbered after 0300; each TENANT table added to `db/policies/rls.sql` in the same commit)

| # | Contents |
|---|---|
| 0310 | `import_batches`, `import_rows`, enums (source, status, row class, consent basis, error code) |
| 0311 | `consent_records.request_kind` enum (`inbound_email` default, `owner_attestation`) + attestation columns; widen `confirmed_has_evidence` (§2.7); `v_consent_proof` shows the attestation |
| 0312 | `contact_attempts` (HMAC tombstone) |
| 0313 | `subscribers.display_name`, `subscribers.import_batch_id` (composite FK) |
| 0314 | `broadcasts.ai_assisted bool`, `broadcasts.from_template_id` (FT2-AC-4 provenance; the sender is already in audit) |
| 0320 | `groups`, `group_members`, `broadcasts.audience_group_id` + freeze trigger |
| 0321 | `templates` |
| 0330 | `setup_progress` |
| 0340 | `ALTER TYPE audit_actor ADD VALUE 'assistant'` (alone: `ADD VALUE` cannot be used in the transaction that adds it) |
| 0341 | `assistant_conversations`, `assistant_messages`, `assistant_usage` |
| 0342 | `platform_flags` (GLOBAL), `tenants.assistant_disabled_at` + guard trigger |
| roles / rls | `swenlly_assistant` in `db/roles/roles.sql`; its column grants and policies in `rls.sql`; **also** `scripts/db-up.sh`, CI "Create CI databases", compose env split (`web` gets `DATABASE_ASSISTANT_URL`, `worker` does not need it) |

The arch RLS test is extended so every TENANT table must also declare its `swenlly_assistant` stance: an explicit policy, or "no grant". A new table cannot silently become assistant-readable or invisible.

---

## 10. Build order (plan phases) and risks

### 10.1 Phases and parallel lanes

| Phase | Lanes (parallel unless noted) | Gate evidence |
|---|---|---|
| **1a Import, CSV + paste + manual add** | DB: 0310–0313 + rls · BE: decode/parse/normalise/classify (pure, property tests) → upload/parse job → mapping/review API → commit job + invites + breaker + capacity · FE: upload, map, review, commit screens · AppSec in parallel on the upload surface | QA + AppSec. ACs: re-invite suppression table, tombstone across purge, stale-digest refusal, Win-1255 fixture, formula export, AC-S4 re-run with imported rows confirming via "כן" |
| **1b XLSX** | BE: worker reader (zip-bomb, macro, XXE, timeout fixtures) | AppSec on its own |
| **2 Groups, templates, test send** | DB 0314, 0320, 0321 · BE materialize conjunct + countSendable(group) · templates + lint · testsend · FE | QA incl. ⊆-property, cross-tenant group id, AC-B1/AC-S4/AC-Q1 with groups |
| **3 Setup state + manual setup** | BE `GET /api/setup` (derived) · FE manual setup screens | e2e: start manual, switch, nothing lost |
| **4 Assistant core** (after 1–3) | DB 0340–0342 + role · AI-platform: port, adapter, fakes, gateway, egress guard, ledger, controls · BE: piiGate (pure, fuzzed), tools + result schemas + arch walker, loop, persistence · prompt-engineer: system prompt (he) · T&S: AI-1 table + canary | Code review + AI-1 + **AI-2 canary** + FT2-AC-5/10/11 |
| **5 Assistant UX** | FE: AI-first onboarding, bubble on every authenticated route, card registry, polling client, resume | Design review, axe, RTL, mobile |

Phase 4 can start its pure modules (piiGate, egressGuard, result-schema walker, fakes) in parallel with Phase 2. Wiring waits for Phases 1–3.

### 10.2 Risks (ranked)

1. **Deliverability of the shared platform domain.** Imported lists are colder than inbound sign-ups, and the "reply כן" invitations go out from our domain. A few bad imports can hurt every tenant. *Mitigation:* capacity gate, per-tenant daily pacing, per-import breaker, tombstones, role-address refusal. *Residual:* real.
2. **Legal:** whether the confirmation mail to imported addresses is itself an advertisement under Amendment 40. *Mitigation:* `IMPORT_COMMIT_ENABLED=false` in production until it is answered. A different first-contact design would change only `invite.ts`.
3. **PII-gate false negatives** (names without an address or phone, creative obfuscation). *Mitigation:* over-capture, line-level diversion, egress guard, red-team corpus. *Residual:* bare names (§11 H).
4. **Filter proxies** affect even polling if the dashboard is unreachable (F5): the assistant inherits F5.
5. **Cost and model class** are undecided (F16/F17). The caps exist, but their values are placeholders.
6. **Operational:** a fourth DB login role (env generators, CI, compose: the 2026-12-13 merge lesson).
7. **Preserved thinking is model-bound.** A model change or fallback model affects history replay. *Mitigation:* a model change starts a new conversation; replay is verbatim and append-only.

---

## 11. PRD concerns and open questions (explicit; I did not design around these silently)

- **A. "Single-address manual add already exists (build branch)" is not true.** No `POST /api/subscribers` exists on this branch or any remote branch I checked. UX §2.2 designs it, and the build does not have it. I scope it into Phase 1a as a one-row import (`source='manual_one'`, same commit path, per-row evidence required). This is small, but it is scope the plan does not show.
- **B. AI-3 ("counts, enums, IDs only") conflicts with drafting.** To draft or revise a broadcast or template (FT2's core job), owner-authored text has to reach the model, and the model's text has to come back. I propose one named exception, `OwnerAuthoredText`, allowed only in `get_draft`/`get_template` and in owner-origin names, passed through the egress guard. Drafts contain no recipient data by construction (no per-recipient merge fields exist). **The founder and the critic should accept this explicitly.**
- **C. "Malware scan."** I recommend a structural scan + isolation + discard-after-parse, not antivirus (§2.3). If legal wants AV anyway, `FileScannerPort` takes a ClamAV adapter, at the cost of a new daemon in deploy.
- **D. Billing: "confirmations are never metered or blocked" (`06`).** Applied literally to bulk imports, this lets a trial account send tens of thousands of first-contact mails for free. I keep invitations unmetered but **gate the commit** by plan capacity, billing state and daily pacing. That is stricter; please confirm.
- **E. Consent basis.** UX §7 made per-address evidence and a signed attestation the precondition for bulk import. The PRD has one tick. I require a basis enum + versioned attestation, support an optional per-row evidence column, and **force double opt-in for imports even on single-opt-in tenants**. Question: should per-row evidence be *mandatory*?
- **F. Re-invite list is wider than the PRD's.** It also excludes any existing row (including PENDING), any suppression (also reversible ones), previously invited and unconfirmed addresses (tombstone, 24 months), the platform domain and the owner's own address. Stricter.
- **G. "Owner-picked rule" for groups** is designed as an import-time, static assignment, not a live segment rule (which would be a segmentation back door). Group membership changes are owner-commit, not Prepare.
- **H. AI-2 chat canary scope.** Bare names typed without an address or phone cannot be detected deterministically. The test and the claim are defined per line with an address or phone. The founder should accept this as the stated limit.
- **I. The owner's own phone or address typed in chat** is diverted like any other (strict). The UX copy has to explain "add it in the editor".
- **J. XLSX** ships in Phase 1b and may slip behind CSV + paste.
- **K. Open values for the advisor or founder:** model class and effort (F16/F17), cost caps, conversation retention (Amendment 13), tombstone retention (24 months proposed), import invitation daily cap (200 proposed), and the breaker thresholds.
- **L. F5** still governs all of it: if owners cannot reach the dashboard, AI-first onboarding reaches no one.

### Not verified here

The `fetch` option on the pinned `@anthropic-ai/sdk` version (fallback: undici `MockAgent`). Real Windows-1255 exports from current Hebrew Excel (fixtures must come from a real machine). Opus 5.5 Hebrew quality at `low` effort (Phase 6 eval). NetFree behaviour with 1 s polling (same class as F5).
