# 96 - Critic: targeted recheck of 95 (N-2, N-1, n-1, n-2, n-3)

Critic, branch `claude/affectionate-wright-rnfmop` at `c770617`, 2026-12-20. Read-only on product code. I re-ran my 95 N-2 repro against the new code and looked for other ways to the same data loss. I mutated the new guard once and restored it with `git checkout -- <file>`; `git status` was clean afterwards. The 94 patches were re-measured in a `git archive` copy in the scratchpad, not in the repo. Scratch: `/tmp/claude-0/s/185795450218/scratchpad/n2b/`, using throwaway databases only. I did not re-run `scripts/ci-local.sh`; it passed at `c770617`.

## Verdict: FAIL, on one narrow Major (N-3: the N-2 guard measures the wrong value). After N-3 is fixed: PASS-with-founder-items.

The N-2 fix is the right design: a fail-closed server refusal that uses an existing code, with nothing the model has to notice. My 95 repro is now refused, and the draft keeps its tail. But the guard measures the **stored** body. The model is shown the **tokenised** body. Tokenising can make text longer, so a stored body of at most 6,000 code points can reach the model as a truncated excerpt that the guard lets through. I reproduced the silent tail loss three ways (below). The fix is one line per tool, plus two tests. N-1, n-1 and n-2 are closed. n-3 is closed, with one nit.

## Per-item verdicts

| Item | Verdict | Basis |
|---|---|---|
| **N-2** long draft loses its tail | **CLOSED for the 95 path; reopened as N-3** | My 95 repro (8,838 characters): `update_draft` now returns `draft_not_editable`, and the stored body is still 8,838 characters with the tail kept. `update_template`, `save_template` (derived) and `create_draft` (`from_template_id`) refuse on a long source. That goes further than 95 asked. Boundaries checked: 6,001 Hebrew characters are refused; 6,000 emoji (12,000 UTF-16 units) are not truncated and stay editable; 6,001 emoji are refused. So code points and UTF-16 agree with `boundToolOutput`. `developerMessage.ts:48` maps `draft_not_editable` to "the owner must edit it in the editor". **Mutation:** with `beyondExcerpt` returning `false`, 4 of the 6 tests fail; restored, 6/6 pass. **But** the mutation `> TOOL_TEXT_EXCERPT_CHARS + 1` (letting 6,001 through) **survives**, because no test asserts that 6,001 is refused (see N-3). |
| **N-1** 94 recommendation vs patch | **CLOSED** | 94 §2 now gives three options, each tied to its own patch. Both `94-option-A.patch` and `94-option-B.patch` pass `git apply --check` at HEAD. Re-measured in a scratch copy with `piiMarketScope.test.ts`: A clears 25 of the 39 `todo` cases (14 left), B clears 32 (7 left), strict clears 0. These match the table. A's `CLOCK_TOK` is colon-only, and B's is colon-or-dot plus `DATE_TOK`. The docstring now says 1-4 digits. The old patch file is deleted. The recommendation (B, or strict, and not A) gives a reason. `piiDetect.ts` has no commit since `c255bc3`. |
| **n-1** archiving numbers | **CLOSED** | Doc 20 §14.4 gives 30,523 / 4,244 tokens, about 16 revisions and about 82 exchanges, and notes that reasoning items are unmeasured. (Doc nit in n-6.) |
| **n-2** `app.ts` gate wiring | **CLOSED** | `App.assistant` is the runtime that `registerRoutes` receives. `FT2.commit-status` drives `t.app.assistant.loop.env` and expects `held_for_review` and then `available`. A gate that throws or is missing fails closed to `unavailable`, so this test would go red. |
| **n-3** setup `commitAvailable` | **CLOSED** (nit n-5) | `routes/setup.ts` uses `commitStatusOf(refusalFor(readCapacityGate(tx, imports, tenant, {lock:false}), 0))`, which is the same predicate the commit uses. It is tested for 6 cases through the real `GET /api/setup`. The 0-row choice is sound: capacity belongs to a particular list, and the checklist line is about whether invitations are available at all. Other entrances checked: `ImportBatch`'s `commitEnabled` only picks the button path, and the real refusal and its cause come back from the commit itself, so they are not a prediction. |

## New findings

### N-3 (Major, narrow): the guard measures the stored body; the model saw the tokenised body
- **Where:** `beyondExcerpt(d.body_text)` (`registry.ts:214`, used in `update_draft`, `update_template`, `save_template` and `create_draft`).
  - `get_draft` and `get_template` hand the model `tokeniseFields(...).fields.body`.
  - `boundToolOutput` cuts **that** string.
  - A contact detail shorter than its placeholder makes the tokenised text longer. So does a `⟦`/`⟧` in the owner's text, which becomes `⟦סימן n⟧`.
- **Proof** (`/tmp/claude-0/s/185795450218/scratchpad/n2b/tok.test.mts`, real `runTool` and `boundToolOutput`, throwaway DB). Each stored draft is exactly 6,000 code points and ends with "סוף המייל: פרטי ההרשמה והתאריך החשוב.":

  | Content | Tokenised length | Excerpt | `update_draft` | Stored after |
  |---|---|---|---|---|
  | 40 landlines written as 9 digits with no dash (`⟦טלפון 10⟧` and later are 10 characters) | 6,031 | truncated | `ok` | **5,969, tail gone** |
  | 12 short emails | 6,025 | truncated | `ok` | **5,975, last 25 characters gone** |
  | 6 `⟦הערה⟧` marks | 6,087 | truncated | `ok` | **5,913, tail gone** |

- **Reach:**
  - The stored length must fall within the expansion distance below 6,000: tens of characters for realistic content, such as a gabbaim or phone directory with no dashes.
  - What is lost is exactly the ending of the email (date, registration details), and it is lost silently.
- **Why it is a Major and not a note:** it is the N-2 defect itself, still reachable. The control rests on the unverified assumption "stored length >= the length the model saw", and that assumption is false. By §3 of CLAUDE.md, an assumption a control rests on is a blocker.
- **Fix (one value, one function):**
  - Measure what was bounded: `beyondExcerpt(tokeniseFields({...same fields, same order as the read tool...}).fields.body)`. Every write tool already computes this map (`update_draft`, `update_template`, `save_template`); `create_draft` needs the template's.
  - Better, export a single function from `history.ts`, used by both `boundToolOutput` and the write guards, so the read side and the write side cannot drift again.
- **Tests:**
  - (a) A stored body of 6,000 code points that tokenises past 6,000 is refused, and the stored body is unchanged.
  - (b) A stored body of 6,001 is refused. This kills the surviving `+1` mutation above.

### Minor
- **n-4: a "corrected copy" of a long draft is still possible.**
  - After the refusal, `create_draft` with `from_template_id: null` and the 6,000-character excerpt succeeds (shown in the scratch test). The original is intact, so this is not data loss. It is a truncated new draft that the owner might send.
  - The model is never told what `body_truncated` means: `body_truncated` appears in no tool description.
  - Add 95's optional clause to `get_draft` and `get_template`: "if body_truncated is true you saw only the beginning: do not rewrite or copy it; tell the owner to edit it in the editor".
  - This changes the prompt, so it goes into the next eval re-record. It is not a blocker.
  - Owner messages are capped at 2,000 characters, so a pasted long email cannot reach the model whole. The paste flow is not a path to this.
- **n-5: the n-3 boundary.**
  - With 0 rows, a tenant at **exactly** its ceiling reads as `available`, although one new person would be refused. The owner's expired list would then get the "not sent in time" line.
  - Neither existing line fits capacity: "invitations are not available yet" does not fit either.
  - Add a capacity-specific line to F-C. Until then, using `1` instead of `0` is the less blaming choice.
- **n-6: doc 20 §14.4 says that "`create_draft` ... needs no check".** The code checks `from_template_id`, and correctly so. Update the sentence, and when N-3 lands, change "STORED body" to "the body the model was shown (tokenised)".

## Regressions I looked for and did not find
- **A short stored draft rewritten long from the model's own text:** allowed by design and tested. The model saw all of it, so nothing is lost.
- **`save_template` or `update_template` placeholder maps:**
  - Same field order as `get_template` (`name`, `subject`, `body`), so the numbering matches.
  - A dropped placeholder in a cut tail is refused (`placeholder_changed`), so a tail that holds contacts was already protected. N-3 is the case with no contacts in the tail.
- **`get_template` and `list_templates`:** no other tool returns free text the model could write back.

## Waiting on the founder (unchanged from 95)
1. AI-7 credit or a written waiver (B-1).
2. Detector: strict or Option B (94 §2, now coherent).
3. F-C: n-4 of 95, the `group_name_taken` toast, and n-5's capacity line.
4. The rest of 93's list.

## Lessons (appended to `docs/lessons.md`)

| Caught by | Symptom | Root cause | Rule |
|---|---|---|---|
| Critic (FT-2 6, `96` N-3) | The fail-closed "the model saw only an excerpt" guard let through drafts whose tokenised form, which is what the model saw, was past the bound, and their tails were lost | The bound was applied to a transformed value (tokenised), and the guard measured the untransformed one (stored) | A guard that answers "what did the model see" calls the same function on the same value that produced what the model saw. Share the function; do not re-derive it. Test the boundary +1 and a case where the transform makes the text longer |
