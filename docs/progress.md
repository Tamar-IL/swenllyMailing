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
