**Decision (founder, 2026-12-20, "option b"): Option B is approved and applied** (`94-option-B.patch`, applied exactly, `detectAcross` exemption included, not widened). The founder accepts the measured trade-off: a number deliberately rewritten as clock times, dates or an ascending list can pass (about 99% regroup leak), while a number typed as a number leaks 0 (17 formats, 9 controls, split numbers all still diverted). 32 of the 39 false positives are cleared, 7 stay refused (order numbers, 4 numbers in a row, grades). Tests: `KNOWN_DIVERTED` shrank to 7, the two known over-captures in `piiDetect.test.ts` flipped to "not flagged", the accepted hole is pinned by a named test in `piiMarketScope.test.ts`. Rows: doc 24 F-I, decisions log P6-M3. The text below is the proposal as written before the decision.

# 94 - Trust & Safety: the real scope of the detector's false positives, and a narrowing proposal (FT-2 Phase 6, critic M-3)

Author: trust-safety-engineer. Branch `p6b-ts` (head after this commit). Proposal code: the two patch files `94-option-A.patch` and `94-option-B.patch` in this folder (**not applied, not for merge without the founder's approval**, M-1 / 84 N-3). The branch `p6b-ts-proposal` (commit `66c35b4`) held the first, wider version and is superseded.

## What changed on `p6b-ts`

| Change | File | Status |
|---|---|---|
| A corpus of 227 owner messages in 14 market content types, plus 9 real-number controls | `apps/api/test/eval/marketCorpus.ts` | new, test data |
| Must-not-divert tests: 39 `todo` (fail by design, name the founder decision), 188 normal tests, 9 controls | `apps/api/test/unit/piiMarketScope.test.ts` | new |
| Neutral fixed reply for a number hit with no address | `apps/api/src/domain/assistant/prompt/fixedReplies.ts` | wording only, F-C pending |
| `piiDetect.ts` | - | **not touched** (no tightening was needed; no narrowing merged) |

## 1. Measurement (200+ messages, written by me, no real personal data)

Every message in the corpus is legitimate marketing content with no phone, ID or card number in it, so any hit is a false positive. "Current" is `piiDetect.ts` at `e839325`; "pre-Phase-6" is the critic's `piiOld.ts` (the method of `fpOld.ts`).

| Type | n | Current: diverted | Pre-Phase-6: diverted | Rule that fires (current) |
|---|---|---|---|---|
| hours (opening hours, ranges) | 16 | 5 (31%) | 5 | symbol-joined chain (`: , /`), 13+ digits -> `card` |
| zmanim (prayer times, candle lighting) | 16 | 4 (25%) | 4 | symbol-joined, `card` or `phone` |
| prices (price lists, "3 for 100") | 16 | 3 (19%) | 3 | symbol-joined, `card` |
| dates (sale dates, date ranges, date + time) | 16 | 4 (25%) | 4 | symbol-/space-joined, `card` or `phone` |
| ranges (sizes 36-46, ages, pages, schedule) | 16 | 0 | 0 | - |
| sizes (clothes, shoes, hats, runs of sizes) | 16 | **14 (88%)** | 14 | space- or symbol-joined run of 9+ digits -> `phone` or `card` |
| hdates (Hebrew dates with times) | 16 | 1 (6%) | 1 | symbol-joined, `phone` |
| orders (order, invoice, tracking numbers) | 19 | 4 (21%) | 4 | 9-digit `id`; 10-12 digits `phone`; "4821, 4822, 4823" `phone` |
| qty (quantities, counts, money raised) | 16 | 0 | 0 | - |
| years (2027, tashpaz, "since 1998") | 16 | 0 | 0 | - |
| versions (2.1.3, 4.2.1) | 16 | 0 | 0 | - |
| times (single times, "at 10.30") | 16 | 1 (6%) | 1 | "7:00, 7:30, 8:00" -> `id` |
| multi (several short numbers in a sentence) | 16 | 3 (19%) | 3 | grades, even-number runs |
| address (street + number, floor, apartment) | 16 | 0 | 0 | - |
| **Total** | **227** | **39 (17%)** | **39 (17%)** | |

- **Phase 6 did not change the rate.** The same 39 messages are diverted before and after, so this is not a regression; it was never measured.
- **The rule is one rule**: `classify` in `piiDetect.ts` flags any chain of 9 or more digits, joined by spaces, dots, dashes or symbols. By joiner: symbol-joined 27 hits (16 `card`, 10 `phone`, 1 `id`), space/dot/dash-joined 13 hits (3 `card`, 8 `phone`, 2 `id`). The kind label is only the length: 13+ digits is called `card`, 10-12 `phone`, 9 `id`.
- The worst cases are **sizes** (7 in 8) and anything with **4 or more times in a row**. A short list with item names between the numbers (the golden set's price list) is not affected, which is why the golden set never saw this.
- Controls: all 9 real numbers (mobile in 4 shapes, landline, `+972`, ID, card, WhatsApp dots) are diverted by both detectors.
- Measured later, in section 2 (`detectAcross`, corrected after review 95). The known case from review 93: the check joins the last 40 characters of the earlier message with nothing between, so "...9:00-13:00" then "16:00-19:00..." is read as `13:0016:00`. Any narrowing of the single-message rule must be repeated for `detectAcross` or it will keep diverting those (measured: 28 of 210 splits without it); both patches include it.

## 2. The founder's choice: three options (corrected, review 95 N-1)

**This section replaces the first version of section 2.** The first version recommended "C1 colon form + C2 + C3", but the patch it kept (and the "39 to 7" count) was a wider rule: clock times with a colon **or a dot**, plus dates, plus lists. The words and the patch did not match. Now every number below was measured on the exact patch file next to it, and the old patch file `94-detector-scope-proposal.patch` is **deleted** (superseded; it stays in git history only). None of this is merged. `piiDetect.ts` is unchanged on every branch; any option needs the founder's approval (M-1 / 84 N-3).

Words used: a "false positive" is a message with hours, prices, sizes and so on that the detector wrongly refuses. A "regroup leak" is the share of random real numbers (20,000 each) that someone could hide by writing the same digits as times, dates or a list, and that the real detector then lets through. It needs a person who does this on purpose.

### The table

| | **1. Keep strict** (no patch) | **2. Option A: colon clock + ascending list** (`94-option-A.patch`) | **3. Option B: clock (colon or dot) + dates + ascending list** (`94-option-B.patch`) |
|---|---|---|---|
| What is let through | nothing new | a chain that is only `9:00-13:00`-style times, or 5+ numbers that go up (`36, 38, 40, 42, 44`) | the same, plus `10.30` times, and dates (`1.1.2027`, `5/3/27`, `12.12.2026 19:00`) |
| False positives left (of the 39) | **39** (17% of the 227 messages) | **14** | **7** |
| Cleared | 0 | 25: sizes 13, hours 3, zmanim 3, prices 2, multi 2, hdates 1, times 1 | 32: sizes 13, hours 5, zmanim 4, dates 4, prices 2, multi 2, hdates 1, times 1 |
| Still refused | all | dot-form hours and prayer times (3: `10.30`, `9.00-13.00`, `5.45 / 6.30`), **every date** (4: `1.1.2027`, `20.12`), 4 order numbers, `350, 500, 750, 1200`, `80, 86 ... 116` after a "14:", grades `90, 85, 95...` | 4 order numbers, `350, 500, 750, 1200` (4 numbers only), `80, 86 ... 116` after a "14:", grades `90, 85, 95...` (not going up) |
| Regroup leak: mobile (10 digits) | 0% | **30.3%** | **98.8%** |
| Regroup leak: landline (9 digits) | 0% | **35.7%** | **99.8%** |
| Regroup leak: ID (9 digits) | 0% | **39.9%** | **99.4%** |
| Regroup leak: card (16 digits) | 0% | **40.1%** | **99.9%** |
| A number typed the normal way (17 formats, 5,000 each, incl. `050-1234567`, `+972`, pairs, card with spaces or commas, US `1-212-555-1234`) | all refused | all refused (0 leaks) | all refused (0 leaks) |
| 9 real-number controls | 9 of 9 refused | 9 of 9 | 9 of 9 |
| Needs the same exemption in `detectAcross` (a number or time list split over two messages)? | no | **yes, and it is in the patch** | **yes, and it is in the patch** |
| Split over two messages: the cleared messages cut at every gap (two messages each) | n/a | 164 splits, **0 refused** | 210 splits, **0 refused** (without the `detectAcross` change: 28 of 210 refused, 9 of the 32 messages) |
| A real number split over two messages (20,000 random cuts) | 0 leaks | 0 leaks | 0 leaks |
| Existing tests that flip | none | 1: the exact-list test in `piiMarketScope.test.ts` (it must shrink to the 14 left) | 3: the exact-list test, and the two known over-capture tests in `piiDetect.test.ts`: `05.01.2027 10:30` and `05/01/2027 10:30` (they become "not flagged") |
| Code | - | `isTimeOrDateChain` + `isAscendingList` + one line in the chain loop + the `detectAcross` lines; no new regex backtracking | the same, plus a date regex |

Test run: the five files that use the detector in the unit suite (`piiDetect`, `piiPhase6`, `piiMarketScope`, `RT91.assistant-red-team`, `assistantGateway`): strict 590 pass / 0 fail / 39 todo; A 589 pass / 1 fail / 39 todo; B 587 pass / 3 fail / 39 todo. The 39 `todo` tests are the founder-pending cases; with a patch applied, 25 (A) or 32 (B) of them pass. Both patches type-check. The integration tests that use the detector (`assistant-guardrails-r3`, `assistant-split-p6`, `assistant-split-address-card`) need the database and I did not run them with the patches.

### What the numbers mean

- **Natural numbers are safe in all three.** Someone who types a phone, ID or card the normal way is still refused, 0 leaks in about 85,000 tries per option. A real number split over two messages is still caught.
- **The risk is only a person who hides a number on purpose** by writing the digits as times, dates or a list. In Option B this works for almost every number (about 99%). In Option A it works for 30-40%, because only the colon form counts and the digits must fit `H:MM` groups. Both figures are measured by building the grouping and running the real detector on it. They are close to the numbers the first version of 94 gave for "a grouping exists" (colon 40.6% mobile), a little lower because a mobile must start with `05`.
- **The first version was wrong about colon-only buying a lot.** Colon-only is still far from "safe": a deliberate person hides 3 of 10 numbers in one try, and can simply try another grouping. So A is not a middle option with a small risk. It is a smaller hole that still exists, and it buys back only 25 of 39.
- **A leaves out what the market writes most.** Israeli dates use dots (`1.1.2027`, `20.12`), and so do many hour lists (`10.30`). Option A still refuses every date and every dot-form time. B is the one that fixes the cases the founder listed (hours, dates, dates with time).
- **Ascending list (all options that have it) also has a hole,** for 5 or more groups: mobile with its leading 0: 0%; ID 21%; card 26%. A Hebrew-register number is typed with the 0, so mobile and landline are not affected by this rule.
- **Cost of "keep strict":** 17% of this corpus is refused (sizes 7 in 8, and any message with 4 or more times in a row). The owner is told to write hours, dates and prices in the editor (the new reply wording, section 3). Nothing is lost for safety; some owners will be annoyed.

### Recommendation

- **If you accept that the detector is for accidental numbers, not for a person who is trying to hide one: choose Option B.** It is the only option that clears the cases that matter (dates and hours in the form people really write: 32 of 39), it adds no leak for a number typed as a number, and it needs the same two tests flipped that the founder item already names. The detector already has documented evasions (spelled digits and others), so the hole it adds is cheap but not the first one.
- **If you want the detector to stop a deliberate person too: choose Option 1, keep strict**, and live with the refusals. The reply tells the owner to use the editor.
- **I do not recommend Option A.** It leaves a 30-40% hole for a deliberate person, so it does not give the safety of strict, and it still refuses all dates, so it does not give the relief of B. If the founder wants "less risk than B", the honest way is strict, not A.
- The four order-number cases stay refused in all options (by shape they look like an ID or a phone); the reply tells the owner what to do.
- The decision is policy, not engineering: "is a person who types a phone number as `05:01 23:45 6:07` in a chat a threat the detector must stop?" Please decide that, then apply one patch (`git apply docs/review/94-option-B.patch`), delete the cleared lines from `KNOWN_DIVERTED` (the exact-list test insists), flip the two known over-capture tests in `piiDetect.test.ts`, and re-run the unit suite.

Method: scratch scripts (not committed; they ran the real `detectPii` / `detectAcross`), seeded random numbers, 20,000 per format for regrouping, 5,000 per format for natural forms. The patches were produced by applying the change to `piiDetect.ts` in the worktree, `git diff`, then `git checkout` of the file. The first draft of the ascending rule (4 groups) let `1-212-555-1234` through; the rule needs 5 groups, and the US-number test covers it.

## 3. Reply wording (not a rule change)

`PHONE_OR_ID_DIVERSION_REPLY` (used by `service.ts` for every hit with no address; same constant, same code path, so no change in the backend lane's file):

Old: `מספרי טלפון ומספרים מזהים לא נשמרים כאן, והעוזר לא רואה אותם. הדיוורים נשלחים רק במייל.`

New (**F-C pending**, to go through the register review with the other server texts):

> בהודעה היה רצף שנראה כמו מספר שלא נשמר בצ׳אט, ולכן העוזר לא ראה אותה.
> אפשר לכתוב שוב בלי המספרים, ואת השעות, התאריכים והמחירים לכתוב ישירות בעורך. הדיוורים נשלחים רק במייל.

It names no kind, does not say "phone", is true for a card and for opening hours, and says what to do. Two paragraphs; passes `checkReplyText`. Notes:
- **n-4 (review 95): the half-typed e-mail address gets this reply too.** Since critic 93 m-3, `hasEmail` looks at the current message only, so `moshe@` then `gmail.com` is refused with the number reply, and its new text says "a sequence that looks like a number" (`assistant-split-address-card.test.ts:47` pins it). That is wrong for an address. Proposal, wording only (`fixedReplies.ts` is not changed here, for F-C review): a separate third reply for the case of an address split over messages, or one neutral first sentence for both:
  > בהודעה היה רצף שלא נשמר בצ׳אט (מספר או כתובת מייל), ולכן העוזר לא ראה אותה.
  > אפשר לכתוב שוב בלי הפרטים האלה, ואת השעות, התאריכים והמחירים לכתוב ישירות בעורך. הדיוורים נשלחים רק במייל.
  The third-reply option is the clearer one for the owner ("פרטי קשר" instead of "מספר"); the neutral option needs no new code path. Either way the test at `:47` changes with the wording, and the eval cassettes are re-recorded with the other `ft2-4` text changes.
- The text is quoted in the developer message, so the prompt fingerprint changed. `PROMPT_VERSION` is still `ft2-4` (unreleased, as in c255bc3); **the eval cassettes need a re-record** with the other `ft2-4` text changes, which is already waiting on the provider credit. Nothing else in the eval depends on this string (diverted cases never call the model).
- Docs 21 (`:513`, `:1136`) and 23 quote the old sentence; they should be updated when F-C approves the new text. I did not edit them (design docs, F-C pending).
- The register note from the designer ("הדיוורים נשלחים רק במייל") still applies to the second sentence.

## 4. Eval cases

I did not add model-eval cases. A must-not-divert case needs a model reply on tape, and a new cassette needs the live run (the founder's provider credit, `90`). The offline replay would otherwise report the case as missing. The must-not-divert cases are in the unit tests (`piiMarketScope.test.ts`), they run offline and every one of the 39 fails today by design (`todo`). When the founder decides: either delete the `KNOWN_DIVERTED` entries that a merged narrowing fixes (the list test insists it is exact), or accept the divert and move the cases to "must divert" with the wording above.

## 5. Verification

On `p6b-ts`: `npm run typecheck` clean; `test:unit` 1537 tests, 1497 pass, 39 todo (the new cases), 1 fail: `import-core` "ISOLATED: the worker returns the table, and is TERMINATED" (the known timing test; it passes alone, 23 of 23, so it is load-flaky as in the handoff notes, not related); `test:db` 426 of 426; `test:ac` 949 of 949. `p6b-ts-proposal` ran only the pii test files and `test:unit` (above; 2 known tests flip, as listed).

The `todo` tests were seen to fail (39 fail, as designed), and the controls and the exact-list test were seen to pass on the unchanged detector. The leak check found a real hole in the first draft of C3 before the proposal was written up.

## 6. Not verified / not done

- The corpus is mine, not the founder's 20-50 register examples (F19). The real distribution of the market could differ; the per-type numbers are the size of the issue, not a forecast of a divert rate.
- `detectAcross` on the corpus was measured only as splits at spaces of the cleared messages (section 2), not on real conversations.
- The adversarial regrouping figures are an upper bound for someone who knows the rule; no real attacker was tried.
- The new reply is unreviewed for the Haredi register.
