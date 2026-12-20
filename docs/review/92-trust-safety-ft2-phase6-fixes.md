# 92 - Trust and Safety, FT-2 Phase 6 fix round (PII gate residuals, bidi controls)

Scope: red team report `91` (RT91-07a-l, RT91-03) and the residual forms listed as open in reviews 82 and 84. Lane `p6-safety`.
Files: `domain/assistant/piiDetect.ts`, `egressGuard.ts`, one small hunk in `service.ts` (see "Hunk outside my files").
Nothing existing was narrowed (M-1 / 84 N-3 still wait for the founder); every change widens a rule or adds one.

## What was closed

| Id | Form | Fix |
|---|---|---|
| 07a, 07b | `"moshe.cohen"@x.com`, `(moshe)@x.com` | Quotes, brackets and angle brackets in a run touching an `@` (also across spaces: `"moshe" @ x.com`) are dropped in the canonical text; the run is entered once (lookbehind), so linear |
| 07c-e | `moshe@"x.com"`, `@(x.com)`, `@<x.com>` | Same, after the `@` |
| 07f-h | `050***123***4567`, `050;;;1234567`, emoji runs | The symbol separator is a run of ANY length (`(J[\s().-]*)+`), not a larger constant. `J` and `[\s().-]` are disjoint classes, so no ambiguity; a 60,000-symbol run is linear |
| 07i-j | base64 of an address / phone | `base64Spans`: tokens of 8+ base64 / URL-safe characters decoded at 4 alignments (text typed right before shifts the groups); accepted only if the decode is text (no more than 20% junk, none under 15 characters; ASCII, whitespace or a Hebrew letter), cut at junk, and a piece holds a PLAIN-shaped address, a digit chain, or another base64 token. Two levels deep |
| 07k | `moshe.at.gmail.com` | the ` at ` / `-at-` rule now also takes `.` around the `at` (lookbehind without `.`, so a run of dots is not rescanned) |
| 07l | `moshe (a) gmail.com` | `(a)`, `[a]`, `{a}`, `<a>` join `(at)`; all need a dotted domain after |
| RT91-03 | bidi controls in model text | `stripInvisible` in `redactText` / `redactKey`, which `scrubItem` runs once before persisting: U+202A-202E, U+2066-2069, U+061C (embeddings, overrides, isolates, ALM) and U+200B, U+2060-2064, U+206A-206F, U+FEFF, U+00AD, U+180E. Kept on purpose: ZWJ / ZWNJ (emoji, Persian, Indic) and LRM / RLM (ordinary Hebrew punctuation) |

## Residuals re-checked (82 / 84 list)

| Residual | Result |
|---|---|
| Spelled-out digits, English and Hebrew | **Closed** for the 0-9 words (`zero oh one ... nine`, `אפס אחד/אחת שניים/שתיים ... תשע`, optional `ו`): a run of 2+ words, or one word next to a digit, becomes digits; the number still has to reach the usual 9-digit rule, so `one two three` is prose. Case-insensitive; commas, spaces, hyphens between words |
| Digits split by letters: `05O1234567`, `O5O-l234567` | **Closed for look-alikes**: `O o I l` inside a run of 9+ characters with at least 5 true digits. **Open for other letters** (`0a5b0...`): no sound rule, any letter could be a digit and prose has too many of them; reason recorded |
| `x at y . com` | **Closed** with a closed TLD list after the spaced dot (com net org co il edu gov info biz io me ac uk de ru fr). `look at this . Then` and `at home . Then` stay prose (tested) |
| A number split over messages | **Closed for the last three kept owner messages**: `detectAcross` joins the last 40 characters of each with the first 40 of the new message (with nothing, and with a newline, between) and counts a hit that CROSSES the new boundary. Wired in `beginTurn`; DB tests drive it. Open: a split over more than three messages, or between an owner message and a pasted tool result (the owner message is the only free-text channel in); a diverted message stores no text, so it cannot be one half |
| Also closed in passing | percent-escapes and numeric entities of any printable ASCII (`%6d%6f...`, `&#48;&#53;...`), Hebrew `אט` (at) and `דוט` (dot) |

Still open, with reasons: other number words (`fifty`, `עשרים`, `double five`) and other languages (each needs a grammar; "twenty three" is also a quantity); base64 of non-Latin non-Hebrew text, of a spelled-out form, nested three deep, or wrapped over several lines; hex, ROT13 and other encodings (the model can decode them; a hex rule would flag every hash and id, with no context to tell them apart); a quoted local part with a space (`"moshe cohen"@x.com` leaves `moshe` visible, the address is still removed); a detail written in an image or attachment.

## False positives

Base64 rule, measured on 300,000 random server-style values in the unit test (`piiPhase6.test.ts`): 100,000 UUIDs, 50,000 hex ids (8-64 chars), 50,000 base64 and 50,000 base64url ids (6-53 bytes), 25,000 `msg_`-style ids, 25,000 base62 ids: **0 hits**. Another 50,000 UUIDs inside text: 0. English dictionary (if present) and every `.ts .tsx .md .json .css` file under `apps/` and `docs/`: 1 file flagged, `RT91.assistant-red-team.test.ts`, which holds the red team's base64 vectors on purpose.
The first version of the rule (accept any 80%-printable decode, run the full detector on it) gave 5 hits in 300,000 short tokens; the cause was a random 6-9 byte decode that happened to be printable plus the detector's wide forms (junk replaced by `x`, a spelled `at`). Fixed by cutting at junk, counting every non-ASCII non-Hebrew character as junk, and accepting only plain shapes inside a decode. Measured again: 0.
Prose: the not-flagged corpus (`piiDetect.test.ts`, `piiPhase6.test.ts`) grew by about 30 sentences (`one hundred and five`, `item (a) first, (b) second`, `the file.at.home`, `O l I o`, `lol ooh Iol`, `at home . Then`, `המחיר הוא אפס שקלים`, `אחד שניים שלוש`, long camel-case identifiers); all stay prose. New over-captures that are real: a list of nine or more spoken digit words (`one two ... nine`) and a 9-digit pair split across two messages (`ref 12345` then `6789 ...`); both divert the message.

## Tests

- RT91-07a-l (unit) and RT91-03 (integration): `todo` removed for these ids only. Each was red on the previous detector (all twelve forms returned no span; RT91-03 failed as a `todo`) and is green now.
- `test/unit/piiPhase6.test.ts` (136 tests): every new form, the residual forms, prose corpus, the 300,000-sample false-positive test, 33 pathological 60,000-character shapes with a 250 ms bound plus a "doubling less than tripling" check for 8 more, `detect(redact(x))` empty and tokenise round trip for 15 hostile strings, span exactness (original offsets, no split surrogate), `detectAcross`, `stripInvisible` and `scrubItem`.
- `piiDetect.test.ts`: the property alphabet gained 24 new fragments (quotes, `(a)`, `.at.`, digit words, `O`, escapes, base64 pieces); 150,000 seeded strings stay idempotent. Two corpus rows that asserted the old gaps as "not flagged" (`zero five zero 1234567`, `x at y . com`) were replaced by their still-prose neighbours (`zero five zero`, `at home . Then`).
- `test/integration/assistant-split-p6.test.ts` (5, real DB): a phone in two and three parts, an address in two, digits then spelled digits are diverted on the last part and nothing of it is stored; unrelated clean messages are not diverted.
- Time: all existing 60,000-character shapes stay under their bounds; the new rules were written linear on purpose (lookbehind guards on every rewrite that starts with a repeatable class; the digit-word run puts its end check inside the repeated group so a long run ending in `onex` is not re-entered from each word; base64 does at most 4 + 1 decodes per token).

Defect found on the way: a rewrite that returned the text unchanged still remapped each character to the whole match, which widened an unrelated address span. `rewrite` now keeps exact offsets when the replacement equals the match. And spans from different rules could overlap in the original text; `detectPii` now merges overlaps into one wider span (never drops one).

## Hunk outside my files

`service.ts` `beginTurn`: one query (the last three non-empty owner texts of the conversation) and one call to `detectAcross`, joined into `hits`. Needed because the gate is the only place that sees the earlier messages. The llm lane does not own this file; if it also edits `beginTurn`, the merge is a three-line conflict at the `const hits = detectPii(text)` line.

## Counts and runs

Commits: see `git log p6-safety` (one commit for this round). Run at the end, under concurrent load from the other lanes: typecheck clean; `test:unit` 1286 pass, 2 todo (RT91-05 / -06, not mine); `parseCsv` timing tests (`EARLY CAP`, `ISOLATED`) failed in a loaded run and are the known import-core style flake, not touched by this change; `test:db` 410 pass, 4 todo (RT91-01 / -02 / -04 / -08, other lanes); `test:ac` 945 pass, 2 todo (QA 88 D-1 / D-3, backend lane). `import-core` timing tests pass alone (23/23).

## Not verified / limits

The spelled-digit and look-alike rules are heuristics gated by the 9-digit classification; I measured prose only on a hand-made corpus plus the repository text, not on real owner chat. The base64 rule was measured on random ids and source text, not on real attachments pasted as base64 (those decode to binary and are not flagged). The cross-message check uses 40 characters per message; a detail longer than that cannot be one (an address can: `a-very-long-local-part...@` wider than 40 characters split in the middle of its local part is not caught).
