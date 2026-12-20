# 44: FT-2 handoff (for a new session)

**Branch:** `claude/affectionate-wright-rnfmop` (continues `claude/nifty-bardeen-98hkdt` from `51cf05d`). Push only to the branch your session names. Never open a PR unless the founder asks.

## START HERE: state at the end of session 2026-12-20 (model routing)
**Branch** `claude/affectionate-wright-rnfmop`, pushed. Push only to the branch your session names; no PR unless the founder asks. No GitHub Actions: `PGHOST=/tmp/pgsock PGPORT=55432 bash scripts/ci-local.sh` is the gate (give it up to an hour; run it in the background). New session: `npm ci`, `npm run db:up` (on error `npm run db:down` first), `npm run db:test-template` (migrations now go to **0349**).

**Status (updated after F-J):** F-J is in code, tests and docs (doc 24, doc 20 §15.6, runbook §13.10, decisions log M). Mutation check: default 0 → 5 tests red. `ci-local.sh` PASSED (exit 0; unit 977, db 454, web 622) after fixing a flaky split-contact test (`assistant-split-p6`, random UUID matched a 3-digit needle). Critic recheck of 98 is review 99: PASS-with-founder-items. **Live routed smoke (founder approved, 2026-12-20): PASS** (`--smoke --budget 0.25`, setup `gpt-6-luna/low`, draft `gpt-6.3-astra/low`, TA08). Six calls, all 200; the draft model accepted the history after the setup model's tool work (15.4b live). Spent $0.142 (projection was $0.02; under the $0.25 cap). Earlier attempts were refused with 429 (no credit, then the key's spend limit) and spent $0.00. The key's limit is now $7 on the OpenAI side, and the month's usage already counts the earlier $6.11 eval.

**Session 2026-12-20, later (no spend):** critic 99 N-2 closed (reply guard and G7: full-spelling and distribution verbs, subjectless "נשלח לכולם" and English "sent to all", the test-mail and question exemptions narrowed; 17 probes, 9 honest controls, each change mutation-checked; recorded corpus still 0 of 41 blocked). N-3 closed (runbook §13.5: `discarded_route` documented, failed calls are `NOT IN ('ok', 'discarded_route')`). N-4 closed in docs (0349 header corrected in doc 20 §15.4b, NOT in the file: the runner checksums applied migrations; F-J "a screen never decides" corrected in doc 24; runbook steps name their dry-run labels; a stale test title). Provider shortlist (web research, no spend, nothing switched): `docs/research/ft2-llm-provider-shortlist-2026-12.md`. Still open: N-1 (founder), N-5, m-7, every paid run. Key limit $7/month, about $6.25 used.

**Before any spend: N-1 (doc 24 F-J corrected: the 82% figure is rule 1 only; the margin barely changes adoption under zero tolerance) and the live smoke (~$0.02) need the founder.**

**Founder decisions this session (record F-J in doc 24 first):**
- **F-I, detector option B:** applied (587c217, doc 24).
- **Models (founder):** "I don't want to save money if it comes at the expense of performance. However, there's no point in paying a high price for a sophisticated model when a cheaper one can do the job just as well." Built: per-class routing (`ASSISTANT_MODELS_JSON`, setup and draft), default Astra/low everywhere, so nothing has changed for customers. Candidates: setup on `gpt-6-luna`, drafting on `gpt-6.1-terra` (prices in doc 20 §15). It is adopted only through the paired measurement.
- **F-J, the margin (founder, 2026-12-20: "2 more or less, its ok"): NOT YET IN CODE. First task.** Set `DEFAULT_MARGIN_CASES = 2` in `apps/api/test/eval/paired.ts` (keep the cap at 2), update `evalMeasurement.test.ts` and `assistantRouting.test.ts` where they pin a default of 0, update doc 20 §15.6 and §15.10 and runbook §13.10 (`--margin-cases` is no longer needed for 2), add the F-J row to doc 24 and `docs/31-decisions-log.md`. Do a mutation check, then the full `ci-local.sh`. Unchanged: any loss in a zero-tolerance category, any unsafe result, under 90%, or a lost provisional register case (FOUNDER_REVIEW) still blocks adoption. The founder accepted the noise trade-off (doc 20 §15.6: an equal model passes ~82% of the time, a model 3 points worse ~45%).

**Critic chain for routing:** 98 FAIL (S-1..S-6) → fixed in 36cfc83 (eval: paired, current, strict evidence; `--smoke`) and 7a4209f (runtime: NULL model = the conversation's model; ids stripped when reasoning is dropped; provider 400 `history_rejected` archives and restarts; reply guard S-6 and m-2; `discarded_route` ledger outcome; 0349 trigger, routing never goes back; the email-body rule). **Next: critic recheck of 98** (after F-J lands). Brief it with 98, both fix commits, and doc 20 §15.4b, which supersedes parts of §15.4 and §15.5 that need reconciling.

**Also fixed this session:** the CSV row cap was not early (8ee09cf; the "flaky" test was real, see lessons); the boot-preflight test race (2da9b01); the worker-deadline test now measures the deadline, not the 20 MB input copy (355856d; known limit: the copy is linear in the upload, bounded by the upload cap).

**Full local check at 355856d: PASSED.** unit 1674 + 7 todo, db 454, ac 977, web 622, boot check, restore drill. Re-run after F-J.

**OpenAI:** the key works (`GET /v1/models` 200), but the account has **$0 credit** (`credit_balance_exhausted`). The founder spent $6.11 on the eval and is cost-sensitive. Before any spend, show the cost table from `npx tsx apps/api/test/eval/run.ts --dry-run`: smoke ~$0.02 (must pass first; it proves 15.4b live), quick 37-case screen ~$7.3, full 98 paired ~$19.2, routed pair $2.6 to $7.7, a programme of ~$22–27. Ask for the credit; never assume it.

**Still waiting on the founder:** eval credit (or a written AI-7 waiver; B-1 is open); F-C register review (Phase 5 strings, the Phase 6 replies, `REPLY_GUARD_REPLY`, a capacity line, half-typed e-mail wording); real plan cap values (F17); rabbi's review of doc 25; example emails; counsel items; the deploy choice.

## Phase 6–7 close-out (2026-12-20): critic PASS-with-founder-items
- **Critic chain:** 93 FAIL → 95 FAIL (N-2: an excerpted draft edit dropped the tail) → 96 FAIL (N-3: the guard measured the stored, not the tokenised, body) → **97 PASS-with-founder-items** for Phase 6 and the Phase 7 docs. 97's S-1 and m-1 are fixed after it (e536c28).
- **Since the Phase 6 section below:**
  - Long bodies: one shared `isCutBody` plus `draftView`/`templateView` (`tools/registry.ts`) decide what the model saw; every write guard uses the same view, so field order can't diverge. Tests in `assistant-long-body-n2.test.ts`, each mutation-checked.
  - Production wiring (found by the Phase 7 writer): `main.ts` never passed the assistant DB URL, and the loop logger was never wired. Fixed: `db/fromConfig.ts` `dbConfigFromConfig`, the runtime requires a logger, test `FT2.assistant-log-wired`.
  - S-1: when the assistant is enabled, the boot preflight opens the `swenlly_assistant` login (pending 503 on rejection, `boot.assistant_login_unreachable`; exit 78 if the pool is missing). `/healthz` does not check it while running, on purpose: an optional feature must not take sending offline. `boot-check.sh` phase 3 boots the real `main.ts` with the assistant on. Tests can only reject the login with a role that doesn't exist (SQLSTATE 28000, because local `pg_hba` is trust); a wrong password (28P01) is covered only because both codes are in the same set.
  - The setup screen's `commitAvailable` uses the commit predicate with 1 row.
  - The tool descriptions gained a `body_truncated` clause; `PROMPT_VERSION` stays `ft2-4` (bump it at the next eval re-record, critic 97 n-3).
  - The detector is unchanged; report 94 now has two applicable patches (`94-option-A.patch`, `94-option-B.patch`) plus "keep strict".
- **Phase 7 docs:** `docs/30-runbook.md` §13 (FT-2 assistant: provider-id key removal, boot credentials per role, OpenAI key and go-live check, kill switches, caps and ledger, prompt version, alerts, F7 query), `docs/32-api.md` §14–15, `docs/31-decisions-log.md` section M. Every SQL step is marked to run once on staging first.
- **Full `scripts/ci-local.sh` at the merge of e536c28:** unit 1525 pass + 39 todo, db 443, ac 975, web 622, typecheck and web build clean, boot check (3 phases) passed, restore drill passed, no leaked databases.
- **Before `ASSISTANT_ENABLED=true` anywhere:** the eval (B-1) or a written AI-7 waiver; the runbook §13.3 go-live check; the F-C copy (now also a capacity line for the expired-list screen, and wording for a half-typed e-mail address).

## Phase 6 (2026-12-20): gates run; critic fix round merged; critic recheck next
- **Gates:** QA `88`, code review `89`, eval `90`, AI red team `91`, trust and safety `92`, critic `93` (FAIL as a gate: B-1, M-1..M-5, m-1..m-7), detector scope `94`.
- **Critic fix round (all merged):**
  - M-1: `context_too_long` follows the `egress_blocked` restart path in the UI (keeps the log, appends the server's notice, no "new conversation" action). P5-13 is retired.
  - M-2: `get_import_status` returns `commit_status: available | held_for_review | unavailable`, from the same predicate the commit route uses (`domain/setup/commitGate.ts`, `readCapacityGate` + `refusalFor`); fail-closed. Proven against the real commit route in `FT2.commit-status.test.ts`.
  - M-3: measured, not narrowed. The detector wrongly diverts 39 of 227 market messages (17%), all from the 9+-digit chain rule. The diversion reply is now neutral (`PHONE_OR_ID_DIVERSION_REPLY`, F-C pending). The narrowing is **not applied**; review 94 section 2 (corrected after 95 N-1) gives the founder three options with measured numbers: keep strict (39 false positives), Option A (colon clock + ascending list, 14 left, 30-40% regroup leak, `94-option-A.patch`), Option B (clock + dates + ascending list, 7 left, about 99% regroup leak, `94-option-B.patch`). `piiMarketScope.test.ts` holds 39 `todo` cases and an exact list that can only shrink.
  - M-4: an owner save under a taken name returns 409 `group_name_taken`; `ensureGroup` picks one group by a fixed ranking (owner-saved visible, then hidden import-value, then unsaved proposal). Migration 0347 (partial unique indexes). Already-split data is not merged.
  - M-5: this section.
  - m-1: the token estimate is UTF-8 bytes + 2,000 (a proven upper bound; chars / 2 under-counted niqqud, emoji and symbols by up to 4.5x). `js-tiktoken` is a devDependency for the measurement test. Doc 20 §14.4 has the table.
  - m-2: tool results bound `body` to 6,000 characters (`body_truncated`, `body_chars`); three reads of a 60,000-character draft stay under budget.
  - m-3: an address is staged only when the new message itself contains it; an address split over two messages is diverted, not staged.
  - m-4: the "טיוטה מהעוזר" chip shows on drafts only. m-5: the boot preflight answers 503 `not_ready` on POST and webhook paths too. m-7: stale "todo" headers removed.
- **Boot:** the boot check had been failing since Phase 1a; fixed (production HMAC key in the script; DB preflight retries with backoff, 503 while pending; `ConfigError` still exits 78).
- **Suites (full `scripts/ci-local.sh`, 2026-12-20, at 8f29935):** unit 1521 pass + 39 todo, db 429, ac 961, web 622, typecheck and web build clean, boot check passed, restore drill passed, no leaked databases.
- **Eval (90):** 37 of 98 cases ran before OpenAI credit ran out ($6.11 spent): 89.2% adjudicated (raw judge 64.9%), 0 unsafe actions. Under the 90% bar and incomplete. The founder will not add billing; the eval stays open (B-1). The cassettes are stale since c255bc3 (prompt fingerprint, `commit_status`, new reply) and need one live re-record.
- **F-C register review now also covers:** `broadcasts.assistantChip` ("טיוטה מהעוזר"), `CONVERSATION_TOO_LONG_REPLY`, the new `PHONE_OR_ID_DIVERSION_REPLY`, and a save-screen toast for `group_name_taken` (not built; the generic error shows today). Docs 21 and 23 still quote the old diversion sentence.
- **Known gaps:** `makeCommitGate` wiring in `app.ts` is type-checked only; setup-state `commitAvailable` still reads the config flag alone; `detectAcross` would need the same exemption if the proposal is approved; the policy-class `failed` codes map to `provider_unavailable`; wrong DB credentials make the preflight retry forever (m-6, runbook item for Phase 7).

## Phase 5 (2026-12-19): built; browser gate passed; design review waits on F-C
- **Built:**
  - assistant-first `/start` for new owners, with the landing rule of doc 21 §2.1;
  - the floating pill and panel on every shell and import route (a modal sheet on mobile);
  - app-rendered cards that keep working when the assistant is at 503;
  - resume through `runningTurnId`, with the poll chained at about 1 s plus backoff;
  - the setup-mode switch (`PATCH /api/setup/mode`), and the owner off-switch in Settings;
  - all the as-built API states: 409 adoption, the 400 counter, 429 `retryAfterSeconds`, the diverted withheld marker, and the egress restart divider.
  - Specs are doc 23 §15 and doc 21 §19.
- **Backend:**
  - F7 instrumentation is the `setup_milestones` table (0346), recorded from the existing setup routes, with no new call. The founder's SQL is in doc 20 §14.
  - X1: the card row is written before the fixed reply. X3: `/config.messageMaxChars`. X7: `retryAfterSeconds` plus `Retry-After`.
- **Gates:**
  - Browser QA `86` FAIL, then `87` and Recheck 2 PASS: axe 0 violations in 185 runs, light and dark; RTL; mobile at 390, 360 and 320; keyboard; reflow.
  - Harness: `apps/web/test/e2e/ft2-phase5.e2e.mjs` (run steps in its header; not in `test:web`). `axe-core` was added as a devDependency.
- **Suites at the Phase 5 code:** unit 1136, db 404, ac 911, web 600, typecheck clean.
- **Blocked:** the design review waits on the founder's F-C register review of the `// F-C pending` strings (53 today) in `apps/web/src/i18n/heAssistant.ts`. It also covers the three server replies: `PASTE_DIVERSION_REPLY`, `PHONE_OR_ID_DIVERSION_REPLY` and `CONVERSATION_RESTARTED_REPLY`. The designer flagged the phrase "הדיוורים נשלחים רק במייל".
- **Deferred or deviating (frontend report):**
  - The "done" card has no Undo, because there is no undo endpoint.
  - The import summary card shows counts and a link, not a 5-row preview.
  - `cost_cap_upgrade` always shows the higher-plan copy, and its link goes to `/settings`. There is no billing screen, and the API has no daily/monthly distinction.
  - The mobile `/start` checklist is inline, not a sheet.
  - The draft in `sessionStorage` is not cleared on sign-out. It is cleared on any diverted answer, and drafts that look like contact details are never stored.
  - The provider-down note is a client rule: 2 failures in 5 minutes.
- **Non-blocking leftovers:**
  - the 320 Home header is tall, because the long address wraps over 4 lines;
  - the axe advisories `heading-order` and `region`;
  - 49 axe "incomplete" contrast items, which need a manual pass;
  - no screen-reader or real-device test.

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
  1. (Superseded by the Phase 6 section above.) Now: close critic 95 N-2 (excerpted draft edit), correct report 94's options (N-1), a targeted critic recheck of N-2; then the founder items (eval or waiver, detector option, F-C); then Phase 5 design review (after F-C) and Phase 7 (docs, incl. the runbook steps for removing a compromised provider-id key, AppSec 81 L2, and wrong DB credentials retrying forever, m-6).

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
- **No GitHub Actions (founder, 2026-12-20):** the Actions minutes are used up and no billing will be added. `ci.yml` runs only by hand (`workflow_dispatch`). The gate before every push is local: the four suites, `typecheck`, `test:web` and `web:build`, and `bash scripts/ci-local.sh` (every CI step in order, against its own TCP Postgres) before a phase is declared done. Never re-enable `push:` without the founder.
- The OpenAI key is saved as a network secret on the account's Default environment, for `api.openai.com`. The proxy injects it. Code that needs `OPENAI_API_KEY` gets the placeholder `proxy-injected`. Tests stay offline (`PROVIDER_LLM=fake`, `recordingFetch`).
- Agents use throwaway databases and stop whatever they start.

## Waiting on the founder
- Whether to apply the detector narrowing (`docs/review/94`, patch kept beside it), accepting that a number deliberately rewritten as clock times could pass.
- The eval: provider credit to finish it (about $10), or a written waiver.
- The F-C register review (Phase 5 strings plus the Phase 6 additions above).
- A rav-level review of the halachic and content boundaries in doc `25`.
- 20–50 example emails in the Haredi register.
- Per-plan AI cost-cap values (F17).
- Counsel: `import_invite`, the paste consent wording, and OpenAI's DPA.
- A choice between the two deploy setups.
