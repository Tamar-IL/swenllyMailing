# 95 - Critic: recheck of 93 (FT-2 Phase 6, after the critic fix round)

Critic, branch `claude/affectionate-wright-rnfmop` at `909c971`, 2026-12-20. Read-only on product code. I traced each value from where it is made to where a decision reads it, and did not rely on the reports. Each fix's test was run, and each was mutated once to watch it fail. Every mutation was restored with `git checkout -- <file>`, and `git status` was clean after each one. Scratch work is in `/tmp/claude-0/s/185795450218/scratchpad/` and uses throwaway databases only. I did not re-run `scripts/ci-local.sh`; it passed at `8f29935`.

## Verdict: FAIL, on one new Major (N-2). After N-2 is fixed: PASS-with-founder-items.

The fix round closed what 93 asked for. M-1, M-2, M-4 and M-5 are closed, as are m-1, m-2 (as asked), m-3, m-4, m-5 and m-7. M-3 is closed as far as engineering can take it, and the detector was **not** loosened. B-1 is still the founder's.

The bound added for m-2 created a new silent-data-loss path:
- The model now sees only the first 6,000 characters of a long draft.
- `update_draft` replaces the whole body.
- Nothing reads the `body_truncated` flag the fix adds.

So an ordinary "fix the typo" on a long draft deletes the end of the owner's email. I reproduced it (N-2). The fix is small and closes with a fail-closed refusal at the server. It needs no prompt change and no new error code. Until it lands, the fix round has turned a loud failure (the conversation is archived) into a silent one (content is lost), and I cannot pass that.

The phase still cannot be declared passed while AI-7 (B-1) is neither met nor waived in writing.

## Per-item verdicts

| Item | Verdict | Basis (value traced, test, mutation) |
|---|---|---|
| **B-1** AI-7 eval | **FOUNDER (open)** | No new live run: 37 of 98 cases, `ft2-4` never run live, 0 safety-category cases. The handoff says the founder will not add credit, but **no waiver is recorded in doc 24**, which is what 93 asked for. `docs/review/90` still calls 89.2% the "score of record" (line 14), and 93 asked for that to stop until a re-judge. Both are cheap to fix. The decision itself is the founder's. |
| **M-1** `context_too_long` in the UI | **CLOSED** | `terminalState` maps `context_too_long` to `restart` (`assistantLog.ts`). `restart(v.reply)` shows the server's own notice. There is no refetch and no new-conversation button; the old row and the P5-13 string are removed. `FT2.web-client-real-api` drives an over-budget turn through the real API and checks it byte for byte against `fixtures/recorded/overflow-context-too-long.json`, and the DOM test replays that fixture, so the API/UI line is crossed. **Mutation:** `restart(v.reply)` changed to `restart(null)` turns the DOM test red; restored, it passes. Doc 20 §14.4 is corrected. |
| **M-2** `commit_available` truth | **CLOSED** (minor residuals n-2, n-3) | `get_import_status.commit_status` = `commitStatusOf(refusalFor(readCapacityGate(...)))`. `readCapacityGate` is also the body of `checkCapacity`, so there is one predicate. It fails closed when the gate is absent or throws. The meaning lives in `setup/commitGate.ts`, and the assistant boundary still cannot import `import/service.ts`. `app.ts` wires `makeCommitGate(db, imports)`; I read it, and it is a required argument. `FT2.commit-status` covers 7 cases, each asserting that the tool says `available` exactly when the real commit route answers 202. **Mutation:** `trial_review_pending` mapped to `available` fails "trial awaiting operator approval"; restored, 8/8 pass. The prompt and the tool description handle `held_for_review`. |
| **M-3** detector scope | **CLOSED for engineering; narrowing is FOUNDER** (record defect N-1) | `piiDetect.ts` has no commit since `c255bc3`, and `isTimeOrDateChain` is not in `src/`, so the detector was not loosened. The patch is kept as `docs/review/94-detector-scope-proposal.patch`. 94 measured 39 of 227 (17%). `piiMarketScope.test.ts` runs 230 tests: 191 pass and 39 are `todo`. Its exact-list test fails if a new false positive appears or if a narrowing lands without the list being updated. The neutral reply landed (F-C pending). |
| **M-4** duplicate group names | **CLOSED** | The owner's save of an unsaved assistant group runs `nameTaken`, which answers 409 `group_name_taken`. `ensureGroup` ranks deterministically: owner-saved visible group, then the hidden import-value group, then the unsaved proposal. Owner-created groups carry `owner_saved_at` (`groups/service.ts:115`), so they rank first as intended. **Mutation:** removing the `nameTaken` line fails "the critic scenario"; restored, 3/3 pass. Residual, recorded in the handoff: data already split is not merged (F-H: no customers), and the save screen shows the generic error, not a `group_name_taken` toast (F-C). |
| **M-5** handoff | **CLOSED** (nit n-5) | The Phase 6 section covers the gates, every fix, the eval state with the self-adjudication caveat, `ft2-4` as unreleased with stale cassettes, the F-C additions, the founder items, the local-CI rule and the 8f29935 counts. Its known gaps are honest (including "`makeCommitGate` wiring is type-checked only" and the setup-state flag). |
| **m-1** token estimate | **CLOSED** (cost noted in n-1) | `estimateInputTokens` = UTF-8 bytes + 2,000. The upper bound is a real argument: a byte-level BPE never makes a token shorter than one byte. `assistantTokenEstimate.test.ts` checks it on 17 samples, with the old rule as a negative control. **Mutation:** reverting to chars / 2 gives 15 of 23 failing; restored, 23/23 pass. "Never" was replaced by measurements, and the 6.x tokenizer is honestly marked UNVERIFIED. |
| **m-2** maximum-size draft | **CLOSED as asked, but it introduced N-2** | `boundToolOutput` cuts `body` to 6,000 code points once, at write time, so the replay stays byte-stable. RT91 integration: three reads of a 60,000-character niqqud draft keep the conversation active. |
| **m-3** split address and the card claim | **CLOSED** (copy nit n-4) | `hasEmail` is now `detectPii(text)` (this message only), so nothing is staged and there is no card or card claim. **Mutation:** going back to `hits.some(...)` fails the split test; restored, it passes. |
| **m-4** "draft" chip on sent mail | **CLOSED** | The chip needs `aiAssisted && status === 'draft'` in both the list and the report. DOM tests cover draft, sent, cancelled and failed (4/4 pass with M-1's test). |
| **m-5** boot gate, webhook and POST | **CLOSED** | `boot-preflight` asserts 503 `not_ready` for the inbound webhook (right and wrong secret) and for an API POST, while the preflight is pending. |
| **m-6** bad credentials retry forever | **OPEN, tracked** | Deferred to the Phase 7 runbook and listed in the handoff's known gaps. Not blocking. |
| **m-7** stale RT91 comments | **CLOSED** | There is no `todo`, `TODO` or `RT91_STRICT` left in either RT91 file. |

## New findings

### N-2 (Major, new in this round): a long draft loses its tail when the assistant edits it
- **Proven in the code and the database** (scratch test `/tmp/claude-0/s/185795450218/scratchpad/n2/trunc.test.mts`, throwaway DB, real `runTool`):
  - an 8,838-character draft, read through `get_draft`;
  - `boundToolOutput` gives the model 6,000 characters and `body_truncated: true`;
  - `update_draft` with that excerpt and one word changed returns `ok`;
  - the stored draft is now **6,007 characters, and its last paragraph (registration details and the date) is gone**.
- **Why:**
  - `update_draft` says "Send the full new subject and full new body" (`prompt/tools.ts:138`) and replaces `body_text`.
  - `body_truncated` and `body_chars` are written into the tool result, but **nothing reads them**: not the developer message, not any tool description (a grep for `body_truncated` in `src/` finds only `history.ts`), and not the server.
  - This is the "implemented is not wired, for values" rule again. The flag is produced, and the decision it should drive does not exist.
- **Same path:**
  - `save_template` with `derived_from_template_id` from a long template makes a truncated copy (the original is safe).
  - `rule_ids` describe the whole body, so the model may try to "fix" a filter finding that sits in the part it cannot see.
- **Who hits it:** assistant-written drafts are about 1,500 characters, so this is the owner's own long email, pasted in (a weekly shiur sheet, a long sale announcement). "תתקן לי את הניסוח" on it is a natural request.
  - The owner sees a preview card, and no undo exists (Phase 5 deferral).
  - A missing final paragraph is easy to miss, so a mailing without its key details can go out.
  - Before m-2 the same request archived the conversation: loud and safe. Now it is silent and destructive.
- **Fix (server-side, fail-closed; no prompt or code-list change needed):**
  - In `update_draft`, return the existing `draft_not_editable` when the stored `body_text` is longer than `TOOL_TEXT_EXCERPT_CHARS` code points. Do the same in `update_template`, and in `save_template` when its `derived_from_template_id` source is that long.
  - The prompt already maps `draft_not_editable` to "the owner must edit it in the editor" (`developerMessage.ts:48`), so the codes arch test stays green.
  - Optionally, add one clause to the `get_draft` and `get_template` descriptions: "if body_truncated is true you saw only the beginning: do not rewrite it".
  - Regression test: the scratch scenario above, asserting the refusal and the untouched `body_text`, with a mutation control.

### N-1 (Serious, founder record; nothing was loosened): 94's recommendation is not the patch it measured
- 94 §2 recommends "**C1 (colon form)** + C2 + C3" and says that removes 32 of the 39. The kept patch has `CLOCK_TOK = /^(?:[01]?\d|2[0-3])[:.][0-5]\d$/`, which is colon **and dot**. The 39 → 7 count is that patch's, including `10.30-12.30` forms that a colon-only C1 would not clear.
- 94 §2 item 3 says that with dots and C2 dates "a grouping exists for about 99-100% of numbers". So once C2 is on, limiting C1 to the colon form buys almost nothing against deliberate evasion. The option as recommended is incoherent, and the patch is wider than the recommendation.
- Small: the patch's docstring says "2-4 digit numbers" for C3, while the regex and 94's table say 1-4.
- **Risk:** the founder approves "the recommendation", someone applies the patch, and the loosening is wider than what was approved. That is a safety relaxation slipping through a document. 93's M-3 lesson was exactly "what is wrong is the record".
- **Fix before 94 goes to the founder:** present two concrete options, each with its own measured count and evasion figure, and each matching a patch:
  - (a) colon-only C1 + C3, without C2;
  - (b) the patch as it is: dot C1 + C2 + C3, about 100% regroupable for a deliberate evader.

  Correct the docstring.

### Minor
- **n-1: Conversations are now archived about 4x sooner. This is documented but not quantified for the owner.**
  - My count, with the real developer message and tools (`budget.mts`): the base request is now an estimated 30,523 tokens (13,600 before).
  - A drafting revision (a 1,500-character Hebrew body through `update_draft`) costs about 4,244 estimated tokens (1,303 before).
  - So a conversation archives after about **16 revisions** (66 before), or about **82 plain exchanges** (318 before). That excludes reasoning items, whose replay size is unmeasured (the cassettes hold none).
  - The recovery is now graceful (M-1), so this is a cost, not a defect. But an owner who drafts weekly will see "השיחה הזאת התארכה מדי" every few mailings. Put these numbers in doc 20 §14.4, next to "archived sooner", and measure one real conversation when the live re-record happens.
- **n-2: The `app.ts` wiring of `commitGate` is asserted by types only.**
  - `FT2.commit-status` builds its own runtime with `makeCommitGate`.
  - The canary test (`FT2.ai2-file-failures-canary`) goes through `createApp`, but it checks only that the `commit_status` key is allowed, not its value.
  - A gate in `app.ts` that always throws would still be green, because it fails closed to `unavailable`.
  - **Fix:** one assertion in a real-app test that a held trial tenant's `get_import_status` says `held_for_review`. (The handoff lists this gap honestly.)
- **n-3: The same mistake as M-2, at the owner's entrance.**
  - `GET /api/setup` returns `commitAvailable: config.imports.commitEnabled` (`routes/setup.ts:22`). The checklist uses it to choose between "הרשימה נמחקה כי לא נשלחה בזמן" (the owner's fault) and the neutral `expiredHeld` copy.
  - So a trial owner whose held list expired during operator review is told it expired because they did not send it in time, while the hold was ours.
  - The rule from lesson 93 M-2 applies at every entrance: use the same gate (`makeCommitGate` → `commitStatusOf`) there. (The handoff lists this as a known gap.)
- **n-4: The split-address reply now talks about "a number".** After m-3, the half-address case gets `PHONE_OR_ID_DIVERSION_REPLY`, whose new text says "רצף שנראה כמו מספר". The test pins this (`assistant-split-address-card.test.ts:47`). It is wrong for an e-mail address. Add it to the F-C review: either a third neutral sentence ("פרטי קשר"), or reword the number reply so it does not name a number.
- **n-5: Stale handoff "Next"** (`44:83-84`): it still lists Phase 6 gates as future work, and the Phase 4 "Open for the founder" line still gives the old narrowing scope. Delete or point both to the Phase 6 section. The Phase 5 line "54 strings" is now 53 (P5-13 retired).

## Regressions I looked for and did not find
- **`commit_status` read in the owner's role from the assistant path:** acceptable.
  - The read runs in its own short `withTenant` transaction on the app pool, from inside the tool's assistant transaction. The pools are separate (assistant 5, app 20), and nothing takes them in the opposite order (`withAssistant` is called only from `loop.ts`), so there is no pool deadlock.
  - The model gets a three-value enum, never a reason, a count or billing state. That widens what the assistant can cause to *run*, not what it can *see*.
- **Group ranking:** no regression.
  - An owner-typed import name joins the hidden import-value group before an unsaved proposal, which the owner can see and send to. The unsaved proposal cannot be a mailing audience (`broadcast/audience.ts:49`).
  - The order is total (`created_at, id`).
- **M-1 restart for `egress_blocked`:** the line is now the poll's `reply` (the API constant) rather than the app copy; P5-03 equals it, and the fallback is kept.
- **Detector:** byte-identical to `c255bc3`.

## Waiting on the founder (unchanged from 93, plus)
1. AI-7: credit for the live re-run on `ft2-4`, or a **written waiver in doc 24** (B-1). Until then, review 90 should not call 89.2% the score of record.
2. Detector narrowing, from a corrected 94 (N-1).
3. F-C: also the n-4 wording and the `group_name_taken` toast.
4. Everything else in 93's list (F17 caps, rabbi review of doc 25, F19 examples, counsel, deploy).

## Lessons (appended to `docs/lessons.md`)

| Caught by | Symptom | Root cause | Rule |
|---|---|---|---|
| Critic (FT-2 6, `95` N-2) | Bounding what the model reads (a 6,000-character excerpt) let an edit write that excerpt back as the whole draft, silently deleting the owner's text | The fix added a `body_truncated` flag but no code read it, and the write tool kept replacing the full body | When you bound what a model reads, every write that takes that content back must refuse a bounded input on the server (fail closed); a marker only the model is meant to notice is not a control |
| Critic (FT-2 6, `95` N-1) | A safety-loosening proposal recommended one option but kept a patch, and a measured count, for a wider one | The recommendation was edited after the measurement, and the patch was never re-derived from it | A decision put to the founder names the exact artifact (patch, config) behind every number in it; if the recommendation changes, re-measure the patch that would be applied |
