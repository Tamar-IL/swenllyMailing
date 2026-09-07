# Build Progress — Swenlly System 1

Append-only build log (3 lines per chunk), per `docs/05-kickoff-brief.md` §How to work.

---

## 2026-09-07 — Orchestrator: intake of a completed Discovery
Read `CLAUDE.md` → `docs/00-README.md` → `docs/05-kickoff-brief.md` → `docs/01-prd-email-marketing.md`
→ `docs/research/03,04,05,06,07` + `docs/lessons.md`. Skipped protocol Steps 0–1 as instructed.
Opened at the **Design gate** (Step 2) with software-architect + product-designer in parallel.

## 2026-09-07 — Orchestrator: build-environment facts (verified, not assumed)
Node 22.22 / npm 10.9 (registry reachable), Python 3.11, Go 1.24, PostgreSQL 16 **server** binaries
present — a real local cluster starts and accepts queries. **No docker daemon.** No real Mailgun /
Brevo / Google / Zoho credentials, so provider adapters must be port/adapter with runnable fakes.

## 2026-09-07 — Advisor: memo on the five hard-to-reverse calls
`docs/design/12-advisor-memo.md`. Two findings change the build, not just the docs: a Google
**service account cannot own Drive storage** (since 2023-06-01), and safety from CASA comes from
the **`drive.file` scope**, not from owning the account. Five lessons appended to `docs/lessons.md`.

## 2026-09-07 — Design gate passed (architecture + UX)
`10-architecture.md` (TS/Fastify/Postgres-16-only, five provider ports + fakes, forced RLS,
9 phases mapped to AC ids) and `11-ux-flows.md` (RTL screens, 11 Hebrew templates, the self-test
as the answer to the "invisible automation" risk). 18 concerns triaged in `13-orchestrator-decisions.md`.

## 2026-09-07 — Two defects caught before a line of product code was written
AC-B3/AC-S2 are unimplementable under a literal reading of the locked `Reply-To`=owner model (the
"כן" reply lands in a mailbox we do not read); and AC-S2's exact-match rule strands anyone who
answers "כן!" or quotes the original. Both resolved in the decision record; AC-B6 added for the
Israeli spam-law labelling duties that no requirement covered.

## 2026-09-07 — Data layer built and proven (28 tables, forced RLS, 41/41 green)
Migrations 0001–0009, 28 policies, 97 indexes. The AC invariants are enforced **in the schema**,
not in application code: a partial unique index makes two ACTIVE copies unrepresentable (AC-F6), a
composite FK to a generated `is_active` column makes a PENDING recipient unrepresentable (AC-S4).
Verified by destroying the cluster and rebuilding from `scripts/db-reset.sh`: 41 pass, 0 fail.
