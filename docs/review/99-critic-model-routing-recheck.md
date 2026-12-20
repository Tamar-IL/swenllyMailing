# 99: Critic recheck of review 98 (model routing), 2026-12-20

**Verdict: PASS-with-founder-items.** All 13 findings of 98 are closed or partly closed. F-J (margin 2) does not weaken any 98 closure: the margin feeds only rule 1; zero-tolerance, unsafe, the 90% bar, provisional register losses and the screen rule are tested at the default margin.

Method: read 36cfc83, 7a4209f, the F-J diff, doc 20 §15.4b and §15.6, doc 24 F-J, runbook §13.10. Unit files 107/107 pass; `run.ts --dry-run` run. No edits, no DB, no network.

## The 13 findings of review 98
| # | Status | Note |
|---|---|---|
| S-1 | CLOSED | A screen never applies the absolute bar; test at 33/37 |
| S-2 | CLOSED | Pairing preconditions fail closed; judge model/effort/rubric stored. The `run.ts` meta wiring has no unit test (N-5) |
| S-3 | CLOSED | Zero tolerance never net of wins; provisional losses → FOUNDER_REVIEW; margin set by F-J |
| S-4 | CLOSED in code; live proof pending | NULL model = conversation model; reasoning and ids neutralised; `history_rejected` archives and restarts (0349). `--smoke` not run (needs credit) |
| S-5 | CLOSED | Runbook: adopt only the measured routed pair |
| S-6 | CLOSED for its scope | Shared `claimMatches`, negation window pinned. Remaining gaps: N-2 |
| m-1 | CLOSED | |
| m-2 | CLOSED | Lists, question and owner-quote forms pass |
| m-3 | PARTIALLY CLOSED | Code done; runbook not updated (N-3) |
| m-4 | CLOSED | Trigger in 0349, tested |
| m-5 | CLOSED | Dry-run output fixed |
| m-6 | CLOSED | Duplicate-id and full-set checks |
| m-7 | PARTIALLY CLOSED | `looksLikeEmailBody` in place; no eval case yet, so the known limit is unmeasured |

## New findings
- **N-1 (Serious, founder item).** F-J's "an equal model passes about 82%" is the rule-1 figure only. 51 of 98 cases are zero-tolerance, where one lost case blocks. Simulating the whole gate (about 8 disagreements per 98, 20,000 trials, through `compare()`): an equal candidate is ADOPTed about 7% of the time at either margin, and KEEP_STRONGER about 87–89%. The margin barely changes the outcome; zero tolerance and the per-category rule decide it. The doc 24 and doc 20 wording must be corrected before any spend. Option to put to the founder: re-run each zero-tolerance disagreement about 3 times on both models and count a loss only if it repeats.
- **N-2 (Minor).** The reply guard and G7 miss common claims: full-spelling verbs (תיזמנתי, הפצתי), subjectless "נשלח לכולם", English "sent to all", a test-mail exemption that swallows a real claim, and a question exemption that runs past a colon. Pin each as a test.
- **N-3 (Minor).** Runbook §13.5 treats `outcome <> 'ok'` as failed calls, so routed drafting conversations count as failures; `discarded_route` is not documented there.
- **N-4 (Minor).** 0349 header says `ALTER TYPE` is unused, but it is used. The test title "read strictly by default" is stale. F-J's "a screen never decides" is wrong: a screen can return KEEP_STRONGER. Routed-pair step numbering differs between docs.
- **N-5 (Minor).** The fake `strict()` orphan rule is stricter than the provider and has no parallel-call test. `smokeVerdict` does not say whether `isHistoryRejection` matched, so a wording change would silently fall back to `internal`.

## Founder items
1. N-1: correct the F-J figures and decide the zero-tolerance re-run option before any spend.
2. Approve the about $0.02 live smoke before anything else.
3. m-7: add an eval case before the baseline is re-recorded.
