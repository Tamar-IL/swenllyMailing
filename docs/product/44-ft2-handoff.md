# 44: FT-2 handoff (for a new session)

**Branch:** `claude/inspiring-cerf-32488n`. Push only there. Never open a PR unless the founder asks.

## Where things stand (2026-12-18)
- **Phase 1, import:** done. Gates 63–71 passed.
- **Phase 2, groups, templates and test send:** done. Gates 72–78 passed.
- **Phase 3, setup checklist and manual setup:** done. Gates 76–78 passed.
- **Phase 4, assistant core:** in progress.
  - The prompt layer is committed: `apps/api/src/domain/assistant/prompt/` and doc `25`.
  - The gateway, tool loop, PII gate, assistant DB role, persistence, cost cap and kill switch were being built by an AI-platform agent. Check `git log` for what landed. Any work that wasn't committed must be redone.
- **Next:** finish Phase 4, then run its gates (code review, plus the AI-2 canary test). Then Phase 5 (assistant UX), Phase 6 (eval and red team), Phase 7 (docs).

## Read first
1. `CLAUDE.md`: the org protocol.
2. `docs/product/42-ft2-assistant-v2-prd.md`: the PRD.
3. `docs/product/43-ft2-build-plan.md`: the build plan.
4. `docs/design/20-ft2-architecture.md`, `21` (UX), `23` (visual), `25` (prompt).
5. `docs/design/24-ft2-orchestrator-decisions.md`: every decision. Founder decisions are marked F-A … F-H.
6. `docs/lessons.md`. `docs/review/` holds the gate reports.

## Key founder decisions
- **LLM provider:** OpenAI (F-E), in the US region, with no ZDR (F-G). The model is `gpt-6.3-astra`.
- **No customers yet (F-H).**
- **`CLAUDE.md`:** no new rules (F-F).
- **Security requirement:** recipient data never reaches the LLM (INV-AI-2). The assistant prepares; only the owner commits (INV-AI-1).

## Environment
- The OpenAI key is saved as a network secret on the account's Default environment, for `api.openai.com`. The proxy injects it. Code that needs `OPENAI_API_KEY` gets the placeholder `proxy-injected`. Tests stay offline (`PROVIDER_LLM=fake`, `recordingFetch`).
- Agents use throwaway databases and stop whatever they start.

## Waiting on the founder
- A rav-level review of the halachic and content boundaries in doc `25`.
- 20–50 example emails in the Haredi register.
- Per-plan AI cost-cap values (F17).
- Counsel: `import_invite`, the paste consent wording, and OpenAI's DPA.
- A choice between the two deploy setups.
