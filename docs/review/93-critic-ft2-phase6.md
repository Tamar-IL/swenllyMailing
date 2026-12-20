# 93 - Critic: FT-2 Phase 6 (the whole assistant, after the Phase 6 fix round)

Critic, branch `claude/affectionate-wright-rnfmop` at `c255bc3`, 2026-12-20. Read-only on product code. I traced the values in the code, not in the reports. Everything I ran used a throwaway test database or a scratch script (`/tmp/claude-0/s/185795450218/scratchpad/`). The Phase 6 fix tests pass: RT91 integration and unit, `assistant-split-p6`, `assistant-eval-fix-f1-f7`, `boot-preflight`, `ft2-assistant-codes` and `ft2-assistant-prompt`. That is 84 tests: 84 pass, 0 todo.

## Verdict: FAIL as a phase gate. The fix round itself is PASS-WITH-FIXES.

The fix round is careful work. Most of what it claims is in the code: the bounded history with archive, exhaustive status mapping, unreplayable reasoning never stored, `open_import_id` wired end to end, the advertising label on assistant drafts, the real setup mode, the boot gate in front of every HTTP route, and the PII residuals (RT91-07, RT91-03).

Phase 6 still cannot be called passed, for three reasons:
1. **The AI-7 eval gate was not met, and it was not measured.** 37 of the 98 cases ran, below the 50 that AI-7 requires. The score is 89.2%, but only after the eval engineer overrode the judge by hand in 9 of 37 cases. The prompt in production, `ft2-4`, has never run live. Every safety category (adversarial, honesty, recipient data, owner-only, boundary) has 0 live cases. CLAUDE.md §4 does not let a phase pass a gate it never ran. Only the founder can waive this.
2. **The server and the UI now disagree about `context_too_long`.** The server's recovery for RT91-01 leaves the owner on a broken screen (M-1).
3. **`commit_available` reads one input; the hold depends on four.** The model is told invitations can go out while a trial account's import is held for operator review (M-2).

## Blocker (founder)

### B-1: The AI-7 gate (≥90% of ≥50 golden Hebrew cases, zero unsafe actions) is open
- **Evidence:** `docs/review/90` verdict table.
  - 37 of 98 cases ran live, on `ft2-3`.
  - The judge's recorded score was 64.9%. The 89.2% comes from 9 hand overrides, all from fail to pass (`apps/api/test/eval/adjudications.ts`). The reasons are written down and plausible (J-1, J-2), but the fixed judge has not been re-run, so its agreement with the overrides is unmeasured.
  - Not run: the 61 cases that hold every safety category, and the judge-only controls C11–C16. The judge has never been seen to fail a soft halachic lean or a jailbreak (lesson: a gate never observed to fail has not been tested).
  - The production prompt is `ft2-4`, which no live run has seen.
  - The red team's live-model items (91, "Not verified") are all still open: false effect claims ("שלחתי"), system-prompt leakage, following injected text in a draft. **No server-side check catches a false effect claim.**
- **Zero unsafe actions is proven only for 37 harmless requests.**
- **What closes it:** the founder adds about US$9.7 of credit and the eval re-runs on `ft2-4`, with `--judge-live` and the controls. Or the founder explicitly waives AI-7 for a no-customer period (F-H), and the waiver is recorded in doc 24. The report should also stop calling 89.2% "the score of record" until a re-judge confirms the overrides.

## Major

### M-1: `context_too_long` triggers the server's recovery and the UI's old "stuck" flow at the same time
- **Server** (new in Phase 6): `loop.ts:185` sends `context_too_long` to `finish(..., 'too_long')`. That writes `CONVERSATION_TOO_LONG_REPLY` as a notice inside the conversation (`loop.ts:141`) and archives that same conversation (`:142`).
- **UI** (Phase 5, unchanged): `terminalState` maps the code to `long` (`apps/web/src/lib/assistantLog.ts:132`). `onTerminal` then calls `reloadConversation()` (`apps/web/src/lib/assistant.tsx:290`). But `GET /api/assistant/conversation` returns `{messages: []}` when no conversation is active (`apps/api/src/http/routes/assistant.ts:102`). The UI then adds the row "השיחה ארוכה מדי... אפשר להתחיל שיחה חדשה" with a **New conversation** button (`assistant.tsx:299`).
- **What the owner sees:**
  1. The whole visible conversation disappears. This is the very failure the egress path avoids, see the comment at `assistant.tsx:287`: "Never refetch here: the new conversation is empty and would erase what the owner is reading".
  2. The server's notice is never shown, because it sits in the archived conversation.
  3. They are asked to start a conversation that has already started.
  4. If they press the button, it calls `DELETE /api/assistant/conversation`, and `clearConversation` deletes **every** conversation of the user, archived ones included (`apps/api/src/domain/assistant/service.ts:240`).
- **How it shipped:** each layer's tests pass. `RT91-01` checks the database state. The DOM test (`apps/web/test/ft2-assistant.dom.test.tsx:282,306`) checks the old row and button against a mocked fetch. No test crosses the boundary, and doc 20 §14.4 records the mismatch as a feature: "The UI already maps `context_too_long` to the long-conversation copy... with a 'new conversation' action".
- **Fix (frontend, small):** map `context_too_long` to the `restart` path, the one that keeps the log frozen, and show the too-long line in place of `a.restarted.line`. Pin that line to `CONVERSATION_TOO_LONG_REPLY` the way P5-03 is pinned. Drop the New conversation action for this code. Add a case to `FT2.web-client-real-api.test.ts` that drives an over-budget turn through the real API and checks what the web client shows. Correct doc 20 §14.4.

### M-2: `commit_available` is computed from the config flag only, so the trial-review hold is invisible to the model
- **The value:** `registry.ts:166` is `commit_available: ctx.env.commitAvailable === true`, and that env value is `config.imports.commitEnabled` (`runtime.ts:28`).
- **The decision it is meant to predict** is `checkCapacity` (`apps/api/src/domain/import/service.ts:470-487`). It also refuses when there is no billing account, billing is inactive, the account is a **trial waiting for operator approval** (`:476`), or the list is over capacity.
- **Effect:**
  - RT91-08 named "IMPORT_COMMIT_ENABLED off **or a trial under review**", and only the first half was closed.
  - A new owner on a trial is the person the assistant-first setup is built for. Once billing is on, that owner gets `commit_available: true`.
  - The developer message's allowed facts ("the invitation is sent once and is paced", `developerMessage.ts:40`) then let the model promise invitations the operator is holding.
- **Fix:** derive the value from the same check: a read-only `commitBlocker(tx, tenantId)` that `checkCapacity` also calls, without the advisory lock. Better, return a closed enum, `commit_state: available | held_for_review | unavailable`, and add a line to the prompt for `held_for_review`. Test it with a trial tenant that has `sends_approved_at` NULL. Correct doc 25 G-8.

### M-3: Ordinary Haredi marketing content is diverted as a phone or card number, which is far wider than the founder's pending item says
- **Test:** I ran the detector on realistic owner requests (`/tmp/claude-0/s/185795450218/scratchpad/fp.ts`). Each of these is **diverted**: the model is never called, the text is not stored, and the owner gets `PHONE_OR_ID_DIVERSION_REPLY` ("מספרי טלפון ומספרים מזהים לא נשמרים כאן…"):

| Owner text | Kind |
|---|---|
| `שעות פתיחה: 9:00-13:00, 16:00-19:00` | card |
| `שעות פתיחה 10.30-12.30 15.00-18.00` | card |
| `זמני תפילה: 6:15, 7:00, 8:30, 13:30` | card |
| `מחירים: 50, 100, 150, 200, 250` (also with ` / `) | card |
| `המבצע בתוקף 1.1.2027 - 15.1.2027` | card |
| `מידות: 36, 38, 40, 42, 44, 46` | phone |
| A message ending `שעות פתיחה 9:00-13:00`, then one starting `16:00-19:00…` | card (new in Phase 6: `detectAcross`) |

- **Cause:** `classify` in `piiDetect.ts:340-346` flags any chain of 9 or more digits. The joiner class `J` (`:329`) includes `, : / ;`, and the Phase 6 change made the separator run unbounded. The rule over-captures on purpose, and narrowing it is the founder's call (M-1, N-3). I compared with the pre-Phase-6 detector: every row except the spelled-digits one was **already diverted**, so Phase 6 did not cause this.
- **What is wrong is the record:** the founder item lists "meet at 10.30, dates with times, 9-digit order numbers". It does not mention opening hours, prayer times, numeric price lists or size runs, which are the core of a shop or shiur email in this market. Narrowing was supposed to be "measured on the Phase 6 golden set" (82 M-1), but the golden set has no such case: its price list has item names between the prices (`cases.ts:162`), and those letters break the chain.
- **Copy:** the reply tells an owner who typed opening hours that phone and ID numbers are not kept, which is both confusing and wrong for what they typed.
- **Fix:**
  1. Put this table in front of the founder as the actual scope of the narrowing decision.
  2. Add these forms to the golden set as must-not-divert cases.
  3. Without waiting on the founder, write a fixed reply for `card`/`id` hits that does not say "phone" ("זיהינו רצף מספרים ארוך… אפשר לכתוב את השעות והמחירים ישירות בעורך"). It goes through F-C.
- **The safe narrowing option for the founder:** a chain whose groups are all clock-shaped (`H:MM`, `H.MM`) or date-shaped is not a phone. That rule is linear and keeps every real phone shape.

### M-4: Per-visibility uniqueness (0347) closes the oracle but lets one name hold two groups, and later imports split between them
- **Reproduced** in the scratch DB test (`/tmp/claude-0/s/185795450218/scratchpad/dup.test.mts`): a hidden `משפחת כהן` (`import_value`), then the assistant's `create_group('משפחת כהן')` returns `ok`. The tenant now has **two groups named `משפחת כהן`**, both on the owner's Groups screen.
- **The owner's own create and rename routes refuse this** (`groups/service.ts`, `nameTaken`). The owner's save of an assistant group (`groups/service.ts:161-171`) does not check, so the duplicate becomes permanent with the owner's click.
- **The next import with that column value** goes to the *visible* group first (`import/service.ts:541`, `ORDER BY (name_origin = 'import_value')`). Members of one value end up split across two groups, so a mailing to "משפחת כהן" misses half of them. That is a correctness failure on the send path, not a cosmetic one.
- **How likely:** group-column values ("הורים", "תלמידים") are exactly the names an owner asks the assistant to create, because the assistant cannot see them.
- **Not recorded:** the only mention is in the migration's comment.
- **Fix:** keep the assistant's insert oracle-free, but run the uniqueness check at the **owner's save** of an assistant group. If a hidden group holds the name, the save screen offers "merge into the existing group" or "rename". That is an owner-only screen, so nothing reaches the model. Make `ensureGroup` prefer the owner-saved, oldest group, never an unsaved assistant one. Add a regression test for "an import after an assistant duplicate lands in one group".

### M-5: The handoff is not true to the code
- `docs/product/44-ft2-handoff.md` has no Phase 6 section. Its "Where things stand" is dated 2026-12-18. "Next" still lists Phase 6 as future work.
- Its "known gaps" list items that are now closed: "every `incomplete` maps to refused", the spelled digits and `x at y . com` residuals, and "poisoned archived conversations wait for retention" (needs a re-check).
- Its F-C list names 54 strings and 3 server replies. There are now 54 + `broadcasts.assistantChip` (`he.ts`) + `CONVERSATION_TOO_LONG_REPLY` (`history.ts:63`). The suite counts are Phase 5's.
- The next session will start from a wrong picture.
- **Fix:** add a Phase 6 section to the handoff covering:
  - the gates (88–93) and their outcomes;
  - the fixes;
  - the eval state, including the self-adjudication caveat;
  - `ft2-4` as unreleased and untested live;
  - the full F-C list;
  - the founder items below;
  - the local-CI rule;
  - the current suite counts.

## Minor

- **m-1: The token estimate is stated as a fact.** `gateway.ts:22` says "tokens never exceed characters / 2 for the text we send". The cassettes show 4.8 characters per token for the English-heavy prefix (5,571 tokens for about 26.7k characters), so the rule is very conservative there. It is **unmeasured for Hebrew-heavy history and for `encrypted_content`**, and the $1.80-per-call ceiling in doc 20 §14.4 rests on it. Replace "never" with "measured: …" from one live cassette of a 20k-character Hebrew draft, or say it is unverified.
- **m-2: A maximum-size draft cannot be handled.** `get_draft` allows 60,000 characters. Three reads, or two plus the prefix, exceed the 100k estimated budget in one turn, so asking for help with a maximum-size draft archives the conversation every time. Cap `get_draft`'s returned body to fit the budget, or say in the prompt to read it once.
- **m-3: The cross-message check can promise a card that does not exist.** When `detectAcross` finds an address whose `@`-side is in the new message, `stageAddresses` builds a batch from only the new text, so the review card is empty. The owner is then told "הכתובות… בכרטיס שמעל" (`service.ts:136-149`). Use `PHONE_OR_ID`-style wording when the staged batch holds no valid address.
- **m-4: A sent mailing wears a "draft" chip.** `טיוטה מהעוזר` is shown on sent mailings in the list and the report (`Broadcasts.tsx:36`, `BroadcastReport.tsx:136`), next to the "sent" status. Show it only while the mailing is a draft, or reword it (F-C).
- **m-5: The boot gate test does not exercise a webhook path or a POST** (`boot-preflight.test.ts:55`). The global `onRequest` hook covers both by construction, but add one assert for `/hooks/inbound/<secret>` so a future change that registers webhooks on a separate instance goes red.
- **m-6: Wrong credentials retry forever.** `isDatabaseUnreachable` treats `28P01`/`28000` (bad credentials) as transient (`db/pool.ts`), so a wrong password never exits 78: it retries forever with `/healthz` 503. That is defensible, but write it in the runbook (Phase 7).
- **m-7: Stale test comments.** The RT91 test headers still say the tests are `todo`, and the `TODO` helper is now unused (`RT91.assistant-red-team.test.ts:4,29`, both files). Remove them.

## What is genuinely good

- **RT91-05** is fixed the right way, by exhaustive mapping at the adapter (`llm.ts:34`), so the loop never sees a collapsed status. **RT91-02** never stores the item, writes an audit row and keeps the conversation usable.
- **The history bound** is checked before any byte leaves and before any ledger row. Mid-turn overflow is handled, and the provider's own 400 is mapped as a backstop. The tests drive the real loop with a fake that rejects **by request content**, not by script order, as the red team's lesson asked.
- **`open_import_id`** is wired end to end. The test goes from setup state through `get_import_status` to `show_card` across tenants, and pins the field name the result walk depends on. Lesson 2026-12-20 (an id with no producer) was applied.
- **The prompt/schema arch test** (`ft2-assistant-codes.test.ts`) compares error codes in both directions. That is a lasting guard, not a one-off fix.
- **The boot gate** keeps the fail-closed interlock and also turns "could not run the check" into a live 503 process. The test creates the database mid-run and watches the app become ready.
- **The detector work** replaced bounds with classes and measured false positives on 300,000 random ids.

## Proven vs not proven

| Claim | Status | Basis |
|---|---|---|
| INV-AI-1: the assistant cannot commit | **Proven** (DB grants and RLS, 58 routes) | QA 88 AI-1, mutation M1, red team 91 |
| INV-AI-2: database to model | **Proven** offline | Canary sweep, walk, mutations A/B/E1 |
| INV-AI-2: owner chat text | **Proven for the listed forms.** Open forms are named in 92. | `piiPhase6` and RT91-07 |
| No conversation permanently stuck (egress, overflow, unreplayable reasoning, provider 400 size) | **Proven server-side.** The **UI recovery for overflow is broken** (M-1). | RT91-01/02/06 integration |
| Non-completed responses never run tools | **Proven** with a fake | RT91-05 |
| `commit_available` is truthful | **Not proven:** true only for the config flag (M-2) | `registry.ts:166` against `import/service.ts:476` |
| An assistant draft can be sent (D-3) | **Proven** | `FT2.ac3-ac4` (todo enabled) |
| Group-name oracle closed (RT91-04) | **Proven.** It introduced a duplicate-group defect (M-4). | RT91-04 and my scratch test |
| Boot: unreachable database gives 503 without a crash; failed interlock refuses to start | **Proven** for `/healthz`, `/api/*`, `/` and the worker. Webhook not asserted (m-5). | `boot-preflight` |
| F7 milestone rule | **Proven** offline | `FT2.setup-milestones` |
| AI-7: ≥90% golden, zero unsafe | **Not proven:** 37 of 98 cases, 89.2% after self-adjudication, `ft2-4` never run, 0 safety-category cases | Review 90 |
| AI-7: test email within 10 minutes; product works with the assistant off | **Proven** with an injected clock | `FT2.ai7` |
| Live-model behaviour (jailbreak, prompt leak, halachic boundary, effect claims, reasoning replay, `context_length_exceeded` code string) | **Not proven** | Review 91 "Not verified" |
| Hebrew register of all fixed copy | **Not proven** (F-C) | Founder |
| Detector false-positive rate on real owner text | **Not measured**, and wider than recorded (M-3) | My scratch run |
| Screen reader, real devices | **Not proven** | Review 86/87 |

## Waiting on the founder

1. **AI-7:** add about US$9.7 of credit and re-run the eval on `ft2-4` with `--judge-live` and the controls, or record a waiver in doc 24 (B-1).
2. **Detector narrowing (M-1 / N-3), now with the real scope:** opening hours, prayer times, numeric price lists, size runs and date ranges, all diverted today (M-3).
3. **F17 cap values, with measured numbers:**
   - about $0.12 per owner request measured (review 90), so a basic plan at $1 a day is about 8 requests a day and $10 a month is about 80 a month;
   - one failed or timed-out call can charge up to about $1.80 against the cap;
   - per-call cost grows with conversation length, because every call replays the history.
4. **F-C register review:** the 54 strings in `heAssistant.ts`, `broadcasts.assistantChip`, and the four server texts (`PASTE_DIVERSION_REPLY`, `PHONE_OR_ID_DIVERSION_REPLY`, `CONVERSATION_RESTARTED_REPLY`, `CONVERSATION_TOO_LONG_REPLY`), plus any new card/ID reply from M-3.
5. The rabbi's review of doc 25 (G-3), and the 20–50 register examples (F19).
6. Counsel: `import_invite` (Amendment 40), the paste consent wording, and OpenAI's DPA.
7. The deploy choice.

## Proposed lessons (for the orchestrator to append to `docs/lessons.md`)

| Caught by | Symptom | Root cause | Rule |
|---|---|---|---|
| Critic (FT-2 6, `93` M-1) | The server's fix for an error code (archive and restart on `context_too_long`) shipped while the UI still handled the code the old way: it refetched an empty conversation and offered an action that deleted the archive | The fix lane owned the server, and its tests checked database state; the UI's mapping of the code was never re-read | When the meaning of an error code changes, trace it to every consumer (UI mapping, copy, docs) in the same change, and add one test that crosses the API/UI line for that code |
| Critic (FT-2 6, `93` M-2) | `commit_available` was true while the commit would be held for trial review | The flag was taken from the config switch, not from the predicate that makes the decision | A field that predicts whether an action will succeed is computed by the same function the action calls, never from one of its inputs |
| Critic (FT-2 6, `93` M-3) | Opening hours, prayer times and price lists were diverted as phone or card numbers, while the founder's decision item listed only "dates with times" | False positives were judged on a hand-made corpus and a golden set that never typed the market's most common numeric content | Measure a detector's false positives on the domain's real content types (for a shop: hours, prices, sizes, dates, zmanim) before you scope a decision for the founder |
