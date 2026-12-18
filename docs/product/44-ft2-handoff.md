# 44: FT-2 handoff (for a new session)

**Branch:** `claude/nifty-bardeen-98hkdt` (continues `claude/inspiring-cerf-32488n`). Push only to the branch your session names. Never open a PR unless the founder asks.

## Where things stand (2026-12-18)
- **Phase 1, import:** done. Gates 63–71 passed.
- **Phase 2, groups, templates and test send:** done. Gates 72–78 passed.
- **Phase 3, setup checklist and manual setup:** done. Gates 76–78 passed.
- **Phase 4, assistant core:** done (2026-12-18). Gates 79–85 passed: code review 79 then 85 (approve), QA 80 FAIL then 83 PASS, AppSec 81 GO, trust and safety 82 then 84 (INV-AI-1 and both halves of INV-AI-2 signed off).
  - Suites: unit 1136, db 404, ac 900, web 470, typecheck clean. The assistant files plus `piiDetect` (314 tests) passed 5 repeat runs.
  - Built on top of the core: the registry-driven canary sweep, the full conversation through the real routes, retention (0343), `last_mode` (0344), the SDK env tripwire, boot refusals, provider-id key rotation, and the test-send fix (0345).
  - Four fix rounds after the gates:
    - turn lifecycle locking, with the heartbeat in the poller;
    - 409 `turn_in_progress` and 400 `message_too_long`;
    - the cost ledger (P4R4-1) and `maxRetries: 0`;
    - a linear-time detector with wider recall (tightening only);
    - diverted chat rows store only a count;
    - a tool-result walk with rollback;
    - archive-on-egress-block recovery;
    - prompt `ft2-2`.

    Decisions are in doc 24 (P4R4-1..4) and the as-built notes in doc 20 §6.
  - Known gaps and deferrals:
    - every `incomplete` response maps to `refused`;
    - the `app.ts` key preflight has no test;
    - no mutation control for the gate or tokeniser;
    - `/turns/:id/events` is deferred;
    - poisoned archived conversations wait for retention;
    - live reasoning-item replay is unverified;
    - residual detector forms (digits spelled as words, `x at y . com`).
  - Open for the founder:
    - per-plan cost caps (F17); one cancelled hung call (~$1.1) exceeds the placeholder basic cap;
    - whether to narrow detector false positives (M-1, 84 N-3: dates with times, 9-digit order numbers, "meet at 10.30");
    - review of the new owner copy (the diverted count, "a new conversation started") in Phase 5.
- **Next:**
  1. Phase 5 (assistant UX), Phase 6 (eval and red team), Phase 7 (docs).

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
