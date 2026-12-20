# 94 - Trust & Safety: the real scope of the detector's false positives, and a narrowing proposal (FT-2 Phase 6, critic M-3)

Author: trust-safety-engineer. Branch `p6b-ts` (head after this commit). Proposal code: branch `p6b-ts-proposal` (commit `66c35b4`, **not merged, not for merge without the founder's approval**, M-1 / 84 N-3).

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
- Not measured: the first-message-then-second-message case (`detectAcross`) on this corpus. One known case from review 93: the check joins the last 40 characters of the earlier message with nothing between, so "...9:00-13:00" then "16:00-19:00..." is read as `13:0016:00`. Any narrowing of the single-message rule must be repeated for `detectAcross` or it will keep diverting those.

## 2. The proposal (branch `p6b-ts-proposal`, not merged)

Three independent exemptions, applied to a whole digit chain before it is classified (`isTimeOrDateChain` in `piiDetect.ts`, one line in the chain loop). A chain that holds any other group (a `050`, a `+`, a seven-digit run) is not exempt, so a phone next to opening hours is still diverted.

| Rule | What is exempt | Removes (of 39) | Newly lets through |
|---|---|---|---|
| **C1 clock** | every group is a valid time `H:MM`, `HH.MM` (hour 0-23, minute 00-59), also as ranges `9:00-13:00` | 11: hours 5, zmanim 4, times 1, hdates 1 | see below |
| **C2 date** | every group is a valid date `D.M`, `D/M/YY`, `D.M.YYYY` (day 1-31, month 1-12), ranges; mixed with C1 for "12.12.2026 19:00" | 3 alone; 15 together with C1 | see below |
| **C3 ascending list** | 5 or more numbers of 1-4 digits, no leading zero, **strictly increasing**, joined by space, comma, slash or dash | 17 on its own (it also clears 5 hours, 4 zmanim and 4 dates written as a plain list; the exact split is by the `rules94` run: 39 -> 22) | see below |
| C1 + C2 | | 15 (39 -> 24) | |
| **C1 + C2 + C3** | | **32 (39 -> 7, 3%)** | |

What stays diverted with all three: `350, 500, 750, 1200` (4 numbers), `80, 86, ... 116` after a "14:" in the sentence, `90, 85, 95, 100, 88, 92` (not ascending), and the **4 order numbers** (9-digit and 10-digit order, invoice and tracking numbers, and "4821, 4822, 4823"). These last ones cannot be told from an ID or a phone by shape; I do not propose a rule for them (the reply tells the owner to write the number in the editor).

### What it newly lets through (the numbers the founder needs)

Method: 20,000 random numbers per format through the real detector, with and without the rules (`/tmp` scripts, seeded).

1. **Every natural way of writing a number is still diverted: 0 of 20,000, for 19 formats**, with and without the proposal: `050-1234567`, `050-123-4567`, `050 123 4567`, `050,123,4567`, digit by digit, pairs `05 01 23 45 67`, pairs with colons, landline, `+972 ...`, `972 ...` without plus, no leading zero, 9-digit ID plain and spaced 3-3-3 and 1-2-3-3, card 4-4-4-4 with spaces and commas, plain card.
2. **The first draft of C3 (4 groups) let a real number through**: `1-212-555-1234` (a US number; ascending 1 < 212 < 555 < 1234). The existing test `phone, US number, hyphens, country code` caught it. The threshold is now **5 groups**, and that test passes. This is the reason to put the existing red-team and hostile-form tests in front of any narrowing.
3. **Deliberate regrouping is a real hole, and it is large for C1.** A person who wants to hide a number can write its digits as clock times. Share of random numbers for which some grouping into valid clock tokens exists (colon form only, `H:MM` / `HH:MM`): mobile 10 digits **40.6%**, landline 9 digits 19.4%, ID 9 digits 22.6%, card 6.6%. With `.` allowed and dates (C2), a grouping exists for about **99-100%** of numbers. So C1/C2 do not stop a person who is trying to evade; they stop a person who is typing hours. The detector already has documented evasions of this kind (spelled digits, 85 residuals), but this one is cheap and well known. A narrower option is to take the colon form only for C1 (no dot, no `H.MM`), which lowers the figures above but still loses `10.30-12.30`.
4. **C3's regrouping hole**: share of random numbers with some ascending grouping of 5+ groups, no leading zero: mobile with the leading 0 **0%** (a group cannot start with 0), mobile without the 0 21.7%, 9-digit ID 21.9%, card 47.2%. An Israeli number typed in the normal way starts with 0, so C3 does not touch it; an ID or a card can be regrouped on purpose.
5. Existing tests that encode today's behaviour as "known over-capture, founder decision pending" and fail with the proposal: `05.01.2027 10:30` and `05/01/2027 10:30` in `piiDetect.test.ts`. They are the same two cases the founder item names; they would be flipped to "not flagged" with the approval. Every other pii test (`piiDetect`, `piiPhase6`, `RT91.assistant-red-team`) passes on the proposal (352 of 354 before the flip).
6. Cost: one regex pass per chain, linear; no new backtracking.

### Recommendation

- **Safe enough to approve, if the founder accepts the deliberate-evasion hole: C1 (colon form) + C2 + C3.** They remove 32 of the 39 messages and none of the natural number formats. All three leave the detector exactly as strict for a number that is typed as a number.
- **The founder's real choice** is not "dates with times" but: is a person who types a phone number as `05:01 23:45 6:07` inside a chat message a threat the detector must stop, or only the person who types a number by accident? The detector's purpose in the PRD is the second (INV-AI-2 is a data-minimisation rule, and an owner can paste a list of real people with commas just as easily). If the answer is "the first", do not merge C1/C2; fix the reply wording (done) and let the owner use the editor for hours.
- The four order-number cases stay diverted in every option. The new reply tells the owner what to do.
- If approved, also apply the same function inside `detectAcross`, and flip the two tests above. I did not do either on the proposal branch beyond the one line.

## 3. Reply wording (not a rule change)

`PHONE_OR_ID_DIVERSION_REPLY` (used by `service.ts` for every hit with no address; same constant, same code path, so no change in the backend lane's file):

Old: `מספרי טלפון ומספרים מזהים לא נשמרים כאן, והעוזר לא רואה אותם. הדיוורים נשלחים רק במייל.`

New (**F-C pending**, to go through the register review with the other server texts):

> בהודעה היה רצף שנראה כמו מספר שלא נשמר בצ׳אט, ולכן העוזר לא ראה אותה.
> אפשר לכתוב שוב בלי המספרים, ואת השעות, התאריכים והמחירים לכתוב ישירות בעורך. הדיוורים נשלחים רק במייל.

It names no kind, does not say "phone", is true for a card and for opening hours, and says what to do. Two paragraphs; passes `checkReplyText`. Notes:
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
- I did not measure `detectAcross` on this corpus.
- The adversarial regrouping figures are an upper bound for someone who knows the rule; no real attacker was tried.
- The new reply is unreviewed for the Haredi register.
