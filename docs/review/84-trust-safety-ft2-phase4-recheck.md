# 84 — Trust & Safety re-check: FT-2 Phase 4 guardrails (after fix rounds `a085a01..5903396`)

Branch `claude/nifty-bardeen-98hkdt` at `5903396`, 2026-12-18. No repository file changed. Suites run and green: `unit/piiDetect` and `unit/assistantGateway` (156), `integration/assistant-guardrails-r3`, `integration/assistant-canary-sweep`, `acceptance/FT2.assistant-diverted-privacy` (29). Attacks used scratch scripts outside the repository.

## Verdict
| Question | Verdict |
|---|---|
| INV-AI-1 | **Holds.** |
| INV-AI-2, database → model | **Holds.** The tool-result walk adds a fourth layer. |
| INV-AI-2, human text | **Signed off** for every form doc 20 §6.3 names and the whole 82 H-1/H-2/H-3 set, with two named residuals (N-2, N-3). Non-blocking because only the authorised owner can type contact data and the cases are rare typing styles. If the founder wants the invariant to cover "any contact detail in any visual form", N-2 must be fixed first. |
| "A hit never permanently blocks a conversation" | **Now true.** |
| The canary gate | **Green and now meaningful.** One gap: no mutation control for the gate or tokeniser. |

**Gate decision:** the AI-2 canary may proceed. Fix before ship: **N-1**. N-2 to N-6 go to the next round or are explicit deferrals.

## Status of the 82 findings
| 82 | Status |
|---|---|
| H-1 recall | **Closed** for everything 82 listed (dashes, maqaf, U+2212/U+2011, `/ _ \| ·`, `,` between digits, every `\p{Nd}` incl. astral, circled/superscript, spaced `@`, at/dot, (at)/[at]/{at}, `%40`, entities, שטרודל/נקודה, zero-width and combining marks). Residual N-2. |
| H-2 non-idempotence | **Closed.** 9.0M random strings: 0 violations. |
| H-3 diverted rows | **Closed.** `text:''` plus `removed_lines`; GET returns a count only. |
| M-1 false positives | **Deferred correctly** (founder decision). N-3 joins it. |
| M-2 display name | **Closed.** |
| M-3 tool results, buggy-tool control | **Closed.** |
| M-4 sticky block | **Closed.** |
| L-1 … L-5 | **Closed.** |

Test gaps 2, 3, 5–10 closed; gap 1 effectively closed (`beginTurn` calls `detectPii` directly); gap 4 (mutation controls) partly open and deferred.

## Attacks on the new code
- **Scale.** 9.0M random strings (astral digits, lone surrogates, NFKC expanders, combining marks, ZWSP, BOM, `⟦ ⟧`, at/dot, `%40`, `&#64;`, שטרודל, spaced `@`): span validity, no split surrogate, redact/tokenise clean, byte-exact restore, scrubbed message and arguments clean, two-field round trip — 0 violations, 0 throws. 1.6M structured strings with planted contacts in hostile renderings: 0 misses. The whole-field fallback fired on ~0.07% of long strings (bare digit runs: correct); the 6-round cap was never needed except on a hand-built chain, which collapsed to one token as intended.
- **Span mapping** under canonicalisation: no defect.
- **Restore with placeholders in place.** `0501234⟦טלפון 1⟧` is accepted and restores to `0501234<owner phone>`. Acceptable: an integrity nuisance in the owner's own draft, not a confidentiality leak (the model holds no recipient data; the owner reviews and commits). Optional hardening: re-tokenise after restore and require the same map.
- **`isLabel` rule:** sound.
- **Archive-on-block.** Only a stored or static hit triggers it; every writer is pre-checked with the tripwire rule; no third-party trigger found; the owner can already delete their own chat; no model cost; no poison carries into the new conversation. Residual: a hit in the static prompt or schema archives every conversation — fails safe and loud.
- **Tool-result walk vs the UUID rule:** consistent.

## New findings
- **N-1 (Medium, availability).** The email regex is quadratic on long text with no `@`: 3 ms at 2,000 chars, 65 ms at 10,000, 224 ms at 20,000, 2.0 s at 60,000. Draft bodies accept 60,000 chars and the tripwire rescans stored history on every request, synchronously on the event loop. Same as code review 85 M1. **Fix:** anchor on `@` with a bounded expansion; a test that a 60,000-char unbroken string scans in under 100 ms.
- **N-2 (Medium-Low, recall).** Separator and digit classes are still allow-lists. Not detected: `050*123*4567`, `050:123:4567`, `050;1234567`, `050~1234567`, `050=1234567`, `050'123'4567`, `050’ 1234567`, `050”123”4567`; U+3164 and U+2800 blank fillers; dingbat circled digits (`❶–❾`, `➀–➈`, `➊–➒`, `⓿`, `⓫–⓴`, `⓵–⓾`); `moshe-at-gmail.com`, `moshe_at_gmail.com`, letter-spaced `m o s h e @ g m a i l . c o m`. **Fix:** treat any one or two non-alphanumeric, non-space characters between digits as a separator once the run reaches 9 digits; add the dingbat digits and blank fillers to the canonical table.
- **N-3 (Low-Medium, false positive).** `meet at 10.30`, `arrive at 5.5 pm`, `sale at 50.00 off`, `2 @ 3.99 each`, `visit us at shop.co.il` read as emails. Narrowing is a **founder decision** (M-1 rule).
- **N-4 (Low).** Identifier-shaped keys such as `k0501234567` skip the key scan. Scan any key containing 7+ digits.
- **N-5 (Low).** `id` and `call_id` are skipped by name at any depth with no shape check. Skip only for `^[A-Za-z0-9_-]{1,64}$` with no hit.
- **N-6 (Low, robustness).** A lone surrogate or NUL makes the POST 500 (Postgres refuses it in `jsonb`) or the turn `internal`; nothing is poisoned. Strip lone surrogates in `beginTurn` and `scrubItem`.

## Not verified
Real OpenAI behaviour, including replay of a reasoning item whose summary `scrubItem` rewrote; new route-level attacks with real sessions; every blank-filler character beyond U+3164 and U+2800; SDK redirects; retention timing; `apps/web`; spelled-out Hebrew or Yiddish digits (out of scope by design).

Suggested lesson: a detector that over-captures must also be linear-time, because it runs on every stored byte on every request.
