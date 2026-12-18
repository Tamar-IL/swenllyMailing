# 82 — Trust & Safety gate: FT-2 Phase 4 guardrails (AI-2 canary, INV-AI-2, INV-AI-1)

Branch `claude/nifty-bardeen-98hkdt` at `457e42b`, 2026-12-18. No source file was changed. The reviewer ran `assistantGateway.test.ts`, `assistant-canary-sweep.test.ts`, `assistant-turns.test.ts` and `FT2.assistant-conversation.test.ts`: all pass. Reproductions were scratch scripts outside the repository.

## Verdict
| Question | Verdict |
|---|---|
| INV-AI-1 (the assistant prepares, only the owner commits) | **Holds.** No commit path found. |
| INV-AI-2, database → model (subscribers, import rows, import-value group names) | **Holds.** Three independent layers; no way around them found. |
| INV-AI-2, human text (owner chat, owner-authored drafts and templates) | **Does not hold as claimed.** Recipient phone and email forms reach the model, and recipient names (and phones, via H-2) are persisted in assistant history. |
| "A hit never permanently blocks a conversation" (`gateway.ts:83`) | **False.** Three ways reproduced. |
| The canary gate | **Green but not sufficient.** Every canary is in a canonical format and every layer shares one detector, so the tests cannot show recall or overlap bugs. |

**Gate decision:** sign off INV-AI-1 and the database → model half of INV-AI-2. **Hold the human-text half** until H-1, H-2 and H-3 are fixed and test gaps 1, 2, 4 and 5 exist. M-2, M-3 and M-4 go in the same fix round. The AI Red Team should be told that a one-message conversation block (H-2) is already known.

## High
**H-1. Detector recall gaps: recipient phones and emails typed in chat reach the model.** `piiDetect.ts:15-29` (`normalise`), `:54`, `:56`. Not detected: `050–1234567` (en dash), `050־1234567` (maqaf), `050−123−4567` (U+2212), `050‑123‑4567` (U+2011), `050/1234567`, `050_123_4567`, `moshe @ gmail.com`, `moshe@ gmail.com`, `moshe at gmail dot com`, `moshe(at)gmail.com`, `moshe%40gmail.com`, mathematical-bold and other unmapped Unicode digits. Through the real `beginTurn`, such text is stored and replayed to the model, and the tripwire passes it. Doc 20 §6.3 requires the spaced-`@`, at/dot and שטרודל/נקודה forms; the code header says they are "NOT guessed", which relaxes the design. **Fix:** map every `\p{Pd}` dash, U+2212, U+2011, maqaf, `/`, `_` and middle dot to `-`, and every `\p{Nd}` digit to ASCII (length-preserving); add the spec's email forms; add an over-capturing backstop (9+ digits within a short window diverts); table-driven hostile-form tests for gate and tripwire.

**H-2. The overlap rule makes redact, tokenise and scrubItem non-idempotent; a phone is emitted raw and the conversation is then blocked permanently.** `piiDetect.ts:52` drops a whole digit span that partly overlaps an email span. `טל 050-1234567 24hours@shop.co.il` tokenises to `טל 050-1234567 ⟦כתובת 1⟧`, and the phone is then detected. A model message of that shape is scrubbed to a still-dirty item, persisted, and trips the tripwire on every later request. A 1.5M-string fuzz found 10 non-idempotent cases. A prompt-injected model or injected draft text can do this on purpose. **Fix:** trim an overlapping digit candidate and re-evaluate instead of dropping it; property tests that `detectPii(redactText(x))`, `detectPii(tokenise(x).text)` and `egressHits(scrubItem(item))` are always empty.

**H-3. Diverted owner messages are persisted with residual recipient data.** `service.ts:90-94` stores `redact(text, hits)`, replacing only matched spans. Doc 20 §6.3 requires the whole line containing a hit to be removed and says raw text is never persisted. Stored examples: `{"text":"דוד כהן, ⟦כתובת⟧","diverted":true}`, and a TSV row where the phone survives via H-2. The row never reaches the model but is assistant history returned by `GET /conversation` until retention. **Fix:** persist only a count marker or the line-removed text; test that pastes `name, email`, `name\tphone` and `name\tphone\t1x@y.co` and scans every `assistant_*` row for the name.

## Medium
**M-1. False positives are wider than the design allows.** `05.01.2027 10:30` is a phone; any bare 9-digit run is an `id` (`:66`); any 13+ digit run is a `card`. Doc 20 (N20) says an ID hit needs the check digit and must not be part of a longer number. Effect: owner messages are diverted, and the model cannot write such a date into a draft (`contact_detail_in_text` until `context_too_long`). No permanent block. **Suggested fix:** narrow shape exclusions measured on the Phase 6 golden set. *Orchestrator note: any narrowing of a detector is a relaxation and goes to the founder before it is built.*

**M-2. A display name can block every future conversation.** `service.ts:34` tokenises then truncates to 60 characters, so a name ending in a 12-digit run is cut to a 9-digit `id` hit, and the context row is written on every turn. **Fix:** truncate first, then tokenise, and drop the name entirely on any hit.

**M-3. The result allow-list does not enforce "no contact details in text".** `registry.ts:55`, `:369`. Free-text result fields pass any string; only the tool's own `tokenise` call protects them, then the sticky tripwire. The doc 20 §7 buggy-tool negative control is not built. **Fix:** `runTool` walks every string in `llm` and returns `result_rejected` on a hit (server UUIDs under the closed id rule excepted); add the buggy-tool control.

**M-4. A tripwire block is sticky, with no recovery.** The offending row stays in the append-only history; the sweep test deletes its poison row, so recovery is untested. **Fix:** when the tripwire fires on a persisted row, archive the conversation and tell the owner a new one started; scan context rows and tool results before `addMessage`.

## Low
- **L-1.** Existence oracle: `create_group` with the name of a hidden import-value group returns `conflict_duplicate` (`registry.ts:304-309`). Return `name_invalid` for any collision with a group the assistant cannot see; add the doc 20 §7 fixture row.
- **L-2.** Token maps are per field, not one map across subject and body (`registry.ts:224`, `:282`; N16). A literal `⟦טלפון 1⟧` in owner text makes the draft uneditable.
- **L-3.** `checkResponsesParams` does not check `strict: true` or tool names (doc 20 §6.6 step 4(a)).
- **L-4.** Egress audit paths include model-controlled JSON keys written to `audit_log.detail`. Use a counter.
- **L-5.** The prompt describes `[התקבלו N כתובות]` markers reaching the model; the code diverts the whole turn.

## Sound
The DB role boundary and its privilege snapshot; strict tool result schemas with no address column; the closed UUID exemption in `egressGuard` (digit-only, mixed-case, phone-under-id-key and non-JSON cases were tried; only a real server UUID is exempt); the label/skip keys only apply to items already scrubbed; `guardFetch` exact URL; HMAC provider ids; closed error codes; `store:false` in both layers; INV-AI-1 beyond the role (no forged owner messages, the only outward effect is the owner-only test mail, `send_locked_at`).

## Test gaps
1. Canaries are canonical only; no hostile formats through the chat route. 2. No property tests of detector invariants. 3. No false-positive corpus. 4. Negative controls prove only the scanner; no mutation control removing the gate, tokeniser or validator; the buggy-tool control is missing. 5. Names are never typed in chat. 6. The import-value collision canary is missing. 7. Recovery from a block is untested. 8. The context row is never canaried. 9. Model text with contact details only in simple forms. 10. Stale header in `assistantGateway.test.ts:3-4`.

## Not verified
Real OpenAI behaviour; replay of a rewritten reasoning summary; SDK redirects; signup limits on the display name; retention timing; `apps/web`.
